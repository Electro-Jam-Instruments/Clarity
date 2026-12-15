/**
 * A SERVER THAT COMES BACK IS NOTICED, WITH NO ONE PRESSING ANYTHING (2026-11-18).
 *
 * Health checks used to stop for good after three failures (about 90 seconds):
 * the server's row stayed Offline until someone pressed Connect, even after the
 * server - or its socket - was back. They now keep going; three failures still
 * mark it Offline and say "can't be reached" once, and its return is said once.
 * A socket to it connecting clears the Offline state too.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('socket.io-client', () => ({ io: jest.fn() }))
const { io } = require('socket.io-client')
const { announce } = require('../../src/services/liveRegion')
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const fleet = require('../../src/services/fleet.js')
const { createSocket, releaseSocket } = require('../../src/services/socketConnection.js')

const LOCAL = 'http://localhost:3001'
const B = 'http://laptop:3001'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const POLL = 30000

function fakeSocket() {
  const listeners = {}
  return {
    connected: false,
    on: (e, fn) => { (listeners[e] ||= new Set()).add(fn) },
    off: (e, fn) => { listeners[e]?.delete(fn) },
    emit: () => {},
    connect: jest.fn(),
    removeAllListeners: () => {},
    disconnect() { this.connected = false },
    fire(e, ...a) { for (const fn of [...(listeners[e] || [])]) fn(...a) }
  }
}

let bDown, socket, bBoot, bResumes
beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  bDown = false
  bBoot = 'boot-1'
  bResumes = false
  jest.useFakeTimers()   // before the provider mounts: its poll interval is a fake timer
  io.mockImplementation(() => fakeSocket())
  global.fetch = jest.fn((url) => {
    const u = new URL(String(url))
    if (u.origin === LOCAL && u.pathname === '/api/fleet') {
      return Promise.resolve(reply({ ok: true, server_id: 'home-server', servers: [
        { server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001'], self: true },
        { server_id: 'laptop', name: 'Laptop', addresses: [B], self: false }
      ] }))
    }
    if (u.pathname === '/api/health') {
      if (u.origin === B && bDown) return Promise.reject(new TypeError('Failed to fetch'))
      return Promise.resolve(reply({ status: 'ok', wire_version: WIRE_VERSION, locked: false, ...(u.origin === B ? { boot_id: bBoot, resumes_sessions: bResumes } : {}) }))
    }
    return Promise.resolve(reply({}, 404))
  })
})
afterEach(() => {
  if (socket) releaseSocket(socket)
  socket = null
  jest.useRealTimers()
})

const healthChecksOfB = () => global.fetch.mock.calls.filter(([url]) => String(url) === `${B}/api/health`).length
const said = () => announce.mock.calls.map(c => c[0])
const poll = () => act(async () => { await jest.advanceTimersByTimeAsync(POLL) })

async function bGoesDown() {
  await fleet.loadFleet()
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(hook.result.current.serverStatus[B]?.status).toBe('connected'))
  bDown = true
  for (let i = 0; i < 3; i++) await poll()
  expect(hook.result.current.serverStatus[B]?.status).toBe('stopped')
  expect(said().filter(l => /can't be reached/.test(l))).toEqual(["Laptop can't be reached. Connect from its menu to try again."])
  return hook
}

it('keeps checking a server after three failures, and its row recovers on its own when it answers', async () => {
  const { result, unmount } = await bGoesDown()

  const asked = healthChecksOfB()
  await poll()
  await poll()
  expect(healthChecksOfB()).toBe(asked + 2)
  expect(said().filter(l => /can't be reached/.test(l))).toHaveLength(1)   // said once per outage, not per check

  bDown = false
  await poll()
  expect(result.current.serverStatus[B]?.status).toBe('connected')
  expect(said().filter(l => /Laptop/.test(l))).toEqual([
    "Laptop can't be reached. Connect from its menu to try again.",
    'Laptop connected again'
  ])
  await poll()
  expect(said().filter(l => /connected again/.test(l))).toHaveLength(1)
  unmount()
})

it('a health answer saying the server is back dials its closed sockets again', async () => {
  const { unmount } = await bGoesDown()
  socket = createSocket(B, '/unified')   // closed: its retries ran out while B was down
  bDown = false
  await poll()
  expect(socket.connect).toHaveBeenCalled()
  unmount()
})

it('a socket to the server connecting clears its Offline state at once', async () => {
  const { result, unmount } = await bGoesDown()
  socket = createSocket(B)
  bDown = false
  await act(async () => { socket.connected = true; socket.fire('connect') })
  await act(async () => { await jest.advanceTimersByTimeAsync(0) })   // well before the next poll
  expect(result.current.serverStatus[B]?.status).toBe('connected')
  unmount()
})

it('Stop retries stops the checks until Connect', async () => {
  await fleet.loadFleet()
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(result.current.serverStatus[B]?.status).toBe('connected'))
  bDown = true
  await poll()
  act(() => { result.current.stopServerHealth(B) })
  const asked = healthChecksOfB()
  await poll()
  await poll()
  expect(healthChecksOfB()).toBe(asked)
  act(() => { result.current.resumeServerHealth(B) })
  await poll()
  expect(healthChecksOfB()).toBe(asked + 1)
  unmount()
})

// ITS RETURN IS ONE LINE (Brett, 2026-11-18): a server that restarted and
// resumes sessions says "<name> is back (restarted at ...): N sessions resumed"
// itself (services/sessionsRestored.js) - then nothing more is said here.
describe('the return of a lost server is one line', () => {
  const backLines = () => said().filter(l => /Laptop connected again/.test(l))

  it('the same server back (no restart): "connected again"', async () => {
    const { unmount } = await bGoesDown()
    bDown = false
    await poll()
    expect(backLines()).toHaveLength(1)
    unmount()
  })

  it('restarted, resuming its sessions: nothing here - its own "is back (restarted ...)" is the line', async () => {
    const { result, unmount } = await bGoesDown()
    bDown = false
    bBoot = 'boot-2'
    bResumes = true
    await poll()
    expect(result.current.serverStatus[B]?.status).toBe('connected')
    expect(backLines()).toHaveLength(0)
    unmount()
  })

  it('restarted with nothing to resume: "connected again"', async () => {
    const { unmount } = await bGoesDown()
    bDown = false
    bBoot = 'boot-2'
    await poll()
    expect(backLines()).toHaveLength(1)
    unmount()
  })
})
