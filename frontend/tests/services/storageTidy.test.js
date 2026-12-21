/**
 * config/storageTidy.js - THE PAGE TIDIES ITS OWN STORED DATA AT EVERY START.
 *
 * A long-lived browser profile carried what older builds left: refusal marks
 * kept for good (clarity_key_refused_at, a member's slot holding only `refused`
 * marks), keys in an older shape, and entries for servers it no longer lists.
 * What this protects:
 *   - a profile written by an older build (no format version) is converted
 *     once: refusal marks and unused keys deleted, every key kept with the
 *     addresses it already went to, an old default device name dropped;
 *   - entries for servers in no list (not this page's server, not in its
 *     group, not added) are removed - keys, address choices, hidden and quiet
 *     marks, project caches, statuses, restart notices - at every start;
 *   - with no server list read yet, nothing is removed;
 *   - after it, the page sends its key, and no refusal is remembered.
 */

const { webcrypto } = require('crypto')
if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto

const PAGE = 'http://localhost:3001'
const MINE = 'm'.repeat(43)
const set = (k, v) => localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
const get = (k) => JSON.parse(localStorage.getItem(k))

function load() {
  let mods
  jest.isolateModules(() => {
    mods = { tidy: require('../../src/config/storageTidy.js'), keys: require('../../src/config/serverKeys.js') }
  })
  return mods
}

