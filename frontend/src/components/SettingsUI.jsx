import React, { useState, useEffect, useRef, useImperativeHandle, forwardRef } from 'react'
import { announce as announceToLiveRegion } from '../services/liveRegion'
import {
  Card,
  Button,
  Text,
  TabList,
  Tab,
  Dropdown,
  Option,
  tokens
} from '@fluentui/react-components'
import {
  ArrowSync24Regular,
  Server24Regular,
  Folder24Regular,
  PaintBrush24Regular,
  Keyboard24Regular,
  Speaker224Regular,
  Info24Regular,
  PhoneLaptop24Regular,
  ShieldLock24Regular,
  Accessibility24Regular
} from '@fluentui/react-icons'
import { ServerSettings } from './Settings/ServerSettings'
import { DevicesSettings } from './Settings/DevicesSettings'
import { SecuritySettings } from './Settings/SecuritySettings'
import { useServerContext } from '../contexts/ServerContext'
import { getApiBase } from '../config/api.js'
import { AppearanceSettings } from './Settings/AppearanceSettings'
import { KeyboardSettings } from './Settings/KeyboardSettings'
import { AccessibilitySettings } from './Settings/AccessibilitySettings'
import { AddProjectForm } from './Settings/AddProjectForm'
import { AboutSettings } from './Settings/AboutSettings'
import { ProjectsTree } from './Settings/ProjectsTree'
import VoiceSettingsPanel from './VoiceSettingsPanel'

// SETTINGS IN TABS: one page at a
// time instead of one long scroll. Tabs across the top first; the same pages
// move into the rail later. The tab you were on is remembered.
// THE ORDER (TODO 023, D9): Appearance, Accessibility, Projects, Devices,
// Servers, Security, Voice, About. The old Network tab's server list is on Servers (5.1).
const TABS = [
  { id: 'appearance', name: 'Appearance', icon: <PaintBrush24Regular /> },
  { id: 'accessibility', name: 'Accessibility', icon: <Accessibility24Regular /> },
  { id: 'projects', name: 'Projects', icon: <Folder24Regular /> },
  { id: 'devices', name: 'Devices', icon: <PhoneLaptop24Regular /> },
  { id: 'servers', name: 'Servers', icon: <Server24Regular /> },
  { id: 'security', name: 'Security', icon: <ShieldLock24Regular /> },
  { id: 'voice', name: 'Voice', icon: <Speaker224Regular /> },
  { id: 'about', name: 'About', icon: <Info24Regular /> }
]
const TAB_KEY = 'clarity_settings_tab'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'

/**
 * SettingsUI Component - Global settings configuration
 *
 * Contains Server Configuration - Multi-server table for managing connections
 * (Voice settings moved to per-session VoiceSettingsPanel)
 *
 * @param {Function} props.onBack - Callback when user clicks Back button
 * @param {boolean} props.isVisible - Whether component is currently visible
 * @param {Function} props.onServerTest - Callback when server test succeeds (url, result)
 * @param {Function} props.onServerRemove - Callback when server is removed (url)
 * @param {Object} props.serverStatuses - live socket status per server address (the rail's), for Settings > Servers
 * @param {Function} props.onReloadProjects - Callback to reload projects from all servers
 * @param {Array} props.connectedServers - List of connected servers for project creation
 * @param {Function} props.onProjectCreated - Callback when a new project is created
 * @param {string} props.localServerUrl - URL of the local clarity-server for API key operations
 */
/**
 * One section of a Settings tab: a card, a group named by its title, and its
 * icon and heading - unless the title only repeats the tab's name: then no
 * heading and no group, as the tab's own group already says the name.
 * Every section is laid out by this one component, so all tabs line up.
 */
function SettingsSection({ id, title, icon = null, heading = true, children }) {
  const headingId = `${id}-heading`
  return (
    <Card style={{ marginTop: tokens.spacingVerticalXL }}>
      <div {...(heading ? { role: 'group', 'aria-labelledby': headingId } : {})}
        style={{ padding: tokens.spacingHorizontalXL }}>
        {heading && (
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM, marginBottom: tokens.spacingVerticalL }}>
            {icon}
            <h2 id={headingId} style={{ margin: 0, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold }}>{title}</h2>
          </div>
        )}
        {children}
      </div>
    </Card>
  )
}

