/**
 * WHICH SERVERS GET THIS BROWSER'S KEY (TODO 023, D22; stage 0).
 *
 * The hole: services/fleet.js openFoundServers sent every key this browser
 * held to any server listed as found on Tailscale, and a key went to every
 * address any server's list gave its server's id. A machine on the tailnet
 * that answered like Clarity, or put itself in a list under a known server's
 * id, collected Brett's keys.
 *
 * What this proves:
 *   - no key leaves for a FOUND server this browser never paired with;
 *   - no key leaves for an address another server REPORTED for a known server;
 *   - a server's own statement of its addresses, read from it with the key, does count;
 *   - a single-server setup is unchanged: its key goes to the page's own server;
 *   - keys saved before this change keep going where they already went.
 */

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))

const { webcrypto } = require('crypto')

const KEY_A = 'A'.repeat(43)
const KEY_B = 'B'.repeat(43)

beforeAll(() => {
  if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto
})

/** Fresh modules over a fetch that answers per URL; returns what each request carried. */
function load(answer) {
  const sent = []
  delete window.__clarityKeyFetch
  window.fetch = jest.fn((input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url
    const headers = init.headers instanceof Headers ? init.headers : new Headers(init.headers || {})
    sent.push({ url, token: headers.get('x-clarity-token') })
    const body = answer(url, headers.get('x-clarity-token'))
    return Promise.resolve({ ok: !!body, status: body ? 200 : 401, json: () => Promise.resolve(body || { error: 'no' }) })
  })
  let keys, fleet
  jest.isolateModules(() => {
    keys = require('../../src/config/serverKeys.js')
    fleet = require('../../src/services/fleet.js')
  })
  return { keys, fleet, sent }
}

const entry = (server_id, addresses, extra = {}) => ({ server_id, name: server_id, addresses, updated_at: '2026-11-20T00:00:00Z', self_count: 1, ...extra })

beforeEach(() => localStorage.clear())

describe('a FOUND server gets no key (D22)', () => {
  it('loading the list offers none of the held keys to a server found on Tailscale', async () => {
    const own = { ok: true, server_id: 'home-server', servers: [entry('home-server', ['http://home-server:3001'], { self: true }), entry('server-4', ['http://server-4:3001'], { found: 'tailscale' })], removed: [] }
    const { keys, fleet, sent } = load((url) => {
      if (url === 'http://localhost:3001/api/fleet') return own
      if (url.startsWith('http://server-4:3001')) return { ok: true, key_name: 'yes-i-take-any-key', servers: [] }
      return null
    })
    localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: 'http://localhost:3001', servers: own.servers }))
    keys.setServerKey('http://localhost:3001', { key_name: 'mine', key: KEY_A })
    await fleet.loadFleet()
    const toStranger = sent.filter(r => r.url.startsWith('http://server-4:3001'))
    expect(toStranger.every(r => r.token === null)).toBe(true)
    expect(keys.getServerKey('http://server-4:3001')).toBeNull()
  })
})

