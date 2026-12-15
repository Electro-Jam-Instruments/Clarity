/**
 * EVERY SOCKET DIALS AGAIN WHEN A SERVER ENDS IT (Brett, 2026-10-30: "all
 * sockets should have the same persistence").
 *
 * socket.io reconnects on its own when a connection DROPS, but deliberately not
 * when the server ends it ('io server disconnect') - and a server closes its
 * sockets on the way down, which is every restart and every update.
 *
 * WHAT THIS PROTECTS. After Home-Server was updated, its Codex sessions carried on
 * while its Claude sessions went silent: typed messages never left the browser,
 * nothing said why, and only a page reload fixed it. The ACP socket is rebuilt
 * by its view; the Claude socket is pooled per server and nothing rebuilt it.
 * Connection behaviour lives in ONE module so no session family can differ.
 */

const { webcrypto } = require('crypto')
if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto

const sockets = []
jest.mock('socket.io-client', () => ({
  io: jest.fn((target, opts) => {
    const handlers = {}
    const socket = {
      target,
      opts,
      connected: true,
      active: true,
      // Many handlers per event, as socket.io allows - this module registers
      // more than one 'connect' and more than one 'disconnect'.
      on: (event, fn) => { (handlers[event] = handlers[event] || []).push(fn) },
      fire: (event, ...args) => (handlers[event] || []).forEach(fn => fn(...args)),
      emit: jest.fn(),
      connect: jest.fn(function () { this.connected = true }),
      disconnect: jest.fn(),
      removeAllListeners: jest.fn()
    }
    sockets.push(socket)
    return socket
  })
}))

const { createSocket, releaseSocket, SOCKET_OPTIONS } = require('../../src/services/socketConnection.js')
const { setServerKey } = require('../../src/config/serverKeys.js')

const SERVER = 'http://home-server:3001'

/** The server went down: it ends the connection, and socket.io will not re-dial. */
const serverEnded = (socket) => { socket.connected = false; socket.fire('disconnect', 'io server disconnect') }

beforeEach(() => {
  localStorage.clear()
  sockets.length = 0
  jest.useFakeTimers()
})
afterEach(() => { jest.useRealTimers() })

describe.each([['the Claude pipe', ''], ['the ACP pipe', '/unified']])('%s', (_label, namespace) => {
  it('dials again after the server ends it', () => {
    const socket = createSocket(SERVER, namespace)
    serverEnded(socket)

    expect(socket.connect).not.toHaveBeenCalled()      // not instantly: backed off
    jest.advanceTimersByTime(SOCKET_OPTIONS.reconnectionDelayMax)
    expect(socket.connect).toHaveBeenCalledTimes(1)
  })

  it('leaves an ordinary drop to socket.io, which handles it itself', () => {
    const socket = createSocket(SERVER, namespace)
    socket.connected = false
    socket.fire('disconnect', 'transport close')

    jest.advanceTimersByTime(SOCKET_OPTIONS.reconnectionDelayMax * 2)
    expect(socket.connect).not.toHaveBeenCalled()
  })
})

it('waits longer each time, and stops after the same budget socket.io uses', () => {
  const socket = createSocket(SERVER)
  for (let i = 0; i < SOCKET_OPTIONS.reconnectionAttempts; i++) {
    serverEnded(socket)
    jest.advanceTimersByTime(SOCKET_OPTIONS.reconnectionDelayMax * 2)
  }
  expect(socket.connect).toHaveBeenCalledTimes(SOCKET_OPTIONS.reconnectionAttempts)

  // A server that keeps ending the connection is not dialled for ever.
  serverEnded(socket)
  jest.advanceTimersByTime(SOCKET_OPTIONS.reconnectionDelayMax * 2)
  expect(socket.connect).toHaveBeenCalledTimes(SOCKET_OPTIONS.reconnectionAttempts)
})

it('a connection that comes back starts again with a full budget', () => {
  const socket = createSocket(SERVER)
  for (let i = 0; i < SOCKET_OPTIONS.reconnectionAttempts; i++) {
    serverEnded(socket)
    jest.advanceTimersByTime(SOCKET_OPTIONS.reconnectionDelayMax * 2)
  }
  socket.fire('connect')                 // it answered again
  socket.connect.mockClear()

  serverEnded(socket)
  jest.advanceTimersByTime(SOCKET_OPTIONS.reconnectionDelayMax * 2)
  expect(socket.connect).toHaveBeenCalledTimes(1)
})

it('a socket let go is not dialled afterwards', () => {
  const socket = createSocket(SERVER)
  serverEnded(socket)
  releaseSocket(socket)

  jest.advanceTimersByTime(SOCKET_OPTIONS.reconnectionDelayMax * 2)
  expect(socket.connect).not.toHaveBeenCalled()
})

it('a key the server has stopped accepting is retried at once, not after a wait', () => {
  // Kept from the original behaviour: the server ends a connection whose key it
  // no longer takes, and this browser holds a different one now. The key must
  // arrive while the socket is DOWN; it is dialled with it once (presentChangedKeys
  // marks it presented), and the server's end of the old connection dials no more.
  const socket = createSocket(SERVER)
  socket.connected = false
  setServerKey(SERVER, { key_name: 'k2', key: 'N'.repeat(43) })
  socket.fire('disconnect', 'io server disconnect')

  expect(socket.connect).toHaveBeenCalledTimes(1)      // no timer involved
})
