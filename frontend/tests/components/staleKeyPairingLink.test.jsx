/**
 * @jest-environment-options {"url": "http://home-server:3009/"}
 */
/**
 * A PAIRING LINK WINS OVER A STALE KEY. A server was installed fresh at http://home-server:3009 (a new server
 * id, a new access file). Edge there still held the OLD server's key for that
 * address. A new `clarity-pair --print` link opened at http://home-server:3009 failed
 * silently: the server logged only refusals of the old key, and the link's
 * code was never redeemed. The same flow at an address with no stored key
 * worked first time.
 *
 * What this protects: with a stale key for the address, opening the link
 * shows the link page, Pair redeems it, the new key replaces the old one, and
 * the app loads - no reload. Without a link, the refused key leads to the
 * "needs pairing" page, and is kept (only the server saying the key was
 * removed drops it).
 */
import React from 'react'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-field'),
  ...jest.requireActual('@fluentui/react-dialog'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster'),
  ...jest.requireActual('@fluentui/react-utilities')
}))
jest.mock('../../src/config/api.js', () => ({ ...jest.requireActual('../../src/config/api.js'), getApiBase: () => 'http://home-server:3009' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/theme/appearance.js', () => ({ useAppearance: () => ({}), buildTheme: () => ({}) }))

// The server, behind the browser's own fetch: installed before the app's modules load, so
// config/serverKeys.js wraps it and every request carries the key it would carry in Edge.
let serverAnswers = async () => reply(404, {})
global.fetch = (url, init) => serverAnswers(url, init)

const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const { PairingGate } = require('../../src/components/pairing/PairingGate.jsx')
const { setServerKey, getServerKey } = require('../../src/config/serverKeys.js')

const OWN = 'http://home-server:3009'
const LAPTOP = 'http://laptop:3009'
const OLD_ID = 'home-server-3009'
const OLD_KEY = 'o'.repeat(43)
const NEW_KEY = 'n'.repeat(43)
const LAPTOP_KEY = 'l'.repeat(43)
const CODE = 'c'.repeat(43)
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body })
const keyOf = (init) => new Headers(init?.headers || {}).get('x-clarity-token')
const health = (extra) => ({ status: 'ok', service: 'clarity-server', locked: true, wire_version: WIRE_VERSION, server_name: 'HOME-SERVER', ...extra })

let redeemed = 0
let trace = []
/** The fresh install at OWN, as `now_id`: takes only NEW_KEY, and gives it for CODE, once. */
function freshInstall(now_id) {
  return (u, init) => {
    const keyed = keyOf(init) === NEW_KEY
    if (u.pathname === '/health' || u.pathname === '/api/health') return reply(200, keyed ? health({ server_id: now_id }) : health())
    if (u.pathname === '/api/auth/pair/redeem') {
      if (JSON.parse(init.body).code !== CODE || redeemed++) return reply(410, { ok: false, error: "That link didn't work." })
      return reply(200, { ok: true, key_name: 'edge', key: NEW_KEY, server_id: now_id, members: [] })
    }
    if (!keyed) return reply(401, { ok: false, error: 'This server needs pairing' })
    if (u.pathname === '/api/auth/whoami') return reply(200, { ok: true, key_id: 'k-edge' })
    if (u.pathname === '/api/fleet') return reply(200, { server_id: now_id, servers: [{ server_id: now_id, name: 'HOME-SERVER', addresses: [OWN], self: true }] })
    if (u.pathname === '/api/auth/key-records') return reply(200, { ok: true, records: [], members: [] })
    return reply(404, {})
  }
}

/** Another member of the old set: takes its key, and still lists the old HOME-SERVER as a member at OWN. */
function laptop(u, init) {
  if (keyOf(init) !== LAPTOP_KEY) return reply(401, { ok: false })
  if (u.pathname === '/api/health') return reply(200, { ...health({ server_id: 'laptop' }), server_name: 'laptop' })
  if (u.pathname === '/api/auth/whoami') return reply(200, { ok: true, key_id: 'k-laptop' })
  if (u.pathname === '/api/auth/key-records') return reply(200, { ok: true, records: [], members: [{ server_id: OLD_ID, server_name: 'HOME-SERVER', addresses: [OWN] }] })
  if (u.pathname === '/api/fleet') return reply(200, { server_id: 'laptop', servers: [{ server_id: 'laptop', name: 'laptop', addresses: [LAPTOP], self: true }, { server_id: OLD_ID, name: 'HOME-SERVER', addresses: [OWN] }] })
  return reply(404, {})
}

function serve(now_id) {
  redeemed = 0
  trace = []
  const own = freshInstall(now_id)
  serverAnswers = async (url, init) => {
    const u = new URL(String(url))
    trace.push(`${init?.method || 'GET'} ${u.origin}${u.pathname} ${(keyOf(init) || '-').slice(0, 1)}`)
    return u.origin === LAPTOP ? laptop(u, init) : own(u, init)
  }
}

// The browser's cache from the old install at the same address: its list and its key - and,
// in a set, the laptop and the laptop's key.
function oldInstall({ inSet }) {
  localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: OLD_ID, local: OWN, servers: [
    { server_id: OLD_ID, name: 'HOME-SERVER', addresses: [OWN], self: true },
    ...(inSet ? [{ server_id: 'laptop', name: 'laptop', addresses: [LAPTOP] }] : [])
  ] }))
  setServerKey(OWN, { key_name: 'edge', key: OLD_KEY, server_id: OLD_ID })
  if (inSet) setServerKey(LAPTOP, { key_name: 'edge', key: LAPTOP_KEY, server_id: 'laptop' })
}

