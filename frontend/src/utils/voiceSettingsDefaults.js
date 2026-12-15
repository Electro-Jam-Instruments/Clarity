/**
 * Voice Settings Defaults and Utilities
 *
 * Default voice synthesis settings for different message types.
 * Used by global voice settings (Phase 0.5) and later per-session settings.
 */

import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js';

// Message types that can be announced (13 total: 12 visible + 1 hidden)
const MESSAGE_TYPES = [
  'text',              // Hidden from UI
  'assistant',         // Assistant group
  'todo',              // Assistant group
  'thinking',          // Assistant group
  'subagent',          // Assistant group
  'bash',              // Tools group
  'web_search',        // Tools group
  'tool_calls',        // Tools group
  'tool_errors',       // Tools group
  'session_result',    // System group
  'session_init',      // System group
  'compact_summary',   // System group
  'system_notification', // System group
  'error'              // System group
]

// Voice mode options
// 'off' = Silent (no audio)
// 'screenReader' = Voice in Background (live region when focused, TTS when not)
// 'tts' = Voice Always (TTS regardless of focus)
export const VOICE_MODES = ['off', 'screenReader', 'tts']

// True when these settings would speak with a Kokoro voice: voice is not off and
// at least one enabled message type uses a kokoro:* voice. Decides whether the
// page loads the Kokoro model at start (nothing is downloaded otherwise).
export const usesKokoroVoice = (settings) =>
  !!settings && settings.voiceMode !== 'off' &&
  MESSAGE_TYPES.some(type =>
    settings[type]?.enabled && String(settings[type]?.voiceName || '').startsWith('kokoro:'))

// Default voice settings for each message type
// Using Kokoro neural voices for high-quality TTS
// Rate: 0 = 1.0x normal, 50 = 1.5x, 100 = 2.0x (no slower than normal)
// Pan: 0 = full left, 50 = center, 100 = full right
// Only TODO, session_result, and error are enabled by default
export const DEFAULT_VOICE_SETTINGS = {
  voiceMode: 'screenReader',  // Default: Voice in Background (smart mode)

  // Read PROGRESS while agents work: sub-agent task counts ("List files - 2
  // tasks"), tool steps ("Read: 3 steps - ...") and the end-of-turn "Working...
  // N tool operations completed" line. ON by default (the behaviour before this
  // setting existed). Replies, sub-agent FINISHED lines and errors are not
  // affected. Added 2026-09-27: with faster models the running commentary is
  // often more noise than help, so the listener can switch it off.
  announceProgress: true,

  // Hidden - keep in code but not shown in Settings UI
  text: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female) - default baseline voice
    rate: 85,         // Maps to 1.85x
    volume: 20,
    pitch: 50,        // Maps to 1.0 (normal)
    pan: 5            // Slight left
  },

  // Assistant group
  assistant: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  todo: {
    enabled: true,    // ON - important for task tracking
    voiceName: 'kokoro:af_sarah',  // Sarah (US Female)
    rate: 85,
    volume: 15,
    pitch: 50,
    pan: 5            // Slight left
  },

  thinking: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  subagent: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  // Tools group
  bash: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  web_search: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  tool_calls: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  tool_errors: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  // System group
  session_result: {
    enabled: true,    // ON - important completion feedback
    voiceName: 'kokoro:af_heart',  // Heart (US Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 10           // Slight left
  },

  session_init: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  compact_summary: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  system_notification: {
    enabled: false,   // OFF by default
    voiceName: 'kokoro:bf_emma',  // Emma (UK Female)
    rate: 85,
    volume: 20,
    pitch: 50,
    pan: 5            // Slight left
  },

  error: {
    enabled: true,    // ON - important error feedback
    voiceName: 'kokoro:bm_lewis',  // Lewis (UK Male) - distinct voice for errors
    rate: 70,         // Slower for clarity
    volume: 70,       // Louder to stand out
    pitch: 50,
    pan: 75           // Right side - spatially distinct from other voices
  }
}