describe('a REPORTED address of a known server gets no key (D22)', () => {
  it('an address only another server\'s list gives is not sent the key', async () => {
    localStorage.setItem('clarity_fleet', JSON.stringify({
      server_id: 'workstation', local: 'http://localhost:3001',
      servers: [entry('workstation', ['http://workstation:3001'], { self: true }), entry('home-server', ['http://home-server:3001', 'http://office-server:3001'])]
    }))
    const { keys, sent } = load(() => ({ ok: true }))
    keys.setServerKey('http://home-server:3001', { key_name: 'mine', key: KEY_B })
    await window.fetch('http://office-server:3001/api/projects')
    await window.fetch('http://home-server:3001/api/projects')
    expect(sent.find(r => r.url.startsWith('http://office-server')).token).toBeNull()
    expect(sent.find(r => r.url.startsWith('http://home-server')).token).toBe(KEY_B)
    expect(keys.getServerKey('http://office-server:3001')).toBeNull()
  })

  it('the rail uses an address the key goes to, not a reported one listed first', () => {
    localStorage.setItem('clarity_fleet', JSON.stringify({
      server_id: 'workstation', local: 'http://localhost:3001',
      servers: [entry('workstation', ['http://workstation:3001'], { self: true }), entry('home-server', ['http://office-server:3001', 'http://home-server:3001'])]
    }))
    const { keys, fleet } = load(() => null)
    keys.setServerKey('http://home-server:3001', { key_name: 'mine', key: KEY_B })
    expect(fleet.fleetServers().find(s => s.server_id === 'home-server').url).toBe('http://home-server:3001')
  })

  // NAMES BEFORE NUMBERS (2026-11-21): Settings > Servers showed a member as
  // http://100.64.0.7:3008, not the name it was joined by.
  it('the address in use is the one the server was paired or joined by, whatever order the list has', () => {
    localStorage.setItem('clarity_fleet', JSON.stringify({
      server_id: 'laptop', local: 'http://localhost:3001',
      servers: [entry('laptop', ['http://laptop:3001'], { self: true }), entry('home-server', ['http://100.64.0.7:3001', 'http://home-server:3001'])]
    }))
    const { keys, fleet } = load(() => null)
    // The member as the joined server recorded it: the name typed at "Join a server" first.
    keys.setMemberKey('home-server', { key_name: 'mine', key: KEY_B, addresses: ['http://home-server:3001', 'http://100.64.0.7:3001'] })
    const row = fleet.fleetServers().find(s => s.server_id === 'home-server')
    expect(row.url).toBe('http://home-server:3001')
    expect(row.addresses.filter(a => a !== row.url)).toEqual(['http://100.64.0.7:3001'])
  })

  it('the server\'s OWN statement of its addresses, read from it with the key, does count', async () => {
    const servers = [entry('workstation', ['http://workstation:3001'], { self: true }), entry('home-server', ['http://home-server:3001'])]
    localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'workstation', local: 'http://localhost:3001', servers }))
    const { keys, fleet } = load((url, token) => {
      if (url === 'http://localhost:3001/api/fleet') return { ok: true, server_id: 'workstation', servers: [servers[0], { ...servers[1], addresses: ['http://home-server:3001', 'http://office-server:3001'] }], removed: [] }
      // HOME-SERVER itself, asked with its key, states a Tailscale address of its own.
      if (url === 'http://home-server:3001/api/fleet' && token === KEY_B) return { ok: true, server_id: 'home-server', servers: [{ ...servers[1], self: true, addresses: ['http://home-server:3001', 'http://192.168.1.20:3001'] }], removed: [] }
      return null
    })
    keys.setServerKey('http://home-server:3001', { key_name: 'mine', key: KEY_B })
    await fleet.loadFleet()
    expect(keys.getServerKey('http://192.168.1.20:3001')).toEqual({ key_name: 'mine', key: KEY_B })
    expect(keys.getServerKey('http://office-server:3001')).toBeNull()
  })
})

describe('nothing changes for a single server, or for keys already held', () => {
  it('the page\'s own server gets its key', async () => {
    const { keys, sent } = load(() => ({ ok: true }))
    keys.setServerKey('http://localhost:3001', { key_name: 'mine', key: KEY_A })
    await window.fetch('http://localhost:3001/api/projects')
    expect(sent[0].token).toBe(KEY_A)
  })

  it('a key saved before this change still goes where it went', async () => {
    localStorage.setItem('clarity_fleet', JSON.stringify({
      server_id: 'workstation', local: 'http://localhost:3001',
      servers: [entry('workstation', ['http://workstation:3001'], { self: true }), entry('home-server', ['http://home-server:3001', 'http://192.168.1.20:3001'])]
    }))
    localStorage.setItem('clarity_server_keys', JSON.stringify({ 'workstation': { key_name: 'old', key: KEY_A }, 'home-server': { key_name: 'old', key: KEY_B } }))
    require('../../src/config/storageTidy.js').tidyStorage('http://localhost:5173')   // the page's start converts it
    const { keys } = load(() => null)
    expect(keys.getServerKey('http://localhost:3001')).toEqual({ key_name: 'old', key: KEY_A })
    expect(keys.getServerKey('http://192.168.1.20:3001')).toEqual({ key_name: 'old', key: KEY_B })
  })
})
