/**
 * hooks/useMultiServerManager.js - a server that refused this browser's list
 * is asked again when a key for it arrives.
 *
 * What this protects: a pairing link opened at the address of the server that
 * serves the page. The project lists are asked for on mount, before the link
 * is redeemed, so that server answered 401; with nothing asking again, its row
 * stayed empty until a reload.
 */
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn() }))
const { useServerContext } = require('../../src/contexts/ServerContext')
const { useMultiServerManager } = require('../../src/hooks/useMultiServerManager.js')
const { setServerKey } = require('../../src/config/serverKeys.js')
const { WIRE_VERSION } = require('@shared/config/wireVersion.js')

const A = 'http://home-server:3001'
const servers = [{ url: A, enabled: true, server_id: null }]

beforeEach(() => {
  localStorage.clear()
  useServerContext.mockReturnValue({ getEnabledServers: () => servers, serverStatus: {}, updateServerStatus: jest.fn(), noteKeyRefused: jest.fn() })
})

it('asks a refused server again once a key for it is stored - and only then', async () => {
  let keyed = false
  global.fetch = jest.fn(async () => keyed
    ? { ok: true, status: 200, json: async () => ({ server_id: 'home-server', server_name: 'WORKSTATION', wire_version: WIRE_VERSION, projects: [{ project_id: 'p1', name: 'P1' }] }) }
    : { ok: false, status: 401, json: async () => ({}) })
  const { result } = renderHook(() => useMultiServerManager())
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  expect(result.current.projects).toEqual([])
  expect(global.fetch).toHaveBeenCalledTimes(1)

  keyed = true
  await act(async () => { setServerKey(A, { key_name: 'k1', key: 'K'.repeat(43) }) })
  await waitFor(() => expect(result.current.projects.map(p => p.composite_key)).toEqual(['home-server:p1']))
  expect(global.fetch).toHaveBeenCalledTimes(2)

  // Answered now: another key change does not fetch it again.
  await act(async () => { setServerKey(A, { key_name: 'k2', key: 'L'.repeat(43) }) })
  expect(global.fetch).toHaveBeenCalledTimes(2)
})

it('a server that failed for another reason is not asked again on a key change', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
  const { result } = renderHook(() => useMultiServerManager())
  await waitFor(() => expect(result.current.isLoading).toBe(false))
  await act(async () => { setServerKey(A, { key_name: 'k1', key: 'K'.repeat(43) }) })
  expect(global.fetch).toHaveBeenCalledTimes(1)
})
