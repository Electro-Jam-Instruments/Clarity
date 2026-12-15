/**
 * config/serverKeys.js - the keys this browser holds, ONE PER SERVER.
 *
 * What this protects:
 *   - each request carries the key of the server it is aimed at, and no other.
 *     The old client held one token and sent it over HTTP only to its main
 *     server, so every call to any other server in the rail went without it;
 *   - nothing - not a key, not the device id - is added to a request for any
 *     origin this browser holds no key for (no leaking to third parties);
 *   - generated keys are what the server accepts (43 chars, base64url).
 */

const { webcrypto } = require('crypto')

function loadFresh(fetchImpl) {
  delete window.__clarityKeyFetch
  window.fetch = fetchImpl
  let mod
  jest.isolateModules(() => { mod = require('../../src/config/serverKeys.js') })
  return mod
}

beforeAll(() => {
  if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto
})

beforeEach(() => localStorage.clear())

describe('keys are stored per server origin', () => {
  it('keeps one key per origin, whatever path the URL has', () => {
    const k = loadFresh(jest.fn())
    k.setServerKey('http://100.1.1.1:3001', { key_name: 'k1', key: 'A'.repeat(43) })
    k.setServerKey('http://localhost:3002/', { key_name: 'k9', key: 'B'.repeat(43) })
    expect(k.getServerKey('http://100.1.1.1:3001/api/projects')).toEqual({ key_name: 'k1', key: 'A'.repeat(43) })
    expect(k.getServerKey('http://localhost:3002')).toEqual({ key_name: 'k9', key: 'B'.repeat(43) })
    expect(k.getServerKey('http://localhost:3001')).toBeNull()
  })

  // a refusal is noted for this page load only, and the key is kept; only the server saying
  // the key was removed drops it - from every server it was kept for, and no other key.
  it('a refused key is kept and noted for this load; a key its server says was removed is dropped everywhere', () => {
    const k = loadFresh(jest.fn())
    k.setServerKey('http://server-6:3001', { key_name: 'k1', key: 'A'.repeat(43), server_id: 'server-6' })
    k.setMemberKey('server-8', { key_name: 'k1', key: 'A'.repeat(43), addresses: ['http://server-8:3001'] })
    k.setServerKey('http://server-7:3001', { key_name: 'k1', key: 'B'.repeat(43), server_id: 'server-7' })
    const refused = jest.fn()
    window.addEventListener(k.SERVER_KEY_REFUSED, refused)
    k.markRefused('http://server-6:3001')
    k.markRefused('http://server-6:3001')
    window.removeEventListener(k.SERVER_KEY_REFUSED, refused)
    expect(refused).toHaveBeenCalledTimes(1)
    expect(k.refusedHere('http://server-6:3001')).toBe(true)
    expect(k.getServerKey('http://server-6:3001')).not.toBeNull()
    expect(localStorage.getItem('clarity_key_refused_at')).toBeNull()
    expect(k.dropRevokedKey('http://server-6:3001', 'k-0000000001')).toBe(false)   // no id known for it there yet
    k.keyAccepted('http://server-6:3001', 'k-0000000001')
    expect(k.refusedHere('http://server-6:3001')).toBe(false)
    expect(k.dropRevokedKey('http://server-6:3001', 'k-0000000002')).toBe(false)   // another device removed
    expect(k.dropRevokedKey('http://server-6:3001', 'k-0000000001')).toBe(true)
    expect(k.getServerKey('http://server-6:3001')).toBeNull()
    expect(k.getServerKey('http://server-8:3001')).toBeNull()
    expect(k.getServerKey('http://server-7:3001')).not.toBeNull()
  })

  // A server installed again at a known address (a new id). The server list
  // this browser holds still names the OLD server there.
  it('a key from the server now at an address replaces the key of the server that used to be there, and is found at once', () => {
    const k = loadFresh(jest.fn())
    const AT = 'http://laptop:3001'
    localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: 'http://localhost:3001', servers: [
      { server_id: 'home-server', addresses: [] }, { server_id: 'laptop-old', addresses: [AT, 'http://192.168.1.22:3001'] }] }))
    localStorage.setItem('clarity_server_keys', JSON.stringify({ 'laptop-old': { key_name: 'old', key: 'O'.repeat(43), addresses: [AT, 'http://192.168.1.22:3001'] } }))
    k.setServerKey(AT, { key_name: 'new', key: 'N'.repeat(43), server_id: 'laptop-new' })
    expect(k.getServerKey(AT)).toEqual({ key_name: 'new', key: 'N'.repeat(43) })
    const kept = JSON.parse(localStorage.getItem('clarity_server_keys'))
    expect(kept['laptop-new'].addresses).toEqual([AT])
    expect(kept['laptop-old'].addresses).toEqual(['http://192.168.1.22:3001'])   // the old key no longer goes to this address
    // An old key that went nowhere else is gone altogether.
    k.setServerKey('http://192.168.1.22:3001', { key_name: 'new', key: 'N'.repeat(43), server_id: 'laptop-new' })
    expect(JSON.parse(localStorage.getItem('clarity_server_keys'))['laptop-old']).toBeUndefined()
  })

  it('announces a change so Settings and the rail can refresh', () => {
    const k = loadFresh(jest.fn())
    const seen = jest.fn()
    window.addEventListener(k.SERVER_KEYS_CHANGED, seen)
    k.setServerKey('http://server-6:3001', { key_name: 'k1', key: 'A'.repeat(43) })
    window.removeEventListener(k.SERVER_KEYS_CHANGED, seen)
    expect(seen).toHaveBeenCalledTimes(1)
  })
})

