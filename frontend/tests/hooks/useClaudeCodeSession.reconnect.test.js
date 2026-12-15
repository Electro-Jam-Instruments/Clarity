/**
 * useClaudeCodeSession - Disconnect, then Reconnect, Stop, Resume and a send
 * (Brett, 2026-11-18). On 0.8.21 he chose Disconnect, left the page open
 * overnight, chose Reconnect (it did nothing), Stop, then Resume, and sent
 * "are you here": the server had resumed the session and answered, and the
 * page never showed a word of it until a refresh.
 *
 * Causes, each pinned here:
 *  - Reconnect needed a session id saved in sessionStorage, which the shared
 *    hook never saves for a session another page started; a saved one is
 *    stale after a server restart ("Session not found").
 *  - Rooms were marked joined before the server answered and never unmarked,
 *    so a later join skipped the project.
 *  - Resume, New, Stop and a send on a Disconnected project did not join its
 *    room again, so the output the server sent was dropped by this page.
 *
 * Same socket mock as useClaudeCodeSession.history.test.js; each test names its
 * own server (the hook keeps a module-level socket pool).
 */
import { renderHook, act } from '@testing-library/react'

let lastSocket = null
function makeSocket() {
  const handlers = {}
  const sock = {
    id: 'sock-' + Math.random().toString(36).slice(2),
    _handlers: handlers,
    io: { on: jest.fn() },
    connected: false,
    on: jest.fn((event, handler) => {
      const all = [...(handlers[event]?.all || []), handler]
      handlers[event] = Object.assign((...args) => all.forEach(h => h(...args)), { all })
    }),
    once: jest.fn(),
    off: jest.fn(),
    emit: jest.fn(),
    connect: jest.fn(function () { this.connected = true }),
    disconnect: jest.fn(function () { this.connected = false })
  }
  lastSocket = sock
  return sock
}

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), setActiveSession: jest.fn(), clear: jest.fn(), resetForNewTurn: jest.fn() }))

import { io } from 'socket.io-client'
import * as hookModule from '../../src/hooks/useClaudeCodeSession.js'
import { loadQueue } from '../../src/services/loadQueue.js'

const { useClaudeCodeSession } = hookModule

beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  io.mockImplementation(() => makeSocket())
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})
afterEach(() => loadQueue.abort(() => true))

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const emitted = (event) => lastSocket.emit.mock.calls.filter(c => c[0] === event)
const joins = () => emitted('join-project').map(c => c[1])

/**
 * The server, as handlers.js answers: join-project announces a running
 * session (session-started) before history-loaded and its ack; a session id
 * the server no longer has fails join-session ("Session not found").
 * running: the session id running now, or null.
 */
function serve(project, running) {
  lastSocket.emit.mockImplementation((event, data, ack) => {
    if (event === 'join-project' && data.project_id === project) {
      queueMicrotask(() => act(() => {
        if (running) lastSocket._handlers['session-started']({ project_id: project, session_id: running })
        lastSocket._handlers['history-loaded']({ project_id: project, count: 0, working: false })
        ack?.({ success: true, session_id: running })
      }))
    }
    if (event === 'join-session') queueMicrotask(() => ack?.({ success: false, error: `Session not found: ${data.session_id}` }))
    if (event === 'start-session') queueMicrotask(() => ack?.({ success: true, session: { session_id: 'new-1', project_id: project } }))
    if (event === 'stop-session') queueMicrotask(() => ack?.({ success: true }))
    if (event === 'send-input') queueMicrotask(() => ack?.({ success: true }))
  })
}

/** A page following project a on server sid, its session s1 running and shown; then Disconnect. */
async function disconnectedPage(sid) {
  const serverUrl = `http://${sid}:3001`
  const key = `${sid}:a`
  const hook = renderHook(() => useClaudeCodeSession(serverUrl, null, null, key))
  act(() => { hook.result.current.joinProjectRoom(key, sid, '/work/a') })
  serve('a', 's1')
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await flush(); await flush()
  expect(hook.result.current.allProjectStates[key].sessionStatus).toBe('active')
  act(() => { hook.result.current.disconnectSession(key) })
  expect(hook.result.current.allProjectStates[key].isDisconnected).toBe(true)
  expect(emitted('leave-project')).toHaveLength(1)
  lastSocket.emit.mockClear()
  return { hook, key, serverUrl }
}

const stateOf = (hook, key) => hook.result.current.allProjectStates[key]

describe('Reconnect rejoins by project - no saved session id', () => {
  it('with NO saved id (a session another page started): joins the room with its history, and is running', async () => {
    const { hook, key } = await disconnectedPage('rn1')
    let result
    await act(async () => { result = await hook.result.current.reconnectSession(key) })
    expect(result).toEqual({ success: true, running: true, session_id: 's1' })
    expect(joins()).toEqual([{ project_id: 'a', with_history: true }])
    expect(emitted('join-session')).toEqual([])
    expect(stateOf(hook, key).sessionStatus).toBe('active')
    expect(stateOf(hook, key).isDisconnected).toBe(false)
  })

  it('with a STALE saved id (the server restarted; the session ended): stopped, never Error with a raw id', async () => {
    const { hook, key } = await disconnectedPage('rn2')
    sessionStorage.setItem(`claudeSessionId_${key}`, 'stale-uuid')
    serve('a', null)
    let result
    await act(async () => { result = await hook.result.current.reconnectSession(key) })
    expect(emitted('join-session')).toEqual([])
    expect(result).toEqual({ success: true, running: false, session_id: null })
    expect(stateOf(hook, key).sessionStatus).toBe('idle')
    expect(stateOf(hook, key).isDisconnected).toBe(false)
    expect(stateOf(hook, key).sessionError).toBeNull()
  })
})

