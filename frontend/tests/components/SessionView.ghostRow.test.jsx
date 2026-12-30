/**
 * A PROJECT WITH AN OLD SESSION ON DISK does not jump into the rail's active
 * list when its server drops (Brett, 2026-10-29: "GardenApp shows up ALWAYS
 * when the server goes offline").
 *
 * Every Copilot/Grok/Codex project mounts SessionView with its own socket.
 * A connection error on a project this tab never started stays 'idle' (the
 * 2026-07-20 guard) - but the on-mount "is there one to resume?" check used to
 * mark the project as having had a session here, which let every project with
 * an old session on disk past that guard. Resume must still be offered.
 */
import React from 'react'
import { render, act } from '@testing-library/react'

let mockHook
const mockSaid = []
let mockViewArgs = null
jest.mock('../../src/hooks/useUnifiedSession', () => ({ useUnifiedSession: () => mockHook }))
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: (args) => (mockViewArgs = args, {
    promptRef: { current: null }, announceToScreenReader: (m) => mockSaid.push(m), announceProgress: () => {}, routeAnnouncement: () => {},
    currentModel: null, setCurrentModel: () => {}, currentModelRef: { current: null }, setShouldScrollToTop: () => {}, resetTracking: () => {}
  })
}))
let mockProps = null
jest.mock('../../src/components/SessionUI', () => ({ SessionUI: (p) => { mockProps = p; return null } }))
jest.mock('../../src/services/liveRegion', () => ({ resetForNewTurn: () => {}, announce: () => {} }))

const { SessionView } = require('../../src/components/SessionView.jsx')

const base = (over = {}) => ({
  session_id: null, messages: [], isStreaming: false, error: null, sessionState: 'connected', viewState: 'idle',
  streamingMessageId: null, streamingContent: '', streamingType: null, usage: null,
  connect: jest.fn(), disconnect: jest.fn(), startSession: jest.fn(), sendMessage: jest.fn(), cancelPrompt: jest.fn(),
  stopSession: jest.fn(), applyLive: jest.fn(), clearError: jest.fn(), clearMessages: jest.fn(),
  checkResumable: jest.fn(async () => true), takeTurnToTell: () => true, registerStreamingAnnouncer: jest.fn(), unregisterStreamingAnnouncer: jest.fn(),
  ...over
})

test('an old session on disk: Resume offered, but a dropped connection keeps the row idle', async () => {
  const updates = []
  const update = (id, u) => updates.push(u)
  mockHook = base()
  const { rerender } = render(<SessionView projectId="workstation:gardenapp" serverUrl="http://workstation:3001" sessionType="grok" updateProjectState={update} />)
  await act(async () => { await Promise.resolve() })
  expect(updates.some(u => u.canResume === true)).toBe(true)

  // The server drops: socket.io reports "websocket error".
  mockHook = base({ error: 'Connection error: websocket error', sessionState: 'disconnected' })
  rerender(<SessionView projectId="workstation:gardenapp" serverUrl="http://workstation:3001" sessionType="grok" updateProjectState={update} />)
  await act(async () => { await Promise.resolve() })
  const last = updates.filter(u => 'sessionStatus' in u).pop()
  expect(last.sessionStatus).toBe('idle')
  expect(last.canResume).toBe(true)
})


// A COPILOT OR GROK DROP IS SAID (review M4). The view was never told the
// session was busy, and its connection status was only ever connected or
// disconnected - "retrying" - so a drop mid-reply, or one whose retries ran
// out, was never said. It reads both as the Claude session does.
test("the view is told when a reply runs, and the server's own live status", () => {
  const ui = (over = {}) => <SessionView projectId="laptop:lab" serverUrl="http://laptop:3001" sessionType="grok" updateProjectState={() => {}} {...over} />
  mockHook = base({ sessionState: 'ready' })
  const { rerender } = render(ui())
  expect(mockViewArgs).toMatchObject({ isBusy: false, connectionStatus: 'connected' })
  mockHook = base({ sessionState: 'streaming', isStreaming: true })
  rerender(ui({ serverConnectionStatus: 'reconnecting' }))
  expect(mockViewArgs).toMatchObject({ isBusy: true, connectionStatus: 'reconnecting' })
  mockHook = base({ sessionState: 'disconnected', error: 'Connection error: websocket error' })
  rerender(ui({ serverConnectionStatus: 'stopped' }))
  expect(mockViewArgs).toMatchObject({ isBusy: false, connectionStatus: 'stopped', connectionError: 'Connection error: websocket error' })
})

