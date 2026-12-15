import { useState, useEffect, useCallback } from 'react'
import { DEFAULT_VOICE_SETTINGS, TEST_SAMPLES, applyFallbackDefaults, usesKokoroVoice } from '../utils/voiceSettingsDefaults'
import TTSManager from '../services/tts/TTSManager'
import { getKokoroVoiceStatus, onKokoroVoiceChange } from '../services/tts/kokoroVoice'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'

/**
 * useVoiceSettings Hook
 *
 * Manages voice synthesis settings with localStorage persistence.
 * NOW INTEGRATES WITH TTSManager for unified voice handling.
 *
 * @param {string} settingsKey - localStorage key ('global', 'current-chat', 'root-session')
 * @returns {Object} - Settings state and update functions
 */
export const useVoiceSettings = (settingsKey = 'global') => {
  const STORAGE_KEY = `voiceSettings-${settingsKey}`

  // Load settings from localStorage or use defaults
  const loadSettings = useCallback(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        '=== loadSettings() called ===',
        {
          storageKey: STORAGE_KEY,
          hasSavedData: !!saved,
          savedDataLength: saved?.length
        }
      )
      if (saved) {
        const parsed = JSON.parse(saved)
        logger.info(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Parsed from localStorage:',
          {
            parsedKeys: Object.keys(parsed),
            hasSessionResult: !!parsed.session_result,
            sessionResultEnabled: parsed.session_result?.enabled,
            hasTodo: !!parsed.todo,
            todoEnabled: parsed.todo?.enabled
          }
        )
        // Apply fallback defaults to ensure all fields have valid values
        const withFallbacks = applyFallbackDefaults(parsed)
        logger.info(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'After applyFallbackDefaults:',
          {
            keys: Object.keys(withFallbacks),
            sessionResultEnabled: withFallbacks.session_result?.enabled,
            todoEnabled: withFallbacks.todo?.enabled,
            errorEnabled: withFallbacks.error?.enabled
          }
        )
        return withFallbacks
      }
    } catch (error) {
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'Error loading settings:',
        error
      )
    }
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      'Using DEFAULT_VOICE_SETTINGS for:',
      {
        storageKey: STORAGE_KEY,
        defaultKeys: Object.keys(DEFAULT_VOICE_SETTINGS),
        sessionResultEnabled: DEFAULT_VOICE_SETTINGS.session_result?.enabled,
        todoEnabled: DEFAULT_VOICE_SETTINGS.todo?.enabled,
        errorEnabled: DEFAULT_VOICE_SETTINGS.error?.enabled
      }
    )
    return DEFAULT_VOICE_SETTINGS
  }, [STORAGE_KEY])

  const [settings, setSettings] = useState(() => {
    const loaded = loadSettings()
    // DEBUG: Log what settings we actually loaded
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      'Initial settings state:',
      {
        storageKey: STORAGE_KEY,
        hasSessionResult: !!loaded.session_result,
        sessionResultEnabled: loaded.session_result?.enabled,
        hasTodo: !!loaded.todo,
        todoEnabled: loaded.todo?.enabled,
        hasError: !!loaded.error,
        errorEnabled: loaded.error?.enabled,
        voiceMode: loaded.voiceMode
      }
    )
    return loaded
  })
  const [voices, setVoices] = useState([])
  const [isLoadingVoices, setIsLoadingVoices] = useState(true)
  const [kokoroStatus, setKokoroStatus] = useState({ isLoading: false, isInitialized: false, error: null })
  // Whether the page's server has the Kokoro voice add-on, live.
  const [kokoroVoice, setKokoroVoice] = useState(getKokoroVoiceStatus)
  useEffect(() => onKokoroVoiceChange(setKokoroVoice), [])
  const kokoroInstalled = kokoroVoice.state === 'installed'

  // Load available voices from TTSManager (combines all sources)
  useEffect(() => {
    const loadVoices = async () => {
      setIsLoadingVoices(true)
      try {
        const allVoices = await TTSManager.getAllVoices()
        setVoices(allVoices)
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Loaded voices:',
          { count: allVoices.length, source: 'all sources' }
        )
      } catch (error) {
        logger.error(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Error loading voices:',
          error
        )
        // Fallback to empty list
        setVoices([])
      } finally {
        setIsLoadingVoices(false)
      }
    }

    // Again when the Kokoro voice is installed or goes: its voices join or leave
    // the lists then, with no reload.
    loadVoices()
  }, [kokoroInstalled])

  // Reflect Kokoro model status in the UI — event-driven (no polling).
  // The proxy notifies on transitions (loading → ready/error), so we no longer
  // re-render on a 2s timer for the life of the tab.
  useEffect(() => {
    const applyKokoroStatus = () => setKokoroStatus(TTSManager.getKokoroStatus())
    applyKokoroStatus()  // seed with current status
    return TTSManager.onKokoroStatusChange(applyKokoroStatus)
  }, [])

  // Load the Kokoro model as soon as these settings would speak with it — at page
  // start, or the moment the listener switches to a Kokoro voice — instead of on
  // the first thing to be spoken. Other voices download nothing. Concurrent
  // callers share one load in the proxy; a failure is announced there, once.
  const wantsKokoro = usesKokoroVoice(settings) && kokoroInstalled
  useEffect(() => {
    if (wantsKokoro) TTSManager.preloadKokoroModel().catch(() => {})
  }, [wantsKokoro])

  // Save settings to localStorage
  const saveSettings = useCallback(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'Saved settings to localStorage:',
        STORAGE_KEY
      )
      return true
    } catch (error) {
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'Error saving settings:',
        error
      )
      return false
    }
  }, [STORAGE_KEY, settings])

  // Update a specific setting for a message type OR global setting
  // Auto-saves to localStorage immediately after update
  const updateSetting = useCallback((messageType, field, value) => {
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      'updateSetting called:',
      { messageType, field, value }
    )
    setSettings(prev => {
      let updated
      // If field is null, this is a global setting (e.g., voiceMode)
      if (field === null) {
        updated = {
          ...prev,
          [messageType]: value
        }
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Updated global setting:',
          { setting: messageType, value }
        )
      } else {
        // Otherwise it's a per-message-type setting
        updated = {
          ...prev,
          [messageType]: {
            ...prev[messageType],
            [field]: value
          }
        }
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Updated setting:',
          { messageType, field, value }
        )
      }

      // Auto-save to localStorage immediately
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updated))
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Auto-saved settings to localStorage:',
          STORAGE_KEY
        )
      } catch (error) {
        logger.error(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Error auto-saving settings:',
          error
        )
      }

      return updated
    })
  }, [STORAGE_KEY])

  // Reset all settings to defaults and auto-save
  const resetToDefaults = useCallback(() => {
    setSettings(DEFAULT_VOICE_SETTINGS)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_VOICE_SETTINGS))
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'Reset to default settings and saved to localStorage'
      )
    } catch (error) {
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'Error saving reset settings:',
        error
      )
    }
  }, [STORAGE_KEY])

  // Test voice for a specific message type using TTSManager
  const testVoice = useCallback(async (messageType, customText = null) => {
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.playback',
      'testVoice() called:',
      {
        messageType,
        customText: customText?.substring(0, 30),
        voicesAvailable: voices.length,
        settingsKeys: Object.keys(settings)
      }
    )

    const config = settings[messageType]
    if (!config) {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'Unknown message type:',
        { messageType, availableTypes: Object.keys(settings) }
      )
      return
    }

    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.playback',
      'Config for messageType:',
      {
        messageType,
        config,
        voiceName: config.voiceName,
        enabled: config.enabled
      }
    )

    // Use custom text or default sample
    const text = customText || TEST_SAMPLES[messageType] || 'Test voice synthesis.'

    // Get the voice ID (with prefix) from config
    // If no voice selected, use first available voice
    let voiceId = config.voiceName
    if (!voiceId && voices.length > 0) {
      voiceId = voices[0].id
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'No voice in config, using first available:',
        voiceId
      )
    }

    if (!voiceId) {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'No voice available for:',
        { messageType, voicesCount: voices.length }
      )
      return
    }

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.playback',
      '===== TESTING VOICE =====',
      {
        voiceId,
        textPreview: text.substring(0, 50),
        textLength: text.length,
        settings: {
          rate: config.rate,
          volume: config.volume,
          pitch: config.pitch,
          pan: config.pan
        }
      }
    )

    try {
      // Use TTSManager to speak - it handles routing automatically
      await TTSManager.speak(text, voiceId, {
        rate: config.rate,
        volume: config.volume,
        pitch: config.pitch,
        pan: config.pan,
        splitSentences: false  // Disable Kokoro sentence splitting for seamless playback
      })
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'TTSManager.speak() completed'
      )
    } catch (error) {
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'Test voice error:',
        { error, name: error.name, message: error.message }
      )
    }
  }, [settings, voices])

  // Stop any current speech
  const stopSpeech = useCallback(() => {
    TTSManager.stop()
  }, [])

  // Get settings for a specific message type (used by speak() function)
  const getSettingsForType = useCallback((messageType) => {
    return settings[messageType] || null
  }, [settings])

  // Reload settings from localStorage (useful when settings change externally)
  const reloadSettings = useCallback(() => {
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      '=== reloadSettings() called ==='
    )
    const loaded = loadSettings()
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      'reloadSettings loaded:',
      {
        keys: Object.keys(loaded),
        sessionResultEnabled: loaded.session_result?.enabled,
        todoEnabled: loaded.todo?.enabled,
        errorEnabled: loaded.error?.enabled
      }
    )
    setSettings(loaded)
  }, [loadSettings])

  // Get voices grouped by type
  const getVoicesByGroup = useCallback(() => {
    const groups = {
      'Local TTS': voices.filter(v => v.id.startsWith('local:')),
      'Kokoro Voices': voices.filter(v => v.id.startsWith('kokoro:')),
      'Web Voices': voices.filter(v => v.id.startsWith('web:'))
    }
    return groups
  }, [voices])

  return {
    settings,
    voices,
    isLoadingVoices,
    kokoroStatus,
    kokoroVoice,
    updateSetting,
    saveSettings,
    resetToDefaults,
    testVoice,
    stopSpeech,
    getSettingsForType,
    reloadSettings,
    getVoicesByGroup
  }
}

export default useVoiceSettings
