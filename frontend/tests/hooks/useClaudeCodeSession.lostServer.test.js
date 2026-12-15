/**
 * useClaudeCodeSession - a send reaches its session however the page lost its
 * way to the server. Seen on rc9: the rail showed home-server:recipebook fine,
 * a send said "Cannot send input - no connection to server for project:
 * home-server:recipebook", and only a reload recovered. Which server a project is on
 * was a side map that only a project's first join filled; each way below lost
 * it (or the connection under it) while the project still showed, and send,
 * stop and rejoin all dead-ended. Now every operation reads the server from
 * what the page shows, makes or dials the connection, rejoins, then sends.
 *
 * Each test: a page following project a, its session s1 running; the way is
 * lost; a send goes out and the reply arrives - no reload.
 */
import { renderHook, act } from '@testing-library/react'

// One socket per server address, as socket.io gives. Released, a socket loses
// its handlers (releaseSocket: removeAllListeners) before it disconnects.
const sockets = new Map()
function makeSocket(url) {
  const handlers = {}
  const sock = {
    url,
    _handlers: handlers,
    io: { on: jest.fn() },
    connected: false,
    on: jest.fn((event, fn) => { (handlers[event] ||= []).push(fn) }),
    once: jest.fn(),
    off: jest.fn((event, fn) => { handlers[event] = (handlers[event] || []).filter(h => h !== fn) }),
    removeAllListeners: jest.fn(() => { for (const k of Object.keys(handlers)) delete handlers[k] }),
    fire(event, ...args) { for (const fn of [...(handlers[event] || [])]) fn(...args) },
    emit: jest.fn(),
    connect: jest.fn(function () { queueMicrotask(() => act(() => up(sock))) }),
    disconnect: jest.fn(function () { this.connected = false })
  }
  serve(sock)
  sockets.set(url, sock)
  return sock
}
function up(sock) {
  if (sock.connected) return
  sock.connected = true
  sock.fire('connect')
}

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), setActiveSession: jest.fn(), clear: jest.fn(), resetForNewTurn: jest.fn() }))

import { io } from 'socket.io-client'
import { useClaudeCodeSession } from '../../src/hooks/useClaudeCodeSession.js'
import { loadQueue } from '../../src/services/loadQueue.js'

/** The server, as handlers.js answers: s1 runs project a; a send is answered and replied to. */
function serve(sock) {
  sock.emit.mockImplementation((event, data, ack) => {
    if (event === 'join-project') {
      queueMicrotask(() => act(() => {
        sock.fire('session-started', { project_id: data.project_id, session_id: 's1' })
        sock.fire('history-loaded', { project_id: data.project_id, count: 0, working: false })
        ack?.({ success: true, session_id: 's1' })
      }))
    }
    if (event === 'send-input') {
      queueMicrotask(() => act(() => {
        ack?.({ success: true })
        sock.fire('session-output', { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Here I am.' }] }, project_id: 'a' })
      }))
    }
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  sockets.clear()
  sessionStorage.clear()
  io.mockImplementation((url) => makeSocket(url))
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})
afterEach(() => loadQueue.abort(() => true))

const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)) }) }
const sent = (url) => (sockets.get(url)?.emit.mock.calls || []).filter(c => c[0] === 'send-input')
const texts = (hook, key) => (hook.result.current.allProjectStates[key]?.messages || []).map(m => m.text_content)

/**
 * A page whose primary server is `primary`, following project a on server `on`
 * (the page's project list says so: `where`), s1 running.
 */
async function followingPage(sid, { primary, on }) {
  const key = `${sid}:a`
  const props = { primary, where: on }
  const hook = renderHook(({ primary, where }) => useClaudeCodeSession(primary, null, null, key, () => where), { initialProps: props })
  // As the page joins every project it shows (by composite key: the server id is in it).
  act(() => { hook.result.current.joinProjectRoom(key) })
  act(() => up(sockets.get(on)))
  await flush()
  expect(hook.result.current.allProjectStates[key].sessionStatus).toBe('active')
  return { hook, key, props }
}

