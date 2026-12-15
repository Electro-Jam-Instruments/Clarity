/**
 * services/socketConnection.js - access keys on every socket.
 *
 * What this protects:
 *   - a socket presents THIS server's key, read at each (re)connect, so a
 *     reconnect after a key change uses the new key;
 *   - a key stored HERE later (a pairing link redeemed, an ask-to-pair approved) makes
 *     every socket to that server dial again, so its handshake carries it -
 *     also one whose keyless handshake was already on its way (2026-11-18);
 *   - when a server drops a connection because its key was removed, the socket
 *     reconnects only if this browser has a DIFFERENT key for that server now.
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
      handlers,
      on: (event, fn) => { handlers[event] = fn },
      emit: jest.fn(),
      connect: jest.fn(function () { this.active = true }),
      disconnect: jest.fn(function () { this.active = false; this.connected = false }),
      connected: true,
      active: true
    }
    sockets.push(socket)
    return socket
  })
}))

const { createSocket } = require('../../src/services/socketConnection.js')
const { setServerKey, setMemberKey, keyAccepted } = require('../../src/config/serverKeys.js')

const handshake = (socket) => new Promise(resolve => socket.opts.auth(resolve))

beforeEach(() => { localStorage.clear(); sockets.length = 0 })

it('presents the key for THIS server, read fresh at each connect', async () => {
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'J'.repeat(43) })
  setServerKey('http://workstation:3001', { key_name: 'k1', key: 'E'.repeat(43) })
  const s = createSocket('http://workstation:3001', '/unified')
  expect(s.target).toBe('http://workstation:3001/unified')
  expect((await handshake(s)).token).toBe('E'.repeat(43))

  setServerKey('http://workstation:3001', { key_name: 'k2', key: 'F'.repeat(43) })
  expect((await handshake(s)).token).toBe('F'.repeat(43))   // a reconnect uses the new key
})

it('a key stored LATER (a pairing link) re-handshakes the connection with it - only to that server', async () => {
  const s = createSocket('http://home-server:3001')
  const other = createSocket('http://workstation:3001')
  await handshake(s)                       // connected with no key
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'R'.repeat(43) })
  expect(s.disconnect).toHaveBeenCalledTimes(1)
  expect(s.connect).toHaveBeenCalledTimes(1)
  expect((await handshake(s)).token).toBe('R'.repeat(43))   // the new handshake carries it
  expect(other.connect).not.toHaveBeenCalled()             // a different server's key is not its business
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'R'.repeat(43) })
  expect(s.connect).toHaveBeenCalledTimes(1)               // presented already: nothing more
})

it('THE PAIRING RACE: a key stored while the keyless handshake is on its way still reaches the server', async () => {
  // Brett, 2026-11-18: a pairing link redeemed while the page's socket was
  // connecting. The keyless handshake must not be the last word.
  const s = createSocket('http://home-server:3001')
  s.connected = false
  await handshake(s)                       // the handshake has gone, without a key
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'W'.repeat(43) })
  expect(s.connect).toHaveBeenCalledTimes(1)
  expect((await handshake(s)).token).toBe('W'.repeat(43))
})

it('a socket that has closed for good is left alone', () => {
  const s = createSocket('http://home-server:3001')
  s.active = false
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'S'.repeat(43) })
  expect(s.emit).not.toHaveBeenCalled()
})

it('after the server drops it, reconnects only when there is a DIFFERENT key to try', async () => {
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'O'.repeat(43) })
  const s = createSocket('http://home-server:3001')
  await handshake(s)                       // connected with k1

  s.connected = false                      // the server dropped it
  s.handlers.disconnect('io server disconnect')
  expect(s.connect).not.toHaveBeenCalled() // same key: retrying would only be refused

  setServerKey('http://home-server:3001', { key_name: 'k2', key: 'P'.repeat(43) })
  s.handlers.disconnect('io server disconnect')
  expect(s.connect).toHaveBeenCalledTimes(1)
})

it('leaves ordinary disconnects to socket.io\'s own reconnection', () => {
  setServerKey('http://home-server:3001', { key_name: 'k2', key: 'P'.repeat(43) })
  const s = createSocket('http://home-server:3001')
  s.handlers.disconnect('transport close')
  expect(s.connect).not.toHaveBeenCalled()
})

it('a handshake refused for want of a key is dialled again when a key for that server arrives', async () => {
  // The page's own server, dialled on load before a pairing link opened at its
  // address was redeemed: refused, and socket.io never tries again by itself.
  const s = createSocket('http://home-server:3001')
  const other = createSocket('http://workstation:3001')
  await handshake(s)                       // presented no key
  s.connected = false
  s.active = false
  s.handlers.connect_error(new Error('Unauthorized: missing or invalid key'))
  setServerKey('http://workstation:3001', { key_name: 'k1', key: 'C'.repeat(43) })
  expect(s.connect).not.toHaveBeenCalled() // another server's key is not its business
  expect(other.connect).toHaveBeenCalledTimes(1)   // ...but its own: dialled with it
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'T'.repeat(43) })
  expect(s.connect).toHaveBeenCalledTimes(1)
  expect(other.connect).toHaveBeenCalledTimes(1)
})

it('a socket still retrying is dialled at once with the new key', async () => {
  const s = createSocket('http://home-server:3001')
  await handshake(s)
  s.connected = false
  s.handlers.connect_error(new Error('xhr poll error'))   // active: socket.io retries on its own
  setServerKey('http://home-server:3001', { key_name: 'k1', key: 'U'.repeat(43) })
  expect(s.connect).toHaveBeenCalledTimes(1)
  expect((await handshake(s)).token).toBe('U'.repeat(43))
})

// Review M3: refused while the member had not taken the key yet; then it takes it.
it('a handshake refused with a key awaiting its copy is dialled again, with the same key, once the member takes it', async () => {
  setMemberKey('laptop', { key_name: 'k1', key: 'W'.repeat(43), addresses: ['http://laptop:3001'] })
  const s = createSocket('http://laptop:3001')
  expect((await handshake(s)).token).toBe('W'.repeat(43))
  s.connected = false
  s.active = false
  s.handlers.connect_error(new Error('Unauthorized: missing or invalid key'))
  keyAccepted('http://laptop:3001')
  expect(s.connect).toHaveBeenCalledTimes(1)
})
