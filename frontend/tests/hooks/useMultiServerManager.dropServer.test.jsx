/**
 * A SERVER LEAVING THE RAIL TAKES ONLY ITS OWN ROWS (rc25 Pass A, 2026-12-05).
 *
 * When a server left the rail (removed, hidden, or an earlier install of a machine
 * whose key this browser no longer sends), the app fetched EVERY server's list
 * again - marking each one, this page's own too, "connecting". Settings shows a
 * locked server's Join section only while it is connected, so a Join dialog
 * waiting for its answer closed, and "Joined ..." was never shown or said.
 *
 * Now its rows go, and nothing else is asked again.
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
const B = 'http://laptop:3001'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  localStorage.clear()
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    if (u.pathname === '/api/fleet') return reply({ ok: true, server_id: 'home-server', servers: [
      { server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001'], self: true },
      { server_id: 'laptop', name: 'Laptop', addresses: [B], self: false }
    ] })
    if (u.pathname === '/api/health') return reply({ status: 'ok', wire_version: WIRE_VERSION, locked: false })
    if (u.pathname === '/api/projects') {
      const id = u.origin === B ? 'laptop' : 'home-server'
      return reply({ server_id: id, server_name: id, wire_version: WIRE_VERSION, projects: [{ project_id: 'p1', name: 'P1' }] })
    }
    return reply({}, 404)
  })
})

it("a server leaving the rail: its rows go; no other server's list is asked again", async () => {
  const { result } = renderHook(() => useMultiServerManager(), { wrapper })
  await waitFor(() => expect(result.current.projects.map(p => p.composite_key).sort()).toEqual(['home-server:p1', 'laptop:p1']))
  const asked = () => global.fetch.mock.calls.filter(([url]) => String(url) === `${LOCAL}/api/projects`).length
  const before = asked()
  act(() => { result.current.dropServerProjects(B) })
  expect(result.current.projects.map(p => p.composite_key)).toEqual(['home-server:p1'])
  await new Promise(r => setTimeout(r, 50))
  expect(asked()).toBe(before)
})

// Issue 158: a session remembered from last time leaves once its server's own list is in, an empty one too.
it('a server counts as listed once its own list has arrived, even an empty one, and not when it did not answer', async () => {
  const answers = global.fetch
  let laptop = () => { throw new Error('down') }
  global.fetch = jest.fn(async (url) => (String(url) === `${B}/api/projects` ? laptop() : answers(url)))
  const { result } = renderHook(() => useMultiServerManager(), { wrapper })
  await waitFor(() => expect(result.current.projects.map(p => p.composite_key)).toEqual(['home-server:p1']))
  expect([...result.current.listedServers]).toEqual([LOCAL])
  laptop = () => reply({ server_id: 'laptop', server_name: 'laptop', wire_version: WIRE_VERSION, projects: [] })
  await act(async () => { await result.current.fetchServerProjects(B) })
  expect([...result.current.listedServers].sort()).toEqual([B, LOCAL].sort())
  act(() => { result.current.dropServerProjects(B) })
  expect([...result.current.listedServers]).toEqual([LOCAL])
})
