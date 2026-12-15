/**
 * AN OLDER SERVER THAT REFUSES THIS PAGE'S CORS (Brett, 2026-11-18).
 *
 * A page from a newer build lists the fleet's older servers (0.8.21). Those
 * answer /health without an Access-Control-Allow-Origin for this page, so the
 * browser's check fails exactly as a dead server's does: the rail showed them
 * retrying, then Offline, though they were up. Now a check that fails with a
 * network error asks the page's OWN server to probe that server
 * (GET /api/fleet/probe): reachable on another wire (or none) is
 * different_version - "needs update" - with nothing of it loaded and no socket
 * to it; not reachable is a failure, as before.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('socket.io-client', () => ({ io: jest.fn() }))
const { io } = require('socket.io-client')
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const { useMultiServerManager } = require('../../src/hooks/useMultiServerManager.js')
const fleet = require('../../src/services/fleet.js')

const LOCAL = 'http://localhost:3001'
const B = 'http://laptop:3001'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const POLL = 30000

let probeSays
beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  // Sessions this browser cached from B when it still spoke our wire: never shown now.
  localStorage.setItem('clarity_server_cache_server-b', JSON.stringify({ projects: [{ project_id: 'old-1', name: 'Old 1' }], timestamp: Date.now() }))
  jest.useFakeTimers()
  global.fetch = jest.fn((url) => {
    const u = new URL(String(url))
    // B refuses this page's origin: every request to it fails as a network error.
    if (u.origin === B) return Promise.reject(new TypeError('Failed to fetch'))
    if (u.pathname === '/api/fleet') {
      return Promise.resolve(reply({ ok: true, server_id: 'home-server', servers: [
        { server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001'], self: true },
        { server_id: 'laptop', name: 'Laptop', addresses: [B], self: false }
      ] }))
    }
    if (u.pathname === '/api/fleet/probe') {
      expect(u.searchParams.get('server_id')).toBe('laptop')
      return Promise.resolve(reply({ ok: true, ...probeSays }))
    }
    if (u.pathname === '/api/health') return Promise.resolve(reply({ status: 'ok', wire_version: WIRE_VERSION, locked: false }))
    if (u.pathname === '/api/projects') return Promise.resolve(reply({ server_id: 'home-server', server_name: 'Home-Server', wire_version: WIRE_VERSION, projects: [] }))
    return Promise.resolve(reply({}, 404))
  })
})
afterEach(() => { jest.useRealTimers() })

const callsTo = (path) => global.fetch.mock.calls.filter(([url]) => String(url).startsWith(`${B}${path}`)).length
const poll = () => act(async () => { await jest.advanceTimersByTimeAsync(POLL) })

async function mount() {
  await fleet.loadFleet()
  return renderHook(() => ({ ctx: useServerContext(), mgr: useMultiServerManager() }), { wrapper })
}

it('reachable with no wire_version: different_version ("needs update"), nothing of it loaded, no socket, never Offline', async () => {
  probeSays = { reachable: true, wire_version: null, version: '0.8.21-beta', locked: false }
  const { result, unmount } = await mount()
  await waitFor(() => expect(result.current.ctx.serverStatus[B]?.status).toBe('different_version'))
  await waitFor(() => expect(result.current.mgr.isLoading).toBe(false))
  expect(result.current.ctx.serverStatus[B]).toMatchObject({ wire_version: null, version: '0.8.21-beta' })
  const lists = callsTo('/api/projects')
  for (let i = 0; i < 4; i++) {
    await poll()
    expect(result.current.ctx.serverStatus[B]?.status).toBe('different_version')
  }
  expect(callsTo('/api/projects')).toBe(lists)   // not loaded again
  expect(result.current.mgr.projects.filter(p => p.server_url === B)).toEqual([])
  expect(io.mock.calls.filter(([u]) => String(u).startsWith(B))).toEqual([])
  unmount()
})

it('not reachable: a failure as before - retried, then Offline', async () => {
  probeSays = { reachable: false, wire_version: null, version: null, locked: false }
  const { result, unmount } = await mount()
  await waitFor(() => expect(['connecting', 'offline']).toContain(result.current.ctx.serverStatus[B]?.status))
  for (let i = 0; i < 3; i++) await poll()
  expect(result.current.ctx.serverStatus[B]?.status).toBe('stopped')
  unmount()
})
