/**
 * an address the page uses for a member, answered by ANOTHER server.
 *  - answeredAsOther: the rule every answer is checked by;
 *  - findWorkingAddress: only an address that answers as the member, each
 *    asked with a bounded wait;
 *  - noteAnswerAt: such an address is set aside for the member at once, and the
 *    page's own server is asked to look at it itself;
 *  - meantFor / the key fetch / socketAuthFor: every request and socket to a
 *    member's address names the member, so another server there refuses it.
 */
jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))

const fleet = require('../../src/services/fleet.js')
const { socketAuthFor } = require('../../src/config/serverKeys.js')

const OLD = 'http://192.168.1.146:3001'
const NAME = 'http://laptop:3001'
const HERB = 'http://office-server:3001'
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
const health = { [OLD]: 'office-server', [NAME]: 'laptop', [HERB]: 'office-server' }

function setFleet() {
  localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: 'http://localhost:3001', servers: [
    { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
    { server_id: 'laptop', name: 'laptop', addresses: [OLD, NAME] },
    { server_id: 'office-server', name: 'office-server', addresses: [HERB] }
  ] }))
}
beforeEach(() => {
  fleet.__resetFleetForTests()
  localStorage.clear()
  setFleet()
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    if (u.pathname === '/api/health') return reply({ status: 'ok', server_id: health[u.origin] })
    return reply({ ok: true })
  })
})

test('answeredAsOther: another id at a member\'s address; never for its own server, an unknown member, or an answer naming no one', () => {
  expect(fleet.answeredAsOther({ server_id: 'laptop' }, { server_id: 'office-server' })).toBe(true)
  expect(fleet.answeredAsOther({ server_id: 'laptop' }, { server_id: 'laptop' })).toBe(false)
  expect(fleet.answeredAsOther({ server_id: 'home-server', self: true }, { server_id: 'server-6' })).toBe(false)
  expect(fleet.answeredAsOther({ server_id: null }, { server_id: 'office-server' })).toBe(false)
  expect(fleet.answeredAsOther({ server_id: 'laptop' }, {})).toBe(false)
})

test('findWorkingAddress takes only an address that answers AS the member, and bounds each ask', async () => {
  const laptop = fleet.fleetServers().find(s => s.server_id === 'laptop')
  expect(laptop.url).toBe(OLD)
  // Its other address answers as someone else: no switch.
  health[NAME] = 'someone-else'
  expect(await fleet.findWorkingAddress(laptop)).toBeNull()
  // ...and as itself: switched, and remembered.
  health[NAME] = 'laptop'
  expect(await fleet.findWorkingAddress(laptop)).toBe(NAME)
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop').url).toBe(NAME)
  // An answer that names no one is no proof.
  health[NAME] = undefined
  expect(await fleet.findWorkingAddress({ ...laptop, url: OLD })).toBeNull()
  health[NAME] = 'laptop'
  // Every probe carries a signal: an address that never answers cannot hold the switch.
  const probes = global.fetch.mock.calls.filter(([u]) => String(u).endsWith('/api/health'))
  expect(probes.every(([, init]) => init?.signal)).toBe(true)
})

test('noteAnswerAt sets the address aside for the member at once, and asks the page\'s own server to look', () => {
  fleet.noteAnswerAt('laptop', OLD, 'office-server')
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop').url).toBe(NAME)
  const asked = global.fetch.mock.calls.find(([u]) => String(u).includes('/check-address'))
  expect(String(asked[0])).toBe('http://localhost:3001/api/fleet/servers/laptop/check-address')
  expect(JSON.parse(asked[1].body)).toEqual({ address: OLD })
  // The member answering there as itself makes it the member's again.
  fleet.noteAnswerAt('laptop', OLD, 'laptop')
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop').url).toBe(OLD)
})

test('an address the member no longer states is not kept as the one in use (every address can change)', () => {
  fleet.chooseAddress('laptop', OLD)
  localStorage.setItem('clarity_fleet', JSON.stringify({ ...JSON.parse(localStorage.getItem('clarity_fleet')),
    servers: [{ server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true }, { server_id: 'laptop', name: 'laptop', addresses: [NAME] }] }))
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop').url).toBe(NAME)
})

test('meantFor names the member the page uses an address for - never its own server', () => {
  expect(fleet.meantFor(`${OLD}/api/projects`)).toBe('laptop')
  expect(fleet.meantFor(`${HERB}/api/projects`)).toBe('office-server')
  expect(fleet.meantFor('http://localhost:3001/api/fleet')).toBeNull()
  expect(fleet.meantFor('http://server-7:3001/x')).toBeNull()
})

