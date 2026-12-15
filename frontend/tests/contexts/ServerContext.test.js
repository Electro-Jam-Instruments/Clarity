/**
 * THE SERVER LIST, FROM THE FLEET (017, 2026-10-19).
 *
 * What this protects - the 0.7.31 duplicates, from the client's side:
 *   - the rail's servers are ONE PER IDENTITY, read from the fleet list the
 *     servers share; never one per address;
 *   - the old per-browser list is moved over ONCE: every address handed to the
 *     fleet, which files it under whoever answers - so office-server.local and
 *     office-server.<tailnet> collapse into one server, said once;
 *   - when a server stops answering at its address, the app tries its OTHER
 *     addresses and switches only to one that answers as the SAME server;
 *     the switch sticks and is said once;
 *   - an access key belongs to the server, and goes only to the addresses
 *     this browser knows are its own: where it was paired, and what that
 *     server states about itself (TODO 023, D22);
 *   - the list is every reachable server's list combined: one server that has
 *     not heard of a machine does not hide it (Laptop, 2026-10-25);
 *   - servers found on Tailscale arrive by themselves: each said once, dev and
 *     test unchecked, one you uncheck stays unchecked; NO key is offered to
 *     one (TODO 023, D22: it shows "needs pairing").
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => false }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const fleet = require('../../src/services/fleet.js')
const { tidyStorage } = require('../../src/config/storageTidy.js')
const { setServerKey, getServerKey, SERVER_KEYS_CHANGED } = require('../../src/config/serverKeys.js')

const LOCAL = 'http://localhost:3001'
const SERVER_C = { server_id: 'office-server-k3m9', name: 'Office-Server', addresses: ['http://office-server.local:3001', 'http://office-server.lan:3001'], self: false }
const SELF = { server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001'], self: true }
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const said = () => announce.mock.calls.map(c => c[0])
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

let fleetList, answers, posted, fleets, accepts

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  fleetList = [SELF, SERVER_C]
  answers = {}          // origin -> health answer, or undefined = unreachable
  fleets = {}           // origin -> that server's own /api/fleet answer
  accepts = {}          // origin -> the key that server accepts
  posted = []
  global.fetch = jest.fn(async (url, init = {}) => {
    const u = new URL(String(url))
    if (u.origin === LOCAL && u.pathname === '/api/fleet') return reply({ ok: true, server_id: 'home-server', servers: fleetList, sync_problems: fleets.problems || {} })
    if (u.pathname === '/api/fleet' && fleets[u.origin]) return reply(fleets[u.origin])
    if (u.pathname === '/api/auth/whoami' && accepts[u.origin]) {
      const ok = new Headers(init.headers || {}).get('x-clarity-token') === accepts[u.origin]
      return reply({ ok: true, key_name: ok ? 'fleet-key' : null })
    }
    if (u.origin === LOCAL && u.pathname === '/api/fleet/servers' && init.method === 'POST') {
      const { address } = JSON.parse(init.body)
      posted.push(address)
      const id = /office-server/.test(address) ? 'office-server-k3m9' : null
      return id ? reply({ ok: true, server_id: id, name: 'Office-Server', already_listed: posted.length > 1, self: false }) : reply({ error: 'No Clarity server answered' }, 404)
    }
    const a = answers[u.origin]
    if (!a) throw new Error('unreachable')
    if (u.pathname === '/api/health') return reply(a)
    return reply({}, 404)
  })
})

describe('servers come from the fleet', () => {
  it('one per identity, the app\'s own server by the page\'s address, others by their first address', async () => {
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(2))
    expect(result.current.servers.map(s => [s.server_id, s.url])).toEqual([
      ['home-server', LOCAL],
      ['office-server-k3m9', 'http://office-server.local:3001']
    ])
    unmount()
  })

  it('a server hidden on this device stays listed but leaves the rail', async () => {
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(2))
    act(() => fleet.setShown('office-server-k3m9', false))
    await waitFor(() => expect(result.current.getEnabledServers().map(s => s.server_id)).toEqual(['home-server']))
    expect(result.current.servers).toHaveLength(2)
    unmount()
  })

  it('a server pushed as added or removed is picked up', async () => {
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(2))
    fleetList = [SELF]
    await act(async () => { window.dispatchEvent(new CustomEvent('clarity-fleet-pushed', { detail: {} })) })
    await waitFor(() => expect(result.current.servers).toHaveLength(1))
    unmount()
  })

  it('a removal pushed while the page’s own server was down is picked up when that server is back - no reload (step 2)', async () => {
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(2))
    fleetList = [SELF]   // its own server caught up while it was down
    await act(async () => { window.dispatchEvent(new CustomEvent('clarity-server-socket-connected', { detail: { serverUrl: 'http://office-server.local:3001' } })) })
    expect(result.current.servers).toHaveLength(2)   // another server's socket: not its own, nothing read
    await act(async () => { window.dispatchEvent(new CustomEvent('clarity-server-socket-connected', { detail: { serverUrl: LOCAL } })) })
    await waitFor(() => expect(result.current.servers).toHaveLength(1))
    unmount()
  })
})

describe('every reachable server\'s list, combined (Laptop, 2026-10-25)', () => {
  const SERVER_D = { server_id: 'server-4', name: 'server-4', addresses: ['http://server-4:3001'] }

  it('a server only another server knows is shown, and why this machine\'s server missed it', async () => {
    fleets['http://office-server.local:3001'] = { ok: true, server_id: 'office-server-k3m9', servers: [{ ...SERVER_C, self: true }, SERVER_D] }
    fleets.problems = { 'office-server-k3m9': "refuses this machine's key" }
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(3))
    expect(result.current.servers.map(s => [s.server_id, s.self])).toEqual([
      ['home-server', true], ['office-server-k3m9', false], ['server-4', false]
    ])
    expect(result.current.servers.find(s => s.server_id === 'office-server-k3m9').problem).toBe("refuses this machine's key")
    unmount()
  })

  it('by the servers\' rule, with no clock: addresses unioned; a removal hides what it names, and an add it never saw keeps the server (step 2)', () => {
    const merged = fleet.mergeFleetLists('home-server', [
      { servers: [SELF, { ...SERVER_C, adds: ['a-c2'] }] },
      { servers: [{ ...SERVER_C, addresses: ['http://192.168.1.32:3001'], adds: ['a-c1'] }, { ...SERVER_D, adds: ['a-d1'] }] },
      { servers: [], removed: [{ server_id: 'server-4', removes: ['a-d1'] }, { server_id: 'office-server-k3m9', removes: ['a-c1'] }] }
    ])
    expect(merged.map(s => s.server_id)).toEqual(['home-server', 'office-server-k3m9'])
    expect(merged[1].addresses).toEqual(['http://office-server.local:3001', 'http://office-server.lan:3001', 'http://192.168.1.32:3001'])
  })

  it('not when this machine\'s server has not joined other servers: its own list only, and the reason on its row', async () => {
    fleets['http://office-server.local:3001'] = { ok: true, server_id: 'office-server-k3m9', servers: [{ ...SERVER_C, self: true }, SERVER_D] }
    fleets.problems = { 'home-server': 'has not joined other servers' }
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers.find(s => s.self)?.problem).toBe('has not joined other servers'))
    expect(result.current.servers.map(s => s.server_id)).toEqual(['home-server', 'office-server-k3m9'])
    expect(global.fetch.mock.calls.some(([u]) => String(u).startsWith('http://office-server.local:3001/api/fleet'))).toBe(false)
    unmount()
  })

  it('the newest statement a server made about itself - its higher counter, never a clock - wins: an old IP stays dropped', () => {
    const merged = fleet.mergeFleetLists('home-server', [
      { servers: [SELF, { ...SERVER_C, name: 'Office-Server', addresses: ['http://100.1.1.1:3001', 'http://office-server:3001'], updated_at: '2026-10-25T11:00:00Z', self_count: 1 }] },
      { servers: [{ ...SERVER_C, name: 'Office-Server (renamed)', addresses: ['http://office-server:3001', 'http://100.2.2.2:3001'], updated_at: '2026-10-25T10:00:00Z', self_count: 2 }] },
      { servers: [{ ...SERVER_C, addresses: ['http://100.1.1.1:3001'] }] }   // an older server, no statement
    ])
    expect(merged[1]).toMatchObject({ name: 'Office-Server (renamed)', addresses: ['http://office-server:3001', 'http://100.2.2.2:3001'] })
  })

  it('a removal one server has heard of hides the server even in a list that has not, whatever times they carry', () => {
    expect(fleet.mergeFleetLists('home-server', [{ servers: [SELF] }, { servers: [{ ...SERVER_D, adds: ['a-d1'] }] }]).map(s => s.server_id)).toEqual(['home-server', 'server-4'])
    expect(fleet.mergeFleetLists('home-server', [{ servers: [SELF] }, { servers: [{ ...SERVER_D, adds: ['a-d1'], updated_at: '2099-01-01T00:00:00Z' }] }, { removed: [{ server_id: 'server-4', removes: ['a-d1'], removed_at: '1999-01-01T00:00:00Z' }] }])
      .map(s => s.server_id)).toEqual(['home-server'])
  })
})

describe('servers found on Tailscale (2026-10-25)', () => {
  const SERVER_D = { server_id: 'server-4', name: 'server-4', addresses: ['http://server-4:3001'], role: 'prod', found: 'tailscale' }
  const DEV = { server_id: 'office-server-3002', name: 'office-server (dev)', addresses: ['http://office-server:3002'], role: 'dev', found: 'tailscale' }
  const push = async () => { await act(async () => { window.dispatchEvent(new CustomEvent('clarity-fleet-pushed', { detail: {} })) }) }

  it('a new one is said once; dev and test start unchecked; what was listed before is not news', async () => {
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(2))
    expect(said().some(m => /Found/.test(m))).toBe(false)
    fleetList = [SELF, SERVER_C, SERVER_D, DEV]
    await push()
    await waitFor(() => expect(result.current.servers).toHaveLength(4))
    expect(said().filter(m => /Found/.test(m))).toEqual(['Found a new server on Tailscale: server-4'])
    expect(result.current.getEnabledServers().map(s => s.server_id)).toEqual(['home-server', 'office-server-k3m9', 'server-4'])
    await push()
    expect(said().filter(m => /Found/.test(m))).toHaveLength(1)
    unmount()
  })

  it('a dev member of a set this browser is paired with is shown by default, as soon as its key arrives; one hidden by choice stays hidden (Part B 6)', async () => {
    const { setMemberKey } = require('../../src/config/serverKeys.js')
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(2))
    fleetList = [SELF, SERVER_C, { ...DEV, found: null }]
    await push()
    await waitFor(() => expect(result.current.servers).toHaveLength(3))
    expect(result.current.getEnabledServers().some(s => s.server_id === DEV.server_id)).toBe(false)   // new, dev, no key: hidden
    act(() => setMemberKey(DEV.server_id, { key_name: 'mine', key: 'm'.repeat(43), addresses: DEV.addresses }))
    await waitFor(() => expect(result.current.getEnabledServers().some(s => s.server_id === DEV.server_id)).toBe(true))
    act(() => fleet.setShown(DEV.server_id, false))
    await waitFor(() => expect(result.current.getEnabledServers().some(s => s.server_id === DEV.server_id)).toBe(false))
    unmount()
  })

  it('one you uncheck stays unchecked until you tick it - finding it again changes nothing', async () => {
    fleetList = [SELF, SERVER_C, SERVER_D]
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(3))
    act(() => fleet.setShown('server-4', false))
    await push()
    await push()
    expect(result.current.getEnabledServers().some(s => s.server_id === 'server-4')).toBe(false)
    act(() => fleet.setShown('server-4', true))
    await waitFor(() => expect(result.current.getEnabledServers().some(s => s.server_id === 'server-4')).toBe(true))
    unmount()
  })

  it('no key is offered to a found server, even one that would take it (D22) - nor to one added by hand', async () => {
    const HAND = { server_id: 'laptop', name: 'laptop', addresses: ['http://laptop:3001'], role: 'prod', found: null }
    fleetList = [SELF, SERVER_C, SERVER_D, HAND]
    localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: LOCAL, servers: fleetList }))
    setServerKey('http://office-server.local:3001', { key_name: 'fleet-key', key: 'K'.repeat(43) })
    accepts['http://server-4:3001'] = 'K'.repeat(43)
    accepts['http://laptop:3001'] = 'K'.repeat(43)
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.servers).toHaveLength(4))
    await act(async () => { await fleet.loadFleet() })
    const offered = global.fetch.mock.calls.filter(([u, init]) => /server-[bd]:3001/.test(String(u)) && new Headers(init?.headers || {}).get('x-clarity-token'))
    expect(offered).toEqual([])
    expect(getServerKey('http://server-4:3001')).toBeNull()
    expect(getServerKey('http://laptop:3001')).toBeNull()
    unmount()
  })
})

describe('moving the old list over, once', () => {
  it('two addresses of one server become one server, said once; the old list is retired', async () => {
    localStorage.setItem('clarity_servers', JSON.stringify({ servers: [
      { url: LOCAL, enabled: true },
      { url: 'http://office-server.local:3001', enabled: true },
      { url: 'http://office-server.lan:3001', enabled: true }
    ] }))
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(said().some(m => /listed 2 times/.test(m))).toBe(true))
    expect(posted).toEqual(['http://office-server.local:3001', 'http://office-server.lan:3001'])   // never its own server
    expect(localStorage.getItem('clarity_servers')).toBeNull()
    expect(result.current.servers.filter(s => s.server_id === 'office-server-k3m9')).toHaveLength(1)
    unmount()
  })

  it('an address nobody answers stays for next time; the rest move', async () => {
    localStorage.setItem('clarity_servers', JSON.stringify({ servers: [
      { url: 'http://office-server.local:3001', enabled: true },
      { url: 'http://server-7:3001', enabled: true }
    ] }))
    const r = await fleet.moveOldList()
    expect(r).toMatchObject({ moved: 1, left: ['http://server-7:3001'] })
    expect(JSON.parse(localStorage.getItem('clarity_servers')).servers.map(s => s.url)).toEqual(['http://server-7:3001'])
  })
})

describe('another address, when one stops answering', () => {
  it('switches only to an address that answers as the SAME server, and remembers it', async () => {
    await fleet.loadFleet()
    const serverC = fleet.fleetServers().find(s => s.server_id === 'office-server-k3m9')
    answers['http://office-server.lan:3001'] = { status: 'ok', wire_version: WIRE_VERSION, server_id: 'workstation' }
    expect(await fleet.findWorkingAddress(serverC)).toBeNull()
    answers['http://office-server.lan:3001'] = { status: 'ok', wire_version: WIRE_VERSION, server_id: 'office-server-k3m9' }
    expect(await fleet.findWorkingAddress(serverC)).toBe('http://office-server.lan:3001')
    expect(fleet.fleetServers().find(s => s.server_id === 'office-server-k3m9').url).toBe('http://office-server.lan:3001')
  })

  it('the rail moves to the working address after repeated failures, and says so once', async () => {
    answers[LOCAL] = { status: 'ok', wire_version: WIRE_VERSION, locked: false }
    answers['http://office-server.lan:3001'] = { status: 'ok', wire_version: WIRE_VERSION, server_id: 'office-server-k3m9', locked: false }
    await fleet.loadFleet()   // the cached list the app starts from
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.serverStatus['http://office-server.local:3001']?.status).toBe('connecting'))   // first failure
    await act(async () => { window.dispatchEvent(new Event(SERVER_KEYS_CHANGED)) })                               // second check
    await waitFor(() => expect(result.current.servers.find(s => s.server_id === 'office-server-k3m9').url).toBe('http://office-server.lan:3001'))
    expect(said().filter(m => m.includes('answers at http://office-server.lan:3001'))).toHaveLength(1)
    unmount()
  })
})

describe('access keys belong to the server, not the address', () => {
  it('a key stored through one address goes to another once THAT server states it (D22) - not because another server listed it', async () => {
    await fleet.loadFleet()
    setServerKey('http://office-server.local:3001', { key_name: 'k1', key: 'x'.repeat(43) })
    expect(Object.keys(JSON.parse(localStorage.getItem('clarity_server_keys')))).toEqual(['office-server-k3m9'])
    expect(getServerKey('http://office-server.lan:3001')).toBeNull()
    fleets['http://office-server.local:3001'] = { ok: true, server_id: 'office-server-k3m9', servers: [{ ...SERVER_C, self: true }] }
    await fleet.loadFleet()
    expect(getServerKey('http://office-server.lan:3001')).toMatchObject({ key_name: 'k1' })
  })

  it('an address the fleet does not know keeps its key under the address', () => {
    setServerKey('http://server-8:3001', { key_name: 'k1', key: 'y'.repeat(43) })
    expect(getServerKey('http://server-8:3001/api/x')).toMatchObject({ key_name: 'k1' })
    expect(getServerKey('http://workstation:3001')).toBeNull()
  })
})

describe('the key for this page\'s own server', () => {
  it('is kept by identity even though the server does not list localhost for itself', async () => {
    await fleet.loadFleet()   // SELF is listed only as http://home-server:3001; the page uses localhost
    setServerKey(LOCAL, { key_name: 'k1', key: 'l'.repeat(43) })
    expect(Object.keys(JSON.parse(localStorage.getItem('clarity_server_keys')))).toEqual(['home-server'])
    expect(getServerKey(LOCAL)).toMatchObject({ key_name: 'k1' })
    await fleet.loadFleet()   // its own list, read with the key, states http://home-server:3001
    expect(getServerKey('http://home-server:3001')).toMatchObject({ key_name: 'k1' })
  })
})

describe('a key is found whatever address the server is reached at', () => {
  const A = 'http://office-server.local:3001'               // first in its fleet entry: the rail uses it
  const B = 'http://office-server.lan:3001'      // listed second
  const IP = 'http://192.168.1.37:3001'                  // reaches it too, listed nowhere
  const KEY = 'k'.repeat(43)
  // Office-Server is locked: it answers in full only a request carrying KEY, at any address.
  // The key travels as the app's fetch wrapper sends it: the one this browser
  // holds for the address asked (config/serverKeys.js).
  const lockedServerC = () => {
    const base = global.fetch
    global.fetch = jest.fn(async (url, init = {}) => {
      const u = new URL(String(url))
      const keyed = (new Headers(init.headers || {}).get('x-clarity-token') || getServerKey(u.origin)?.key) === KEY
      if (u.pathname === '/api/auth/pair/redeem' && u.origin === B) return reply({ ok: true, key_name: 'k1', key: KEY })
      if ([A, B, IP].includes(u.origin)) {
        if (u.pathname === '/api/health') return reply({ status: 'ok', wire_version: WIRE_VERSION, locked: true, ...(keyed ? { server_id: 'office-server-k3m9' } : {}) })
        if (u.pathname === '/api/auth/whoami') return keyed ? reply({ ok: true, key_id: 'k-1', key_name: 'k1' }) : reply({ error: 'key' }, 401)
      }
      return base(url, init)
    })
  }
  const keyNames = () => Object.keys(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}'))

  it('a key an older version saved under one address moves under the id once, and still goes there', async () => {
    lockedServerC()
    localStorage.setItem('clarity_server_keys', JSON.stringify({ [B]: { key_name: 'k1', key: KEY } }))
    tidyStorage()   // the page's start converts the old shape
    await fleet.loadFleet()
    expect(getServerKey(B)).toMatchObject({ key_name: 'k1' })
    expect(getServerKey(A)).toBeNull()
    expect(keyNames()).toEqual(['office-server-k3m9'])
  })

  it('a key saved under an address the fleet does not list is filed by the server\'s own answer', async () => {
    lockedServerC()
    localStorage.setItem('clarity_server_keys', JSON.stringify({ [IP]: { key_name: 'k1', key: KEY } }))
    tidyStorage()   // the page's start converts the old shape
    await fleet.loadFleet()
    expect(keyNames()).toEqual(['office-server-k3m9'])
    expect(getServerKey(IP)).toMatchObject({ key_name: 'k1' })
    expect(getServerKey(A)).toBeNull()
  })

  it('a key whose address answers as no server in the fleet keeps waiting under it', async () => {
    localStorage.setItem('clarity_server_keys', JSON.stringify({ 'http://server-7:3001': { key_name: 'k1', key: KEY } }))
    await fleet.loadFleet()
    expect(keyNames()).toEqual(['http://server-7:3001'])
  })
})

// TODO 023, stage 2 (5.5): this page's own LOCKED server refusing this browser,
// with no server it can use - the "needs pairing" page says it, the context does
// not say "needs pairing ... from the server's menu" as well. And a key stored
// while a check is waiting is asked again at once: that check went out with the
// old key (a page just paired read "needs pairing" until the next poll).
describe('a locked server of its own that this browser is not paired with', () => {
  it('is not said by the context - the needs pairing page says it', async () => {
    fleetList = [SELF]
    answers[LOCAL] = { status: 'ok', service: 'clarity-server', version: '0.8.22', locked: true, server_name: 'Home-Server', wire_version: WIRE_VERSION }
    global.fetch = ((base) => jest.fn(async (url, init) => {
      const u = new URL(String(url))
      if (u.origin === LOCAL && u.pathname === '/api/auth/whoami') return reply({ ok: false, error: 'This server needs pairing' }, 401)
      return base(url, init)
    }))(global.fetch)
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.serverStatus[LOCAL]).toMatchObject({ status: 'needs-key', locked: true }))
    expect(said().filter(t => /needs pairing|paired with/i.test(t))).toEqual([])
    unmount()
  })

  it('a key stored while a check is waiting is asked again when that check ends', async () => {
    fleetList = [SELF]
    answers[LOCAL] = { status: 'ok', service: 'clarity-server', version: '0.8.22', locked: true, server_name: 'Home-Server', wire_version: WIRE_VERSION }
    let release
    const held = new Promise(r => { release = r })
    let healthCalls = 0
    global.fetch = ((base) => jest.fn(async (url, init = {}) => {
      const u = new URL(String(url))
      if (u.origin === LOCAL && u.pathname === '/api/health') {
        healthCalls++
        if (healthCalls === 1) await held   // the first check waits, as on a slow link
      }
      if (u.origin === LOCAL && u.pathname === '/api/auth/whoami') {
        // (the key travels by the app's fetch wrapper, which this mock stands in for)
        return getServerKey(LOCAL) ? reply({ ok: true, key_id: 'k-1', key_name: 'This browser' }) : reply({ ok: false }, 401)
      }
      return base(url, init)
    }))(global.fetch)
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(healthCalls).toBe(1))
    act(() => { setServerKey(LOCAL, { key_name: 'This browser', key: 'n'.repeat(43) }) })
    release()
    await waitFor(() => expect(result.current.serverStatus[LOCAL]).toMatchObject({ status: 'connected', locked: true, key_status: 'keyed' }))
    expect(healthCalls).toBe(2)
    unmount()
  })
})

// rc12: a page paired with one server of a group heard something like "could not
// connect with some server" for the others, which answered and refused it. What
// is said names them and says what to do - one sentence for all that begin at once.
describe('other servers that will not take this browser', () => {
  const SERVER_6 = { server_id: 'server-6', name: 'SERVER-6', addresses: ['http://server-6:3001'], self: false }
  const SERVER_5 = { server_id: 'server-5', name: 'SERVER-5', addresses: ['http://server-5:3001'], self: false }
  const lockedHealth = (server_name) => ({ status: 'ok', service: 'clarity-server', version: '0.8.22', locked: true, server_name, wire_version: WIRE_VERSION })
  const refusing = (origins) => ((base) => jest.fn(async (url, init) => {
    const u = new URL(String(url))
    if (origins.includes(u.origin) && u.pathname === '/api/auth/whoami') return reply({ ok: false, error: 'no key this locked server accepts' }, 401)
    return base(url, init)
  }))(global.fetch)

  it('several at once: ONE sentence naming them all, in rail order, and what to do', async () => {
    fleetList = [SELF, SERVER_6, SERVER_5]
    answers[LOCAL] = { status: 'ok', service: 'clarity-server', version: '0.8.22', server_name: 'Home-Server', wire_version: WIRE_VERSION }
    answers['http://server-6:3001'] = lockedHealth('SERVER-6')
    answers['http://server-5:3001'] = lockedHealth('SERVER-5')
    global.fetch = refusing(['http://server-6:3001', 'http://server-5:3001'])
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => {
      expect(result.current.serverStatus['http://server-6:3001']).toMatchObject({ status: 'needs-key' })
      expect(result.current.serverStatus['http://server-5:3001']).toMatchObject({ status: 'needs-key' })
    })
    await waitFor(() => expect(said().filter(t => /paired/i.test(t))).toEqual(['Not paired with SERVER-5 and SERVER-6 yet. Pair them, or join them to this group.']))
    unmount()
  })

  it('one: "Not paired with SERVER-6 yet. Pair it, or join it to this group." - said once, not again each check', async () => {
    fleetList = [SELF, SERVER_6]
    answers[LOCAL] = { status: 'ok', service: 'clarity-server', version: '0.8.22', server_name: 'Home-Server', wire_version: WIRE_VERSION }
    answers['http://server-6:3001'] = lockedHealth('SERVER-6')
    global.fetch = refusing(['http://server-6:3001'])
    const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
    await waitFor(() => expect(result.current.serverStatus['http://server-6:3001']).toMatchObject({ status: 'needs-key' }))
    await act(() => result.current.checkServerHealth('http://server-6:3001'))
    expect(said().filter(t => /paired/i.test(t))).toEqual(['Not paired with SERVER-6 yet. Pair it, or join it to this group.'])
    unmount()
  })
})