// Test sample text for each message type
export const TEST_SAMPLES = {
  text: 'This is a sample text message that you might see in the conversation.',
  assistant: 'I will help you with that. Let me analyze the code and provide a solution.',
  todo: 'In progress: Analyzing voice settings and updating defaults. Task 2 of 5.',
  thinking: 'Analyzing the codebase structure, checking for dependencies, and evaluating options.',
  subagent: 'Launching Explore agent to search the codebase for authentication handlers.',
  bash: 'Command executed: npm install --save @fluentui/react-components',
  web_search: 'Searching for: "Fluent UI TreeGrid React component"',
  tool_calls: 'Calling Read tool with file path: src/components/SettingsUI.jsx',
  tool_errors: 'Error: Tool execution failed - file not found at specified path.',
  session_result: 'Session completed successfully. All changes have been saved to the repository.',
  session_init: 'Session initialized with Claude Sonnet 4.5. 45 tools available.',
  compact_summary: 'Summary: Added three new features, fixed two bugs, and updated documentation.',
  system_notification: 'System notification: WebSocket connection established successfully.',
  error: 'Error: Failed to connect to the server. Please check your internet connection.'
}

// sliderToPan removed (dead code, 2026-07): had zero references anywhere.
// sliderToRate/sliderToVolume/sliderToPitch removed (2026-07 convergence pass):
// their last importer (useVoiceSettings) dropped the unused imports in DC-1,
// leaving all three zero-importer with zero in-file callers.
// TTSManager.js defines its own local sliderToRate/Volume/Pitch/Pan for the live path.

// Get friendly label for message type
export const getMessageTypeLabel = (type) => {
  const labels = {
    text: 'Text',
    assistant: 'Assistant',
    todo: 'TODO',
    thinking: 'Thinking',
    subagent: 'Subagent',
    bash: 'Bash',
    web_search: 'Web Search',
    tool_calls: 'Tool Calls',
    tool_errors: 'Tool Errors',
    session_result: 'Session Result',
    session_init: 'Session Init',
    compact_summary: 'Compact Summary',
    system_notification: 'System Notification',
    error: 'Error'
  }
  return labels[type] || type
}

// Apply fallback defaults to ensure all fields have valid values
export const applyFallbackDefaults = (settings) => {
  if (!settings || typeof settings !== 'object') {
    logger.warn('Invalid voice settings, using full defaults', LOG_CATEGORIES.TTS_VOICE, 'voice.settings');
    return DEFAULT_VOICE_SETTINGS
  }

  const voiceMode = settings.voiceMode

  const result = {
    voiceMode: VOICE_MODES.includes(voiceMode) ? voiceMode : DEFAULT_VOICE_SETTINGS.voiceMode,
    // Top-level switches must be carried explicitly — this function rebuilds the
    // object, so anything not listed here is silently dropped on load.
    announceProgress: typeof settings.announceProgress === 'boolean'
      ? settings.announceProgress
      : DEFAULT_VOICE_SETTINGS.announceProgress
  }

  // Apply fallbacks for each message type
  MESSAGE_TYPES.forEach(type => {
    const userConfig = settings[type]
    const defaultConfig = DEFAULT_VOICE_SETTINGS[type]

    if (!userConfig || typeof userConfig !== 'object') {
      logger.warn('Missing voice config for message type, using defaults', LOG_CATEGORIES.TTS_VOICE, 'voice.settings', {
        messageType: type
      });
      result[type] = { ...defaultConfig }
      return
    }

    result[type] = {
      enabled: userConfig.enabled ?? defaultConfig.enabled,
      voiceName: userConfig.voiceName ?? defaultConfig.voiceName,
      rate: userConfig.rate !== undefined ? userConfig.rate : defaultConfig.rate,
      volume: userConfig.volume !== undefined ? userConfig.volume : defaultConfig.volume,
      pitch: userConfig.pitch !== undefined ? userConfig.pitch : defaultConfig.pitch,
      pan: userConfig.pan !== undefined ? userConfig.pan : defaultConfig.pan
    }
  })

  return result
}