/** Send, let any connection come up, and say what the send answered. */
async function send(hook, key) {
  let result
  await act(async () => {
    const answer = hook.result.current.sendInput('are you here', 's1', key)
    await new Promise(r => setTimeout(r, 0))
    for (const sock of sockets.values()) if (!sock.connected && sock.connect.mock.calls.length === 0) up(sock)
    result = await answer
  })
  await flush()
  return result
}

describe('a send reaches its session however the way to its server was lost', () => {
  it('the server moved to another address (its old connection released): sent on the new one, the reply arrives', async () => {
    const A = 'http://office-server:3001'
    const B = 'http://server-4:3001'
    const { hook, key, props } = await followingPage('mv1', { primary: A, on: A })
    // The page's list now has the server at B: AppWithSidebar releases the old
    // connection and joins its projects again (they show at B).
    hook.rerender({ ...props, where: B })
    act(() => { hook.result.current.cleanupServerResources(A, null) })
    act(() => { hook.result.current.joinProjectRoom(key) })
    const result = await send(hook, key)
    expect(result).toEqual({ success: true })
    expect(sent(B)).toHaveLength(1)
    expect(texts(hook, key)).toContain('Here I am.')
    expect(hook.result.current.allProjectStates[key].sessionError).toBeFalsy()
  })

  it('the moved server is never joined again by the page: the send itself connects, joins and sends', async () => {
    const A = 'http://server-5:3001'
    const B = 'http://server-6:3001'
    const { hook, key, props } = await followingPage('mv2', { primary: A, on: A })
    hook.rerender({ ...props, where: B })
    act(() => { hook.result.current.cleanupServerResources(A, null) })
    const result = await send(hook, key)
    expect(result).toEqual({ success: true })
    expect(sent(B)).toHaveLength(1)
    expect(sockets.get(B).emit.mock.calls.filter(c => c[0] === 'join-project')).toHaveLength(1)
    expect(texts(hook, key)).toContain('Here I am.')
  })

  it('the page\'s primary server changed: the project\'s own server keeps its connection, the send goes', async () => {
    const A = 'http://server-7:3001'
    const C = 'http://server-8:3001'
    const { hook, key, props } = await followingPage('pr1', { primary: A, on: A })
    hook.rerender({ ...props, primary: C })
    await flush()
    const result = await send(hook, key)
    expect(result).toEqual({ success: true })
    expect(sent(A)).toHaveLength(1)
    expect(texts(hook, key)).toContain('Here I am.')
  })

  it('disconnected by the user, then the server moved: the send rejoins at the new address and sends', async () => {
    const A = 'http://workstation:3001'
    const B = 'http://laptop:3001'
    const { hook, key, props } = await followingPage('dc1', { primary: A, on: A })
    act(() => { hook.result.current.disconnectSession(key) })
    hook.rerender({ ...props, where: B })
    act(() => { hook.result.current.cleanupServerResources(A, null) })
    // The page joins its projects again; a disconnected one is left to the user.
    act(() => { hook.result.current.joinProjectRoom(key) })
    const result = await send(hook, key)
    expect(result).toEqual({ success: true })
    expect(sent(B)).toHaveLength(1)
    expect(hook.result.current.allProjectStates[key].isDisconnected).toBe(false)
    expect(texts(hook, key)).toContain('Here I am.')
  })

  it('the connection is down (given up after its retries): the send dials it, rejoins and sends', async () => {
    const A = 'http://home-server:3001'
    const { hook, key } = await followingPage('home-server', { primary: A, on: A })
    const sock = sockets.get(A)
    act(() => { sock.connected = false; sock.fire('disconnect', 'transport close') })
    const result = await send(hook, key)
    expect(result).toEqual({ success: true })
    expect(sent(A)).toHaveLength(1)
    expect(texts(hook, key)).toContain('Here I am.')
  })

  it('a project no server shows: refused with the same words as before, nothing sent', async () => {
    const A = 'http://office-server:3001'
    const { hook, key, props } = await followingPage('office-server', { primary: A, on: A })
    hook.rerender({ ...props, where: null })
    const result = await send(hook, key)
    expect(result).toEqual({ success: false, error: `Cannot send input - no connection to server for project: ${key}` })
    expect(sent(A)).toHaveLength(0)
  })
})