const link = (id) => Buffer.from(JSON.stringify({ server: OWN, id, code: CODE })).toString('base64url')
const heldKeys = () => localStorage.getItem('clarity_server_keys') || ''

let ctx
function Probe() { ctx = useServerContext(); return null }
const show = () => render(<ServerProvider><Probe /><PairingGate><div>the app</div></PairingGate></ServerProvider>)

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); window.history.replaceState(null, '', '/') })
afterEach(cleanup)

const CASES = [
  ['a new server id, alone', 'home-server-new', false],
  ['the same server id (it is the machine and port), alone', OLD_ID, false],
  ['a new server id, the browser also paired with the old set', 'home-server-new', true],
  ['the same server id, the browser also paired with the old set', OLD_ID, true]
]

it.each(CASES)('%s: the link wins - Pair redeems it, the new key replaces the old, the app loads, no reload', async (_, now_id, inSet) => {
  oldInstall({ inSet })
  serve(now_id)
  window.history.replaceState(null, '', `/#pair=${link(now_id)}`)
  show()
  await screen.findByRole('heading', { level: 1, name: 'Pair this browser with HOME-SERVER?' })
  fireEvent.click(screen.getByRole('button', { name: 'Pair' }))
  await screen.findByText('the app')
  expect(redeemed).toBe(1)
  expect(getServerKey(OWN)).toMatchObject({ key: NEW_KEY })
  expect(heldKeys()).not.toContain(OLD_KEY)
  await waitFor(() => expect(ctx.serverStatus[OWN]?.status).toBe('connected'))
  expect(screen.getByText('the app')).toBeTruthy()
  if (inSet) expect(getServerKey(LAPTOP)).toMatchObject({ key: LAPTOP_KEY })
  expect(window.location.hash).toBe('')
})

it.each(CASES.filter(c => !c[2]))('%s, no link: the "needs pairing" page, the refused key kept', async (_, now_id) => {
  oldInstall({ inSet: false })
  serve(now_id)
  show()
  await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
  expect(screen.queryByText('the app')).toBeNull()
  expect(getServerKey(OWN)).toMatchObject({ key: OLD_KEY })
  expect(localStorage.getItem('clarity_key_refused_at')).toBeNull()
})

// a key refused on this load may give way to the set's key from a member's list (the laptop
// still lists the old HOME-SERVER at this address). Nothing is dropped, the page still needs pairing,
// and a link still wins (below).
it.each(CASES.filter(c => c[2]))('%s, no link: the "needs pairing" page; nothing dropped, the key of the set offered in place of the refused key', async (_, now_id) => {
  oldInstall({ inSet: true })
  serve(now_id)
  show()
  await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
  await waitFor(() => expect(trace).toContain(`GET ${LAPTOP}/api/auth/key-records l`))
  await new Promise(r => setTimeout(r, 500))   // let every member list and re-check settle
  expect(getServerKey(OWN)).toMatchObject({ key: LAPTOP_KEY })
  expect(getServerKey(LAPTOP)).toMatchObject({ key: LAPTOP_KEY })
  expect(screen.queryByText('the app')).toBeNull()
})

it.each(CASES)('%s, the link opened in the tab already showing "needs pairing": the link page, Pair, the app', async (_, now_id, inSet) => {
  oldInstall({ inSet })
  serve(now_id)
  show()
  await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
  window.location.hash = `#pair=${link(now_id)}`
  await screen.findByRole('heading', { level: 1, name: 'Pair this browser with HOME-SERVER?' })
  fireEvent.click(screen.getByRole('button', { name: 'Pair' }))
  await screen.findByText('the app')
  expect(redeemed).toBe(1)
  expect(getServerKey(OWN)).toMatchObject({ key: NEW_KEY })
  await waitFor(() => expect(ctx.serverStatus[OWN]?.status).toBe('connected'))
})
