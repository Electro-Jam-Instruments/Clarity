/**
 * A SET'S MEMBERS, AS THIS BROWSER SEES THEM (TODO 023, 7.8; Brett 2026-11-21).
 *
 * What this protects:
 *   - ONE PAIRING COVERS A MEMBER THAT JOINS LATER: when the server this
 *     browser is paired with says a server joined it, or a socket to it
 *     connects, this browser's key is kept for every member it holds no key
 *     for, at the addresses that server recorded - and a key it already holds
 *     for a member is never replaced. (Brett's live test: a member that joined
 *     after the pairing refused every keyed request.)
 *   - THE BROWSER COPIES NOTHING: a pairing or a removal is never merged into
 *     another member from here - the servers do it - so the only sentence is
 *     the server's own notice ("Pixel 8 is paired with HOME-SERVER.",
 *     "Pixel 8 removed from HOME-SERVER.").
 *   - the words of the Servers column.
 */
import React from 'react'
import { render, act, waitFor, cleanup } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => false }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), announceAfterDialogs: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const { ServerProvider } = require('../../src/contexts/ServerContext.jsx')
const { setServerKey, getServerKey, isAwaitingCopy } = require('../../src/config/serverKeys.js')
const { SERVER_SOCKET_CONNECTED } = require('../../src/services/socketConnection.js')
const rc = require('../../src/services/recordCopy.js')

const LOCAL = 'http://localhost:3001'
const STUDIO_PC = 'http://workstation:3001'
const LAPTOP = 'http://laptop:3001'
const MINE = 'm'.repeat(43)
const OTHER = 'o'.repeat(43)
const SERVERS = [
  { server_id: 'home-server', name: 'HOME-SERVER', addresses: ['http://home-server:3001'], self: true },
  { server_id: 'workstation', name: 'WORKSTATION', addresses: [STUDIO_PC] },
  { server_id: 'laptop', name: 'Laptop', addresses: [LAPTOP] }
]
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const said = () => announce.mock.calls.map(c => c[0])
const dispatch = (name, detail) => act(async () => { window.dispatchEvent(new CustomEvent(name, { detail })) })

let members, calls

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  // HOME-SERVER's own record of its members: WORKSTATION only, until the laptop joins.
  members = [{ server_id: 'workstation', server_name: 'WORKSTATION', addresses: [STUDIO_PC] }]
  calls = []
  global.fetch = jest.fn(async (url, init = {}) => {
    const u = new URL(String(url))
    calls.push(`${init.method || 'GET'} ${u.origin}${u.pathname}`)
    if (u.origin === LOCAL && u.pathname === '/api/fleet') return reply({ ok: true, server_id: 'home-server', servers: SERVERS })
    if (u.pathname === '/api/auth/whoami') return reply({ ok: true, key_id: 'k-me', key_name: 'mine' })
    if (u.origin === LOCAL && u.pathname === '/api/auth/key-records') return reply({ ok: true, records: [], members })
    return reply({}, 404)
  })
  setServerKey(LOCAL, { key_name: 'mine', key: MINE })
})
afterEach(cleanup)

async function page() {
  render(<ServerProvider><div /></ServerProvider>)
  await waitFor(() => expect(JSON.parse(localStorage.getItem('clarity_fleet') || '{}').servers).toHaveLength(3))
}

