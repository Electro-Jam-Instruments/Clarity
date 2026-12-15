/**
 * useVoiceSettings — the Kokoro model starts loading at page start when the
 * settings would speak with Kokoro, and when the listener switches to Kokoro.
 * Nothing is loaded for other voices or when voice is off - or while the page's
 * server has no Kokoro voice add-on; it starts the moment it is installed,
 * and the voice lists gain Kokoro then, with no reload.
 */
import { jest } from '@jest/globals'
import { renderHook, act } from '@testing-library/react'

jest.mock('../../src/services/tts/TTSManager', () => ({
  __esModule: true,
  default: {
    getAllVoices: jest.fn(() => Promise.resolve([])),
    getKokoroStatus: jest.fn(() => ({ isLoading: false, isInitialized: false, error: null })),
    onKokoroStatusChange: jest.fn(() => () => {}),
    preloadKokoroModel: jest.fn(() => Promise.resolve()),
    speak: jest.fn(() => Promise.resolve())
  }
}))

import TTSManager from '../../src/services/tts/TTSManager'
import { applyKokoroVoiceState } from '../../src/services/tts/kokoroVoice'
import { useVoiceSettings } from '../../src/hooks/useVoiceSettings'
import { DEFAULT_VOICE_SETTINGS } from '../../src/utils/voiceSettingsDefaults'

const KEY = 'voiceSettings-session-p1'

// Defaults with every message type moved to a local (Web Speech) voice.
function localVoiceSettings() {
  const s = JSON.parse(JSON.stringify(DEFAULT_VOICE_SETTINGS))
  for (const [k, v] of Object.entries(s)) {
    if (v && typeof v === 'object' && 'voiceName' in v) s[k] = { ...v, voiceName: 'local:Microsoft David' }
  }
  return s
}

async function mount() {
  const hook = renderHook(() => useVoiceSettings('session-p1'))
  await act(async () => {})  // let the voices effect settle
  return hook
}

beforeEach(() => {
  applyKokoroVoiceState(null, { state: 'installed' })
  localStorage.clear()
  TTSManager.preloadKokoroModel.mockClear()
  TTSManager.speak.mockClear()
})

describe('useVoiceSettings Kokoro preload', () => {
  test('Kokoro chosen at start: loading begins with nothing spoken', async () => {
    // DEFAULT_VOICE_SETTINGS use kokoro:* voices in "Voice in Background" mode.
    await mount()
    expect(TTSManager.preloadKokoroModel).toHaveBeenCalledTimes(1)
    expect(TTSManager.speak).not.toHaveBeenCalled()
  })

  test('another voice chosen: no load', async () => {
    localStorage.setItem(KEY, JSON.stringify(localVoiceSettings()))
    await mount()
    expect(TTSManager.preloadKokoroModel).not.toHaveBeenCalled()
  })

  test('voice off: no load, even with Kokoro voices set', async () => {
    localStorage.setItem(KEY, JSON.stringify({ ...DEFAULT_VOICE_SETTINGS, voiceMode: 'off' }))
    await mount()
    expect(TTSManager.preloadKokoroModel).not.toHaveBeenCalled()
  })

  test('no Kokoro add-on on the server: no load; installed later: loads, and the voices are read again', async () => {
    applyKokoroVoiceState(null, { state: 'absent' })
    TTSManager.getAllVoices.mockClear()
    await mount()
    expect(TTSManager.preloadKokoroModel).not.toHaveBeenCalled()
    const reads = TTSManager.getAllVoices.mock.calls.length

    await act(async () => { applyKokoroVoiceState(null, { state: 'installed' }) })
    expect(TTSManager.preloadKokoroModel).toHaveBeenCalledTimes(1)
    expect(TTSManager.getAllVoices.mock.calls.length).toBe(reads + 1)
  })

  test('switching to Kokoro: loading begins once', async () => {
    localStorage.setItem(KEY, JSON.stringify(localVoiceSettings()))
    const { result } = await mount()
    expect(TTSManager.preloadKokoroModel).not.toHaveBeenCalled()

    act(() => { result.current.updateSetting('todo', 'voiceName', 'kokoro:bf_emma') })
    expect(TTSManager.preloadKokoroModel).toHaveBeenCalledTimes(1)

    // A second Kokoro voice choice does not start another load.
    act(() => { result.current.updateSetting('error', 'voiceName', 'kokoro:bm_lewis') })
    expect(TTSManager.preloadKokoroModel).toHaveBeenCalledTimes(1)
  })
})