test('every socket to a member\'s address names the member in its handshake', () => {
  expect(socketAuthFor(OLD).server_id).toBe('laptop')
  expect(socketAuthFor('http://localhost:3001').server_id).toBeUndefined()
})

test("every request to a member's address names the member (x-clarity-server-id); its own server's are not named", async () => {
  const underlying = jest.fn(() => Promise.resolve({ ok: true }))
  delete window.__clarityKeyFetch
  window.fetch = underlying
  jest.isolateModules(() => {
    const keys = require('../../src/config/serverKeys.js')
    keys.setMeantFor(fleet.meantFor)
  })
  await window.fetch(`${OLD}/api/projects`)
  await window.fetch('http://localhost:3001/api/projects')
  expect(underlying.mock.calls[0][1].headers.get('x-clarity-server-id')).toBe('laptop')
  expect(underlying.mock.calls[1][1]?.headers?.get?.('x-clarity-server-id') ?? null).toBeNull()
})

test("a member that moved is found at its new address: its own statement, passed by this page's own server, adds it to where its key may go", async () => {
  const MOVED = 'http://192.168.1.150:3001'
  localStorage.setItem('clarity_server_keys', JSON.stringify({
    'home-server': { key_name: 'me', key: 'B'.repeat(43), addresses: ['http://localhost:3001'] },
    laptop: { key_name: 'me', key: 'B'.repeat(43), addresses: [OLD] }
  }))
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    if (u.origin === 'http://localhost:3001' && u.pathname === '/api/fleet') {
      return reply({ ok: true, server_id: 'home-server', servers: [
        { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
        { server_id: 'laptop', name: 'laptop', addresses: [MOVED], stated: [MOVED] }
      ] })
    }
    return Promise.reject(new TypeError('Failed to fetch'))
  })
  await fleet.loadFleet()
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop').url).toBe(MOVED)
})

test('a machine installed again: the earlier install, answered for at its address by the new one of the same name, is not shown', () => {
  localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: 'http://localhost:3001', servers: [
    { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
    { server_id: 'laptop-3', name: 'laptop', addresses: [OLD, NAME] },
    { server_id: 'laptop-4', name: 'laptop', addresses: [OLD, NAME] }
  ] }))
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop-3').enabled).toBe(true)
  fleet.noteAnswerAt('laptop-3', OLD, 'laptop-4')
  // Moved off OLD to its other address, still shown until that one answers as the new install too.
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop-3')).toMatchObject({ url: NAME, enabled: true })
  fleet.noteAnswerAt('laptop-3', NAME, 'laptop-4')
  const old = fleet.fleetServers().find(s => s.server_id === 'laptop-3')
  expect(old).toMatchObject({ enabled: false, not_shown: 'replaced' })
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop-4').enabled).toBe(true)
})

test('another machine at a member\'s address is a stranger: the member keeps its row', () => {
  fleet.noteAnswerAt('laptop', OLD, 'office-server')
  fleet.noteAnswerAt('laptop', NAME, 'office-server')
  expect(fleet.fleetServers().find(s => s.server_id === 'laptop')).toMatchObject({ enabled: true, not_shown: null })
})

test('installed again and again at one address: the install that answered there LAST is shown, the earlier ones not', () => {
  localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: 'http://localhost:3001', servers: [
    { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
    { server_id: 'laptop-3', name: 'laptop', addresses: [NAME] },
    { server_id: 'laptop-4', name: 'laptop', addresses: [NAME] }
  ] }))
  const shown = () => fleet.fleetServers().filter(s => s.enabled && !s.self).map(s => s.server_id)
  fleet.noteAnswerAt('laptop-4', NAME, 'laptop-3')   // install 3 still there when 4 was first listed
  expect(shown()).toEqual(['laptop-3'])
  fleet.noteAnswerAt('laptop-3', NAME, 'laptop-4')   // install 4 answers now
  expect(shown()).toEqual(['laptop-4'])
  fleet.noteAnswerAt('laptop-4', NAME, 'laptop-4')   // and keeps answering: nothing moves back
  expect(shown()).toEqual(['laptop-4'])
})

test('an older answer at an address the page no longer uses for an entry does not hide it', () => {
  localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: 'http://localhost:3001', servers: [
    { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
    { server_id: 'laptop-3', name: 'laptop', addresses: [OLD] },
    { server_id: 'laptop-4', name: 'laptop', addresses: [NAME, OLD] }
  ] }))
  fleet.noteAnswerAt('laptop-3', OLD, 'laptop-3')   // install 3, asked at OLD before install 4
  fleet.noteAnswerAt('laptop-4', NAME, 'laptop-4')
  const four = fleet.fleetServers().find(s => s.server_id === 'laptop-4')
  expect(four).toMatchObject({ url: NAME, enabled: true })
})
