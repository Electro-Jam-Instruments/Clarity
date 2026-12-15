/**
 * PAIRING A DEVICE WITH A LOCKED SERVER (TODO 023). What this protects:
 *   - the link carries a one-time CODE, never a key;
 *   - the code goes back to its own server, at the address this browser uses for it;
 *   - redeeming stores the key, and the codes come out of the address bar.
 */
import { redeemPairing, clearPairingFromUrl, parsePairingText, readLinkFromUrl, clockWords } from '../../src/services/pairing.js'
import { getServerKey } from '../../src/config/serverKeys.js'

const KEY_A = 'a'.repeat(43)
const KEY_B = 'b'.repeat(43)
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const linkFor = (pair, at = pair.server) => `${at}#pair=${Buffer.from(JSON.stringify(pair)).toString('base64url')}`

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/app/')
})

describe('opening a link', () => {
  it('exchanges each code with its own server, stores the keys, and reports a failure', async () => {
    global.fetch = jest.fn(async (url, init) => {
      const { code } = JSON.parse(init.body)
      if (url === 'http://workstation:3001/api/auth/pair/redeem' && code === 'c1') return reply({ ok: true, key_name: 'k1', key: KEY_A })
      if (url === 'http://server-4:3001/api/auth/pair/redeem' && code === 'c2') return reply({ ok: true, key_name: 'k1', key: KEY_B })
      return reply({ error: 'This pairing link has expired or was already used. Ask for a new one.' }, 410)
    })
    const results = await redeemPairing([
      { server: 'http://workstation:3001', code: 'c1' },
      { server: 'http://server-4:3001', code: 'c2' },
      { server: 'http://laptop:3001', code: 'old' }
    ])
    expect(getServerKey('http://workstation:3001')).toMatchObject({ key_name: 'k1', key: KEY_A })
    expect(getServerKey('http://server-4:3001')).toMatchObject({ key: KEY_B })
    expect(getServerKey('http://laptop:3001')).toBeNull()
    expect(results[2]).toEqual({ server: 'http://laptop:3001', ok: false, status: 410, reason: null, error: 'This pairing link has expired or was already used. Ask for a new one.' })
  })

  it('a damaged link, or none, is not thrown', () => {
    expect(readLinkFromUrl('http://server-8/#pair=%%%')).toBeNull()
    expect(readLinkFromUrl('http://server-8/')).toBeNull()
    expect(parsePairingText('%%%')).toBeNull()
  })

  it('the codes are taken out of the address bar, the rest of the address kept', () => {
    window.history.replaceState(null, '', '/app/?x=1#pair=abc&top=1')
    clearPairingFromUrl()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/app/?x=1#top=1')
    window.history.replaceState(null, '', '/app/#pair=abc')
    clearPairingFromUrl()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/app/')
  })

  it('a code in the query is not a pairing link - only the fragment is read', () => {
    const pair = { server: 'http://server-8', code: 'c'.repeat(43) }
    expect(readLinkFromUrl(`http://server-8/?pair=${linkFor(pair).split('pair=')[1]}`)).toBeNull()
  })
})

