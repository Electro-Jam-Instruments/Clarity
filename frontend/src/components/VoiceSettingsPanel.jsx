import React, { useState, useMemo, useEffect, useRef, useImperativeHandle, forwardRef, useCallback } from 'react'
import {
  Card,
  Button,
  Checkbox,
  Dropdown,
  Option,
  OptionGroup,
  Slider,
  Input,
  Text,
  DataGrid,
  DataGridHeader,
  DataGridRow,
  DataGridHeaderCell,
  DataGridBody,
  DataGridCell,
  TableCellLayout,
  createTableColumn,
  Spinner,
  tokens
} from '@fluentui/react-components'
import {
  Play24Regular,
  Speaker224Regular
} from '@fluentui/react-icons'
import { useVoiceSettings } from '../hooks/useVoiceSettings'
import KokoroVoiceDownload from './KokoroVoiceDownload'
import { getMessageTypeLabel, TEST_SAMPLES, VOICE_MODES } from '../utils/voiceSettingsDefaults'
import { VOICE_GROUPS } from '../utils/voiceSettingsGrouping'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'

/**
 * VoiceSettingsPanel Component - Per-session voice settings
 *
 * Provides voice configuration for a specific session:
 * - Voice Mode dropdown (Silent / Voice Always / Voice in Background)
 * - Per-category voice settings (12 visible categories)
 * - Test buttons for each voice
 *
 * @param {string} props.projectId - Session project ID for storage key
 * @param {string} props.sessionName - Display name for the session
 * @param {boolean} props.isVisible - Whether panel is currently visible
 * @param {Function} props.onBack - Callback when Back button is clicked
 * @param {boolean} props.embedded - inside Settings > Voice (Brett, 2026-11-04): no page
 *   heading, no Close, and Escape is Settings' own (it goes back where you were)
 */
