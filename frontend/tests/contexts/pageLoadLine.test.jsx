/**
 * WHEN THE PAGE MAY WRITE WHY IT LOADED (issue #202): only its own server's
 * yes sends the line. A locked server that this browser is not paired with
 * would refuse it, so it waits for the pairing, and then goes once.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => true }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const { setServerKey } = require('../../src/config/serverKeys.js')
const { watchPageLoad } = require('../../src/services/pageLoad.js')

const OWN = 'http://localhost:3001'
const LAPTOP = 'http://laptop:3101'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

let paired, written
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  paired = false
  written = []
  global.fetch = jest.fn(async (url, init) => {
    const u = new URL(String(url), OWN)
    if (u.pathname === '/api/client-log') { written.push({ to: u.origin, ...JSON.parse(init.body) }); return reply({}, 204) }
    if (u.pathname === '/api/fleet') {
      return reply({ ok: true, server_id: 'home-server', servers: [
        { server_id: 'home-server', name: 'home-server', addresses: [OWN], self: true },
        { server_id: 'laptop', name: 'laptop', addresses: [LAPTOP] }
      ] })
    }
    if (u.pathname === '/api/health') return reply({ status: 'ok', locked: true, wire_version: WIRE_VERSION, server_id: u.origin === LAPTOP ? 'laptop' : 'home-server' })
    if (u.pathname === '/api/auth/whoami') return u.origin === LAPTOP || paired ? reply({ ok: true, key_id: 'k-me' }) : reply({ ok: false, error: 'This server needs pairing' }, 401)
    return reply({}, 404)
  })
  setServerKey(LAPTOP, { key_name: 'mine', key: 'm'.repeat(43) })
})

it('waits while its own server refuses this browser, whatever another server says, and goes once when it is paired', async () => {
  watchPageLoad({ navigation: 'reload' })
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(result.current.serverStatus[OWN]?.status).toBe('needs-key'))
  await act(async () => { await result.current.checkServerHealth(LAPTOP) })
  expect(result.current.serverStatus[LAPTOP]?.status).toBe('connected')
  expect(written).toEqual([])

  paired = true
  setServerKey(OWN, { key_name: 'mine', key: 'n'.repeat(43) })
  await act(async () => { await result.current.checkServerHealth(OWN, { fresh: true }) })
  await waitFor(() => expect(result.current.serverStatus[OWN]?.status).toBe('connected'))
  await act(async () => { await result.current.checkServerHealth(OWN, { fresh: true }) })
  expect(written).toEqual([{ to: OWN, tag: 'page-load', data: expect.objectContaining({ reason: 'reload' }) }])
  unmount()
})
