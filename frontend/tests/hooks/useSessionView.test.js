/**
 * useSessionView — EXECUTOR fence (research 008 H4 / C-3).
 *
 * decideAnnouncement's DECISIONS are already fenced by the 69-test
 * characterization suite (messageReading/announceDecision.test.js). This suite
 * fences what the hook DOES with those decisions — the side-effect half of the
 * a11y contract, shared by BOTH providers (Claude CLI + ACP):
 *
 *  - history messages stay silent (no live region, no TTS, no prompt clobber)
 *    and are marked processed;
 *  - process-once semantics: a message id is announced exactly once across
 *    re-renders; a messages-array reset clears the tracking refs;
 *  - isSynthetic (compact summary) NEVER appends to the prompt box;
 *  - prompt append uses insertText with skipDOMSelection and the '---'
 *    separator only when the editor already has content;
 *  - D1: ttsManager.speak always receives messageId + projectId (per-session
 *    queue), reads FRESH settings from localStorage, skips disabled categories;
 *  - D2: a new streamingMessageId clears the session's TTS queue exactly once;
 *  - D6: connection/session errors announce only after the session has EVER
 *    connected, and are suppressed during isProjectsLoading / (re)connecting;
 *  - streaming-dedup executor: skip decision resets the hook's dedup flag;
 *  - show toggles are per session, saved under `clarity_show:${projectId}`,
 *    and announce (#70).
 *
 * ttsManager and liveRegion are mocked at the module boundary — we assert
 * CALLS, never implementation. If a test here fails, the announce EXECUTOR
 * contract moved — stop and review.
 */

import { renderHook, act } from '@testing-library/react'

// ---------------------------------------------------------------------------
// Module-boundary mocks
// ---------------------------------------------------------------------------

jest.mock('../../src/services/tts/TTSManager.js', () => ({
  __esModule: true,
  default: {
    speak: jest.fn(() => Promise.resolve()),
    clearQueueForSession: jest.fn(),
    stop: jest.fn()
  }
}))

jest.mock('../../src/services/liveRegion', () => ({
  __esModule: true,
  announce: jest.fn(),
  setActiveSession: jest.fn(),
  clear: jest.fn(),
  default: jest.fn()
}))

// Deterministic voice settings (the real hook reads localStorage + TTSManager;
// its own behavior is not under test here). Mutable holder so each test can
// pick the voiceMode / category config it needs.
const mockVoice = {
  voiceMode: 'screenReader',
  categoryConfig: { enabled: true, voiceName: 'test:voice', rate: 1.1, volume: 0.9, pitch: 1, pan: 0 }
}
jest.mock('../../src/hooks/useVoiceSettings.js', () => ({
  __esModule: true,
  useVoiceSettings: () => ({
    settings: { voiceMode: mockVoice.voiceMode },
    getSettingsForType: () => mockVoice.categoryConfig,
    reloadSettings: () => {}
  })
}))

import { useSessionView } from '../../src/hooks/useSessionView.js'
import ttsManager from '../../src/services/tts/TTSManager.js'
import { announce as liveRegionAnnounce } from '../../src/services/liveRegion'
import { getVoiceCategoryForMessage } from '@shared/config/voiceMapping.js'

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const BASE_PROPS = {
  project_id: 'p1',
  session_type: 'claude',
  isVisible: true,
  messages: [],
  streamingMessageId: null,
  sessionStatus: null,
  connectionError: null,
  sessionError: null,
  connectionStatus: null,
  isProjectsLoading: false
}

function renderView(overrides = {}) {
  let current = { ...BASE_PROPS, ...overrides }
  const utils = renderHook((props) => useSessionView(props), { initialProps: current })
  return {
    ...utils,
    /** Partial-update rerender (props accumulate like real parent state). */
    setProps(next) {
      current = { ...current, ...next }
      utils.rerender(current)
    },
    /** Attach a fake prompt editor to the hook-owned promptRef. */
    attachPrompt(markdown = '') {
      const prompt = { insertText: jest.fn(), getMarkdown: jest.fn(() => markdown), focus: jest.fn() }
      utils.result.current.promptRef.current = prompt
      return prompt
    }
  }
}