describe('across addresses (a devtunnel, 2026-11-04)', () => {
  it('pasted text is read whether it is the whole link or only what follows pair=', () => {
    const link = linkFor({ server: 'http://localhost:3001', id: 'workstation-3001', code: 'c9' })
    const payload = link.split('pair=')[1]
    expect(parsePairingText(`  ${link}  `)).toEqual([{ server: 'http://localhost:3001', id: 'workstation-3001', code: 'c9' }])
    expect(parsePairingText(payload)).toEqual([{ server: 'http://localhost:3001', id: 'workstation-3001', code: 'c9' }])
    expect(parsePairingText('k20261104-1130')).toBeNull()      // a key's name is not a link
    expect(parsePairingText('')).toBeNull()
  })

  it('a code is redeemed at the address THIS browser uses for that server', async () => {
    global.fetch = jest.fn(async (url) => url === 'https://abc-3001.usw2.devtunnels.ms/api/auth/pair/redeem'
      ? reply({ ok: true, key_name: 'k20261104-1130', key: KEY_A })
      : reply({ error: 'unreachable' }, 502))
    const results = await redeemPairing([{ server: 'http://workstation:3001', id: 'workstation-3001', code: 'c1' }],
      { servers: [{ url: 'https://abc-3001.usw2.devtunnels.ms', server_id: 'workstation-3001' }] })
    expect(results).toEqual([{ server: 'https://abc-3001.usw2.devtunnels.ms', ok: true, key_name: 'k20261104-1130' }])
    expect(getServerKey('https://abc-3001.usw2.devtunnels.ms')).toMatchObject({ key: KEY_A })
  })
})

// ONE PAIRING COVERS EVERY JOINED SERVER (TODO 023, D4; stage 4's open point).
describe('one pairing covers every member', () => {
  const MEMBERS = [{ server_id: 'server-5', addresses: ['http://server-5:3001', 'http://192.168.1.21:3001'] }, { server_id: 'laptop', addresses: ['http://laptop:3001'] }]
  const redeemWith = (members) => {
    global.fetch = jest.fn(async () => reply({ ok: true, key_id: 'k-pixel', key_name: 'Pixel 8', key: KEY_A, server_id: 'home-server', members }))
    return redeemPairing([{ server: 'http://home-server:3001', id: 'home-server', code: 'c'.repeat(43) }], { servers: [] })
  }

  it('the key a link gives is kept for each member the answer lists, at the addresses that server recorded for it', async () => {
    await redeemWith(MEMBERS)
    expect(getServerKey('http://home-server:3001')).toMatchObject({ key: KEY_A })
    for (const u of ['http://server-5:3001', 'http://192.168.1.21:3001', 'http://laptop:3001']) expect([u, getServerKey(u)?.key]).toEqual([u, KEY_A])
    expect(getServerKey('http://server-6:3001')).toBeNull()                 // an address no member was recorded at gets nothing (D22)
  })

  // Review H2 (2026-11-21): a key the member has accepted is never replaced -
  // it may be the one this page's own server works with now.
  it('the key the set just issued never replaces a key a member has accepted - nor its addresses', async () => {
    localStorage.setItem('clarity_server_keys', JSON.stringify({ 'server-5': { key_name: 'mine', key: KEY_B, addresses: ['http://localhost:3001', 'http://server-5:3001'] } }))
    await redeemWith(MEMBERS)
    expect(getServerKey('http://localhost:3001')).toMatchObject({ key: KEY_B })
    expect(getServerKey('http://server-5:3001')).toMatchObject({ key: KEY_B })
    expect(require('../../src/config/serverKeys.js').isAwaitingCopy('http://server-5:3001')).toBe(false)
  })

  it('the key the set just issued replaces a key still awaiting its copy, keeping the addresses already known', async () => {
    localStorage.setItem('clarity_server_keys', JSON.stringify({ 'server-5': { key_name: 'older', key: KEY_B, addresses: ['http://server-7:3001'], awaiting_copy: true } }))
    await redeemWith(MEMBERS)
    expect(getServerKey('http://server-5:3001')).toMatchObject({ key: KEY_A })
    expect(getServerKey('http://server-7:3001')).toMatchObject({ key: KEY_A })
    expect(require('../../src/config/serverKeys.js').isAwaitingCopy('http://server-5:3001')).toBe(true)
  })

  it('a join hands the page that asked its set key for its own server, and for every member it holds no accepted key for', () => {
    const { tookJoin } = require('../../src/services/joins.js')
    localStorage.setItem('clarity_server_keys', JSON.stringify({
      laptop: { key_name: 'old laptop key', key: KEY_B, addresses: ['http://laptop:3001'] },
      'home-server': { key_name: 'not taken yet', key: KEY_B, addresses: ['http://home-server:3001'], awaiting_copy: true }
    }))
    const said = tookJoin('http://laptop:3001', {
      decision: 'approved', server_id: 'laptop', server_name: 'laptop', target: { server_id: 'home-server', server_name: 'home-server' },
      members: [{ server_id: 'home-server', server_name: 'home-server', addresses: ['http://home-server:3001'] }],
      browser_key: { key_id: 'k-join', key_name: 'Edge', key: KEY_A }
    })
    expect(said).toMatch(/^Joined home-server\./)
    expect(getServerKey('http://laptop:3001')).toMatchObject({ key: KEY_A })
    expect(getServerKey('http://home-server:3001')).toMatchObject({ key: KEY_A })
  })

  // Identity step 2: the join's key replaces this page's key for its own server and for every member the
  // answer lists - an older key a member accepted may be one the set has since dropped (rc9's refused page).
  it("a join's key replaces even a key a member had accepted, on every member the join lists", () => {
    const { tookJoin } = require('../../src/services/joins.js')
    localStorage.setItem('clarity_server_keys', JSON.stringify({ 'home-server': { key_name: 'accepted before', key: KEY_B, addresses: ['http://home-server:3001'] } }))
    tookJoin('http://office-server:3001', {
      decision: 'approved', server_id: 'office-server', server_name: 'office-server', target: { server_id: 'home-server', server_name: 'home-server' },
      members: [{ server_id: 'home-server', server_name: 'home-server', addresses: ['http://home-server:3001'] }],
      browser_key: { key_id: 'k-join', key_name: 'Edge', key: KEY_A }
    })
    expect(getServerKey('http://office-server:3001')).toMatchObject({ key: KEY_A })
    expect(getServerKey('http://home-server:3001')).toMatchObject({ key: KEY_A })
  })

  it('until the member takes it, its refusal reads "needs pairing" (missing), not "key not accepted"; once taken, an ordinary key', async () => {
    const { refusedKeyStatus } = require('../../src/services/serverKeysApi.js')
    const { keyAccepted } = require('../../src/config/serverKeys.js')
    await redeemWith(MEMBERS)
    expect(refusedKeyStatus('http://server-5:3001')).toBe('missing')
    expect(refusedKeyStatus('http://home-server:3001')).toBe('rejected')        // the server it paired with gave it: a refusal there is a refusal
    keyAccepted('http://server-5:3001')
    expect(refusedKeyStatus('http://server-5:3001')).toBe('rejected')
  })
})

