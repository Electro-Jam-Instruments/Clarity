/**
 * THE ROW NEVER SAYS "CONNECTED" FOR A SERVER THAT REFUSES THIS BROWSER'S KEY
 * (Part B 3, Brett's live test 2026-11-21).
 *
 * /health is keyless and public, so "it answered" is not "it takes us". What
 * this protects:
 *   - a socket whose handshake the server refused for its key turns the row
 *     to needs-key at once, and the server is asked there and then - not at
 *     the next poll. A key it refuses is KEPT (a refusal is no proof the
 *     key is dead) and the row reads "Key not accepted"; a pairing link
 *     replaces it, and the server taking it again puts the row right;
 *   - the project list's 401 does the same, and is not "offline";
 *   - a health check that could not ask how the server stands with this
 *     browser (whoami unanswered) does not turn the row to "connected";
 *   - one that finds the key accepted again does.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => true }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const { setServerKey, setMemberKey, getServerKey } = require('../../src/config/serverKeys.js')
const { SERVER_SOCKET_REFUSED } = require('../../src/services/socketConnection.js')
const { useMultiServerManager } = require('../../src/hooks/useMultiServerManager.js')

const LOCAL = 'http://localhost:3001'
const LAPTOP = 'http://laptop:3101'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

let whoamiAt
beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  whoamiAt = { [LOCAL]: 200, [LAPTOP]: 200 }
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    if (u.origin === LOCAL && u.pathname === '/api/fleet') {
      return reply({ ok: true, server_id: 'home-server', servers: [
        { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
        { server_id: 'laptop', name: 'laptop', addresses: [LAPTOP] }
      ] })
    }
    if (u.pathname === '/api/health') return reply({ status: 'ok', locked: true, wire_version: WIRE_VERSION, server_id: u.origin === LAPTOP ? 'laptop' : 'home-server' })
    if (u.pathname === '/api/auth/whoami') {
      const s = whoamiAt[u.origin]
      if (s === 0) throw new Error('no answer')
      return reply(s === 200 ? { ok: true, key_id: 'k-me' } : { ok: false, error: 'This server needs pairing' }, s)
    }
    if (u.pathname === '/api/projects') return reply({ ok: false, error: 'This server needs pairing' }, 401)
    return reply({}, 404)
  })
  setServerKey(LOCAL, { key_name: 'mine', key: 'm'.repeat(43) })
})

const statusOf = (result, url) => result.current.serverStatus[url]

it('a refused socket turns a connected row to needs-key and asks the server at once: the refused key is KEPT ("Key not accepted"); a check that cannot ask keeps it; an accepted key puts it right', async () => {
  setServerKey(LAPTOP, { key_name: 'mine', key: 'm'.repeat(43) })
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(statusOf(result, LAPTOP)?.status).toBe('connected'))
  whoamiAt[LAPTOP] = 401
  await act(async () => { window.dispatchEvent(new CustomEvent(SERVER_SOCKET_REFUSED, { detail: { serverUrl: LAPTOP } })) })
  expect(statusOf(result, LAPTOP).status).toBe('needs-key')
  await waitFor(() => expect(statusOf(result, LAPTOP)).toMatchObject({ status: 'needs-key', key_status: 'rejected' }))
  expect(getServerKey(LAPTOP)).not.toBeNull()
  expect(getServerKey(LOCAL)).not.toBeNull()
  // whoami unanswered: not known to take this browser, so not "connected".
  whoamiAt[LAPTOP] = 0
  await act(async () => { await result.current.checkServerHealth(LAPTOP) })
  expect(statusOf(result, LAPTOP).status).toBe('needs-key')
  whoamiAt[LAPTOP] = 200
  await act(async () => { await result.current.checkServerHealth(LAPTOP) })
  expect(statusOf(result, LAPTOP).status).toBe('connected')
  unmount()
})

// A SERVER INSTALLED AGAIN AT A KNOWN ADDRESS (2026-11-21): the browser kept
// showing the old server's name. Its refusal does not drop the key: only
// the server saying the key was removed does; a pairing link replaces it.
it('a server installed again at a known address is shown as itself, its key not accepted - and kept', async () => {
  setServerKey(LAPTOP, { key_name: 'mine', key: 'm'.repeat(43) })
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(statusOf(result, LAPTOP)?.status).toBe('connected'))
  const before = global.fetch
  global.fetch = jest.fn(async (url, init) => {
    const u = new URL(String(url))
    // The new install: locked, and it knows none of this browser's keys.
    if (u.origin === LAPTOP && u.pathname === '/api/health') return reply({ status: 'ok', service: 'clarity-server', locked: true, wire_version: WIRE_VERSION, server_name: 'Laptop' })
    return before(url, init)
  })
  whoamiAt[LAPTOP] = 401
  await act(async () => { await result.current.checkServerHealth(LAPTOP) })
  await waitFor(() => expect(statusOf(result, LAPTOP)).toMatchObject({ status: 'needs-key', key_status: 'rejected', server_name: 'Laptop' }))
  expect(getServerKey(LAPTOP)).not.toBeNull()
  unmount()
})

it('a member\'s key awaiting its copy, refused on the socket, reads "Needs pairing"', async () => {
  setMemberKey('laptop', { key_name: 'mine', key: 'm'.repeat(43), addresses: [LAPTOP] })
  whoamiAt[LAPTOP] = 401
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(statusOf(result, LAPTOP)?.status).toBe('needs-key'))
  await act(async () => { window.dispatchEvent(new CustomEvent(SERVER_SOCKET_REFUSED, { detail: { serverUrl: LAPTOP } })) })
  expect(statusOf(result, LAPTOP)).toMatchObject({ status: 'needs-key', key_status: 'missing' })
  unmount()
})

it('the project list refused for its key is "needs-key", not "offline"', async () => {
  setServerKey(LAPTOP, { key_name: 'mine', key: 'm'.repeat(43) })
  const { result, unmount } = renderHook(() => ({ ctx: useServerContext(), mgr: useMultiServerManager() }), { wrapper })
  await waitFor(() => expect(result.current.ctx.servers).toHaveLength(2))
  whoamiAt[LAPTOP] = 401
  await act(async () => { await result.current.mgr.fetchServerProjects(LAPTOP) })
  expect(result.current.ctx.serverStatus[LAPTOP].status).toBe('needs-key')
  await waitFor(() => expect(result.current.ctx.serverStatus[LAPTOP]).toMatchObject({ status: 'needs-key', key_status: 'rejected' }))
  expect(getServerKey(LAPTOP)).not.toBeNull()
  unmount()
})

// A MEMBER REFUSING WHILE THIS PAGE'S OWN SERVER STILL READS "needs-key" (CI run 2,
// realorigins: a page just paired, its own server's check not back yet). Only the page's
// own server is left to the "needs pairing" page; the member's sentence is said.
it('a member that refuses while the page\'s own server still reads needs-key is said, once', async () => {
  const { announce } = require('../../src/services/liveRegion')
  whoamiAt[LOCAL] = 401
  whoamiAt[LAPTOP] = 401
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(statusOf(result, LOCAL)?.status).toBe('needs-key'))
  await act(async () => { await result.current.checkServerHealth(LAPTOP) })
  expect(statusOf(result, LAPTOP).status).toBe('needs-key')
  whoamiAt[LOCAL] = 200
  await act(async () => { await result.current.checkServerHealth(LOCAL) })
  await act(async () => { await result.current.checkServerHealth(LAPTOP) })
  const said = announce.mock.calls.map(c => c[0]).filter(t => /^Not paired with/.test(t))
  expect(said).toEqual(['Not paired with laptop yet. Pair it, or join it to this group.'])
  unmount()
})

// THIS BROWSER NOT REACHING A SERVER IS NEVER A KEY REFUSAL (review 2, H3).
// Only the server's own answer - its 401, or its refused socket - says "Needs
// pairing" or "Key not accepted". The page's own server reaching it changes
// nothing: the row reads "connecting", then offline, and the server's other
// addresses are tried.
describe('a locked member this browser cannot reach, though its own server can', () => {
  const HOME_ONLY = 'http://laptop.local:3101'       // resolves at home only
  const ANYWHERE = 'http://192.168.1.21:3101'
  let probes
  // The fleet lists the laptop at `addresses`; this browser reaches only those in `reachable`.
  function away({ addresses, reachable = [], whoami = 200 }) {
    const before = global.fetch
    probes = 0
    global.fetch = jest.fn(async (url, init) => {
      const u = new URL(String(url))
      if (u.origin === LOCAL && u.pathname === '/api/fleet') {
        return reply({ ok: true, server_id: 'home-server', servers: [
          { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
          { server_id: 'laptop', name: 'laptop', addresses }
        ] })
      }
      if (u.origin === LOCAL && u.pathname === '/api/fleet/probe') { probes++; return reply({ ok: true, reachable: true, wire_version: WIRE_VERSION, locked: true }) }
      if (addresses.includes(u.origin)) {
        if (!reachable.includes(u.origin)) throw new TypeError('Failed to fetch')
        if (u.pathname === '/api/health') return reply({ status: 'ok', locked: true, wire_version: WIRE_VERSION, server_id: 'laptop' })
        if (u.pathname === '/api/auth/whoami') return reply(whoami === 200 ? { ok: true, key_id: 'k-me' } : { ok: false, error: 'This server needs pairing' }, whoami)
      }
      return before(url, init)
    })
    setMemberKey('laptop', { key_name: 'mine', key: 'm'.repeat(43), addresses })
  }
  const check = (result, url) => act(async () => { await result.current.checkServerHealth(url) })
  const laptop = (result) => result.current.servers.find(s => s.server_id === 'laptop')

  it('reachable only at its second address: the page moves to it and the row ends connected', async () => {
    away({ addresses: [HOME_ONLY, ANYWHERE], reachable: [ANYWHERE] })
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(statusOf(result, HOME_ONLY)?.status).toBe('connecting'))   // the first failure: still trying
    await check(result, HOME_ONLY)                                                        // the second: its other address is tried
    await waitFor(() => expect(laptop(result).url).toBe(ANYWHERE))
    await waitFor(() => expect(statusOf(result, ANYWHERE)).toMatchObject({ status: 'connected', key_status: 'keyed' }))
    expect(probes).toBeGreaterThan(0)                                                     // its own server did say "up, and locked"
    expect(Object.values(result.current.serverStatus).some(s => s.status === 'needs-key')).toBe(false)
    unmount()
  })

  it('reachable, and it refuses the key itself: "Needs pairing"', async () => {
    away({ addresses: [HOME_ONLY, ANYWHERE], reachable: [HOME_ONLY, ANYWHERE], whoami: 401 })
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(statusOf(result, HOME_ONLY)).toMatchObject({ status: 'needs-key', key_status: 'missing' }))
    unmount()
  })

  it('reachable at no address by this browser: "connecting", then offline - never a pairing word', async () => {
    away({ addresses: [HOME_ONLY, ANYWHERE] })
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    const seen = []
    const note = () => seen.push(statusOf(result, HOME_ONLY)?.status)
    await waitFor(() => expect(statusOf(result, HOME_ONLY)?.status).toBe('connecting'))
    note()
    for (let n = 0; n < 3; n++) { await check(result, HOME_ONLY); note() }
    expect(statusOf(result, HOME_ONLY).status).toBe('stopped')                            // the rail's "Offline"
    expect(seen).not.toContain('needs-key')
    expect(laptop(result).url).toBe(HOME_ONLY)                                            // nothing answered: no move
    expect(probes).toBeGreaterThan(0)
    unmount()
  })
})