export const SettingsUI = forwardRef(({ onBack, isVisible, onServerTest, onServerRemove, onReloadProjects, connectedServers = [], onProjectCreated, localServerUrl, voiceSessions = [], voiceSessionId = null, projects = [], onDeleteProject, serverStatuses = {} }, ref) => {
  // Ref for first focusable element
  const firstFocusableRef = useRef(null)
  // Ref to AddProjectForm for focus management
  const addProjectFormRef = useRef(null)

  const [tab, setTab] = useState(() => {
    const saved = localStorage.getItem(TAB_KEY)
    return TABS.some(t => t.id === saved) ? saved : 'appearance'
  })
  const chooseTab = (id) => { setTab(id); try { localStorage.setItem(TAB_KEY, id) } catch { /* quota */ } }
  // VOICE: the session chosen in the rail, unless another is picked here.
  const [voicePick, setVoicePick] = useState(null)
  const voiceId = (voicePick && voiceSessions.some(s => s.id === voicePick) && voicePick)
    || (voiceSessions.some(s => s.id === voiceSessionId) && voiceSessionId)
    || voiceSessions[0]?.id || null
  const voiceName = voiceSessions.find(s => s.id === voiceId)?.name || ''
  // WHICH SERVERS ARE LOCKED (TODO 023): Devices and Security are for those this
  // browser is paired with - this page's own first. An unlocked server has no
  // devices or keys to set.
  const { getEnabledServers, serverStatus } = useServerContext()
  const nameOf = (s) => serverStatus[s.url]?.server_name || s.name || s.url
  const lockedServers = getEnabledServers()
    .filter(s => serverStatus[s.url]?.locked === true && serverStatus[s.url]?.status === 'connected')
    .sort((a, b) => (a.url === getApiBase() ? -1 : b.url === getApiBase() ? 1 : 0))
    .map(s => ({ url: s.url, name: nameOf(s) }))
  // Locked, but not taking this browser (review M4): not "none is locked".
  const anyLocked = getEnabledServers().some(s => serverStatus[s.url]?.locked === true)

  // Announce to screen readers using global live region
  const announce = (message) => {
    announceToLiveRegion(message)
  }

  // Expose focusFirstRow method to parent via ref
  useImperativeHandle(ref, () => ({
    // OPENING SETTINGS LANDS ON ITS TABS (Brett, 2026-11-01: "we don't need
    // settings to take focus at the start if Settings is a group around all of
    // the stuff - land the user on the tab"): the chosen tab, inside the group
    // named Settings, so the first thing heard is where you are and what to pick.
    focusFirstRow: () => {
      const tabEl = firstFocusableRef.current?.querySelector('[role="tab"][aria-selected="true"]')
      if (tabEl) {
        tabEl.focus()
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.focus_settings_input', 'focusFirstRow: focused first element in settings')
      }
    }
  }))

  // ESC key handler: Return to previous session
  // Use capture phase to run BEFORE the global AppWithSidebar ESC handler
  useEffect(() => {
    if (!isVisible) return

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation() // Stop propagation to prevent global handler from running
        // Call onBack to return to previous session and focus appropriate tree item
        onBack?.()
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.esc_settings', 'ESC pressed - returning to previous session')
      }
    }

    // Use capture phase to intercept before global handler
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true })
  }, [isVisible, onBack])

  return (
    <div ref={firstFocusableRef} role="group" aria-labelledby="settings-heading" style={{ padding: tokens.spacingHorizontalXL, maxWidth: '1400px', margin: '0 auto' }}>
      {/* Page Header */}
      <div style={{ marginBottom: tokens.spacingVerticalXXL }}>
        <h1 id="settings-heading" style={{ margin: `0 0 ${tokens.spacingVerticalS} 0`, fontSize: tokens.fontSizeHero700, fontWeight: tokens.fontWeightSemibold }}>
          Settings
        </h1>
      </div>

      <TabList selectedValue={tab} selectTabOnFocus onTabSelect={(e, d) => chooseTab(d.value)} aria-label="Settings pages">
        {TABS.map(t => <Tab key={t.id} id={`settings-tab-${t.id}`} value={t.id} icon={t.icon}>{t.name}</Tab>)}
      </TabList>

      {/* ONE GROUP PER TAB, ONE SUB-GROUP PER SECTION (Brett, 2026-11-06): tabbing
          through a tab says its name, then each section's, as focus enters them.
          A section named like its tab has no heading and no group of its own:
          the tab's group already says the name, and it was read twice (Brett,
          2026-12-21). All sections share one layout. */}
      <div role="tabpanel" aria-labelledby={`settings-tab-${tab}`}>
      <div role="group" aria-labelledby={`settings-tab-${tab}`}>
      {tab === 'appearance' && (<>
        <SettingsSection id="appearance" title="Appearance" heading={false}>
          <AppearanceSettings />
        </SettingsSection>
        <SettingsSection id="keyboard" title="Keyboard" icon={<Keyboard24Regular />}>
          <KeyboardSettings />
        </SettingsSection>
      </>)}

      {tab === 'accessibility' && (
        <SettingsSection id="accessibility" title="Accessibility" heading={false}>
          <AccessibilitySettings />
        </SettingsSection>
      )}

      {tab === 'devices' && (<>
        {lockedServers[0]
          ? <DevicesSettings server={lockedServers[0]} Section={SettingsSection} />
          : (
            <SettingsSection id="devices" title="Devices" heading={false}>
              <Text>{anyLocked
                ? "This browser is not paired with a locked server yet. Pair it from that server's row in the session list."
                : 'None of these servers is locked, so no device needs pairing.'}</Text>
            </SettingsSection>
          )}
      </>)}

      {tab === 'servers' && (
        <SettingsSection id="server-config" title="Servers" heading={false}>
          <Text style={{ display: 'block', marginBottom: tokens.spacingVerticalL }}>
            Configure clarity-server connections. The project list will refresh when servers change.
          </Text>
          <ServerSettings
            onServerTest={onServerTest}
            onServerRemove={onServerRemove}
            serverStatuses={serverStatuses}
            locked={lockedServers.find(s => s.url === getApiBase()) || null}
          />
        </SettingsSection>
      )}

      {tab === 'security' && (
        <SettingsSection id="security" title="Security" heading={false}>
          <SecuritySettings servers={lockedServers} />
        </SettingsSection>
      )}

      {tab === 'projects' && (<>
        <SettingsSection id="all-projects" title="All projects" icon={<Folder24Regular />}>
          <ProjectsTree projects={projects} onDelete={(key) => onDeleteProject?.(key)}
            serverName={(p) => p.server_name || p.server_id || p.server_url || ''} />
        </SettingsSection>
        <SettingsSection id="projects-config" title="Add or reload" icon={<ArrowSync24Regular />}>
          <Text style={{ display: 'block', marginBottom: tokens.spacingVerticalL }}>
            Create new projects or reload from all servers.
          </Text>
          <div style={{ marginBottom: tokens.spacingVerticalL }}>
            <AddProjectForm
              ref={addProjectFormRef}
              servers={connectedServers}
              onProjectCreated={async (project, serverUrl) => {
                logger.info(LOG_CATEGORIES.CONFIG, 'settings.project_created', 'New project created', { project_id: project?.project_id, server: serverUrl })
                onProjectCreated?.(project, serverUrl)
                // Reload projects to refresh the list, then announce and restore focus
                await onReloadProjects?.()
                announce('Projects updated')
                // Restore focus to Add Project button after reload completes
                addProjectFormRef.current?.focusAddButton()
              }}
            />
          </div>
          <Button
            appearance="secondary"
            onClick={onReloadProjects}
            icon={<ArrowSync24Regular />}
          >
            Reload All Projects
          </Button>
        </SettingsSection>
      </>)}

      {tab === 'voice' && (
        <SettingsSection id="voice" title="Voice" heading={false}>
          {/* VOICE FOR A SESSION, HERE (Brett, 2026-11-04): the session chosen in
              the rail, and a list to pick another active one. Settings are
              kept per session, in this browser. */}
          {voiceSessions.length === 0 ? (
            <Text>No session to set a voice for. Start a session, then open Voice again.</Text>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM, marginBottom: tokens.spacingVerticalM }}>
                <Text id="voice-session-label" weight="semibold">Session</Text>
                <Dropdown
                  aria-labelledby="voice-session-label"
                  value={voiceName}
                  selectedOptions={voiceId ? [voiceId] : []}
                  onOptionSelect={(e, d) => { if (d.optionValue) setVoicePick(d.optionValue) }}
                  style={{ minWidth: '280px' }}
                >
                  {voiceSessions.map(s => <Option key={s.id} value={s.id}>{s.name}</Option>)}
                </Dropdown>
              </div>
              {voiceId && (
                <VoiceSettingsPanel key={voiceId} embedded projectId={voiceId} sessionName={voiceName} isVisible={tab === 'voice'} />
              )}
            </>
          )}
        </SettingsSection>
      )}

      {tab === 'about' && (
        <SettingsSection id="about" title="About" heading={false}>
          <AboutSettings />
        </SettingsSection>
      )}
      </div>
      </div>

      {/* Footer with Close button */}
      <div style={{
        display: 'flex',
        justifyContent: 'flex-end',
        marginTop: tokens.spacingVerticalXL
      }}>
        <Button
          onClick={onBack}
          appearance="primary"
        >
          Close
        </Button>
      </div>
    </div>
  )
})

SettingsUI.displayName = 'SettingsUI'

export default SettingsUI