// A LOCKED server's link (TODO 023, 7.4): <server address>#pair=<one { server, id, code }>.
describe('a locked server\'s link', () => {
  it('carries one { server, id, code } - read from the address bar and from pasted text alike', () => {
    const one = Buffer.from(JSON.stringify({ server: 'http://home-server:3001', id: 'home-server', code: 'c'.repeat(43) })).toString('base64url')
    const link = `http://home-server:3001#pair=${one}`
    expect(readLinkFromUrl(link)).toEqual({ server: 'http://home-server:3001', id: 'home-server', code: 'c'.repeat(43) })
    expect(parsePairingText(link)).toEqual([{ server: 'http://home-server:3001', id: 'home-server', code: 'c'.repeat(43) }])
  })

  it('a list of pairs is not a link', () => {
    const list = Buffer.from(JSON.stringify([{ server: 'http://home-server:3001', code: 'c'.repeat(43) }])).toString('base64url')
    expect(readLinkFromUrl(`http://home-server:3001#pair=${list}`)).toBeNull()
    expect(parsePairingText(`http://home-server:3001#pair=${list}`)).toBeNull()
  })

  it('says the time it lasts until as the screens do: "3:42 pm"', () => {
    expect(clockWords(new Date(2026, 10, 20, 15, 42).toISOString())).toBe('3:42 pm')
  })
})
