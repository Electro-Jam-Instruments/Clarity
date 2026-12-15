/**
 * hooks/useMultiServerManager.js - a server whose health check starts reporting
 * another wire while the page is open is left alone: its connections close
 * (onOtherWire -> the socket pool) and its projects leave the rail. When its
 * health reports our wire again, its list loads as it always did.
 *
 * What this protects (code review, 2026-11-18): ServerContext wrote
 * 'different_version' to the health map only, the rail preferred the socket's
 * 'connected', and the page went on driving a server it can no longer speak to.
 */
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn() }))
const { useServerContext } = require('../../src/contexts/ServerContext')
const { useMultiServerManager } = require('../../src/hooks/useMultiServerManager.js')
const { WIRE_VERSION } = require('@shared/config/wireVersion.js')

const A = 'http://home-server:3001'
const B = 'http://laptop:3001'
const servers = [{ url: A, enabled: true }, { url: B, enabled: true }]
const listOf = (id) => ({ ok: true, status: 200, json: async () => ({ server_id: id, server_name: id, wire_version: WIRE_VERSION, projects: [{ project_id: 'p1', name: 'P1' }] }) })

let serverStatus
const context = () => ({ getEnabledServers: () => servers, serverStatus, updateServerStatus: jest.fn() })

beforeEach(() => {
  localStorage.clear()
  serverStatus = {}
  useServerContext.mockImplementation(context)
  global.fetch = jest.fn(async (url) => listOf(url.startsWith(A) ? 'home-server' : 'laptop'))
})

it('closes the connections and drops the projects of a server whose health turns to another wire, then loads it again when it speaks ours', async () => {
  const onOtherWire = jest.fn()
  const { result, rerender } = renderHook(() => useMultiServerManager({ onOtherWire }))
  await waitFor(() => expect(result.current.projects.map(p => p.composite_key).sort()).toEqual(['home-server:p1', 'laptop:p1']))
  expect(global.fetch).toHaveBeenCalledTimes(2)

  // A is updated to another build while this page is open: its health says so.
  serverStatus = { [A]: { status: 'different_version', wire_version: WIRE_VERSION + 1, server_id: 'home-server' } }
  rerender()
  await waitFor(() => expect(result.current.projects.map(p => p.composite_key)).toEqual(['laptop:p1']))
  expect(onOtherWire).toHaveBeenCalledTimes(1)
  expect(onOtherWire).toHaveBeenCalledWith(A)

  // Another health answer saying the same closes nothing twice.
  serverStatus = { [A]: { ...serverStatus[A], last_seen: 'later' } }
  rerender()
  expect(onOtherWire).toHaveBeenCalledTimes(1)

  // Back on our wire: its list is asked for and its projects return.
  serverStatus = { [A]: { status: 'connected', wire_version: WIRE_VERSION, server_id: 'home-server' } }
  rerender()
  await waitFor(() => expect(result.current.projects.map(p => p.composite_key).sort()).toEqual(['home-server:p1', 'laptop:p1']))
  expect(global.fetch).toHaveBeenCalledTimes(3)
})