describe('every fetch carries the key of the server it is aimed at', () => {
  it('adds that server\'s key and the device to requests for it', async () => {
    const underlying = jest.fn(() => Promise.resolve({ ok: true }))
    const k = loadFresh(underlying)
    k.setServerKey('http://server-4:3001', { key_name: 'k1', key: 'J'.repeat(43) })
    k.setServerKey('http://server-5:3001', { key_name: 'k1', key: 'E'.repeat(43) })

    await window.fetch('http://server-5:3001/api/projects')
    const headers = underlying.mock.calls[0][1].headers
    expect(headers.get('x-clarity-token')).toBe('E'.repeat(43))
    expect(headers.get('x-clarity-device')).toMatch(/^dev-/)
    expect(decodeURIComponent(headers.get('x-clarity-device-name'))).toBe(k.getDevice().device_name)
  })

  it('adds NOTHING to a request for an origin it holds no key for', async () => {
    const underlying = jest.fn(() => Promise.resolve({ ok: true }))
    const k = loadFresh(underlying)
    k.setServerKey('http://server-4:3001', { key_name: 'k1', key: 'J'.repeat(43) })
    await window.fetch('https://electro-jam-instruments.github.io/Clarity/version.json', { method: 'GET' })
    expect(underlying.mock.calls[0]).toEqual(['https://electro-jam-instruments.github.io/Clarity/version.json', { method: 'GET' }])
  })

  it("adds this page's own server key to a path with no server name", async () => {
    const underlying = jest.fn(() => Promise.resolve({ ok: true }))
    const k = loadFresh(underlying)
    k.setServerKey(window.location.origin, { key_name: 'k1', key: 'P'.repeat(43) })
    await window.fetch('/api/client-log', { method: 'POST', body: '{}' })
    const [input, init] = underlying.mock.calls[0]
    expect(input).toBe('/api/client-log')
    expect(init.method).toBe('POST')
    expect(init.headers.get('x-clarity-token')).toBe('P'.repeat(43))
  })

  it('does not override a caller that set its own key', async () => {
    const underlying = jest.fn(() => Promise.resolve({ ok: true }))
    const k = loadFresh(underlying)
    k.setServerKey('http://server-4:3001', { key_name: 'k1', key: 'J'.repeat(43) })
    await window.fetch('http://server-4:3001/api/auth/whoami', { headers: { 'x-clarity-token': 'explicit' } })
    expect(underlying.mock.calls[0][1].headers.get('x-clarity-token')).toBe('explicit')
  })
})

describe('keys and the device', () => {
  it('keeps one device id, and lets the device be renamed', () => {
    const k = loadFresh(jest.fn())
    const first = k.getDevice()
    expect(first.device_id).toMatch(/^dev-[A-Za-z0-9_-]{16}$/)
    k.setDeviceName('Brett\'s laptop')
    expect(k.getDevice()).toEqual({ device_id: first.device_id, device_name: 'Brett\'s laptop' })
  })

  it('a cleared name is the device\'s own default name again', () => {
    const k = loadFresh(jest.fn())
    const before = k.getDevice().device_name
    k.setDeviceName('Brett\'s laptop')
    k.setDeviceName('  ')
    expect(k.getDevice().device_name).toBe(before)
  })

  it('a socket presents that server\'s key and the device', () => {
    const k = loadFresh(jest.fn())
    k.setServerKey('http://server-4:3001', { key_name: 'k1', key: 'J'.repeat(43) })
    expect(k.socketAuthFor('http://server-4:3001')).toMatchObject({ token: 'J'.repeat(43), device_id: expect.stringMatching(/^dev-/) })
    expect(k.socketAuthFor('http://server-5:3001').token).toBeUndefined()
  })
})
// DEVICE NAMES THAT CAN BE TOLD APART: "Browser on Win32" on every
// Windows machine named none of them. The browser and the system come from the
// user agent, and a short code of the device's own tells two alike apart; on
// the server's own computer, the machine is known: "Edge on WORKSTATION".
const UA = {
  edgeWindows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  safariIphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  chromeAndroid: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  unknown: 'SomeAgent/1.0'
}