/** The stored state of a long-lived profile, as older builds left it. */
function oldProfile() {
  set('clarity_fleet', { server_id: 'home-server', local: PAGE, servers: [
    { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
    { server_id: 'laptop', name: 'laptop', addresses: ['http://laptop:3001'] }
  ] })
  set('clarity_server_keys', {
    'home-server': { key_name: 'mine', key: MINE },                                    // saved before keys knew their addresses
    'laptop': { addresses: [], refused: ['1x2y3z'] },                                  // a refusal mark, kept for good
    'server-4': { key_name: 'gone', key: 'g'.repeat(43), addresses: ['http://server-4:3001'] },  // a server in no list
    'http://server-5:3001': { key_name: 'waiting', key: 'w'.repeat(43), addresses: ['http://server-5:3001'] }
  })
  set('clarity_key_refused_at', [PAGE, 'http://laptop:3001'])
  set('clarity_record_copies', { laptop: 1 })
  set('clarity_fleet_address', { laptop: 'http://laptop:3001', 'server-6': 'http://server-6:3001' })
  set('clarity_fleet_hidden', ['server-7', 'laptop'])
  set('clarity_fleet_quiet', ['server-7'])
  set('clarity_server_cache_laptop', { projects: [] })
  set('clarity_server_cache_server-8', { projects: [] })
  set('clarity_server_status', { [PAGE]: { status: 'connected' }, 'http://laptop:3001': { status: 'needs-key' }, 'http://server-8:3001': { status: 'offline' } })
  set('clarity_server_start:http://laptop:3001', 'a')
  set('clarity_server_start:http://server-8:3001', 'b')
  set('clarity_device', { device_id: 'dev-AAAAbbbbCCCCdddd', device_name: 'Browser on Win32' })
}

beforeEach(() => { localStorage.clear(); delete window.__clarityKeyFetch })

describe('the start-up tidy', () => {
  it('a profile with old-format data and stale refused marks starts clean, and then sends its key', async () => {
    oldProfile()
    const sent = []
    window.fetch = jest.fn((url, init) => { sent.push([url, init?.headers?.get('x-clarity-token') || null]); return Promise.resolve({ ok: true }) })
    const { tidy, keys } = load()
    tidy.tidyStorage(PAGE)

    expect(localStorage.getItem('clarity_storage_version')).toBe(String(tidy.STORAGE_VERSION))
    expect(localStorage.getItem('clarity_key_refused_at')).toBeNull()
    expect(localStorage.getItem('clarity_record_copies')).toBeNull()
    expect(get('clarity_server_keys')).toEqual({ 'home-server': { key_name: 'mine', key: MINE, addresses: [PAGE, 'http://home-server:3001'] } })
    expect(get('clarity_fleet_address')).toEqual({ laptop: 'http://laptop:3001' })
    expect(get('clarity_fleet_hidden')).toEqual(['laptop'])
    expect(get('clarity_fleet_quiet')).toEqual([])
    expect(localStorage.getItem('clarity_server_cache_laptop')).not.toBeNull()
    expect(localStorage.getItem('clarity_server_cache_server-8')).toBeNull()
    expect(Object.keys(get('clarity_server_status'))).toEqual([PAGE, 'http://laptop:3001'])
    expect(localStorage.getItem('clarity_server_start:http://laptop:3001')).toBe('a')
    expect(localStorage.getItem('clarity_server_start:http://server-8:3001')).toBeNull()
    expect(get('clarity_device')).toEqual({ device_id: 'dev-AAAAbbbbCCCCdddd' })

    // Its key goes to its server, and nothing remembers a refusal.
    await window.fetch(`${PAGE}/api/projects`)
    expect(sent).toEqual([[`${PAGE}/api/projects`, MINE]])
    expect(keys.refusedHere(PAGE)).toBe(false)
    expect(keys.refusedHere('http://laptop:3001')).toBe(false)
  })

  it('converts once: data written since is never converted again, but servers in no list still go at every start', () => {
    oldProfile()
    const { tidy } = load()
    tidy.tidyStorage(PAGE)
    // Written by this build since: a chosen name like an old default, a key for a server that then left the list.
    set('clarity_device', { device_id: 'dev-AAAAbbbbCCCCdddd', device_name: 'Browser on the shelf' })
    set('clarity_server_keys', { ...get('clarity_server_keys'), 'laptop': { key_name: 'mine', key: MINE, addresses: ['http://laptop:3001'] } })
    set('clarity_fleet', { ...get('clarity_fleet'), servers: get('clarity_fleet').servers.filter(s => s.server_id !== 'laptop') })
    tidy.tidyStorage(PAGE)
    expect(get('clarity_device').device_name).toBe('Browser on the shelf')
    expect(Object.keys(get('clarity_server_keys'))).toEqual(['home-server'])
  })

  it('with no server list read yet, nothing is removed', () => {
    set('clarity_storage_version', '2')
    set('clarity_server_keys', { 'http://office-server:3001': { key_name: 'mine', key: MINE, addresses: ['http://office-server:3001'] } })
    load().tidy.tidyStorage(PAGE)
    expect(Object.keys(get('clarity_server_keys'))).toEqual(['http://office-server:3001'])
  })

  // rc25 Pass A: what proves at start that an address answers as another server - the list's own statements.
  it('an address the list gives another server comes off a key; an offline server keeps its addresses; an address listed for two servers proves nothing', () => {
    set('clarity_storage_version', '2')
    set('clarity_fleet', { server_id: 'laptop-1', local: PAGE, servers: [
      { server_id: 'laptop-1', name: 'laptop', addresses: ['http://laptop:3009'], self: true },
      { server_id: 'workstation-new', name: 'workstation', addresses: ['http://workstation.local:3009', 'http://workstation:3009', 'http://100.64.0.9:3009'] },
      // The earlier install, still listed by its last statement (one address of its own; one the new one states too).
      { server_id: 'workstation-old', name: 'workstation', addresses: ['http://192.168.1.30:3009', 'http://100.64.0.9:3009'] },
      // Offline: not answering, still in the list with its addresses.
      { server_id: 'office-server', name: 'office-server', addresses: ['http://office-server:3009'] }
    ] })
    set('clarity_server_keys', {
      'laptop-1': { key_name: 'mine', key: MINE, addresses: [PAGE] },
      'workstation-old': { key_name: 'Edge on laptop', key: 'o'.repeat(43), addresses: ['http://workstation.local:3009', 'http://workstation:3009', 'http://192.168.1.30:3009', 'http://100.64.0.9:3009'], awaiting_copy: true },
      'workstation-new': { key_name: 'Edge on home-server', key: 'n'.repeat(43), addresses: ['http://workstation.local:3009'] },
      'office-server': { key_name: 'Edge on home-server', key: 'b'.repeat(43), addresses: ['http://office-server:3009'] }
    })
    load().tidy.tidyStorage(PAGE)
    const keys = get('clarity_server_keys')
    expect(keys['workstation-old'].addresses).toEqual(['http://192.168.1.30:3009', 'http://100.64.0.9:3009'])
    expect(keys['workstation-new'].addresses).toEqual(['http://workstation.local:3009'])
    expect(keys['office-server'].addresses).toEqual(['http://office-server:3009'])
    expect(keys['laptop-1'].addresses).toEqual([PAGE])
  })

  it('a slot left with no address of its own goes', () => {
    set('clarity_storage_version', '2')
    set('clarity_fleet', { server_id: 'laptop-1', local: PAGE, servers: [
      { server_id: 'laptop-1', name: 'laptop', addresses: ['http://laptop:3009'], self: true },
      { server_id: 'workstation-new', name: 'workstation', addresses: ['http://workstation.local:3009'] },
      { server_id: 'workstation-old', name: 'workstation', addresses: [] }
    ] })
    set('clarity_server_keys', { 'workstation-old': { key_name: 'old', key: 'o'.repeat(43), addresses: ['http://workstation.local:3009'], awaiting_copy: true } })
    load().tidy.tidyStorage(PAGE)
    expect(get('clarity_server_keys')).toEqual({})
  })
})


describe('the show buttons become per session (#70), once', () => {
  it('the global tool-call and thinking choices go; a session\'s sub-agents choice moves to its own key', () => {
    localStorage.setItem('clarity_storage_version', '2')
    localStorage.setItem('showToolCalls', 'true')
    localStorage.setItem('showThinking', 'false')
    localStorage.setItem('showSubagents:home-server:notes', 'false')
    localStorage.setItem('showSubagents:home-server:song-sketch', 'true')
    const { tidy } = load()
    tidy.tidyStorage(PAGE)
    expect(localStorage.getItem('showToolCalls')).toBeNull()
    expect(localStorage.getItem('showThinking')).toBeNull()
    expect(Object.keys(localStorage).filter(k => k.startsWith('showSubagents:'))).toEqual([])
    expect(JSON.parse(localStorage.getItem('clarity_show:home-server:notes'))).toEqual({ subagents: false })
    expect(localStorage.getItem('clarity_show:home-server:song-sketch')).toBeNull()
    expect(localStorage.getItem('clarity_storage_version')).toBe('3')
  })
})