// A NEW EFFORT THE AGENT CANNOT TAKE IN PLACE never cuts off a turn (Brett,
// 2026-10-29): in place when it can; otherwise the session ends when the turn
// finishes, and the next message starts it with the new effort.
describe('switching effort', () => {
  // Saved on the project's server first (2026-10-29); the stub stands in for it.
  let save
  const ui = () => <SessionView projectId="home-server:lab" serverUrl="http://home-server:3001" sessionType="codex" updateProjectState={() => {}} onSaveSettings={save} />
  beforeEach(() => { mockSaid.length = 0; save = jest.fn(async () => ({ ok: true })) })

  it('is saved on the server, as the effort', async () => {
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => true) })
    render(ui())
    await act(async () => { await mockProps.onEffortChange('high') })
    expect(save).toHaveBeenCalledWith({ effort: 'high' })
  })

  it('not saved: nothing changes, and it says why', async () => {
    save = jest.fn(async () => ({ ok: false, error: 'server unreachable' }))
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => true) })
    render(ui())
    await act(async () => { await mockProps.onEffortChange('high') })
    expect(mockHook.applyLive).not.toHaveBeenCalled()
    expect(mockHook.stopSession).not.toHaveBeenCalled()
    expect(mockSaid.pop()).toBe('Could not change to high effort: server unreachable')
  })

  it('in place when the agent can: no restart', async () => {
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => true) })
    render(ui())
    await act(async () => { await mockProps.onEffortChange('high') })
    expect(mockHook.applyLive).toHaveBeenCalledWith('effort', 'high')
    expect(mockHook.stopSession).not.toHaveBeenCalled()
    expect(mockSaid.pop()).toMatch(/^Now .* at high.$/)
  })

  it('mid-turn and not in place: the turn finishes first, then the session ends for the next message', async () => {
    mockHook = base({ sessionState: 'streaming', isStreaming: true, applyLive: jest.fn(async () => false) })
    const { rerender } = render(ui())
    await act(async () => { await mockProps.onEffortChange('high') })
    expect(mockHook.stopSession).not.toHaveBeenCalled()
    expect(mockSaid.pop()).toMatch(/at high. It switches when this turn finishes.$/)
    const stop = mockHook.stopSession
    mockHook = base({ sessionState: 'ready', isStreaming: false, stopSession: stop })
    await act(async () => { rerender(ui()) })
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('idle and not in place: the session restarts with it on the next message', async () => {
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => false) })
    render(ui())
    await act(async () => { await mockProps.onEffortChange('low') })
    expect(mockHook.stopSession).toHaveBeenCalledTimes(1)
    expect(mockSaid.pop()).toMatch(/at low. The session restarts with it on your next message.$/)
  })
})

// A NEW MODEL goes the same way as effort (#84): in place when the agent takes
// it, else the session restarts with it. It used to restart every time.
describe('switching model', () => {
  let save
  const ui = () => <SessionView projectId="home-server:lab" serverUrl="http://home-server:3001" sessionType="claude" updateProjectState={() => {}} onSaveSettings={save} />
  beforeEach(() => { mockSaid.length = 0; save = jest.fn(async () => ({ ok: true })) })

  it('in place when the agent can: no restart', async () => {
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => true) })
    render(ui())
    await act(async () => { await mockProps.onModelChange('claude-sonnet-5-5') })
    expect(save).toHaveBeenCalledWith({ model: 'claude-sonnet-5-5' })
    expect(mockHook.applyLive).toHaveBeenCalledWith('model', 'claude-sonnet-5-5')
    expect(mockHook.stopSession).not.toHaveBeenCalled()
    expect(mockSaid.pop()).toMatch(/^Now .*\.$/)
  })

  it('not in place: the session restarts with it', async () => {
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => false) })
    render(ui())
    await act(async () => { await mockProps.onModelChange('claude-sonnet-5-5') })
    expect(mockHook.stopSession).toHaveBeenCalledTimes(1)
    expect(mockSaid.pop()).toMatch(/The session restarts with it on your next message.$/)
  })

  it('the server put effort back to Default: the running session takes both, and nothing is stopped (#164)', async () => {
    save = jest.fn(async () => ({ ok: true, effort_cleared: true }))
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => true) })
    render(ui())
    await act(async () => { await mockProps.onModelChange('claude-sonnet-5-5') })
    expect(mockHook.applyLive.mock.calls).toEqual([['effort', 'default'], ['model', 'claude-sonnet-5-5']])
    expect(mockHook.stopSession).not.toHaveBeenCalled()
  })

  it('the server put effort back to Default and the agent cannot take that: restarts, so the session takes both', async () => {
    save = jest.fn(async () => ({ ok: true, effort_cleared: true }))
    mockHook = base({ sessionState: 'ready', applyLive: jest.fn(async () => false) })
    render(ui())
    await act(async () => { await mockProps.onModelChange('claude-sonnet-5-5') })
    expect(mockHook.applyLive.mock.calls).toEqual([['effort', 'default']])
    expect(mockHook.stopSession).toHaveBeenCalledTimes(1)
  })
})
