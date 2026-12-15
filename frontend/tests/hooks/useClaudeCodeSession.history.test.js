/**
 * useClaudeCodeSession - one join at a time (services/loadQueue.js): the next
 * goes when the one before has answered (the join's ack, after its
 * history-loaded); a failed answer moves on too; a disconnect ends that
 * server's joins.
 * The page joins every project, and EVERY join asks for its session's newest
 * page (with_history; Brett, 2026-11-19), so a session is ready before it is
 * visited: the project on screen first, then rail order. Visiting a loaded
 * session asks for nothing more. The server sends the page as one
 * session-history message, taken event by event as history - silent, as every
 * replay is.
 *
 * Same socket mock as useClaudeCodeSession.forget.test.js; each test uses its
 * own server URL (the hook keeps a module-level socket pool).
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
    // Every handler for an event runs ('disconnect' has more than one).
    on: jest.fn((event, handler) => {
      const all = [...(handlers[event]?.all || []), handler]
      handlers[event] = Object.assign((...args) => all.forEach(h => h(...args)), { all })
    }),
    _once: {},
    once: jest.fn(function (event, handler) { (this._once[event] = this._once[event] || []).push(handler) }),
    off: jest.fn(),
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
    connect: jest.fn(function () { this.connected = true }),
    disconnect: jest.fn(function () { this.connected = false })
  }
  lastSocket = sock
  return sock
}

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), setActiveSession: jest.fn(), clear: jest.fn(), resetForNewTurn: jest.fn() }))

import { io } from 'socket.io-client'
import { announce } from '../../src/services/liveRegion'
import { useClaudeCodeSession } from '../../src/hooks/useClaudeCodeSession.js'
import { loadQueue } from '../../src/services/loadQueue.js'

beforeEach(() => {
  jest.clearAllMocks()
  io.mockImplementation(() => makeSocket())
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})

const joins = () => lastSocket.emit.mock.calls.filter(c => c[0] === 'join-project').map(c => c[1])
// The queue picks at the end of a task.
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
// The server's answer to the latest join of a project: history-loaded, then the join's ack.
const answer = async (id, ack = { success: true }) => {
  const call = lastSocket.emit.mock.calls.filter(c => c[0] === 'join-project' && c[1].project_id === id).pop()
  act(() => {
    if (ack.success) lastSocket._handlers['history-loaded']({ project_id: id, count: 0, working: false })
    call?.[2]?.(ack)
  })
  await flush()
}
// The queue is the page's one; nothing a test left in it may hold the next.
afterEach(() => { loadQueue.abort(() => true); loadQueue.setFront(null); loadQueue.setOrder([]) })

// Joined rooms are module-level too: each test names its own server (sid).
async function joinedPage(sid, active = null) {
  const serverUrl = `http://${sid}:3001`
  const hook = renderHook(({ active }) => useClaudeCodeSession(serverUrl, null, null, active), { initialProps: { active } })
  act(() => {
    hook.result.current.joinProjectRoom(`${sid}:a`, sid, '/work/a')
    hook.result.current.joinProjectRoom(`${sid}:b`, sid, '/work/b')
  })
  await flush()
  expect(joins()).toEqual([])            // the socket is not up: the joins wait
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await flush()
  return hook
}

it('one join at a time: the next goes when the one before has answered', async () => {
  await joinedPage('hq')
  expect(joins()).toEqual([{ project_id: 'a', with_history: true }])
  await answer('b')                        // not the one asked: nothing moves
  expect(joins()).toHaveLength(1)
  await answer('a')
  expect(joins()).toEqual([{ project_id: 'a', with_history: true }, { project_id: 'b', with_history: true }])
  expect(loadQueue.getSnapshot()).toEqual({ 'hq:b': 'loading' })
  await answer('b')
  expect(loadQueue.getSnapshot()).toEqual({})
})

it('a join answered with a failure moves the queue on, and its row says Error - not Connecting for good', async () => {
  await joinedPage('hf')
  await answer('a', { success: false, error: 'history unreadable' })
  expect(joins().map(j => j.project_id)).toEqual(['a', 'b'])
  expect(loadQueue.getSnapshot()).toEqual({ 'hf:a': 'error', 'hf:b': 'loading' })
  await answer('b')
  expect(loadQueue.getSnapshot()).toEqual({ 'hf:a': 'error' })
})

it("history-loaded alone does not move the queue: the join's ack does", async () => {
  await joinedPage('hg')
  act(() => { lastSocket._handlers['history-loaded']({ project_id: 'a', count: 0, working: false }) })
  await flush()
  expect(joins()).toHaveLength(1)
})

it('a disconnect mid-queue ends that server\'s joins; the reconnect asks for all of them again', async () => {
  await joinedPage('hr')
  expect(joins()).toHaveLength(1)
  act(() => { lastSocket.connected = false; lastSocket._handlers.disconnect('transport close') })
  expect(loadQueue.getSnapshot()).toEqual({})
  lastSocket.emit.mockClear()
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await flush()
  expect(joins()).toEqual([{ project_id: 'a', with_history: true }])
  await answer('a')
  expect(joins().map(j => j.project_id)).toEqual(['a', 'b'])
})

it('every session loads its newest page in the background; visiting one, and revisiting it, asks for nothing more', async () => {
  const { rerender } = await joinedPage('ha')
  expect(loadQueue.stateOf('ha:a')).toBe('loading')   // not on screen, and still with its messages
  await answer('a')
  await answer('b')
  expect(joins()).toEqual([{ project_id: 'a', with_history: true }, { project_id: 'b', with_history: true }])

  // Loaded: visiting it is instant - no join, no history request.
  rerender({ active: 'ha:b' })
  await flush()
  expect(joins()).toHaveLength(2)
  expect(loadQueue.getSnapshot()).toEqual({})
  // A revisit does not re-request either.
  rerender({ active: 'ha:a' })
  await flush()
  rerender({ active: 'ha:b' })
  await flush()
  expect(lastSocket.emit.mock.calls.filter(c => c[0] === 'join-project' || c[0] === 'get-history')).toHaveLength(2)
  // A reconnect rejoins every session with its newest page, in order.
  lastSocket.emit.mockClear()
  act(() => { lastSocket.connected = false; lastSocket._handlers.disconnect('transport close') })
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await flush()
  await answer('a')
  expect(joins()).toEqual([{ project_id: 'a', with_history: true }, { project_id: 'b', with_history: true }])
})

it('the project on screen at load goes first, then the rest in order, each with its newest page', async () => {
  loadQueue.setFront('hb:b')              // the page's front is the session on screen (AppWithSidebar)
  await joinedPage('hb', 'hb:b')
  expect(joins()).toEqual([{ project_id: 'b', with_history: true }])
  await answer('b')
  expect(joins()).toEqual([{ project_id: 'b', with_history: true }, { project_id: 'a', with_history: true }])
})

it('visiting a session still waiting its turn moves it to the front, with no second join', async () => {
  const sid = 'hv'
  const serverUrl = `http://${sid}:3001`
  const hook = renderHook(({ active }) => useClaudeCodeSession(serverUrl, null, null, active), { initialProps: { active: null } })
  act(() => {
    for (const p of ['a', 'b', 'c']) hook.result.current.joinProjectRoom(`${sid}:${p}`, sid, `/work/${p}`)
  })
  loadQueue.setOrder([`${sid}:a`, `${sid}:b`, `${sid}:c`])
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await flush()
  expect(joins().map(j => j.project_id)).toEqual(['a'])
  loadQueue.setFront(`${sid}:c`)          // Enter on c (AppWithSidebar sets the front)
  hook.rerender({ active: `${sid}:c` })
  await flush()
  await answer('a')
  await answer('c')
  await answer('b')
  expect(joins()).toEqual(['a', 'c', 'b'].map(project_id => ({ project_id, with_history: true })))
})

it('the folder comes with the project list: no request per project', async () => {
  const { result } = await joinedPage('hc')
  expect(global.fetch.mock.calls.map(c => c[0]).filter(u => u.includes('/api/projects/'))).toEqual([])
  expect(result.current.allProjectStates['hc:a'].currentWorkingDir).toBe('/work/a')
})

it('one session-history message becomes the transcript, as history, and nothing is said', async () => {
  const { result, rerender } = await joinedPage('hd')
  rerender({ active: 'hd:a' })
  const reply = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, project_id: 'a', is_history: true })
  act(() => { lastSocket._handlers['session-history']({ project_id: 'a', events: [reply('First answer.'), reply('Second answer.')] }) })
  await answer('a')
  const messages = result.current.allProjectStates['hd:a'].messages
  expect(messages.map(m => m.text_content)).toEqual(['First answer.', 'Second answer.'])
  expect(messages.every(m => m.is_history === true)).toBe(true)
  expect(announce).not.toHaveBeenCalled()
})

it('the session answering marks its status known, so the rail stops going by the project list', async () => {
  const { result } = await joinedPage('he')
  expect(result.current.allProjectStates['he:a'].status_known).toBe(false)
  await answer('a')
  expect(result.current.allProjectStates['he:a'].status_known).toBe(true)
  expect(result.current.allProjectStates['he:b'].status_known).toBe(false)
})

// OLDER HISTORY, A PAGE AT A TIME: the join's session-history is only the
// newest page, and says where it sits; loadOlderHistory asks for the page before
// it and puts it ABOVE - as history, so nothing is said - once, however often asked.
it('a long session: the newest page, then older pages above on request - history, nothing said, nothing twice', async () => {
  const { result, rerender } = await joinedPage('hp')
  rerender({ active: 'hp:a' })
  await flush()
  const reply = (n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Answer ${n}.` }] }, project_id: 'a', is_history: true })
  const all = Array.from({ length: 120 }, (_, n) => reply(n))
  const words = (from) => all.slice(from).map((_, i) => `Answer ${from + i}.`)
  const state = () => result.current.allProjectStates['hp:a']
  act(() => { lastSocket._handlers['session-history']({ project_id: 'a', events: all.slice(70), start: 70, older: 70, older_counts: { always: 70 }, total: 120 }) })
  await answer('a')
  expect(state().messages.map(m => m.text_content)).toEqual(words(70))
  expect(state().history_page).toEqual({ start: 70, older: 70, older_counts: { always: 70 } })

  let first, second
  act(() => { first = result.current.loadOlderHistory('hp:a'); second = result.current.loadOlderHistory('hp:a') })
  const asks = lastSocket.emit.mock.calls.filter(c => c[0] === 'get-history')
  expect(asks.map(c => c[1])).toEqual([{ project_id: 'a', before: 70, limit: 50 }, { project_id: 'a', before: 70, limit: 50 }])
  const older = { success: true, project_id: 'a', events: all.slice(20, 70), start: 20, older: 20, older_counts: { always: 20 }, total: 120 }
  await act(async () => { asks.forEach(c => c[2](older)); await first; await second })

  expect(state().messages.map(m => m.text_content)).toEqual(words(20))
  expect(state().messages.every(m => m.is_history === true)).toBe(true)
  expect(state().history_page).toEqual({ start: 20, older: 20, older_counts: { always: 20 } })
  expect(announce).not.toHaveBeenCalled()
})

it('a list set whole is not a page: where one sat is forgotten, and no older page is asked for', async () => {
  const { result, rerender } = await joinedPage('hq2')
  rerender({ active: 'hq2:a' })
  await flush()
  const reply = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Only answer.' }] }, project_id: 'a', is_history: true }
  act(() => { lastSocket._handlers['session-history']({ project_id: 'a', events: [reply], start: 9, older: 9, total: 10 }) })
  await answer('a')
  expect(result.current.allProjectStates['hq2:a'].history_page).toEqual({ start: 9, older: 9, older_counts: null })
  act(() => { lastSocket._handlers['session-ended']({ project_id: 'a' }) })
  expect(result.current.allProjectStates['hq2:a'].history_page).toBeNull()
  let got
  await act(async () => { got = await result.current.loadOlderHistory('hq2:a') })
  expect(got).toBe(false)
  expect(lastSocket.emit.mock.calls.filter(c => c[0] === 'get-history')).toEqual([])
})

// A JOIN-SESSION ANSWER (a reconnect) carries the newest page too: it
// replaces what is shown, as history, and where it sits is kept for the older pages.
it('a join-session answer is the newest page: shown as history, nothing said, and its place kept', async () => {
  const { result } = await joinedPage('hj')
  await answer('a')
  const reply = (n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Answer ${n}.` }] }, is_history: true })
  let done
  act(() => { done = result.current.joinSession('s1', false, 'hj:a', 'hj') })
  await flush()
  const call = lastSocket.emit.mock.calls.filter(c => c[0] === 'join-session').pop()
  expect(call?.[1]).toEqual({ session_id: 's1' })
  await act(async () => {
    call[2]({ success: true, history: Array.from({ length: 50 }, (_, i) => reply(70 + i)), start: 70, older: 70, older_counts: { always: 70 }, total: 120, working: false })
    await done
  })
  const state = result.current.allProjectStates['hj:a']
  expect(state.messages.map(m => m.text_content)).toEqual(Array.from({ length: 50 }, (_, i) => `Answer ${70 + i}.`))
  expect(state.messages.every(m => m.is_history === true)).toBe(true)
  expect(state.history_page).toEqual({ start: 70, older: 70, older_counts: { always: 70 } })
  expect(announce).not.toHaveBeenCalled()
})

// an older page asked for just before the connection dropped never got its
// answer, and the request was never ended - the list's "Loading older messages"
// stayed up and blocked every later ask. The disconnect ends it (false: not had),
// and once connected again the same ask goes and is answered.
it('a disconnect while an older page is on its way ends the request; asked again once reconnected, it comes', async () => {
  const { result, rerender } = await joinedPage('hx')
  rerender({ active: 'hx:a' })
  await flush()
  const reply = (n) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Answer ${n}.` }] }, project_id: 'a', is_history: true })
  const all = Array.from({ length: 120 }, (_, n) => reply(n))
  act(() => { lastSocket._handlers['session-history']({ project_id: 'a', events: all.slice(70), start: 70, older: 70, older_counts: { always: 70 }, total: 120 }) })
  await answer('a')

  let lost
  act(() => { lost = result.current.loadOlderHistory('hx:a') })
  // The connection drops before the answer: socket.io clears its acks.
  act(() => {
    lastSocket.connected = false
    lastSocket._handlers.disconnect('ping timeout')
    for (const ack of [...lastSocket._acks]) { lastSocket._acks.delete(ack); ack.reject(new Error('socket has been disconnected')) }
  })
  const settled = await Promise.race([lost, new Promise(r => setTimeout(() => r('still waiting'), 0))])
  expect(settled).toBe(false)

  // Connected again: the same ask goes, and its page lands above.
  lastSocket.connected = true
  let again
  act(() => { again = result.current.loadOlderHistory('hx:a') })
  const ask = lastSocket.emit.mock.calls.filter(c => c[0] === 'get-history').pop()
  await act(async () => { ask[2]({ success: true, project_id: 'a', events: all.slice(20, 70), start: 20, older: 20, older_counts: { always: 20 }, total: 120 }) })
  expect(await again).toBe(true)
  expect(result.current.allProjectStates['hx:a'].messages).toHaveLength(100)
})