describe('a member that joins later gets this browser\'s key', () => {
  it('when the server says a server joined it: kept for the new member, awaiting its copy; a member already keyed keeps its own', async () => {
    await page()
    setServerKey(STUDIO_PC, { key_name: 'studio', key: OTHER })
    members = [...members, { server_id: 'laptop', server_name: 'Laptop', addresses: [LAPTOP] }]
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'server-joined', data: { joined_server_name: 'Laptop', how: 'request' } })
    await waitFor(() => expect(getServerKey(LAPTOP)).toEqual({ key_name: 'mine', key: MINE }))
    expect(isAwaitingCopy(LAPTOP)).toBe(true)
    expect(getServerKey(STUDIO_PC)).toEqual({ key_name: 'studio', key: OTHER })
  })

  it('when the server says another member passed on a server - one that joined another member, or joined again after a removal (step 2)', async () => {
    await page()
    members = [...members, { server_id: 'laptop', server_name: 'Laptop', addresses: [LAPTOP] }]
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'member-merged', data: { member_server_id: 'laptop', member_server_name: 'Laptop', introduced_by_name: 'WORKSTATION' } })
    await waitFor(() => expect(getServerKey(LAPTOP)).toEqual({ key_name: 'mine', key: MINE }))
  })

  it('when a socket to a keyed server connects - a member that joined while this page was closed', async () => {
    members = [...members, { server_id: 'laptop', server_name: 'Laptop', addresses: [LAPTOP] }]
    await page()
    await dispatch(SERVER_SOCKET_CONNECTED, { serverUrl: LOCAL })
    await waitFor(() => expect(getServerKey(LAPTOP)).toEqual({ key_name: 'mine', key: MINE }))
  })

  // 2026-11-21: a member refused the older key this browser held for it, for good.
  it("a member that refuses the key held for it: that key is dropped and the set's key takes its place, with no reload", async () => {
    members = [...members, { server_id: 'laptop', server_name: 'Laptop', addresses: [LAPTOP] }]
    setServerKey(LAPTOP, { key_name: 'from an older install', key: OTHER, server_id: 'laptop' })
    const base = global.fetch
    const { WIRE_VERSION } = require('@shared/config/wireVersion.js')
    global.fetch = jest.fn(async (url, init = {}) => {
      const u = new URL(String(url))
      // The laptop takes the set's key only.
      if (u.origin === LAPTOP && u.pathname === '/api/health') return reply({ status: 'ok', service: 'clarity-server', locked: true, server_name: 'Laptop', wire_version: WIRE_VERSION })
      if (u.origin === LAPTOP && u.pathname === '/api/auth/whoami') return getServerKey(LAPTOP)?.key === MINE ? reply({ ok: true, key_id: 'k-me' }) : reply({}, 401)
      return base(url, init)
    })
    await page()
    await waitFor(() => expect(getServerKey(LAPTOP)).toEqual({ key_name: 'mine', key: MINE }))
    await waitFor(() => expect(isAwaitingCopy(LAPTOP)).toBe(false))             // the laptop took it
  })

  it('a server this browser holds no key for gives nothing', async () => {
    await page()
    members = [{ server_id: 'laptop', server_name: 'Laptop', addresses: [LAPTOP] }]
    await act(async () => { await rc.keyMembersOf(STUDIO_PC) })
    expect(getServerKey(LAPTOP)).toBeNull()
  })
})

describe('the browser copies nothing', () => {
  it('a pairing and a removal: only the server\'s own notice is said, and nothing is merged anywhere', async () => {
    await page()
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'key-paired', data: { key_id: 'k-pixel', key_name: 'Pixel 8', paired_how: 'link', paired_by: 'k-me' } })
    await dispatch('clarity-access-notice', { serverUrl: LOCAL, event: 'key-removed', data: { key_id: 'k-pixel', key_name: 'Pixel 8' } })
    await new Promise(r => setTimeout(r, 50))
    expect(said()).toEqual(['Pixel 8 is paired with HOME-SERVER.', 'Pixel 8 removed from HOME-SERVER.'])
    expect(calls.filter(c => /merge/.test(c))).toEqual([])
  })
})

describe('the words', () => {
  it('lists', () => {
    expect(rc.listWords(['WORKSTATION', 'Laptop'])).toBe('WORKSTATION and Laptop')
    expect(rc.listWords(['HOME-SERVER', 'WORKSTATION', 'Laptop'])).toBe('HOME-SERVER, WORKSTATION and Laptop')
  })

  it('the Servers column: "HOME-SERVER, WORKSTATION, Laptop. Not yet on Office-Server."', () => {
    const held = [{ name: 'WORKSTATION', active: new Set(['k-pixel']) }, { name: 'Laptop', active: new Set(['k-pixel']) }, { name: 'Office-Server', active: null }]
    expect(rc.serversWords('k-pixel', 'HOME-SERVER', held)).toBe('HOME-SERVER, WORKSTATION, Laptop. Not yet on Office-Server.')
    expect(rc.serversWords('k-pixel', 'HOME-SERVER', [])).toBe('HOME-SERVER.')
  })
})
