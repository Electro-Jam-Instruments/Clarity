/**
 * THE PAGE'S SHARE OF THE BOUND (the flood of 2026-11-21).
 *
 * A page holds a socket to every server and hears 'fleet-changed' from each
 * one that took a change. Each push started its own read of EVERY server's
 * list, side by side: S servers gave S pushes and S times S reads, per tab.
 *
 * What this protects:
 *   - ONE loadFleet IN FLIGHT PER PAGE: pushes that arrive during a read fold
 *     into exactly ONE follow-up read, however many there were. No timer.
 *   - the health check runs ONE AT A TIME PER SERVER, however often it is asked;
 *   - its fallback for a server the page cannot read (GET /api/fleet/probe on
 *     the page's own server) is inside that one check: many askers, one probe.
 *     (On the server the probe joins the one shared /health walk per peer:
 *     clarity-server/tests/lib/fleetFloodBounds.test.js.)
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => false }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')

const LOCAL = 'http://localhost:3001'
const LAPTOP = 'http://laptop:3001'
const LIST = [
  { server_id: 'home-server', name: 'home-server', addresses: ['http://home-server:3001'], self: true },
  { server_id: 'laptop', name: 'laptop', addresses: [LAPTOP], self: false }
]
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

let asked, inFlight, peak, held, laptopRefusesPage

/** Hold every answer to `what` ("origin/path") until release(what). */
const hold = (what) => { held[what] = [] }
const release = async (what) => {
  const waiting = held[what]
  delete held[what]
  await act(async () => { for (const go of waiting) go() })
  await settle()
}
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await new Promise(r => setTimeout(r, 0)) })
const count = (what) => asked.filter(a => a === what).length
const push = (n = 1) => act(async () => { for (let i = 0; i < n; i++) window.dispatchEvent(new CustomEvent('clarity-fleet-pushed', { detail: { serverUrl: LOCAL } })) })

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  asked = []
  inFlight = {}
  peak = {}
  held = {}
  laptopRefusesPage = false
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    const what = `${u.origin}${u.pathname}`
    asked.push(what)
    inFlight[what] = (inFlight[what] || 0) + 1
    peak[what] = Math.max(peak[what] || 0, inFlight[what])
    try {
      if (held[what]) await new Promise(r => held[what].push(r))
      // An older build answers without a CORS header for this page: a network error.
      if (u.origin === LAPTOP && laptopRefusesPage) throw new TypeError('Failed to fetch')
      if (u.pathname === '/api/fleet') return reply({ ok: true, server_id: u.origin === LOCAL ? 'home-server' : 'laptop', servers: u.origin === LOCAL ? LIST : [] })
      if (u.pathname === '/api/fleet/probe') return reply({ ok: true, reachable: false, wire_version: null, version: null, locked: false })
      if (u.pathname === '/api/health') return reply({ status: 'ok', wire_version: WIRE_VERSION, locked: false })
      return reply({}, 404)
    } finally {
      inFlight[what]--
    }
  })
})

async function mount() {
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(hook.result.current.servers).toHaveLength(2))
  await settle()
  return hook
}

describe("a server's push that the list changed", () => {
  const OWN = `${LOCAL}/api/fleet`
  const THEIRS = `${LAPTOP}/api/fleet`

  it('one read in flight: 25 pushes during a read give exactly one follow-up read', async () => {
    const { unmount } = await mount()
    const before = { own: count(OWN), theirs: count(THEIRS) }

    hold(OWN)
    await push(1)
    expect(count(OWN) - before.own).toBe(1)          // the read, in flight
    await push(25)
    expect(count(OWN) - before.own).toBe(1)          // 25 more pushes: nothing new started

    hold(THEIRS)                                      // the read moves on to the other server's list
    await release(OWN)
    expect(count(THEIRS) - before.theirs).toBe(1)
    await push(25)                                    // and pushes during that part fold in too
    expect(count(OWN) - before.own).toBe(1)

    await release(THEIRS)                             // the read ends: ONE follow-up, for all 50
    expect(count(OWN) - before.own).toBe(2)
    expect(count(THEIRS) - before.theirs).toBe(2)
    await settle()
    expect(count(OWN) - before.own).toBe(2)          // and nothing after it
    expect(peak[OWN]).toBe(1)
    expect(peak[THEIRS]).toBe(1)
    unmount()
  })

  it('a push after a read has ended starts a new read', async () => {
    const { unmount } = await mount()
    const before = count(OWN)
    await push(1)
    await settle()
    await push(1)
    await settle()
    expect(count(OWN) - before).toBe(2)
    unmount()
  })
})

describe('the health check of one server', () => {
  const HEALTH = `${LAPTOP}/api/health`
  const PROBE = `${LOCAL}/api/fleet/probe`

  it('one at a time: 20 askers while one is waiting are one request', async () => {
    const { result, unmount } = await mount()
    const before = count(HEALTH)

    hold(HEALTH)
    await act(async () => { for (let i = 0; i < 20; i++) result.current.checkServerHealth(LAPTOP) })

    expect(count(HEALTH) - before).toBe(1)
    await release(HEALTH)
    expect(count(HEALTH) - before).toBe(1)
    expect(peak[HEALTH]).toBe(1)
    unmount()
  })

  it('a server this page cannot read: 20 askers are one probe through the page\'s own server', async () => {
    const { result, unmount } = await mount()
    laptopRefusesPage = true
    const before = count(PROBE)

    hold(PROBE)
    await act(async () => { for (let i = 0; i < 20; i++) result.current.checkServerHealth(LAPTOP) })
    await settle()

    expect(count(PROBE) - before).toBe(1)
    await release(PROBE)
    expect(count(PROBE) - before).toBe(1)
    expect(peak[PROBE]).toBe(1)
    unmount()
  })
})

// THE JOINING PAGE (2026-11-21): its server's 'fleet-changed' came while the page
// still held the key the join replaced, the read was refused, and nothing read
// the list again - the set's servers showed only after a reload.
it('a key that changes reads the server list again, with the new key', async () => {
  const { unmount } = renderHook(() => useServerContext(), { wrapper })
  await settle()
  const before = count(`${LOCAL}/api/fleet`)
  await act(async () => { require('../../src/config/serverKeys.js').setServerKey(LOCAL, { key_name: 'from the join', key: 'j'.repeat(43), server_id: 'home-server' }) })
  await settle()
  expect(count(`${LOCAL}/api/fleet`)).toBe(before + 1)
  unmount()
})
