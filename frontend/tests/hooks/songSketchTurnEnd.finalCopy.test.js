/**
 * BRETT'S LIVE REPORT, 2026-11-18 ("SongSketch"): a Codex turn ended at 15:09:33
 * while he was in another session, a sub-agent reported 2s AFTER the turn's
 * end, and the final reply was never in SongSketch's compose box when he looked.
 *
 * The events are the real tail of that session's server buffer
 * (tests/fixtures/song-sketch-turn-end.json): the final assistant_text at 15:09:31,
 * the session_result at 15:09:33, the late subagent_complete at 15:09:35.
 *
 * This suite fences the VIEW half: replayed LIVE to a view in the background,
 * the final reply is handed to that session's box exactly once - the late
 * sub-agent does not move "the end", opening the session does not copy it
 * again, and a reload that replays the same events as history copies nothing.
 * (The BOX half - the copy surviving a reload - is in
 * tests/components/songSketchTurnEnd.draft.test.jsx.)
 */

import { renderHook } from '@testing-library/react'

jest.mock('../../src/services/tts/TTSManager.js', () => ({
  __esModule: true,
  default: { speak: jest.fn(() => Promise.resolve()), clearQueueForSession: jest.fn(), stop: jest.fn() }
}))
jest.mock('../../src/services/liveRegion', () => ({
  __esModule: true,
  announce: jest.fn(),
  setActiveSession: jest.fn(),
  clear: jest.fn(),
  default: jest.fn()
}))
jest.mock('../../src/hooks/useVoiceSettings.js', () => ({
  __esModule: true,
  useVoiceSettings: () => ({
    settings: { voiceMode: 'screenReader' },
    getSettingsForType: () => ({ enabled: true, voiceName: 'test:voice', rate: 1, volume: 1, pitch: 1, pan: 0 }),
    reloadSettings: () => {}
  })
}))

import { useSessionView } from '../../src/hooks/useSessionView.js'
import ttsManager from '../../src/services/tts/TTSManager.js'
import { announce as liveRegionAnnounce } from '../../src/services/liveRegion'
import fixture from '../fixtures/song-sketch-turn-end.json'

const FINAL = fixture.find(e => e.type === 'session_result')
// As useUnifiedSession appends them live: a message's last piece (is_final) as wasStreamed.
const live = () => fixture.map(e => ({ ...e, ...(e.metadata?.is_final ? { wasStreamed: true } : {}), is_history: false }))
const asHistory = () => fixture.map(e => ({ ...e, is_history: true, context: [...(e.context || []), 'history'] }))

const BASE = {
  project_id: 'workstation-dev:song-sketch',
  session_type: 'codex',
  isVisible: false,
  messages: [],
  streamingMessageId: null,
  connectionError: null,
  sessionError: null,
  isProjectsLoading: false
}

function mount(props) {
  let current = { ...BASE, ...props }
  const utils = renderHook((p) => useSessionView(p), { initialProps: current })
  const box = { insertText: jest.fn(), getMarkdown: jest.fn(() => ''), focus: jest.fn() }
  utils.result.current.promptRef.current = box
  return {
    box,
    setProps(next) { current = { ...current, ...next }; utils.rerender(current) }
  }
}

/** The socket delivers one event at a time: one render per event. */
function replayLive(view, before = []) {
  let shown = [...before]
  for (const e of live()) {
    shown = [...shown, e]
    view.setProps({ messages: shown })
  }
  return shown
}

beforeEach(() => {
  localStorage.clear()
  jest.clearAllMocks()
  jest.spyOn(document, 'hasFocus').mockReturnValue(true)
})

describe('SongSketch turn end (Brett live report 2026-11-18)', () => {
  it('a background session: the final reply goes into its box once, despite the late sub-agent', () => {
    // The page had shown this session's history before the turn ended.
    const earlier = [{ id: 'old-1', type: 'text', primary_category: 'ASSISTANT', secondary_type: 'assistant_text', text_content: 'Earlier.', is_history: true }]
    const view = mount({ messages: earlier })
    replayLive(view, earlier)

    expect(view.box.insertText).toHaveBeenCalledTimes(1)
    expect(view.box.insertText).toHaveBeenCalledWith(FINAL.text_content, { skipDOMSelection: true })
  })

  it('a background session never shown since the page loaded: still copied once', () => {
    const view = mount({ messages: [] })
    replayLive(view)
    expect(view.box.insertText).toHaveBeenCalledTimes(1)
    expect(view.box.insertText.mock.calls[0][0]).toBe(FINAL.text_content)
  })

  it('opening the session afterwards (its history replaces what was shown) copies nothing again', () => {
    const view = mount({ messages: [] })
    replayLive(view)
    // First shown: the server's copy replaces the live messages (useUnifiedSession replaceShown).
    view.setProps({ isVisible: true, messages: asHistory() })
    // ...and shown again later, or a reconnect replacing it once more.
    view.setProps({ isVisible: false })
    view.setProps({ isVisible: true, messages: asHistory() })
    expect(view.box.insertText).toHaveBeenCalledTimes(1)
  })

  it('a reload that replays the turn as history copies nothing and says nothing', () => {
    const view = mount({ messages: asHistory(), isVisible: true })
    view.setProps({ messages: asHistory() })
    expect(view.box.insertText).not.toHaveBeenCalled()
    expect(liveRegionAnnounce).not.toHaveBeenCalled()
    expect(ttsManager.speak).not.toHaveBeenCalled()
  })

  it('speech follows the background rule: the turn end is spoken (voice), not put in the live region', () => {
    const view = mount({ messages: [] })
    replayLive(view)
    const spoken = ttsManager.speak.mock.calls.map(c => c[0])
    expect(spoken.filter(t => /Completed$/.test(t))).toHaveLength(1)
    expect(liveRegionAnnounce.mock.calls.map(c => c[0]).filter(t => /Completed/.test(String(t)))).toHaveLength(0)
  })
})
