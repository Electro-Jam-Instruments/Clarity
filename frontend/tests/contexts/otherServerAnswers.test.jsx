/**
 * THE PAGE NEVER TAKES AN ANSWER FROM THE WRONG SERVER.
 *
 * The laptop's DHCP address came to answer as office-server. The page took office-server's
 * /health as the laptop's ("connected", office-server's id and name under the laptop's
 * address), and nothing failed, so the address switcher never ran. Now:
 *   - nothing of the other server's answer is kept for the member;
 *   - the member's other addresses are asked at once, and it moves to the one
 *     that answers as itself;
 *   - with none, it is not answering - Offline once the retries give up, since
 *     it last answered - and comes back by itself when it answers as itself.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('socket.io-client', () => ({ io: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const fleet = require('../../src/services/fleet.js')

const LOCAL = 'http://localhost:3001'
const OLD = 'http://192.168.1.146:3001'
const NEW = 'http://laptop:3001'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const POLL = 30000
let at   // origin -> the id that answers there; null = no answer

beforeEach(() => {
  jest.clearAllMocks()
  fleet.__resetFleetForTests()
  localStorage.clear()
  jest.useFakeTimers()
  at = { [LOCAL]: 'home-server', [OLD]: 'office-server', [NEW]: 'laptop' }
  global.fetch = jest.fn((url, init) => {
    const u = new URL(String(url))
    if (u.origin === LOCAL && u.pathname === '/api/fleet') {
      return Promise.resolve(reply({ ok: true, server_id: 'home-server', servers: [
        { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
        { server_id: 'laptop', name: 'laptop', addresses: [OLD, NEW] }
      ] }))
    }
    if (u.pathname.endsWith('/check-address')) return Promise.resolve(reply({ ok: true, answers_as: 'office-server' }))
    if (u.pathname === '/api/health') {
      const id = at[u.origin]
      if (!id) return Promise.reject(new TypeError('Failed to fetch'))
      return Promise.resolve(reply({ status: 'ok', wire_version: WIRE_VERSION, locked: false, server_id: id, server_name: id.toUpperCase(), version: `v-${id}` }))
    }
    return Promise.resolve(reply({}, 404))
  })
})
afterEach(() => jest.useRealTimers())

const said = () => announce.mock.calls.map(c => c[0])
const laptopOf = (hook) => hook.result.current.servers.find(s => s.server_id === 'laptop')

test('another server at the address in use: nothing of it is kept, and the member moves to the address that answers as itself', async () => {
  await fleet.loadFleet()
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(laptopOf(hook).url).toBe(NEW))
  await waitFor(() => expect(hook.result.current.serverStatus[NEW]?.status).toBe('connected'))
  const old = hook.result.current.serverStatus[OLD] || {}
  expect(old.status).not.toBe('connected')
  expect(old.server_id === 'office-server' || old.server_name === 'OFFICE-SERVER' || old.version === 'v-office-server').toBe(false)
  expect(hook.result.current.serverStatus[NEW].server_id).toBe('laptop')
  // The page's own server was asked to look at that address itself.
  expect(global.fetch.mock.calls.some(([u]) => String(u) === `${LOCAL}/api/fleet/servers/laptop/check-address`)).toBe(true)
  hook.unmount()
})

test('no address answers as the member: Offline once the retries give up, and back by itself when it answers', async () => {
  at[NEW] = null
  await fleet.loadFleet()
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(hook.result.current.serverStatus[OLD]?.other_answered).toBe('office-server'))
  for (let i = 0; i < 3; i++) await act(async () => { await jest.advanceTimersByTimeAsync(POLL) })
  await waitFor(() => expect(hook.result.current.serverStatus[laptopOf(hook).url]?.status).toBe('stopped'))
  expect(said().some(t => /OFFICE-SERVER/i.test(t))).toBe(false)
  expect(said().some(t => /laptop can't be reached/.test(t))).toBe(true)
  // The laptop comes back at its name: found at the next poll, no reload.
  at[NEW] = 'laptop'
  await act(async () => { await jest.advanceTimersByTimeAsync(POLL) })
  await waitFor(() => expect(laptopOf(hook).url).toBe(NEW))
  await waitFor(() => expect(hook.result.current.serverStatus[NEW]?.status).toBe('connected'))
  hook.unmount()
})

test("a project list from another server is not taken as the member's", async () => {
  await fleet.loadFleet()
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(hook.result.current.serverStatus[NEW]?.status).toBe('connected'))
  global.fetch.mockImplementationOnce(() => Promise.resolve(reply({ server_id: 'office-server', server_name: 'OFFICE-SERVER', wire_version: WIRE_VERSION, projects: [] })))
  let r
  await act(async () => { r = await hook.result.current.testServerConnection(NEW) })
  expect(r.success).toBe(false)
  expect(hook.result.current.serverStatus[NEW]?.server_id).toBe('laptop')
  hook.unmount()
})
