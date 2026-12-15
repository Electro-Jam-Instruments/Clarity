/**
 * A SLOW FIRST PROJECT LIST STILL CONNECTS (2026-11-18).
 *
 * The first socket to a server is opened only once its project list arrives,
 * and that list was given up after 5 seconds whenever no socket was connected -
 * which, on a first load, is always. A server whose list took longer (a slow
 * link, a busy machine) was marked offline and never connected until a reload.
 *
 * Now a server whose health check has answered is THERE: its list is waited
 * for, and given up only when the server stops answering (a failed check) - the
 * real signal. A server that has not answered keeps the 5 second bound.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => false }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('socket.io-client', () => ({ io: jest.fn() }))
const { ServerProvider } = require('../../src/contexts/ServerContext.jsx')
const { useMultiServerManager } = require('../../src/hooks/useMultiServerManager.js')

const LOCAL = 'http://localhost:3001'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

const later = (ms, init, value) => new Promise((resolve, reject) => {
  const t = setTimeout(() => resolve(value), ms)
  init.signal?.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.name = 'AbortError'; reject(e) })
})

const B = 'http://laptop:3001'
let listDelay, healthy, withB
beforeEach(() => {
  localStorage.clear()
  withB = false
  listDelay = 6500
  healthy = true
  global.fetch = jest.fn((url, init = {}) => {
    const u = new URL(String(url))
    if (u.pathname === '/api/fleet') return Promise.resolve(reply({ ok: true, server_id: 'home-server', servers: [
      { server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001'], self: true },
      ...(withB ? [{ server_id: 'laptop', name: 'Laptop', addresses: [B], self: false }] : [])
    ] }))
    if (u.pathname === '/api/health') {
      return healthy ? Promise.resolve(reply({ status: 'ok', wire_version: WIRE_VERSION, locked: false })) : Promise.reject(new TypeError('Failed to fetch'))
    }
    if (u.pathname === '/api/projects') {
      const id = u.origin === B ? 'laptop' : 'home-server'
      return later(listDelay, init, reply({ server_id: id, server_name: id, wire_version: WIRE_VERSION, projects: [{ project_id: 'p1', name: 'P1' }] }))
    }
    return Promise.resolve(reply({}, 404))
  })
  jest.useFakeTimers()
})
afterEach(() => jest.useRealTimers())

it('a server that answers its health check gets its project list, however slow - and connects', async () => {
  const { result } = renderHook(() => useMultiServerManager(), { wrapper })
  await act(async () => { await jest.advanceTimersByTimeAsync(listDelay + 100) })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(result.current.projects.map(p => p.composite_key)).toEqual(['home-server:p1'])
  expect(result.current.projects[0].server_offline).toBe(false)
  expect(global.fetch.mock.calls.some(([url]) => String(url) === `${LOCAL}/api/projects`)).toBe(true)
})

// A server that arrives with the fleet list, after mount, is checked at once:
// its health answer is what its slow list waits on (the harness found this:
// the next poll was 30 seconds away, and the list was given up at 5).
it('a server arriving later, with the fleet list, gets its slow project list too', async () => {
  withB = true
  const { result } = renderHook(() => useMultiServerManager(), { wrapper })
  const askedB = () => global.fetch.mock.calls.some(([url]) => String(url) === `${B}/api/projects`)
  while (!askedB()) await act(async () => { await jest.advanceTimersByTimeAsync(500) })   // the fleet list brings B
  await act(async () => { await jest.advanceTimersByTimeAsync(listDelay + 100) })
  await waitFor(() => expect(result.current.projects.map(p => p.composite_key).sort()).toEqual(['home-server:p1', 'laptop:p1']))
})

it('a server that has not answered still has its list given up at the bound', async () => {
  healthy = false
  const { result } = renderHook(() => useMultiServerManager(), { wrapper })
  await act(async () => { await jest.advanceTimersByTimeAsync(5100) })
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(result.current.projects).toEqual([])
})
