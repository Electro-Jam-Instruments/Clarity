/**
 * A SLOW HEALTH CHECK IS NOT A DEAD SERVER.
 *
 * Over a slow link a health check can take longer than its limit while the
 * server is fine and its socket is connected. Such a server stays connected on
 * the rail. Only checks that fail with NO connected socket count towards
 * "stopped".
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('socket.io-client', () => ({ io: jest.fn() }))
const { io } = require('socket.io-client')
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const fleet = require('../../src/services/fleet.js')
const { createSocket, releaseSocket } = require('../../src/services/socketConnection.js')
const { SERVER_KEYS_CHANGED } = require('../../src/config/serverKeys.js')

const LOCAL = 'http://localhost:3001'
const B = 'http://laptop:3001'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

function fakeSocket() {
  const listeners = {}
  return {
    connected: true,
    active: true,
    on: (e, fn) => { (listeners[e] ||= new Set()).add(fn) },
    off: (e, fn) => { listeners[e]?.delete(fn) },
    emit: () => {},
    removeAllListeners: () => {},
    disconnect() { this.connected = false },
    drop(reason) { this.connected = false; for (const fn of [...(listeners.disconnect || [])]) fn(reason) }
  }
}

let slow, socket, lockedB, hangWhoami
beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  slow = false
  lockedB = false
  hangWhoami = false
  io.mockImplementation(() => fakeSocket())
  global.fetch = jest.fn((url, init = {}) => {
    const u = new URL(String(url))
    if (u.origin === LOCAL && u.pathname === '/api/fleet') {
      return Promise.resolve(reply({ ok: true, server_id: 'home-server', servers: [
        { server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001'], self: true },
        { server_id: 'laptop', name: 'Laptop', addresses: [B], self: false }
      ] }))
    }
    if (u.pathname === '/api/health') {
      if (u.origin === B && slow) {
        // A slow link: no answer until the request is given up.
        return new Promise((_, reject) => init.signal?.addEventListener('abort', () => {
          const e = new Error('aborted'); e.name = 'AbortError'; reject(e)
        }))
      }
      return Promise.resolve(reply({ status: 'ok', wire_version: WIRE_VERSION, locked: u.origin === B && lockedB }))
    }
    if (u.pathname === '/api/auth/whoami') {
      if (hangWhoami) {
        // Never answered: it ends only if the request is given up.
        return new Promise((_, reject) => init.signal?.addEventListener('abort', () => {
          const e = new Error('aborted'); e.name = 'AbortError'; reject(e)
        }))
      }
      return Promise.resolve(reply({ key_id: 'k-1', key_name: 'k1' }))
    }
    return Promise.resolve(reply({}, 404))
  })
})
afterEach(() => {
  if (socket) releaseSocket(socket)
  socket = null
  jest.useRealTimers()
})

it('a slow health check with the socket connected leaves the server connected, however many times', async () => {
  await fleet.loadFleet()
  socket = createSocket(B)
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(result.current.serverStatus[B]?.status).toBe('connected'))

  jest.useFakeTimers()
  slow = true
  for (let i = 0; i < 5; i++) {
    await act(async () => { window.dispatchEvent(new Event(SERVER_KEYS_CHANGED)) })
    await act(async () => { await jest.advanceTimersByTimeAsync(20000) })
    expect(result.current.serverStatus[B]?.status).toBe('connected')
  }

  // The real signal: the connection drops while the check waits. Then it counts.
  await act(async () => { socket.drop('transport close') })
  await act(async () => { await jest.advanceTimersByTimeAsync(0) })
  expect(result.current.serverStatus[B]?.status).toBe('connecting')
  unmount()
})

it('without a connected socket, a slow check is given up and counts towards "stopped"', async () => {
  await fleet.loadFleet()
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(result.current.serverStatus[B]?.status).toBe('connected'))

  jest.useFakeTimers()
  slow = true
  for (let i = 0; i < 3; i++) {
    await act(async () => { window.dispatchEvent(new Event(SERVER_KEYS_CHANGED)) })
    await act(async () => { await jest.advanceTimersByTimeAsync(6000) })
  }
  expect(result.current.serverStatus[B]?.status).toBe('stopped')
  unmount()
})

// Code review, 2026-11-18: the key check a health check makes (whoami) was an
// unbounded fetch. One that never answered held the check open, and a check
// still open skips every later poll of that server - for good.
it("a key check that never answers is given up with the health check's own bound, and the next poll still runs", async () => {
  lockedB = true
  await fleet.loadFleet()
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(result.current.serverStatus[B]?.key_status).toBe('keyed'))
  const healthChecksOfB = () => global.fetch.mock.calls.filter(([url]) => String(url) === `${B}/api/health`).length

  jest.useFakeTimers()
  hangWhoami = true
  await act(async () => { window.dispatchEvent(new Event(SERVER_KEYS_CHANGED)) })
  const asked = healthChecksOfB()
  await act(async () => { await jest.advanceTimersByTimeAsync(6000) })   // past the bound, no socket connected

  await act(async () => { window.dispatchEvent(new Event(SERVER_KEYS_CHANGED)) })
  await act(async () => { await jest.advanceTimersByTimeAsync(0) })
  expect(healthChecksOfB()).toBe(asked + 1)
  unmount()
})
