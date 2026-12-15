/**
 * EVERY SOCKET TO A SERVER COMES BACK BY ONE PATH (outage and sleep, 2026-11-18).
 *
 * Brett works on laptops and phones that sleep. Once socket.io's retry budget
 * ran out (20 attempts, about ten minutes), only the Claude sockets were ever
 * dialled again - by the browser's 'online' event and by the server menu's
 * Connect. An ACP session's /unified socket stayed closed until a page reload.
 *
 * The one path (services/socketConnection.js): a wake (visibilitychange to
 * visible, pageshow, resume), 'online', a health answer and the server menu's
 * Connect reopen every closed socket to the server, both families. Stop
 * retries holds them, and only Connect lifts that.
 */
import { renderHook, act } from '@testing-library/react'

let sockets = []
function makeSocket(target) {
  const all = {}
  const sock = {
    target,
    id: 'sock-' + Math.random().toString(36).slice(2),
    connected: false,
    io: { on: jest.fn(), off: jest.fn() },
    on: jest.fn((event, fn) => { (all[event] = all[event] || []).push(fn) }),
    once: jest.fn(),
    off: jest.fn((event, fn) => { all[event] = (all[event] || []).filter(h => h !== fn) }),
    emit: jest.fn(),
    removeAllListeners: jest.fn(),
    // Dialling is not being connected: each test says when the server answers.
    connect: jest.fn(),
    disconnect: jest.fn(function () { this.connected = false }),
    fire(event, ...args) { for (const fn of [...(all[event] || [])]) fn(...args) }
  }
  sockets.push(sock)
  return sock
}
jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), setActiveSession: jest.fn(), clear: jest.fn(), resetForNewTurn: jest.fn() }))

import { io } from 'socket.io-client'
import { useUnifiedSession, __resetUnifiedSocketRegistry } from '../../src/hooks/useUnifiedSession.js'
import { useClaudeCodeSession } from '../../src/hooks/useClaudeCodeSession.js'
import { loadQueue } from '../../src/services/loadQueue.js'

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })
const acpOf = (server) => sockets.filter(s => s.target === `${server}/unified`).pop()
const claudeOf = (server) => sockets.filter(s => s.target === server).pop()

beforeEach(() => {
  sockets = []
  sessionStorage.clear()
  __resetUnifiedSocketRegistry()
  io.mockImplementation((target) => {
    const s = makeSocket(target)
    s.emit.mockImplementation((event, data, ack) => {
      if (event === 'unified:join-project') queueMicrotask(() => ack({ ok: true, running: true, session_id: 'codex-1', buffered_events: [] }))
      if (event === 'join-project') queueMicrotask(() => ack?.({ success: true, session_id: null }))
    })
    return s
  })
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})
afterEach(() => loadQueue.abort(() => true))

const up = async (sock) => { act(() => { sock.connected = true; sock.fire('connect') }); await flush(); await flush() }
// The server went away and socket.io's retries ran out: closed, and nothing more will happen by itself.
const gaveUp = (sock) => act(() => { sock.connected = false; sock.fire('disconnect', 'transport close') })

async function acpView(server, project = 'acp') {
  const hook = renderHook(() => useUnifiedSession({ serverUrl: server, project_id: project, session_type: 'codex' }))
  await flush()
  await up(acpOf(server))
  expect(hook.result.current.viewState).toBe('active')
  return hook
}

async function claudePage(server) {
  const sid = new URL(server).hostname
  const key = `${sid}:a`
  const hook = renderHook(() => useClaudeCodeSession(server, null, null, key))
  act(() => { hook.result.current.joinProjectRoom(key, sid, '/work/a') })
  await up(claudeOf(server))
  return hook
}

describe('an ACP socket whose retries ran out', () => {
  it("is dialled again when the browser comes back online - and its view comes back", async () => {
    const S = 'http://server-4:3001'
    const hook = await acpView(S)
    const sock = acpOf(S)
    gaveUp(sock)
    expect(hook.result.current.viewState).not.toBe('active')

    act(() => { window.dispatchEvent(new Event('online')) })
    expect(sock.connect).toHaveBeenCalledTimes(1)
    await up(sock)
    expect(hook.result.current.viewState).toBe('active')
  })

  it('is dialled again when the page wakes: visible again, or shown again', async () => {
    const S = 'http://server-5:3001'
    await acpView(S)
    const sock = acpOf(S)
    gaveUp(sock)
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(sock.connect).toHaveBeenCalledTimes(1)
    act(() => { window.dispatchEvent(new Event('pageshow')) })
    expect(sock.connect).toHaveBeenCalledTimes(2)
  })

  // rc16 item 10: a tab back from the background must not wait out socket.io's backoff (up to 30 s).
  it('a socket whose retry is waiting out its backoff is dialled AT ONCE on a wake: the waiting retry ends first, quietly', async () => {
    const S = 'http://workstation:3001'
    const hook = await acpView(S)
    const sock = acpOf(S)
    act(() => { sock.connected = false; sock.active = true; sock.fire('disconnect', 'ping timeout') })   // socket.io retrying, in its wait
    const order = []
    sock.disconnect.mockImplementation(function () { order.push('end the waiting retry'); this.active = false })
    sock.connect.mockImplementation(() => { order.push('dial') })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(order).toEqual(['end the waiting retry', 'dial'])
    await up(sock)
    expect(hook.result.current.viewState).toBe('active')
  })

  it("is dialled again by the server menu's Connect, with the Claude socket", async () => {
    const S = 'http://office-server:3001'
    const claude = await claudePage(S)
    await acpView(S)
    gaveUp(acpOf(S))
    gaveUp(claudeOf(S))

    act(() => { claude.result.current.connectServer(S) })
    expect(acpOf(S).connect).toHaveBeenCalledTimes(1)
    expect(claudeOf(S).connect).toHaveBeenCalledTimes(1)
  })
})

describe('Stop retries, then Connect - both families', () => {
  it('Stop retries holds every socket to the server; coming online does not lift it; Connect does', async () => {
    const S = 'http://server-6:3001'
    const claude = await claudePage(S)
    const acp = await acpView(S)
    gaveUp(acpOf(S))
    gaveUp(claudeOf(S))

    act(() => { claude.result.current.disconnectServer(S) })
    expect(acpOf(S).disconnect).toHaveBeenCalled()
    expect(claudeOf(S).disconnect).toHaveBeenCalled()

    act(() => { window.dispatchEvent(new Event('online')) })
    expect(acpOf(S).connect).not.toHaveBeenCalled()
    expect(claudeOf(S).connect).not.toHaveBeenCalled()

    act(() => { claude.result.current.connectServer(S) })
    expect(acpOf(S).connect).toHaveBeenCalledTimes(1)
    expect(claudeOf(S).connect).toHaveBeenCalledTimes(1)
    await up(acpOf(S))
    expect(acp.result.current.viewState).toBe('active')
  })

  it("a session the user disconnected is never dialled again by a wake: that socket is gone", async () => {
    const S = 'http://server-7:3001'
    const hook = await acpView(S)
    const sock = acpOf(S)
    act(() => { hook.result.current.disconnect() })
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(sock.connect).not.toHaveBeenCalled()
  })
})
