/**
 * useUnifiedSession (Codex, Grok, Copilot) - Disconnect, then Reconnect and
 * Stop (Brett, 2026-11-18). Reconnect answers once the server has said what
 * is running; a session that ended while away shows as stopped, never as
 * "Disconnected, session running"; Stop answers with the server's ack, and
 * from Disconnected comes back first rather than skipping the stop.
 *
 * The real load queue: each ask resolves with its own answer.
 */
import { renderHook, act } from '@testing-library/react'

let sockets = []
function makeSocket() {
  const all = {}
  const sock = {
    connected: false,
    io: { on: jest.fn(), off: jest.fn() },
    on: jest.fn((event, fn) => { (all[event] = all[event] || []).push(fn) }),
    off: jest.fn((event, fn) => { all[event] = (all[event] || []).filter(h => h !== fn) }),
    emit: jest.fn(),
    removeAllListeners: jest.fn(),
    disconnect: jest.fn(function () { this.connected = false }),
    fire(event, ...args) { for (const fn of [...(all[event] || [])]) fn(...args) }
  }
  sockets.push(sock)
  return sock
}
jest.mock('socket.io-client', () => ({ io: jest.fn() }))

import { io } from 'socket.io-client'
import { useUnifiedSession, __resetUnifiedSocketRegistry } from '../../src/hooks/useUnifiedSession.js'
import { loadQueue } from '../../src/services/loadQueue.js'

const last = () => sockets[sockets.length - 1]
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

// The server: what runs for the project (null: nothing), and the stop's answer.
let running = 'codex-1'
let stopAnswer = { ok: true, stopped: true }
function answering(sock) {
  sock.emit.mockImplementation((event, data, ack) => {
    if (event === 'unified:join-project') queueMicrotask(() => ack(running ? { ok: true, running: true, session_id: running, buffered_events: [] } : { ok: true, running: false }))
    if (event === 'unified:stop-session') queueMicrotask(() => ack(stopAnswer))
  })
}

beforeEach(() => {
  sockets = []
  running = 'codex-1'
  stopAnswer = { ok: true, stopped: true }
  __resetUnifiedSocketRegistry()
  io.mockImplementation(() => { const s = makeSocket(); answering(s); return s })
})
afterEach(() => loadQueue.abort(() => true))

async function disconnectedView(project) {
  const hook = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: project, session_type: 'codex' }))
  await flush()
  act(() => { last().connected = true; last().fire('connect') })
  await flush(); await flush()
  expect(hook.result.current.viewState).toBe('active')
  act(() => { hook.result.current.disconnect() })
  expect(hook.result.current.viewState).toBe('disconnected')
  return hook
}

// A new socket comes up for the reconnect: its 'connect' asks in turn.
const comeUp = async () => { await flush(); act(() => { last().connected = true; last().fire('connect') }); await flush() }

it('Reconnect answers once the server has said: the session is running', async () => {
  const hook = await disconnectedView('acp-r1')
  let result
  await act(async () => { const p = hook.result.current.reconnect(); await comeUp(); result = await p })
  expect(result).toEqual({ success: true, running: true })
  expect(hook.result.current.viewState).toBe('active')
})

it('a session that ended while away shows as stopped after Reconnect - not "Disconnected, session running"', async () => {
  const hook = await disconnectedView('acp-r2')
  running = null
  let result
  await act(async () => { const p = hook.result.current.reconnect(); await comeUp(); result = await p })
  expect(result).toEqual({ success: true, running: false })
  expect(hook.result.current.viewState).toBe('idle')
})

it('Stop from Disconnected comes back first and resolves with the server\'s answer', async () => {
  const hook = await disconnectedView('acp-s1')
  let result
  await act(async () => { const p = hook.result.current.stopSession(); await comeUp(); result = await p })
  expect(result).toEqual({ success: true })
  expect(last().emit.mock.calls.filter(c => c[0] === 'unified:stop-session').map(c => c[1])).toEqual([{ session_id: 'codex-1' }])
})

it('a stop the server does not confirm resolves as a failure', async () => {
  const hook = await disconnectedView('acp-s2')
  await act(async () => { const p = hook.result.current.reconnect(); await comeUp(); await p })
  stopAnswer = { ok: false, error: 'it would not stop' }
  let result
  await act(async () => { result = await hook.result.current.stopSession() })
  expect(result).toEqual({ success: false, error: 'it would not stop' })
})

// Issue 154: the page's connection dropped while its sessions were loading. The
// one whose turn it was asked again; those still waiting had no connection of
// their own to ask from, and said "Connecting" until the page was reloaded.
it('a session still waiting its turn as the connection drops is asked for once the server is back', async () => {
  const url = 'http://localhost:3001'
  loadQueue.setOrder(['SongSketch', 'GardenApp'])   // the rail's order, as the page gives it
  const first = renderHook(() => useUnifiedSession({ serverUrl: url, project_id: 'SongSketch', session_type: 'codex' }))
  const second = renderHook(() => useUnifiedSession({ serverUrl: url, project_id: 'GardenApp', session_type: 'codex' }))
  await flush()
  expect(loadQueue.getSnapshot()).toEqual({ 'SongSketch': 'loading', 'GardenApp': 'connecting' })
  expect(sockets).toHaveLength(1)

  // The drop, as useServerConnections and the first session's socket tell it.
  act(() => { loadQueue.abort(() => true); last().fire('disconnect', 'io client disconnect') })
  expect(loadQueue.getSnapshot()).toEqual({})

  act(() => { sockets[0].connected = true; sockets[0].fire('connect') })
  await flush(); await flush()
  expect(first.result.current.viewState).toBe('active')
  expect(sockets).toHaveLength(2)   // the second session's own connection
  act(() => { last().connected = true; last().fire('connect') })
  await flush()
  expect(second.result.current.viewState).toBe('active')
  expect(loadQueue.getSnapshot()).toEqual({})
})

it('a session the user disconnected stays disconnected when the server connects', async () => {
  const hook = await disconnectedView('acp-w3')
  const before = sockets.length
  act(() => { window.dispatchEvent(new CustomEvent('clarity-server-socket-connected', { detail: { serverUrl: 'http://localhost:3001' } })) })
  await flush()
  expect(sockets).toHaveLength(before)
  expect(hook.result.current.viewState).toBe('disconnected')
})
