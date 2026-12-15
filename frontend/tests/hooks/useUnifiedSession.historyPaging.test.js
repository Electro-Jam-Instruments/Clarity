/**
 * useUnifiedSession (Codex, Grok, Copilot) - OLDER HISTORY, A PAGE AT A TIME.
 * Codex "SongSketch" sent all 2000 entries, about 1.9 MB,
 * at every open over a slow link. What this protects:
 *   - the join's first page is shown, and where it sits is kept;
 *   - loadOlder asks for the page before it and puts it ABOVE, as history
 *     (never said, never copied to the box);
 *   - an answer for a list that has since changed is dropped: nothing twice;
 *   - at the oldest, there is nothing more to ask for.
 * The server here pages a real Codex history (400 entries, words replaced).
 */
import { renderHook, act } from '@testing-library/react'

const LONG = require('../../../clarity-server/tests/fixtures/codex-long-history.json').events
const { rowKind } = require('../../../shared/utils/rowKinds.js')
// The rows before a place, by kind, as the server counts them.
const countsBefore = (n) => LONG.slice(0, n).reduce((c, e) => ({ ...c, [rowKind(e)]: (c[rowKind(e)] || 0) + 1 }), {})

let sockets = []
function makeSocket() {
  const all = {}
  const sock = {
    connected: false,
    io: { on: jest.fn(), off: jest.fn() },
    on: jest.fn((event, fn) => { (all[event] = all[event] || []).push(fn) }),
    off: jest.fn((event, fn) => { all[event] = (all[event] || []).filter(h => h !== fn) }),
    emit: jest.fn(),
    // socket.io's emitWithAck: the server's answer (the emit's ack) resolves it;
    // a disconnect rejects it, as socket.io's _clearAcks does (drop below).
    _acks: new Set(),
    emitWithAck: jest.fn(function (event, ...args) {
      return new Promise((resolve, reject) => {
        const ack = (answer) => { this._acks.delete(ack); resolve(answer) }
        ack.reject = reject
        this._acks.add(ack)
        this.emit(event, ...args, ack)
      })
    }),
    drop(reason) {
      this.connected = false
      this.fire('disconnect', reason)
      for (const ack of [...this._acks]) { this._acks.delete(ack); ack.reject(new Error('socket has been disconnected')) }
    },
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

// The server's pages, read from the end as it reads them (lib/historyCap.js).
const page = (before = LONG.length, limit = 50) => {
  const from = Math.max(0, before - limit)
  return { events: LONG.slice(from, before).map(e => ({ ...e, is_history: true })), start: from, older: from, older_counts: countsBefore(from), total: LONG.length }
}
// get-history answers wait here until a test lets them go.
let held = []
function answering(sock) {
  sock.emit.mockImplementation((event, data, ack) => {
    if (event === 'unified:join-project') {
      const first = page()
      queueMicrotask(() => ack({ ok: true, running: true, session_id: 'codex-1', buffered_events: first.events, start: first.start, older: first.older, older_counts: first.older_counts, total: first.total }))
    }
    if (event === 'unified:get-history') held.push(() => ack({ ok: true, ...page(data.before, data.limit) }))
    // A reconnect's join-session, and a start that attaches: the newest page too.
    if (event === 'unified:join-session') {
      const { events, ...at } = page()
      queueMicrotask(() => ack({ ok: true, running: true, buffered_events: events, ...at, working: false }))
    }
    if (event === 'unified:start-session') {
      const { events, ...at } = page()
      queueMicrotask(() => ack({ ok: true, session_id: 'codex-1', session_type: 'codex', attached: true, already_running: true, buffered_events: events, ...at }))
    }
  })
}

beforeEach(() => {
  sockets = []
  held = []
  __resetUnifiedSocketRegistry()
  io.mockImplementation(() => { const s = makeSocket(); answering(s); return s })
})
afterEach(() => loadQueue.abort(() => true))

async function openView(project) {
  const hook = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3002', project_id: project, session_type: 'codex' }))
  await flush()
  act(() => { last().connected = true; last().fire('connect') })
  await flush(); await flush()
  return hook
}
const asks = () => last().emit.mock.calls.filter(c => c[0] === 'unified:get-history').map(c => c[1])

it('opens with the newest 50 of 400, and says how many are older', async () => {
  const { result } = await openView('pg1')
  expect(result.current.messages).toHaveLength(50)
  expect(result.current.messages[49].id).toBe(LONG[399].id)
  expect(result.current.older_counts).toEqual(countsBefore(350))
  expect(typeof result.current.loadOlder).toBe('function')
})

it('loadOlder puts the page before it ABOVE, as history; asked twice at once, it goes in once', async () => {
  const { result } = await openView('pg2')
  let a, b
  act(() => { a = result.current.loadOlder(); b = result.current.loadOlder() })
  expect(asks()).toEqual([{ project_id: 'pg2', before: 350, limit: 50 }, { project_id: 'pg2', before: 350, limit: 50 }])
  await act(async () => { held.forEach(go => go()); await a; await b })
  const shown = result.current.messages
  expect(shown).toHaveLength(100)
  expect(shown.map(m => m.timestamp)).toEqual(LONG.slice(300).map(e => e.timestamp))
  expect(shown.slice(0, 50).every(m => m.is_history === true && m.context.includes('history'))).toBe(true)
  expect(result.current.older_counts).toEqual(countsBefore(300))
})

it('walks back to the oldest, every entry once, then has nothing more to ask for', async () => {
  const { result } = await openView('pg3')
  for (let i = 0; i < 7; i++) {
    let p
    act(() => { p = result.current.loadOlder() })
    await act(async () => { held.shift()(); await p })
  }
  expect(result.current.messages.map(m => m.timestamp)).toEqual(LONG.map(e => e.timestamp))
  expect(result.current.older_counts).toEqual({})
  expect(result.current.loadOlder).toBeNull()
})

it('a page that lands after the list was cleared is dropped - nothing comes back', async () => {
  const { result } = await openView('pg4')
  let p
  act(() => { p = result.current.loadOlder() })
  act(() => { result.current.clearMessages() })
  await act(async () => { held.forEach(go => go()); await p })
  expect(result.current.messages).toEqual([])
  expect(result.current.older_counts).toBeNull()
})

it('a join-session answer (a reconnect) is the newest page, and its place is kept for the older ones', async () => {
  const { result } = await openView('pg5')
  act(() => { result.current.clearMessages() })
  expect(result.current.older_counts).toBeNull()
  await act(async () => { await result.current.joinSession() })
  expect(result.current.messages).toHaveLength(50)
  expect(result.current.messages.every(m => m.is_history === true)).toBe(true)
  expect(result.current.older_counts).toEqual(countsBefore(350))
  expect(typeof result.current.loadOlder).toBe('function')
})

it('a start that attaches to a running session shows its newest page, and its place is kept', async () => {
  const { result } = await openView('pg6')
  act(() => { result.current.clearMessages() })
  await act(async () => { await result.current.startSession({ resume: true }) })
  expect(result.current.messages).toHaveLength(50)
  expect(result.current.older_counts).toEqual(countsBefore(350))
  expect(typeof result.current.loadOlder).toBe('function')
})

// the connection drops while an older page is on its way - the ask ends
// (false: not had) instead of waiting for good, and asked again once connected, it comes.
it('a disconnect while an older page is on its way ends the request; asked again once reconnected, it comes', async () => {
  const { result } = await openView('pg7')
  let lost
  act(() => { lost = result.current.loadOlder() })
  act(() => { last().drop('ping timeout') })
  const settled = await Promise.race([lost, new Promise(r => setTimeout(() => r('still waiting'), 0))])
  expect(settled).toBe(false)
  held = []
  act(() => { last().connected = true; last().fire('connect') })
  await flush(); await flush()
  let again
  act(() => { again = result.current.loadOlder() })
  await act(async () => { held.forEach(go => go()); await again })
  expect(await again).toBe(true)
  expect(result.current.messages).toHaveLength(100)
})
