/**
 * THE JOIN GAP (rc23 real-machine report, 2026-12-04). A page asks a member that has not yet taken the group's
 * record of this browser: it is refused. Then the record arrives - and the page must offer its key again, and
 * be taken. On rc23 the key that replaced an older refused one was not "awaiting its copy", so the refusal in
 * that gap dropped it and marked it refused for good: the server that joined last and the server it joined
 * read "Needs pairing" on each other's pages, both ways, until the site's data was cleared.
 *
 * What this protects:
 *   - the approver's page: its server says a server joined it; the joiner refuses this browser's key until it
 *     has adopted the group; once the group record reaches it, the key is offered again and taken;
 *   - the joiner's page (one that did not press Join, so it collects no join key): its server says it joined;
 *     the server it joined refuses the key until the joiner's own devices reach it; then it takes it;
 *   - a refused key is kept: a refusal is noted for this page load only, and the set's key takes the
 *     place of a key refused now; outside a group change it is not offered again.
 */
import React from 'react'
import { render, act, waitFor, cleanup } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => false }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), announceAfterDialogs: jest.fn() }))
const { ServerProvider } = require('../../src/contexts/ServerContext.jsx')
const { setServerKey, getServerKey, isAwaitingCopy } = require('../../src/config/serverKeys.js')
const { WIRE_VERSION } = require('@shared/config/wireVersion.js')

const LOCAL = 'http://localhost:3001'
const OTHER_URL = 'http://server-4:3001'
const MINE = 'm'.repeat(43)
const OLD = 'o'.repeat(43)
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const dispatch = (name, detail) => act(async () => { window.dispatchEvent(new CustomEvent(name, { detail })) })

let members, holds, asked
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5)) })

/**
 * This page's own server `own` and one other server `other` (at OTHER_URL). The other server takes only the keys
 * in `holds`; this page's server lists the members in `members`.
 */
function servers(own, other) {
  const SERVERS = [
    { server_id: own, name: own, addresses: ['http://server-5:3001'], self: true },
    { server_id: other, name: other, addresses: [OTHER_URL] }
  ]
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    if (u.origin === LOCAL && u.pathname === '/api/fleet') return reply({ ok: true, server_id: own, servers: SERVERS })
    if (u.origin === LOCAL && u.pathname === '/api/auth/key-records') return reply({ ok: true, records: [], members })
    if (u.origin === LOCAL && u.pathname === '/api/auth/whoami') return reply({ ok: true, key_id: 'k-me' })
    if (u.origin === OTHER_URL && u.pathname === '/api/health') return reply({ status: 'ok', service: 'clarity-server', locked: true, server_id: other, server_name: other, wire_version: WIRE_VERSION })
    if (u.origin === OTHER_URL && u.pathname === '/api/auth/whoami') {
      const key = getServerKey(OTHER_URL)?.key
      asked.push(key)
      return holds.has(key) ? reply({ ok: true, key_id: 'k-me' }) : reply({}, 401)
    }
    return reply({}, 404)
  })
  setServerKey(LOCAL, { key_name: 'mine', key: MINE, server_id: own })
  // A key this browser held for the other server from an older install, under the same id (an address's key filed under it).
  setServerKey(OTHER_URL, { key_name: 'from an older install', key: OLD, server_id: other })
}

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  members = []
  holds = new Set()
  asked = []
})
afterEach(cleanup)

async function page() {
  render(<ServerProvider><div /></ServerProvider>)
  await waitFor(() => expect(JSON.parse(localStorage.getItem('clarity_fleet') || '{}').servers).toHaveLength(2))
  // The older install's key is refused before any join: noted for this load, not dropped.
  await waitFor(() => expect(asked).toContain(OLD))
  await settle()
  expect(getServerKey(OTHER_URL)).not.toBeNull()   // never dropped: the older key, or the set's key in its place
  expect(localStorage.getItem('clarity_key_refused_at')).toBeNull()
}

