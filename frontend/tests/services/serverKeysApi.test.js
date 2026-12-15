/**
 * services/serverKeysApi.js - how this browser stands with a server (keyStatus).
 *
 * What this protects:
 *   - an UNLOCKED server is never asked about keys: it has none ('none');
 *   - a LOCKED server is asked who this browser is: taken ('keyed'), or
 *     refused. A key the server refuses is KEPT and reads 'rejected' -
 *     'missing' for a member's key still awaiting its copy - until it is taken;
 *   - a locked server that cannot be asked gives no answer (null), not a refusal.
 */

const { webcrypto } = require('crypto')
if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto

const { keyStatus } = require('../../src/services/serverKeysApi.js')
const { setServerKey, setMemberKey, getServerKey, refusedHere } = require('../../src/config/serverKeys.js')

/** A fake server: how it answers whoami. */
function whoamiAnswers(status, body) {
  global.fetch = jest.fn(async (url) => {
    const reply = (s, b) => ({ ok: s < 400, status: s, json: async () => b })
    if (new URL(url).pathname === '/api/auth/whoami') return reply(status, body)
    return reply(404, { error: 'no route' })
  })
}

beforeEach(() => localStorage.clear())

describe('keyStatus', () => {
  it('an unlocked server -> none, without asking it anything', async () => {
    global.fetch = jest.fn()
    expect(await keyStatus('http://office-server:3001', false)).toBe('none')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['a locked server that takes this browser key', [200, { key_id: 'k-0000000001', key_name: 'Edge on home-server' }], 'keyed'],
    ['a locked server, holding no key', [401, {}], 'missing'],
    ['a locked server that cannot answer', [500, {}], null]
  ])('%s -> %s', async (_label, [status, body], expected) => {
    whoamiAnswers(status, body)
    expect(await keyStatus('http://office-server:3001', true)).toBe(expected)
  })

  // a refusal is no proof the key is dead (a join's gap, a server that has not heard yet).
  it('refused while holding a key -> the key is KEPT and reads rejected; taken again, it reads keyed', async () => {
    setServerKey('http://office-server:3001', { key_name: 'k1', key: 'O'.repeat(43) })
    setServerKey('http://workstation:3001', { key_name: 'k2', key: 'P'.repeat(43) })
    whoamiAnswers(401, {})
    expect(await keyStatus('http://office-server:3001', true)).toBe('rejected')
    expect(getServerKey('http://office-server:3001')).toMatchObject({ key: 'O'.repeat(43) })
    expect(refusedHere('http://office-server:3001')).toBe(true)
    expect(getServerKey('http://workstation:3001')).not.toBeNull()
    whoamiAnswers(200, { key_id: 'k-0000000001', key_name: 'k1' })
    expect(await keyStatus('http://office-server:3001', true)).toBe('keyed')
    expect(refusedHere('http://office-server:3001')).toBe(false)
  })

  // Review M1: a key with two addresses; a different locked server now answers at one of them.
  it('refused by a DIFFERENT server at one of its addresses -> only that address comes off; the key stays for the others', async () => {
    setServerKey('http://home-server:3001', { key_name: 'k1', key: 'O'.repeat(43), server_id: 'home-server' })
    setServerKey('http://100.64.0.5:3001', { key_name: 'k1', key: 'O'.repeat(43), server_id: 'home-server' })
    whoamiAnswers(401, {})
    expect(await keyStatus('http://100.64.0.5:3001', true, 'another-server')).toBe('missing')
    expect(getServerKey('http://100.64.0.5:3001')).toBeNull()
    expect(getServerKey('http://home-server:3001')).toMatchObject({ key: 'O'.repeat(43) })
  })

  it('refused by the server the key is for -> the key is kept at every address', async () => {
    setServerKey('http://home-server:3001', { key_name: 'k1', key: 'O'.repeat(43), server_id: 'home-server' })
    setServerKey('http://100.64.0.5:3001', { key_name: 'k1', key: 'O'.repeat(43), server_id: 'home-server' })
    whoamiAnswers(401, {})
    expect(await keyStatus('http://100.64.0.5:3001', true, 'home-server')).toBe('rejected')
    expect(getServerKey('http://home-server:3001')).toMatchObject({ key: 'O'.repeat(43) })
  })

  it("a member's key still awaiting its copy is refused and KEPT: the member has not taken it yet", async () => {
    setMemberKey('laptop', { key_name: 'k1', key: 'O'.repeat(43), addresses: ['http://laptop:3001'] })
    whoamiAnswers(401, {})
    expect(await keyStatus('http://laptop:3001', true)).toBe('missing')
    expect(getServerKey('http://laptop:3001')).toMatchObject({ key: 'O'.repeat(43) })
  })

  it('a server that could not be asked keeps its key', async () => {
    setServerKey('http://office-server:3001', { key_name: 'k1', key: 'O'.repeat(43) })
    whoamiAnswers(500, {})
    expect(await keyStatus('http://office-server:3001', true)).toBeNull()
    expect(getServerKey('http://office-server:3001')).not.toBeNull()
  })
})