export const VoiceSettingsPanel = forwardRef(({ projectId, sessionName, isVisible, onBack, embedded = false }, ref) => {
  // Per-session voice settings using session-specific storage key
  const {
    settings,
    voices,
    isLoadingVoices,
    kokoroStatus,
    updateSetting,
    saveSettings,
    resetToDefaults,
    testVoice,
    stopSpeech,
    reloadSettings,
    getVoicesByGroup
  } = useVoiceSettings(`session-${projectId}`)

  // Get grouped voices
  const voiceGroups = useMemo(() => getVoicesByGroup(), [getVoicesByGroup])

  // Helper to get display name from voice ID
  const getVoiceDisplayName = useCallback((voiceId) => {
    if (!voiceId) return 'Select voice...'
    const voice = voices.find(v => v.id === voiceId)
    if (voice) return voice.name
    // A Kokoro voice while this server has no Kokoro voice add-on: it
    // speaks with the Windows voice. PLACEHOLDER WORDING - awaiting Brett's approval.
    if (voiceId.startsWith('kokoro:')) return 'Windows voice (Kokoro is not installed)'
    return voiceId.split(':')[1] || voiceId
  }, [voices])

  // Filter voices to only English options
  const englishVoices = useMemo(() => {
    const filtered = voices.filter(voice =>
      voice.lang && (
        voice.lang.startsWith('en-') ||
        voice.lang === 'en'
      )
    )
    return filtered
  }, [voices])

  // Track test text for voice testing
  const [testTexts, setTestTexts] = useState(TEST_SAMPLES)

  // Refs for focus management
  const voiceModeDropdownRef = useRef(null)
  const dataGridRef = useRef(null)

  // Voice mode labels for dropdown
  const voiceModeLabels = {
    off: 'Silent',
    tts: 'Voice Always',
    screenReader: 'Voice in Background'
  }

  // Expose focus method to parent via ref
  useImperativeHandle(ref, () => ({
    focusFirstRow: () => {
      if (voiceModeDropdownRef.current) {
        voiceModeDropdownRef.current.focus()
        logger.log(LOG_CATEGORIES.FOCUS_NAV, '[VoiceSettingsPanel] focusFirstRow: focused voice mode dropdown', {
          component: 'VoiceSettingsPanel',
          action: 'focusFirstRow',
          target: 'voiceModeDropdown',
          success: true
        })
      }
    }
  }))

  // Reload settings when panel becomes visible, save when hidden
  useEffect(() => {
    if (isVisible) {
      reloadSettings()
    } else {
      saveSettings()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible])

  // ESC key handler: Return to session
  useEffect(() => {
    if (!isVisible || embedded) return

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onBack?.()
        logger.log(LOG_CATEGORIES.FOCUS_NAV, '[VoiceSettingsPanel] ESC pressed - returning to session', {
          component: 'VoiceSettingsPanel',
          action: 'escapeKeyPress',
          target: 'window',
          key: 'Escape',
          result: 'navigatingBack'
        })
      }
    }

    window.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true })
  }, [isVisible, onBack, embedded])

  // Handlers
  const handleBack = () => {
    saveSettings()
    onBack?.()
  }

  const handleResetDefaults = () => {
    resetToDefaults()
    setTestTexts(TEST_SAMPLES)
  }

  const handleTestTextChange = (messageType, value) => {
    setTestTexts(prev => ({
      ...prev,
      [messageType]: value
    }))
  }

  const handleTest = (messageType) => {
    const customText = testTexts[messageType]
    testVoice(messageType, customText)
  }

  const handleVoiceModeChange = (e, data) => {
    updateSetting('voiceMode', null, data.optionValue)
  }

  // DataGrid items with groups
  const items = useMemo(() => {
    const result = []

    // DEBUG: Log what settings we have
    logger.info(LOG_CATEGORIES.TTS_VOICE, 'tts_voice.ui', '=== VoiceSettingsPanel items useMemo ===', {
      settingsKeys: Object.keys(settings),
      voiceMode: settings.voiceMode,
      sessionResultEnabled: settings.session_result?.enabled,
      todoEnabled: settings.todo?.enabled,
      errorEnabled: settings.error?.enabled
    })

    VOICE_GROUPS.forEach(group => {
      // Add group header
      result.push({
        messageType: `group_${group.key}`,
        label: group.name,
        isGroupHeader: true,
        config: {}
      })

      // Add categories in this group
      group.categories.forEach(messageType => {
        const config = settings[messageType] || {}
        // DEBUG: Log each category's config
        if (messageType === 'session_result' || messageType === 'todo' || messageType === 'error') {
          logger.info(LOG_CATEGORIES.TTS_VOICE, 'tts_voice.ui', `Category ${messageType}:`, {
            hasInSettings: !!settings[messageType],
            configEnabled: config.enabled,
            configKeys: Object.keys(config)
          })
        }
        result.push({
          messageType,
          label: getMessageTypeLabel(messageType),
          isGroupHeader: false,
          config
        })
      })
    })

    return result
  }, [settings])

  const columnSizingOptions = {
    messageType: { minWidth: 140, defaultWidth: 160 },
    enabled: { minWidth: 50, defaultWidth: 60 },
    voice: { minWidth: 200, defaultWidth: 240 },
    rate: { minWidth: 160, defaultWidth: 180 },
    volume: { minWidth: 160, defaultWidth: 180 },
    pan: { minWidth: 160, defaultWidth: 180 },
    pitch: { minWidth: 160, defaultWidth: 180 },
    testSample: { minWidth: 240, defaultWidth: 300 },
    test: { minWidth: 50, defaultWidth: 60 }
  }

  const columns = useMemo(() => [
    createTableColumn({
      columnId: 'messageType',
      compare: (a, b) => a.label.localeCompare(b.label),
      renderHeaderCell: () => 'Message Type',
      renderCell: (item) => {
        if (item.isGroupHeader) {
          return (
            <TableCellLayout>
              <Text weight="bold" size={400} style={{ color: tokens.colorNeutralForeground1 }}>
                {item.label}
              </Text>
            </TableCellLayout>
          )
        }
        return (
          <TableCellLayout>
            <Text weight="semibold" size={300}>{item.label}</Text>
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'enabled',
      renderHeaderCell: () => 'On',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <Checkbox
              checked={item.config.enabled}
              onChange={(e, data) => updateSetting(item.messageType, 'enabled', data.checked)}
              aria-label={`Enable voice for ${item.messageType}`}
            />
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'voice',
      renderHeaderCell: () => 'Voice',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <Dropdown
              placeholder="Voice"
              value={getVoiceDisplayName(item.config.voiceName)}
              selectedOptions={item.config.voiceName ? [item.config.voiceName] : []}
              onOptionSelect={(e, data) => updateSetting(item.messageType, 'voiceName', data.optionValue)}
              aria-label={`Voice for ${item.messageType}`}
              size="small"
              style={{ minWidth: '180px' }}
            >
              {/* Local TTS Group */}
              {voiceGroups['Local TTS']?.length > 0 && (
                <OptionGroup label="Local TTS">
                  {voiceGroups['Local TTS'].map(voice => (
                    <Option key={voice.id} value={voice.id}>
                      {voice.name}
                    </Option>
                  ))}
                </OptionGroup>
              )}
              {/* Kokoro Voices Group */}
              {voiceGroups['Kokoro Voices']?.length > 0 && (
                <OptionGroup label="Kokoro Voices (Neural)">
                  {voiceGroups['Kokoro Voices'].map(voice => (
                    <Option key={voice.id} value={voice.id}>
                      {voice.name}
                    </Option>
                  ))}
                </OptionGroup>
              )}
              {/* Web Voices Group */}
              {voiceGroups['Web Voices']?.length > 0 && (
                <OptionGroup label="Web Voices">
                  {voiceGroups['Web Voices'].map(voice => (
                    <Option key={voice.id} value={voice.id}>
                      {voice.name}
                    </Option>
                  ))}
                </OptionGroup>
              )}
            </Dropdown>
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'rate',
      renderHeaderCell: () => 'Rate',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, minWidth: '150px' }}>
              <Slider
                min={0}
                max={100}
                value={item.config.rate}
                onChange={(e, data) => updateSetting(item.messageType, 'rate', data.value)}
                aria-label={`Rate for ${item.messageType}`}
                size="small"
                style={{ width: '110px', flexShrink: 0 }}
              />
              <Text size={200} style={{ width: '30px', textAlign: 'right', fontFamily: 'monospace', flexShrink: 0 }}>{item.config.rate}</Text>
            </div>
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'volume',
      renderHeaderCell: () => 'Vol',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, minWidth: '150px' }}>
              <Slider
                min={0}
                max={100}
                value={item.config.volume}
                onChange={(e, data) => updateSetting(item.messageType, 'volume', data.value)}
                aria-label={`Volume for ${item.messageType}`}
                size="small"
                style={{ width: '110px', flexShrink: 0 }}
              />
              <Text size={200} style={{ width: '30px', textAlign: 'right', fontFamily: 'monospace', flexShrink: 0 }}>{item.config.volume}</Text>
            </div>
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'pan',
      renderHeaderCell: () => 'Pan',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, minWidth: '150px' }}>
              <Slider
                min={0}
                max={100}
                value={item.config.pan ?? 50}
                onChange={(e, data) => updateSetting(item.messageType, 'pan', data.value)}
                aria-label={`Pan for ${item.messageType}: 0 is left, 50 is center, 100 is right`}
                size="small"
                style={{ width: '110px', flexShrink: 0 }}
              />
              <Text size={200} style={{ width: '30px', textAlign: 'right', fontFamily: 'monospace', flexShrink: 0 }}>{item.config.pan ?? 50}</Text>
            </div>
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'pitch',
      renderHeaderCell: () => 'Pitch',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, minWidth: '150px' }}>
              <Slider
                min={0}
                max={100}
                value={item.config.pitch}
                onChange={(e, data) => updateSetting(item.messageType, 'pitch', data.value)}
                aria-label={`Pitch for ${item.messageType}`}
                size="small"
                style={{ width: '110px', flexShrink: 0 }}
              />
              <Text size={200} style={{ width: '30px', textAlign: 'right', fontFamily: 'monospace', flexShrink: 0 }}>{item.config.pitch}</Text>
            </div>
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'testSample',
      renderHeaderCell: () => 'Test Text',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <Input
              value={testTexts[item.messageType]}
              onChange={(e) => handleTestTextChange(item.messageType, e.target.value)}
              aria-label={`Test sample for ${item.messageType}`}
              size="small"
              style={{ width: '100%', maxWidth: '280px' }}
            />
          </TableCellLayout>
        )
      }
    }),
    createTableColumn({
      columnId: 'test',
      renderHeaderCell: () => '',
      renderCell: (item) => {
        if (item.isGroupHeader) return <TableCellLayout />
        return (
          <TableCellLayout>
            <Button
              icon={<Play24Regular />}
              onClick={() => handleTest(item.messageType)}
              aria-label={`Test voice for ${item.messageType}`}
              size="small"
              appearance="subtle"
            />
          </TableCellLayout>
        )
      }
    })
  ], [englishVoices, testTexts, updateSetting, handleTest])

  const Frame = embedded ? React.Fragment : Card
  return (
    // Inside Settings (embedded) the Settings card is the frame: no page padding,
    // no card of its own - so it lines up with every other Settings section.
    <div style={embedded ? undefined : { padding: tokens.spacingVerticalXL, maxWidth: '1400px', margin: '0 auto' }}>
      {/* Page Header */}
      {!embedded && <div style={{ marginBottom: tokens.spacingVerticalXXL }}>
        <h1 style={{ margin: `0 0 ${tokens.spacingVerticalS} 0`, fontSize: tokens.fontSizeHero700, fontWeight: tokens.fontWeightSemibold }}>
          Voice Settings - {sessionName}
        </h1>
        <Text size={300}>
          Configure voice synthesis for this session. Press Escape to return.
        </Text>
      </div>}

      {/* Voice Settings Card */}
      <Frame>
        <div
          role="group"
          aria-labelledby="voice-settings-heading"
          style={embedded ? undefined : { padding: tokens.spacingVerticalXL }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM, marginBottom: tokens.spacingVerticalL }}>
            <Speaker224Regular />
            <h2 id="voice-settings-heading" style={{ margin: 0, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold }}>
              Voice Mode
            </h2>
          </div>

          {/* Voice Mode Dropdown */}
          <div style={{
            marginBottom: tokens.spacingVerticalXL,
            padding: tokens.spacingVerticalL,
            backgroundColor: tokens.colorNeutralBackground2,
            borderRadius: tokens.borderRadiusMedium,
            border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`
          }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: tokens.spacingHorizontalL }}>
              <div style={{ flex: 1 }}>
                <Text weight="semibold" size={400} style={{ display: 'block', marginBottom: tokens.spacingVerticalS }}>
                  Voice Output Mode
                </Text>
                <Dropdown
                  ref={voiceModeDropdownRef}
                  value={voiceModeLabels[settings.voiceMode] || voiceModeLabels.screenReader}
                  selectedOptions={[settings.voiceMode || 'screenReader']}
                  onOptionSelect={handleVoiceModeChange}
                  aria-label="Voice output mode"
                  style={{ minWidth: '200px' }}
                >
                  {VOICE_MODES.map(mode => (
                    <Option key={mode} value={mode}>
                      {voiceModeLabels[mode]}
                    </Option>
                  ))}
                </Dropdown>
                <Text size={300} style={{ display: 'block', marginTop: tokens.spacingVerticalS, color: tokens.colorNeutralForeground3 }}>
                  {settings.voiceMode === 'off' && 'No voice output. Messages are only shown visually.'}
                  {settings.voiceMode === 'tts' && 'Voice synthesis plays for all messages, regardless of window focus.'}
                  {(settings.voiceMode === 'screenReader' || !settings.voiceMode) && 'When focused, uses live region for screen reader. When in background, uses voice synthesis.'}
                </Text>
              </div>
            </div>
          </div>

          {/* Read progress while agents work (2026-09-27). The running commentary —
              sub-agent task counts, tool steps, "Working... N tool operations" — is
              often more noise than help with fast models, so it can be switched
              off. Replies, sub-agent finished lines and errors are unaffected. */}
          <div style={{
            padding: tokens.spacingVerticalL,
            marginBottom: tokens.spacingVerticalL,
            backgroundColor: tokens.colorNeutralBackground2,
            borderRadius: tokens.borderRadiusMedium,
            border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`
          }}>
            <Checkbox
              checked={settings.announceProgress !== false}
              onChange={(e, data) => updateSetting('announceProgress', null, !!data.checked)}
              label="Read progress while agents work"
              aria-describedby="announce-progress-help"
            />
            <Text id="announce-progress-help" size={300} style={{ display: 'block', marginTop: tokens.spacingVerticalS, color: tokens.colorNeutralForeground3 }}>
              Sub-agent task counts, tool steps and the "tool operations completed" line. Replies, finished sub-agents and errors are always read.
            </Text>
          </div>

          {/* Getting the Kokoro voice: an optional download from the server. */}
          <KokoroVoiceDownload />

          {/* Kokoro Loading Indicator */}
          {kokoroStatus.isLoading && (
            <div style={{
              padding: tokens.spacingVerticalM,
              marginBottom: tokens.spacingVerticalL,
              backgroundColor: tokens.colorNeutralBackground2,
              borderRadius: tokens.borderRadiusMedium,
              display: 'flex',
              alignItems: 'center',
              gap: tokens.spacingHorizontalS
            }}>
              <Spinner size="tiny" aria-hidden="true" />
              <Text>Loading Kokoro neural voice model (86MB)...</Text>
            </div>
          )}

          {/* Kokoro Error Indicator */}
          {kokoroStatus.error && (
            <div
              style={{
                padding: tokens.spacingVerticalM,
                marginBottom: tokens.spacingVerticalL,
                backgroundColor: tokens.colorPaletteRedBackground1,
                borderRadius: tokens.borderRadiusMedium
              }}
            >
              <Text style={{ color: tokens.colorPaletteRedForeground1 }}>
                Kokoro voice error: {kokoroStatus.error}
              </Text>
            </div>
          )}

          {/* Kokoro Initialized Success */}
          {kokoroStatus.isInitialized && !kokoroStatus.isLoading && !kokoroStatus.error && (
            <div style={{
              padding: tokens.spacingVerticalM,
              marginBottom: tokens.spacingVerticalL,
              backgroundColor: tokens.colorPaletteGreenBackground1,
              borderRadius: tokens.borderRadiusMedium
            }}>
              <Text style={{ color: tokens.colorPaletteGreenForeground1 }}>
                Kokoro neural voice model ready.
              </Text>
            </div>
          )}

          <Text style={{ display: 'block', marginBottom: tokens.spacingVerticalL }}>
            Configure voice settings for different message types.
            Use arrow keys to navigate rows, Tab to move between controls.
          </Text>

          {/* Settings DataGrid */}
          <div
            ref={dataGridRef}
            tabIndex={-1}
            style={{
              overflowX: 'auto',
              marginBottom: tokens.spacingVerticalXXL,
              border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`,
              borderRadius: tokens.borderRadiusMedium,
              outline: 'none'
            }}
          >
            <DataGrid
              items={items}
              columns={columns}
              sortable
              focusMode="composite"
              resizableColumns
              columnSizingOptions={columnSizingOptions}
              aria-label="Voice settings table"
              style={{
                minWidth: '1500px',
                '--rowHeight': '56px'
              }}
            >
              <DataGridHeader>
                <DataGridRow style={{
                  backgroundColor: tokens.colorNeutralBackground3,
                  borderBottom: `${tokens.strokeWidthThick} solid ${tokens.colorNeutralStroke1}`
                }}>
                  {({ renderHeaderCell }) => (
                    <DataGridHeaderCell>
                      <TableCellLayout style={{
                        fontWeight: tokens.fontWeightSemibold,
                        fontSize: tokens.fontSizeBase300
                      }}>
                        {renderHeaderCell()}
                      </TableCellLayout>
                    </DataGridHeaderCell>
                  )}
                </DataGridRow>
              </DataGridHeader>
              <DataGridBody>
                {({ item, rowId }) => (
                  <DataGridRow
                    key={rowId}
                    style={{
                      minHeight: '56px',
                      borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`
                    }}
                  >
                    {({ renderCell }) => (
                      <DataGridCell>{renderCell(item)}</DataGridCell>
                    )}
                  </DataGridRow>
                )}
              </DataGridBody>
            </DataGrid>
          </div>

          {/* Footer Buttons */}
          <div style={{
            display: 'flex',
            gap: tokens.spacingHorizontalM,
            justifyContent: 'flex-end',
            borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`,
            paddingTop: tokens.spacingVerticalL
          }}>
            <Button
              onClick={handleResetDefaults}
              appearance="secondary"
            >
              Reset to Defaults
            </Button>
            {!embedded && (
              <Button
                onClick={handleBack}
                appearance="primary"
              >
                Close
              </Button>
            )}
          </div>
        </div>
      </Frame>
    </div>
  )
})

VoiceSettingsPanel.displayName = 'VoiceSettingsPanel'

export default VoiceSettingsPanel