describe('the join gap: a key refused before the group record arrives is offered again when it arrives', () => {
  it("the approver's page: the joiner refuses until it has adopted the group, then takes this browser's key", async () => {
    servers('home-server', 'laptop')
    await page()
    // Approved here: the laptop is a member on this server, and has not adopted the group yet.
    members = [{ server_id: 'laptop', server_name: 'laptop', addresses: [OTHER_URL] }]
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'server-joined', data: { joined_server_id: 'laptop', joined_server_name: 'laptop', how: 'request' } })
    await waitFor(() => expect(asked).toContain(MINE))   // asked in the gap, and refused
    await settle()
    // The laptop adopted the group (it holds this server's devices now), and its own devices reach this server.
    holds.add(MINE)
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'key-merged', data: { key_id: 'k-laptop', key_name: 'Edge on laptop', added_by: 'laptop', from_server_id: 'laptop' } })
    await waitFor(() => expect(getServerKey(OTHER_URL)).toEqual({ key_name: 'mine', key: MINE }))
    await waitFor(() => expect(isAwaitingCopy(OTHER_URL)).toBe(false))   // taken
  })

  it("the joiner's page that did not press Join: the server it joined refuses until the joiner's devices reach it, then takes the key", async () => {
    servers('laptop', 'home-server')
    await page()
    // This server joined home-server's group; this page holds no join result to collect.
    members = [{ server_id: 'home-server', server_name: 'home-server', addresses: [OTHER_URL] }]
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'join-decided', data: { decision: 'approved', target: { server_id: 'home-server', server_name: 'home-server' }, members, server_name: 'laptop' } })
    await waitFor(() => expect(asked).toContain(MINE))
    await settle()
    // This server's own devices reached home-server (its first exchange): from now on it takes the key.
    holds.add(MINE)
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'member-merged', data: { member_server_id: 'workstation', member_server_name: 'workstation', added_by: 'home-server', from_server_id: 'home-server' } })
    await waitFor(() => expect(getServerKey(OTHER_URL)).toEqual({ key_name: 'mine', key: MINE }))
    await waitFor(() => expect(isAwaitingCopy(OTHER_URL)).toBe(false))
  })

  it('the same, when the member is reached at an address an older install\'s key (another id) was saved under: that key is never sent there (rc25 Pass A)', async () => {
    servers('home-server', 'laptop')
    // The older install's key is filed under that install's id, at the address the laptop answers at now.
    localStorage.clear()
    setServerKey(LOCAL, { key_name: 'mine', key: MINE, server_id: 'home-server' })
    setServerKey(OTHER_URL, { key_name: 'from an older install', key: OLD, server_id: 'laptop-old' })
    render(<ServerProvider><div /></ServerProvider>)
    await waitFor(() => expect(asked.length).toBeGreaterThan(0))   // asked with no key: none is the laptop's yet
    members = [{ server_id: 'laptop', server_name: 'laptop', addresses: [OTHER_URL] }]
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'server-joined', data: { joined_server_id: 'laptop', joined_server_name: 'laptop', how: 'request' } })
    await waitFor(() => expect(asked).toContain(MINE))
    await settle()
    holds.add(MINE)
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'key-merged', data: { key_id: 'k-laptop', key_name: 'Edge on laptop', added_by: 'laptop', from_server_id: 'laptop' } })
    await waitFor(() => expect(getServerKey(OTHER_URL)).toEqual({ key_name: 'mine', key: MINE }))
    await waitFor(() => expect(isAwaitingCopy(OTHER_URL)).toBe(false))
    expect(asked).not.toContain(OLD)
  })

  it("the set's key takes the place of a key refused now; outside a group change it is not offered again, and nothing is dropped", async () => {
    servers('home-server', 'laptop')
    members = [{ server_id: 'laptop', server_name: 'laptop', addresses: [OTHER_URL] }]
    await page()
    await waitFor(() => expect(asked).toContain(MINE))
    await settle()
    const count = asked.filter(k => k === MINE).length
    await settle()
    expect(getServerKey(OTHER_URL)).toEqual({ key_name: 'mine', key: MINE })
    expect(isAwaitingCopy(OTHER_URL)).toBe(true)
    expect(asked.filter(k => k === MINE).length).toBe(count)
  })
})