/**
 * rc25 Pass A (real machines, 2026-12-05): a long-lived profile holds a slot for an EARLIER INSTALL of a
 * machine (its old identity, a member's key awaiting its copy) at the machine's addresses; the machine was
 * installed again (a new identity) and joined, and its key was kept under the new id at the same addresses.
 * The page picked the slot by address - the old one, written first - and the server answered "a key this
 * locked server does not hold" for good. A locked server's public /health names no id, so the proof of who
 * answers is the server list, or the server's own word when it takes a key (whoami's server_id).
 */
describe('a key slot belongs to a server identity, not an address (rc25 Pass A)', () => {
  const AT = 'http://workstation.local:3009'
  const OLD = 'o'.repeat(43), NEW = 'n'.repeat(43)
  const list = (servers) => localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'laptop-1', local: 'http://localhost:3009', servers }))
  /** workstation takes only the current install's key, and says its id when it does. */
  const workstationNow = () => {
    const sent = []
    global.fetch = jest.fn(async (url, init = {}) => {
      const reply = (st, b) => ({ ok: st < 400, status: st, json: async () => b })
      if (new URL(url).pathname !== '/api/auth/whoami') return reply(404, {})
      const key = new Headers(init.headers || {}).get('x-clarity-token') || getServerKey(url)?.key || null
      sent.push(key)
      return key === NEW ? reply(200, { key_id: 'k-new', key_name: 'Edge on home-server', server_id: 'workstation-new' }) : reply(401, { ok: false, error: 'This server needs pairing' })
    })
    return sent
  }
  /** The old install's slot first (awaiting its copy), then the current install's, both at AT. */
  const profile = () => {
    setMemberKey('workstation-old', { key_name: 'Edge on laptop', key: OLD, addresses: [AT, 'http://workstation:3009'] })
    setMemberKey('workstation-new', { key_name: 'Edge on home-server', key: NEW, addresses: [AT] })
  }

  it('the list names the current install here: its key is sent, never the old one; the old slot is not offered the address again', async () => {
    list([{ server_id: 'workstation-new', name: 'workstation', addresses: [AT] }])
    profile()
    expect(getServerKey(AT)).toEqual({ key_name: 'Edge on home-server', key: NEW })
    const sent = workstationNow()
    expect(await keyStatus(AT, true)).toBe('keyed')
    expect(sent).toEqual([NEW])
    // A group change re-offers the group's record of members: the old install's key does not get this address back.
    setMemberKey('workstation-old', { key_name: 'Edge on laptop', key: OLD, addresses: [AT] }, { again: true })
    expect(getServerKey(AT)).toEqual({ key_name: 'Edge on home-server', key: NEW })
    expect(JSON.parse(localStorage.getItem('clarity_server_keys'))['workstation-old']?.addresses || []).not.toContain(AT)
  })

  it('the list names the current install here and this browser holds no key for it: none is sent ("Needs pairing"), not the old one', async () => {
    list([{ server_id: 'workstation-new', name: 'workstation', addresses: [AT] }])
    setMemberKey('workstation-old', { key_name: 'Edge on laptop', key: OLD, addresses: [AT] })
    expect(getServerKey(AT)).toBeNull()
    const sent = workstationNow()
    expect(await keyStatus(AT, true)).toBe('missing')
    expect(sent).toEqual([null])
  })

  it('who answers is not known (the list names both installs here): the refused slot is passed over, the other tried once; the one taken says who answers, and the address comes off the old slot', async () => {
    // An address no earlier test has heard an answer at (who answered is known for the page load).
    const AT = 'http://100.64.0.12:3009'
    list([{ server_id: 'workstation-old', name: 'workstation', addresses: [AT] }, { server_id: 'workstation-new', name: 'workstation', addresses: [AT] }])
    setMemberKey('workstation-old', { key_name: 'Edge on laptop', key: OLD, addresses: [AT, 'http://workstation:3009'] })
    setMemberKey('workstation-new', { key_name: 'Edge on home-server', key: NEW, addresses: [AT] })
    const sent = workstationNow()
    expect(await keyStatus(AT, true)).toBe('keyed')
    expect(sent).toEqual([OLD, NEW])
    expect(getServerKey(AT)).toEqual({ key_name: 'Edge on home-server', key: NEW })
    const keys = JSON.parse(localStorage.getItem('clarity_server_keys'))
    expect(keys['workstation-old'].addresses).toEqual(['http://workstation:3009'])   // its other address kept: nothing proves another server there
    expect(keys['workstation-old'].key).toBe(OLD)                              // never dropped on a refusal
    expect(refusedHere(AT)).toBe(false)
  })
})