let nextId = 0
const sessionResult = (over = {}) => ({
  id: `res-${++nextId}`,
  type: 'session_result',
  primary_category: 'SESSION',
  secondary_type: 'session_result',
  text_content: 'Fixed the login bug.\nSee auth.js for the null check.',
  ...over
})
const assistantText = (over = {}) => ({
  id: `asst-${++nextId}`,
  type: 'assistant',
  primary_category: 'ASSISTANT',
  secondary_type: 'assistant_text',
  text_content: 'The build is green.\nAll suites passed.',
  ...over
})

function expectSilence(prompt = null) {
  expect(liveRegionAnnounce).not.toHaveBeenCalled()
  expect(ttsManager.speak).not.toHaveBeenCalled()
  if (prompt) expect(prompt.insertText).not.toHaveBeenCalled()
}

beforeEach(() => {
  localStorage.clear()
  mockVoice.voiceMode = 'screenReader'
  mockVoice.categoryConfig = { enabled: true, voiceName: 'test:voice', rate: 1.1, volume: 0.9, pitch: 1, pan: 0 }
  // decideRoute samples document.hasFocus(); pin it so 'screenReader' routes
  // to the live region unless a test says otherwise.
  jest.spyOn(document, 'hasFocus').mockReturnValue(true)
})

// ---------------------------------------------------------------------------
// History stays silent
// ---------------------------------------------------------------------------

describe('history messages stay silent', () => {
  test('a history batch produces no live region, no TTS and no prompt append', () => {
    const view = renderView()
    const prompt = view.attachPrompt()

    view.setProps({
      messages: [
        assistantText({ id: 'h-a', is_history: true }),
        sessionResult({ id: 'h-r', is_history: true })
      ]
    })

    expectSilence(prompt)
  })

  test('history ids are marked processed — re-delivering them as realtime stays silent', () => {
    const view = renderView()
    const prompt = view.attachPrompt()

    view.setProps({ messages: [sessionResult({ id: 'seen-once', is_history: true })] })
    // Same id arrives again WITHOUT the history flag (e.g. re-emit after a
    // reconnect) — process-once must keep it silent.
    view.setProps({ messages: [sessionResult({ id: 'seen-once' })] })

    expectSilence(prompt)
  })
})

// ---------------------------------------------------------------------------
// Process-once semantics
// ---------------------------------------------------------------------------

describe('process-once semantics', () => {
  test('a realtime session_result announces exactly once, to the live region with the session id', () => {
    const view = renderView()
    const msg = sessionResult()

    view.setProps({ messages: [msg] })

    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)
    expect(liveRegionAnnounce).toHaveBeenCalledWith(
      expect.stringContaining('Completed'),
      { assertive: false, session_id: 'p1' }
    )
    expect(ttsManager.speak).not.toHaveBeenCalled()
  })

  test('re-rendering with a new array containing the same message does not re-announce', () => {
    const view = renderView()
    const msg = assistantText()

    view.setProps({ messages: [msg] })
    view.setProps({ messages: [{ ...msg }] })  // new array AND new object, same id
    view.setProps({ messages: [{ ...msg }] })

    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)
  })

  test('appending a message announces only the new one', () => {
    const view = renderView()
    const first = assistantText({ text_content: 'First reply body.' })
    const second = assistantText({ text_content: 'Second reply body.' })

    view.setProps({ messages: [first] })
    view.setProps({ messages: [first, second] })

    expect(liveRegionAnnounce).toHaveBeenCalledTimes(2)
    expect(liveRegionAnnounce.mock.calls[1][0]).toContain('Second reply body')
  })

  test('a messages-array reset clears the tracking refs — the same id can announce again', () => {
    const view = renderView()
    const msg = assistantText({ id: 'reborn' })

    view.setProps({ messages: [msg] })
    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)

    view.setProps({ messages: [] })          // reset (e.g. server switch)
    view.setProps({ messages: [{ ...msg }] }) // same id re-delivered after reload

    expect(liveRegionAnnounce).toHaveBeenCalledTimes(2)
  })
})

