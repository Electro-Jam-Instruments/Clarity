/**
 * @jest-environment-options {"url": "http://localhost:3009/"}
 */
/**
 * A PAGE ITS OWN LOCKED SERVER REFUSES IS NEVER SHOWN AS USABLE. The server at http://localhost:3009 was installed
 * again; the browser still held the earlier install's key there, and a key for
 * another server that takes it. The page opened on the app.
 *
 * What this protects: the own server refusing whoami (401) is never the app,
 * though another server is connected; the refused key is kept for that address
 * and the other server's key stays; no reload. When the same server no
 * longer takes the key (it was removed), the page at localhost asks "Use this
 * browser?", first and focused. When a different server now answers there
 * (installed again, another server_id), this browser never paired with it: on
 * its own computer the page pairs by itself (rc20).
 */
import React from 'react'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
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
jest.mock('../../src/config/api.js', () => ({ ...jest.requireActual('../../src/config/api.js'), getApiBase: () => 'http://localhost:3009' }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/theme/appearance.js', () => ({ useAppearance: () => ({}), buildTheme: () => ({}) }))

const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const { PairingGate } = require('../../src/components/pairing/PairingGate.jsx')
const { setServerKey, getServerKey } = require('../../src/config/serverKeys.js')

const OWN = 'http://localhost:3009'
const LAPTOP = 'http://laptop:3101'
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body })
const NEW_KEY = 'n'.repeat(43)

/** The server at OWN now answers as `now_id` and refuses every key; the laptop takes its key. */
let pairedNow
function serve(now_id) {
  pairedNow = false
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    if (u.origin === LAPTOP) {
      if (u.pathname === '/api/health') return reply(200, { status: 'ok', locked: true, wire_version: WIRE_VERSION, server_id: 'laptop', server_name: 'laptop' })
      if (u.pathname === '/api/auth/whoami') return reply(200, { ok: true, key_id: 'k-laptop' })
      return reply(404, {})
    }
    if (u.pathname === '/api/health') return reply(200, { status: 'ok', locked: true, wire_version: WIRE_VERSION, server_id: now_id, server_name: 'HOME-SERVER' })
    if (u.pathname === '/health') return reply(200, { status: 'ok', service: 'clarity-server', locked: true, server_name: 'HOME-SERVER' })
    // "Use this browser" (and the first visit's pairing by itself) gives a new key; from then on this browser is paired.
    if (u.pathname === '/api/auth/pair/this-browser') { pairedNow = true; return reply(200, { ok: true, key_id: 'k-new', key_name: 'Browser on HOME-SERVER', key: NEW_KEY, server_id: now_id, members: [] }) }
    if (u.pathname === '/api/auth/whoami' && pairedNow) return reply(200, { ok: true, key_id: 'k-new' })
    return reply(401, { ok: false, error: 'This server needs pairing' })
  })
}

// The page's cache from the earlier install: its list, with the laptop, and a key for each.
function earlierInstall() {
  localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'home-server', local: OWN, servers: [
    { server_id: 'home-server', name: 'HOME-SERVER', addresses: [OWN], self: true },
    { server_id: 'laptop', name: 'laptop', addresses: [LAPTOP] }
  ] }))
  setServerKey(OWN, { key_name: 'mine', key: 'o'.repeat(43), server_id: 'home-server' })
  setServerKey(LAPTOP, { key_name: 'mine', key: 'l'.repeat(43), server_id: 'laptop' })
}

let ctx
function Probe() { ctx = useServerContext(); return null }

beforeEach(() => { localStorage.clear(); earlierInstall() })
afterEach(cleanup)

it('the same server, no longer taking the key (removed) - "needs pairing" at once, "Use this browser" first and focused, the refused key kept, no reload', async () => {
  serve('home-server')
  const href = window.location.href
  render(<ServerProvider><Probe /><PairingGate><div>the app</div></PairingGate></ServerProvider>)
  await waitFor(() => expect(ctx.serverStatus[LAPTOP]?.status).toBe('connected'))
  const use = await screen.findByRole('button', { name: 'Use this browser' })
  expect(screen.getByRole('heading', { level: 1, name: "This is HOME-SERVER's own computer. Use this browser?" })).toBeTruthy()
  expect(screen.getAllByRole('button')[0]).toBe(use)
  await waitFor(() => expect(document.activeElement).toBe(use))
  expect(screen.queryByText('the app')).toBeNull()
  expect(getServerKey(OWN)).toMatchObject({ key: 'o'.repeat(43) })
  expect(getServerKey(LAPTOP)).toMatchObject({ key: 'l'.repeat(43) })
  expect(window.location.href).toBe(href)
})

it('installed again: another server_id answers at the address - never the app with the old key; on its own computer the page pairs by itself with the new server, no reload (rc20)', async () => {
  serve('home-server-2')
  const href = window.location.href
  const { announce } = require('../../src/services/liveRegion')
  render(<ServerProvider><Probe /><PairingGate><div>the app</div></PairingGate></ServerProvider>)
  await waitFor(() => expect(ctx.serverStatus[LAPTOP]?.status).toBe('connected'))
  await waitFor(() => expect(announce).toHaveBeenCalledWith('This browser is now paired with HOME-SERVER.'))
  expect(global.fetch.mock.calls.filter(([u]) => String(u) === `${OWN}/api/auth/pair/this-browser`)).toHaveLength(1)
  expect(screen.queryByRole('button', { name: 'Use this browser' })).toBeNull()
  await screen.findByText('the app')
  expect(getServerKey(OWN)).toMatchObject({ key: NEW_KEY })
  expect(getServerKey(LAPTOP)).toMatchObject({ key: 'l'.repeat(43) })
  expect(window.location.href).toBe(href)
})