describe('room membership is what the server answered', () => {
  async function followedPage(sid) {
    const serverUrl = `http://${sid}:3001`
    const key = `${sid}:a`
    const hook = renderHook(() => useClaudeCodeSession(serverUrl, null, null, null))
    act(() => { hook.result.current.joinProjectRoom(key, sid, '/work/a') })
    lastSocket.connected = true
    act(() => { lastSocket._handlers.connect() })
    await flush()
    return { hook, key, serverUrl }
  }

  it('a FAILED join leaves the room unjoined: the next join really joins', async () => {
    const { hook, key, serverUrl } = await followedPage('rm1')
    expect(joins()).toHaveLength(1)
    act(() => { emitted('join-project')[0][2]({ success: false, error: 'history unreadable' }) })
    await flush()
    act(() => { hook.result.current.joinProjectRoom(key, 'rm1', '/work/a') })
    await flush()
    expect(joins()).toHaveLength(2)
  })

  it('a SOCKET DISCONNECT leaves no room joined: a join while it is down waits for the connection', async () => {
    const { hook, key, serverUrl } = await followedPage('rm2')
    act(() => { lastSocket._handlers['history-loaded']({ project_id: 'a', count: 0 }); emitted('join-project')[0][2]({ success: true, session_id: null }) })
    await flush()
    act(() => { lastSocket.connected = false; lastSocket._handlers.disconnect('transport close') })
    act(() => { hook.result.current.joinProjectRoom(key, 'rm2', '/work/a') })
    await flush()
    expect(loadQueue.stateOf(key)).toBe('loading')   // asked again, not skipped as joined: its join, with its messages, is on its way
  })
})

describe('Resume from a Disconnected row', () => {
  it('a session still running: joins the room again and attaches - no "Session busy", no second session', async () => {
    const { hook, key } = await disconnectedPage('rs1')
    let result
    await act(async () => { result = await hook.result.current.startSession('/work/a', 'Resuming', 'resume', key) })
    expect(result).toEqual({ success: true, attached: true })
    expect(joins()).toEqual([{ project_id: 'a', with_history: true }])
    expect(emitted('start-session')).toEqual([])
    expect(stateOf(hook, key).sessionStatus).toBe('active')
    expect(stateOf(hook, key).sessionError).toBeNull()
  })

  it('a session that ended while away: joins the room, then starts one there', async () => {
    const { hook, key } = await disconnectedPage('rs2')
    serve('a', null)
    let result
    await act(async () => { result = await hook.result.current.startSession('/work/a', 'Resuming', 'resume', key) })
    expect(result.success).toBe(true)
    expect(lastSocket.emit.mock.calls.map(c => c[0]).filter(e => e !== 'leave-project')).toEqual(['join-project', 'start-session'])
  })
})

describe('a send while Disconnected', () => {
  it('joins the room first, then sends: the reply is taken', async () => {
    const { hook, key } = await disconnectedPage('sd1')
    let result
    await act(async () => { result = await hook.result.current.sendInput('are you here', 's1', key) })
    expect(result.success).toBe(true)
    expect(lastSocket.emit.mock.calls.map(c => c[0])).toEqual(['join-project', 'send-input'])
    act(() => {
      lastSocket._handlers['session-output']({ type: 'assistant', project_id: 'a', session_id: 's1', message: { role: 'assistant', content: [{ type: 'text', text: 'Yes, here.' }] } })
    })
    expect(JSON.stringify(stateOf(hook, key).messages)).toContain('Yes, here.')
  })

  it('to a session that ended while away: refused, and said why', async () => {
    const { hook, key } = await disconnectedPage('sd2')
    serve('a', null)
    let result
    await act(async () => { result = await hook.result.current.sendInput('are you here', 's1', key) })
    expect(result).toEqual({ success: false, error: hookModule.NOT_SENT_STOPPED })
    expect(emitted('send-input')).toEqual([])
    expect(stateOf(hook, key).sessionError).toBe(hookModule.NOT_SENT_STOPPED)
  })
})

describe('Stop answers with what the server said', () => {
  it('from Disconnected: joins again, then stops the session the server runs now', async () => {
    const { hook, key } = await disconnectedPage('st1')
    serve('a', 's2')   // restarted meanwhile: a different id
    let result
    await act(async () => { result = await hook.result.current.stopSession(key) })
    expect(result).toEqual({ success: true })
    expect(emitted('stop-session').map(c => c[1])).toEqual([{ session_id: 's2' }])
    expect(stateOf(hook, key).sessionStatus).toBe('idle')
  })

  it('a stop the server refuses resolves as a failure', async () => {
    const { hook, key } = await disconnectedPage('st2')
    await act(async () => { await hook.result.current.reconnectSession(key) })
    lastSocket.emit.mockImplementation((event, data, ack) => { if (event === 'stop-session') queueMicrotask(() => ack({ success: false, error: 'it would not stop' })) })
    let result
    await act(async () => { result = await hook.result.current.stopSession(key) })
    expect(result).toEqual({ success: false, error: 'it would not stop' })
  })
})