// ---------------------------------------------------------------------------
// Prompt append
// ---------------------------------------------------------------------------

describe('prompt append', () => {
  test('realtime session_result appends the FULL body via insertText with skipDOMSelection', () => {
    const view = renderView()
    const prompt = view.attachPrompt('')  // empty editor → no separator
    const msg = sessionResult()

    view.setProps({ messages: [msg] })

    expect(prompt.insertText).toHaveBeenCalledTimes(1)
    expect(prompt.insertText).toHaveBeenCalledWith(msg.text_content, { skipDOMSelection: true })
  })

  // The separator lost its leading newlines (2026-10-02). PromptEditor's
  // insertText now guarantees a clear line at the bottom before it adds anything,
  // so prefixing more here only stacked blank lines. The '---' rule itself still
  // belongs to this caller: it means "a reply starts here", not "put this on its
  // own line".
  test('appending onto existing editor content prepends the --- separator', () => {
    const view = renderView()
    const prompt = view.attachPrompt('an unsent draft')
    const msg = sessionResult()

    view.setProps({ messages: [msg] })

    expect(prompt.insertText).toHaveBeenCalledWith(
      '---\n\n' + msg.text_content,
      { skipDOMSelection: true }
    )
  })

  test('isSynthetic (compact summary) session_result announces but NEVER appends to the prompt', () => {
    const view = renderView()
    const prompt = view.attachPrompt()

    view.setProps({ messages: [sessionResult({ isSynthetic: true })] })

    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)  // still announced
    expect(prompt.insertText).not.toHaveBeenCalled()     // never pasted into input
  })
})

// ---------------------------------------------------------------------------
// TTS execution (D1: per-session queue args, fresh settings, disabled skip)
// ---------------------------------------------------------------------------