describe('a device\'s name', () => {
  let ua
  beforeEach(() => { ua = jest.spyOn(window.navigator, 'userAgent', 'get') })
  afterEach(() => ua.mockRestore())
  const named = (agent, device_id) => {
    ua.mockReturnValue(agent)
    if (device_id) localStorage.setItem('clarity_device', JSON.stringify({ device_id }))
    return loadFresh(jest.fn()).getDevice().device_name
  }

  it('is the browser and the system, and a code of its own: never "Browser on Win32"', () => {
    expect(named(UA.edgeWindows)).toMatch(/^Edge on Windows \([a-z2-9]{4}\)$/)
    expect(named(UA.chromeMac)).toMatch(/^Chrome on macOS \([a-z2-9]{4}\)$/)
    expect(named(UA.firefoxLinux)).toMatch(/^Firefox on Linux \([a-z2-9]{4}\)$/)
    expect(named(UA.safariIphone)).toMatch(/^Safari on iPhone \([a-z2-9]{4}\)$/)
    expect(named(UA.chromeAndroid)).toMatch(/^Chrome on Android \([a-z2-9]{4}\)$/)
    expect(named(UA.unknown)).toMatch(/^Browser \([a-z2-9]{4}\)$/)
  })

  it('two browsers alike are told apart, and each keeps its name', () => {
    const a = named(UA.edgeWindows, 'dev-AAAAbbbbCCCCdddd')
    const b = named(UA.edgeWindows, 'dev-QrStUvWxYz012345')
    expect(a).not.toBe(b)
    expect(named(UA.edgeWindows, 'dev-AAAAbbbbCCCCdddd')).toBe(a)
  })

  it('an old default saved as if given ("Browser on Win32", "Browser on Windows", "Browser on <server>") gives way to the name rule; a chosen name stays (rc16 item 6)', () => {
    for (const old of ['Browser on Win32', 'Browser on Windows', 'Browser on workstation (test)']) {
      localStorage.setItem('clarity_device', JSON.stringify({ device_id: 'dev-AAAAbbbbCCCCdddd', device_name: old }))
      localStorage.removeItem('clarity_storage_version')   // a profile an older build wrote
      require('../../src/config/storageTidy.js').tidyStorage()   // the page's start converts it
      ua.mockReturnValue(UA.edgeWindows)
      const k = loadFresh(jest.fn())
      expect([old, k.getDevice().device_name]).toEqual([old, expect.stringMatching(/^Edge on Windows \([a-z2-9]{4}\)$/)])
      expect(k.socketAuthFor('http://office-server:3001').device_name).toMatch(/^Edge on Windows /)   // what registration and pairing carry
      expect(JSON.parse(localStorage.getItem('clarity_device'))).toEqual({ device_id: 'dev-AAAAbbbbCCCCdddd' })
      k.nameDeviceOnServerComputer('workstation')
      expect(k.getDevice().device_name).toBe('Edge on workstation')   // the server's computer may name it now
    }
    localStorage.setItem('clarity_device', JSON.stringify({ device_id: 'dev-AAAAbbbbCCCCdddd', device_name: 'Studio laptop' }))
    localStorage.removeItem('clarity_storage_version')
    require('../../src/config/storageTidy.js').tidyStorage()
    expect(loadFresh(jest.fn()).getDevice().device_name).toBe('Studio laptop')
  })

  it('on the server\'s own computer it is named after that computer - unless the person named it', () => {
    ua.mockReturnValue(UA.edgeWindows)
    const k = loadFresh(jest.fn())
    k.nameDeviceOnServerComputer('workstation')
    expect(k.getDevice().device_name).toBe('Edge on workstation')
    k.setDeviceName('Studio laptop')
    k.nameDeviceOnServerComputer('workstation')
    expect(k.getDevice().device_name).toBe('Studio laptop')
  })
})