describe('TTS execution', () => {
  test("voiceMode 'tts' speaks through ttsManager with messageId AND projectId (D1 per-session queue)", () => {
    mockVoice.voiceMode = 'tts'
    const view = renderView()
    const msg = sessionResult()

    view.setProps({ messages: [msg] })

    expect(liveRegionAnnounce).not.toHaveBeenCalled()
    expect(ttsManager.speak).toHaveBeenCalledTimes(1)
    expect(ttsManager.speak).toHaveBeenCalledWith(
      expect.stringContaining('Completed'),
      'test:voice',
      { rate: 1.1, volume: 0.9, pitch: 1, pan: 0, splitSentences: false },
      msg.id,
      'p1'
    )
  })

  test("screenReader mode + background session routes to TTS, not the live region", () => {
    const view = renderView({ isVisible: false })
    const msg = sessionResult()

    view.setProps({ messages: [msg] })

    expect(liveRegionAnnounce).not.toHaveBeenCalled()
    expect(ttsManager.speak).toHaveBeenCalledTimes(1)
    expect(ttsManager.speak.mock.calls[0][4]).toBe('p1')  // projectId still scoped
  })

  test('speak() reads FRESH per-session settings from localStorage before speaking', () => {
    mockVoice.voiceMode = 'tts'
    const category = getVoiceCategoryForMessage('SESSION', 'session_result')
    localStorage.setItem(
      'voiceSettings-session-p1',
      JSON.stringify({ [category]: { enabled: true, voiceName: 'fresh:voice', rate: 2, volume: 0.5 } })
    )
    const view = renderView()

    view.setProps({ messages: [sessionResult()] })

    expect(ttsManager.speak).toHaveBeenCalledTimes(1)
    expect(ttsManager.speak.mock.calls[0][1]).toBe('fresh:voice')  // localStorage beats hook state
    expect(ttsManager.speak.mock.calls[0][2]).toMatchObject({ rate: 2, volume: 0.5 })
  })

  test('a disabled voice category never reaches ttsManager', () => {
    mockVoice.voiceMode = 'tts'
    mockVoice.categoryConfig = { enabled: false }
    const view = renderView()

    view.setProps({ messages: [sessionResult()] })

    expect(ttsManager.speak).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Streaming dedup executor
// ---------------------------------------------------------------------------

describe('streaming dedup executor', () => {
  test('a streamed-already assistant_text announces nothing and resets the dedup flag', () => {
    const onStreamingDedupHandled = jest.fn()
    const view = renderView({
      getStreamingDedupPending: () => true,
      onStreamingDedupHandled
    })
    const prompt = view.attachPrompt()

    view.setProps({ messages: [assistantText()] })

    expectSilence(prompt)
    expect(onStreamingDedupHandled).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Audible-path-aware session_result dedup (CORRECTION 2026-07):
// "Kokoro read only 'Completed'" — the executor must re-read the
// summary body with the completion unless that exact body was genuinely just
// announced on the SAME audible path.
// ---------------------------------------------------------------------------

describe('audible-path-aware session_result dedup (Kokoro correction 2026-07)', () => {
  const body = 'The build is green.\nAll suites passed.'

  test('a streamed body that was never audible on the TTS path IS read with the completion', () => {
    // voiceMode 'tts' → everything routes to speak(). The streamed reply was
    // "announced" phrase-by-phrase, but the assistant voice category is not
    // enabled in the per-session settings (the default), so the user heard
    // nothing. The session_result must therefore read the summary body.
    mockVoice.voiceMode = 'tts'
    const view = renderView()
    const streamed = assistantText({ id: 'streamed-k', wasStreamed: true, text_content: body })

    view.setProps({ messages: [streamed] })
    expect(ttsManager.speak).not.toHaveBeenCalled() // streamed-skip: no re-announce of the reply itself

    view.setProps({ messages: [streamed, sessionResult({ id: 'res-k', text_content: body })] })
    expect(ttsManager.speak).toHaveBeenCalledTimes(1)
    const spoken = ttsManager.speak.mock.calls[0][0]
    expect(spoken).toContain('The build is green') // body IS read…
    expect(spoken).toMatch(/Completed$/)    // …then the completion
  })

  test('a body genuinely announced on the SAME path still collapses to a bare "Completed"', () => {
    // screenReader + focused: the body and the completion both use the live
    // region — the user already heard the reply, so no double-read.
    const view = renderView()
    const reply = assistantText({ id: 'heard-k', text_content: body })

    view.setProps({ messages: [reply] })
    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)

    view.setProps({ messages: [reply, sessionResult({ id: 'res-k2', text_content: body })] })
    expect(liveRegionAnnounce).toHaveBeenCalledTimes(2)
    expect(liveRegionAnnounce.mock.calls[1][0]).toBe('Completed')
  })
})

// ---------------------------------------------------------------------------
// D2: TTS queue clear on new streaming response
// ---------------------------------------------------------------------------

describe('D2: clearQueueForSession on a new streaming response from idle', () => {
  // DELIBERATE FENCE UPDATE (2026-07, "Kokoro reads only 'Completed'"):
  // this test used to require a clear on EVERY id change (stream-1 → stream-2).
  // ACP changes streamingMessageId on every type transition WITHIN one turn
  // (text → thinking → text), so that rule wiped the same reply's queued-but-
  // unspoken Kokoro phrases mid-turn — the user never heard the body. The
  // contract is now: clear only when a stream starts from IDLE (prev id null).
  // Between turns the id always passes through null, preserving the lag protection.
  test('fires when a stream starts from idle; NOT on a mid-turn id change (type transition), repeat, or clear-to-null', () => {
    const view = renderView()
    expect(ttsManager.clearQueueForSession).not.toHaveBeenCalled()

    view.setProps({ streamingMessageId: 'stream-1' })  // idle → streaming: clear
    expect(ttsManager.clearQueueForSession).toHaveBeenCalledTimes(1)
    expect(ttsManager.clearQueueForSession).toHaveBeenCalledWith('p1')

    view.setProps({ streamingMessageId: 'stream-1', sessionStatus: 'running' })  // same id → no re-clear
    expect(ttsManager.clearQueueForSession).toHaveBeenCalledTimes(1)

    // Mid-turn segment change (ACP text→thinking→text) → must NOT wipe the
    // same turn's queued phrases
    view.setProps({ streamingMessageId: 'stream-2' })
    expect(ttsManager.clearQueueForSession).toHaveBeenCalledTimes(1)

    view.setProps({ streamingMessageId: null })  // stream end → no clear
    expect(ttsManager.clearQueueForSession).toHaveBeenCalledTimes(1)

    view.setProps({ streamingMessageId: 'stream-3' })  // NEXT turn from idle → clear again
    expect(ttsManager.clearQueueForSession).toHaveBeenCalledTimes(2)
  })
})

// ---------------------------------------------------------------------------
// D6: error announce gating
// ---------------------------------------------------------------------------

describe('D6: error announce gating', () => {
  const said = () => liveRegionAnnounce.mock.calls.map(([m]) => m)

  test('a connection that has never connected says nothing about losing it', () => {
    renderView({ connectionStatus: 'stopped', connectionError: 'Connection lost to workstation: stopped' })
    expect(liveRegionAnnounce).not.toHaveBeenCalled()
  })

  test('a session error follows the same has-ever-connected gate and announces verbatim', () => {
    const view = renderView({ sessionError: 'Session crashed' })
    expect(liveRegionAnnounce).not.toHaveBeenCalled()

    view.setProps({ connectionStatus: 'connected' })

    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)
    expect(liveRegionAnnounce).toHaveBeenCalledWith('Session crashed', { assertive: false, session_id: 'p1' })
  })

  test('isProjectsLoading suppresses error announcements even after a connect', () => {
    const view = renderView({ connectionStatus: 'connected' })

    view.setProps({ connectionStatus: 'stopped', connectionError: 'Connection lost to workstation: stopped', sessionError: 'Session crashed', isProjectsLoading: true })
    expect(liveRegionAnnounce).not.toHaveBeenCalled()

    view.setProps({ isProjectsLoading: false })  // startup finished → both fire
    expect(liveRegionAnnounce).toHaveBeenCalledTimes(2)
  })

  // THE LONG RECONNECT SENTENCE (2026-11-22): every drop said "Connection lost
  // to <host>: the connection dropped. The session will automatically resume
  // when connection is restored." - even one back within a second.
  test('a drop that comes back by itself while the session is idle says nothing, coming or going', () => {
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected' })
    view.setProps({ connectionStatus: 'disconnected', connectionError: 'Connection lost to workstation: the connection dropped' })
    view.setProps({ connectionStatus: 'reconnecting' })
    view.setProps({ connectionStatus: 'connected', connectionError: null })
    expect(said()).toEqual([])
  })

  test('a drop while a reply runs is said once, short, and so is its return', () => {
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected', isBusy: true })
    view.setProps({ connectionStatus: 'disconnected', connectionError: 'Connection lost to workstation: the connection dropped' })
    view.setProps({ connectionStatus: 'reconnecting' })
    view.setProps({ connectionStatus: 'reconnecting', connectionError: 'Connection lost to workstation: the server cannot be reached' })
    expect(said()).toEqual(['Lost workstation, reconnecting.'])
    view.setProps({ connectionStatus: 'connected', connectionError: null })
    expect(said()).toEqual(['Lost workstation, reconnecting.', 'Reconnected to workstation.'])
  })

  // The drop itself ends the turn on the page, before the error arrives from a
  // failed retry (useUnifiedSession, TRANSPORT_LOST): the reply was still running.
  test('a drop while a reply runs is said even though the drop ended the turn on the page', () => {
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected', isBusy: true })
    view.setProps({ connectionStatus: 'disconnected', isBusy: false })
    view.setProps({ connectionStatus: 'reconnecting', connectionError: 'Connection lost to workstation: the server cannot be reached' })
    expect(said()).toEqual(['Lost workstation, reconnecting.'])
    view.setProps({ connectionStatus: 'connected', connectionError: null })
    expect(said()).toEqual(['Lost workstation, reconnecting.', 'Reconnected to workstation.'])
    // Back and idle: the next drop is the idle kind, and says nothing.
    view.setProps({ connectionStatus: 'reconnecting', connectionError: 'Connection lost to workstation: the server cannot be reached' })
    expect(said()).toEqual(['Lost workstation, reconnecting.', 'Reconnected to workstation.'])
  })

  test('a drop that does not come back by itself is said once, with its reason; the next outage is said again', () => {
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected' })
    view.setProps({ connectionStatus: 'disconnected', connectionError: 'Connection lost to workstation: the connection dropped' })
    expect(said()).toEqual([])
    view.setProps({ connectionStatus: 'stopped', connectionError: 'Connection lost to workstation: stopped — right-click to Connect or Remove' })
    view.setProps({ connectionStatus: 'error', connectionError: 'Connection lost to workstation: the server cannot be reached' })
    expect(said()).toEqual(['Connection lost to workstation: stopped — right-click to Connect or Remove.'])

    view.setProps({ connectionStatus: 'connected', connectionError: null })
    view.setProps({ connectionStatus: 'error', connectionError: 'Connection lost to workstation: the server cannot be reached' })
    expect(said()).toEqual(['Connection lost to workstation: stopped — right-click to Connect or Remove.', 'Reconnected to workstation.', 'Connection lost to workstation: the server cannot be reached.'])
  })

  // Review M5: "reconnecting" was the last word while nothing retried any more.
  test('after "reconnecting" was said, retries running out is said once, with its reason', () => {
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected', isBusy: true })
    view.setProps({ connectionStatus: 'reconnecting', connectionError: 'Connection lost to workstation: the connection dropped' })
    expect(said()).toEqual(['Lost workstation, reconnecting.'])
    view.setProps({ connectionStatus: 'stopped', connectionError: 'Connection lost to workstation: stopped — right-click to Connect or Remove' })
    view.setProps({ connectionStatus: 'error', connectionError: 'Connection lost to workstation: the server cannot be reached' })
    view.setProps({ connectionStatus: 'reconnecting' })
    expect(said()).toEqual(['Lost workstation, reconnecting.', 'Connection lost to workstation: stopped — right-click to Connect or Remove.'])
    view.setProps({ connectionStatus: 'connected', connectionError: null })
    expect(said()).toEqual(['Lost workstation, reconnecting.', 'Connection lost to workstation: stopped — right-click to Connect or Remove.', 'Reconnected to workstation.'])
  })

  // Review M4, the shape SessionView hands over: its own socket's error,
  // the server's live status, and busy while a reply streams.
  test('a Copilot or Grok drop mid-reply is said, and one whose retries ran out', () => {
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected', isBusy: true })
    view.setProps({ connectionStatus: 'reconnecting', connectionError: 'Connection error: websocket error' })
    expect(said()).toEqual(['Lost workstation, reconnecting.'])
    view.setProps({ connectionStatus: 'connected', connectionError: null, isBusy: false })
    view.setProps({ connectionStatus: 'stopped', connectionError: 'Connection error: websocket error' })
    expect(said()).toEqual(['Lost workstation, reconnecting.', 'Reconnected to workstation.', 'Connection error: websocket error.'])
  })

  // rc16 item 10: Edge throttles background tabs; the server ends their sockets ("ping timeout").
  test('a drop while this tab was in the background says nothing while it comes back by itself - even mid-reply - nor when it is back', () => {
    const hidden = jest.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected', isBusy: true })
    view.setProps({ connectionStatus: 'disconnected', connectionError: 'Connection lost to workstation: the connection dropped' })
    hidden.mockReturnValue(false)   // the person comes back to the tab
    view.setProps({ connectionStatus: 'reconnecting' })
    view.setProps({ connectionStatus: 'connected', connectionError: null })
    expect(said()).toEqual([])
    // A later drop, in view, is said as before.
    view.setProps({ connectionStatus: 'reconnecting', connectionError: 'Connection lost to workstation: the connection dropped' })
    expect(said()).toEqual(['Lost workstation, reconnecting.'])
    hidden.mockRestore()
  })

  test('nothing in the words says "will automatically resume"', () => {
    const view = renderView({ serverUrl: 'http://workstation:3001', connectionStatus: 'connected', isBusy: true })
    view.setProps({ connectionStatus: 'disconnected', connectionError: 'Connection lost to workstation: the connection dropped' })
    expect(said().join(' ')).not.toMatch(/automatically resume/)
  })
})

// ---------------------------------------------------------------------------
// Show toggles: persistence keys + announced flips
// ---------------------------------------------------------------------------

describe('show toggles are per session (#70)', () => {
  const saved = (id) => JSON.parse(localStorage.getItem(`clarity_show:${id}`))

  test('a session with no choice yet: tool calls hidden, thinking and sub-agents shown', () => {
    const view = renderView()
    expect(view.result.current.showToolCalls).toBe(false)
    expect(view.result.current.showThinking).toBe(true)
    expect(view.result.current.showSubagents).toBe(true)
  })

  test('each button flips, is said, and is saved under this session only', () => {
    const view = renderView()
    act(() => view.result.current.handleToggleToolCalls())
    expect(view.result.current.showToolCalls).toBe(true)
    expect(liveRegionAnnounce).toHaveBeenCalledWith('Tool calls shown', { assertive: false, session_id: 'p1' })
    act(() => view.result.current.handleToggleThinking())
    expect(liveRegionAnnounce).toHaveBeenCalledWith('Thinking hidden', { assertive: false, session_id: 'p1' })
    act(() => view.result.current.handleToggleSubagents())
    expect(liveRegionAnnounce).toHaveBeenCalledWith('Sub-agent messages hidden', { assertive: false, session_id: 'p1' })
    expect(saved('p1')).toEqual({ tool_calls: true, thinking: false, subagents: false })
    expect(localStorage.getItem('showToolCalls')).toBeNull()
    expect(localStorage.getItem('clarity_show:p2')).toBeNull()
  })

  test('two sessions keep different choices; switching between them shows each one\'s own', () => {
    const view = renderView()
    act(() => view.result.current.handleToggleThinking())     // p1: thinking hidden
    view.setProps({ project_id: 'p2' })
    expect(view.result.current.showThinking).toBe(true)        // p2: its own default
    act(() => view.result.current.handleToggleToolCalls())     // p2: tool calls shown
    view.setProps({ project_id: 'p1' })
    expect(view.result.current.showThinking).toBe(false)
    expect(view.result.current.showToolCalls).toBe(false)      // p2's change did not reach p1
  })

  test('two open sessions: changing one never changes the other, even once it is shown', () => {
    const a = renderView({ project_id: 'a', isVisible: true })
    const b = renderView({ project_id: 'b', isVisible: false })
    act(() => a.result.current.handleToggleThinking())
    a.setProps({ isVisible: false })
    b.setProps({ isVisible: true })
    expect(b.result.current.showThinking).toBe(true)
    expect(a.result.current.showThinking).toBe(false)
  })

  test('a reload keeps each session\'s choice', () => {
    const first = renderView()
    act(() => first.result.current.handleToggleSubagents())
    first.unmount()
    const again = renderView()
    expect(again.result.current.showSubagents).toBe(false)
  })

  test('the same session changed in another tab follows here', () => {
    const view = renderView()
    act(() => {
      localStorage.setItem('clarity_show:p1', JSON.stringify({ tool_calls: true, thinking: true, subagents: true }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'clarity_show:p1' }))
    })
    expect(view.result.current.showToolCalls).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Ctrl+Alt shortcuts act only in the visible session
// ---------------------------------------------------------------------------
//
// Every open session stays mounted (hidden ones by CSS) and each registers a
// window keydown handler. Ctrl+Alt+C used to clear every open session.

describe('Ctrl+Alt shortcuts act only in the visible session', () => {
  const press = (key) => act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, altKey: true, bubbles: true }))
  })

  test('Ctrl+Alt+C clears only the visible session', () => {
    const clearShown = jest.fn()
    const clearHidden = jest.fn()
    renderView({ project_id: 'shown', isVisible: true, onClear: clearShown })
    renderView({ project_id: 'hidden', isVisible: false, onClear: clearHidden })

    press('c')
    expect(clearShown).toHaveBeenCalledTimes(1)
    expect(clearHidden).not.toHaveBeenCalled()
  })

  test('Ctrl+Alt+T toggles tool calls only in the visible session', () => {
    const shown = renderView({ project_id: 'shown', isVisible: true })
    const hidden = renderView({ project_id: 'hidden', isVisible: false })

    press('t')
    expect(shown.result.current.showToolCalls).toBe(true)
    expect(hidden.result.current.showToolCalls).toBe(false)
    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)
    expect(liveRegionAnnounce).toHaveBeenCalledWith('Tool calls shown', { assertive: false, session_id: 'shown' })

    // Each session keeps its own: the other is unchanged once it is shown (#70)
    shown.setProps({ isVisible: false })
    hidden.setProps({ isVisible: true })
    expect(hidden.result.current.showToolCalls).toBe(false)
  })

  test('switching sessions moves the shortcut with it', () => {
    const clearA = jest.fn()
    const clearB = jest.fn()
    const a = renderView({ project_id: 'a', isVisible: true, onClear: clearA })
    const b = renderView({ project_id: 'b', isVisible: false, onClear: clearB })

    a.setProps({ isVisible: false })
    b.setProps({ isVisible: true })
    press('c')
    expect(clearA).not.toHaveBeenCalled()
    expect(clearB).toHaveBeenCalledTimes(1)
  })
})

// THE TOOL COUNT FOLLOWS "SHOW TOOL CALLS" (Brett, 2026-12-21): there is no
// separate progress setting; the end-of-turn "Working... N tool operations
// completed" line is a tool row, read only when tool calls are shown.
describe('the end-of-turn tool count follows "Show tool calls"', () => {
  const progressSummary = (over = {}) => ({
    id: `prog-${++nextId}`,
    type: 'system',
    primary_category: 'SYSTEM',
    secondary_type: 'system_notification',
    text_content: 'Working... 3 tool operations completed (last: Read)',
    metadata: { subtype: 'progress_summary' },
    ...over
  })

  test('tool calls hidden: not read', () => {
    localStorage.setItem('clarity_show:p1', JSON.stringify({ tool_calls: false }))
    const view = renderView()
    view.setProps({ messages: [progressSummary()] })
    expectSilence()
  })

  test('tool calls shown: read', () => {
    localStorage.setItem('clarity_show:p1', JSON.stringify({ tool_calls: true }))
    const view = renderView()
    view.setProps({ messages: [progressSummary()] })
    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)
    expect(liveRegionAnnounce.mock.calls[0][0]).toContain('tool operations completed')
  })

  test('tool calls hidden does not silence replies', () => {
    localStorage.setItem('clarity_show:p1', JSON.stringify({ tool_calls: false }))
    const view = renderView()
    view.setProps({ messages: [assistantText({ text_content: 'The keypad board is routed.' })] })
    expect(liveRegionAnnounce).toHaveBeenCalledTimes(1)
    expect(liveRegionAnnounce.mock.calls[0][0]).toContain('The keypad board is routed.')
  })
})
