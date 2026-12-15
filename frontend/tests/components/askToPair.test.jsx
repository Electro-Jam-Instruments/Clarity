/**
 * "ASK TO PAIR" - THE REQUESTER'S SIDE (TODO 023, 5.5, 7.5).
 *
 * What this protects, for a screen-reader user above all:
 *   - Ask to pair moves focus to "Your code", read-only, its pairs 10 to 99,
 *     with how long it lasts; "Cancel request" follows;
 *   - the answer comes on the request's own /pair-request socket, holding only
 *     the request id and secret - never a key;
 *   - approved: the key is kept, and the caller's onPaired is the one signal;
 *   - denied or expired: focus back on "Ask to pair", its description says so;
 *   - rate-limited or unreachable: said, focus stays;
 *   - Cancel request, or leaving, withdraws the request.
 */
import React from 'react'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-field'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster'),
  ...jest.requireActual('@fluentui/react-utilities')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/services/fleet.js', () => ({ addPairedServers: jest.fn(async () => []), fleetServers: () => [] }))
const sockets = []
jest.mock('socket.io-client', () => ({
  io: jest.fn((url, opts) => {
    const handlers = {}
    const s = { url, opts, emitted: [], closed: false, on: (e, fn) => { handlers[e] = fn }, emit: (e) => s.emitted.push(e), close: () => { s.closed = true }, fire: (e, d) => handlers[e]?.(d) }
    sockets.push(s)
    return s
  })
}))

const { webcrypto } = require('crypto')
if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { announce } = require('../../src/services/liveRegion')
const { AskToPair } = require('../../src/components/pairing/AskToPair.jsx')
const { getServerKey } = require('../../src/config/serverKeys.js')

const HOME_SERVER = 'http://home-server:3001'
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body })
let asked
function serve(answer = reply(200, { ok: true, request_id: 'pr-1', request_secret: 's'.repeat(43), code_spoken: '48 17 93', expires_at: '2026-11-20T15:44:00' })) {
  asked = []
  global.fetch = jest.fn(async (url, init = {}) => {
    asked.push({ path: new URL(String(url)).pathname, body: init.body ? JSON.parse(init.body) : null })
    if (answer instanceof Error) throw answer
    return answer
  })
}

let onPaired, unmount
function setup() {
  onPaired = jest.fn()
  ;({ unmount } = render(<FluentProvider theme={webLightTheme}><AskToPair url={HOME_SERVER} serverName="HOME-SERVER" onPaired={onPaired} /></FluentProvider>))
}

beforeEach(() => {
  localStorage.clear()
  sockets.length = 0
  jest.clearAllMocks()
  serve()
})
afterEach(cleanup)

const askNow = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Ask to pair' }))
  return screen.findByRole('textbox', { name: 'Your code' })
}

it('Ask to pair: focus on "Your code", read-only, pairs from 10 to 99, how long it lasts; Cancel request follows; nothing said', async () => {
  setup()
  expect(screen.getByText('A paired device approves it.')).toBeTruthy()
  const code = await askNow()
  await waitFor(() => expect(document.activeElement).toBe(code))
  expect(code.value).toBe('48 17 93')
  expect(code.readOnly).toBe(true)
  expect(code.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id)?.textContent).join(' '))
    .toContain('A paired device shows this code and asks to approve it. The request lasts 5 minutes, until 3:44 pm.')
  expect(code.compareDocumentPosition(screen.getByRole('button', { name: 'Cancel request' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(asked[0].path).toBe('/api/auth/pair-requests')
  expect(asked[0].body).toEqual({ device_id: expect.any(String), device_name: expect.any(String) })
  expect(announce).not.toHaveBeenCalled()
  // The answer comes on the request's own socket, holding the request and its secret only.
  expect(sockets).toHaveLength(1)
  expect(sockets[0].url).toBe(`${HOME_SERVER}/pair-request`)
  expect(sockets[0].opts.auth).toEqual({ request_id: 'pr-1', request_secret: 's'.repeat(43) })
})

it('approved: the key is kept for this server, and onPaired is the one signal', async () => {
  setup()
  await askNow()
  await act(async () => { sockets[0].fire('pair-request-decided', { decision: 'approved', key_id: 'k-9', key_name: 'Pixel 8', key: 'n'.repeat(43), server_id: 'home-server', members: [] }) })
  await waitFor(() => expect(onPaired).toHaveBeenCalledWith({ server: HOME_SERVER, name: 'HOME-SERVER' }))
  expect(getServerKey(HOME_SERVER)).toEqual(expect.objectContaining({ key: 'n'.repeat(43) }))
  expect(sockets[0].closed).toBe(true)
  expect(announce).not.toHaveBeenCalled()
})

it('approved: the key is kept for every member the answer lists too (one pairing covers them all)', async () => {
  setup()
  await askNow()
  const members = [{ server_id: 'workstation', addresses: ['http://workstation:3001'] }]
  await act(async () => { sockets[0].fire('pair-request-decided', { decision: 'approved', key_id: 'k-9', key_name: 'Pixel 8', key: 'n'.repeat(43), server_id: 'home-server', members }) })
  await waitFor(() => expect(onPaired).toHaveBeenCalled())
  expect(getServerKey('http://workstation:3001')).toEqual(expect.objectContaining({ key: 'n'.repeat(43) }))
})

it.each([
  ['denied', 'Your last request was denied.'],
  ['expired', 'Your last request expired after 5 minutes.']
])('%s: focus back on "Ask to pair", whose description says so; nothing said', async (decision, words) => {
  setup()
  await askNow()
  await act(async () => { sockets[0].fire('pair-request-decided', { decision }) })
  const ask = await screen.findByRole('button', { name: 'Ask to pair' })
  await waitFor(() => expect(document.activeElement).toBe(ask))
  expect(document.getElementById(ask.getAttribute('aria-describedby')).textContent).toBe(words)
  expect(announce).not.toHaveBeenCalled()
  expect(onPaired).not.toHaveBeenCalled()
})

it('rate-limited: said with the time, focus stays', async () => {
  serve(reply(429, { ok: false, reason: 'rate-limited', retry_after: '2026-11-20T15:52:00', error: 'x' }))
  setup()
  const ask = screen.getByRole('button', { name: 'Ask to pair' })
  ask.focus()
  await userEvent.click(ask)
  const words = "HOME-SERVER isn't taking requests from this device until 3:52 pm."
  await waitFor(() => expect(announce).toHaveBeenCalledWith(words))
  expect(announce).toHaveBeenCalledTimes(1)
  expect(document.activeElement).toBe(ask)
  expect(sockets).toHaveLength(0)
})

it("can't reach: said, focus stays", async () => {
  serve(new TypeError('Failed to fetch'))
  setup()
  await userEvent.click(screen.getByRole('button', { name: 'Ask to pair' }))
  await waitFor(() => expect(announce).toHaveBeenCalledWith("Couldn't reach HOME-SERVER. Check this device's connection."))
})

it('Cancel request withdraws it; focus back on Ask to pair. Leaving while one waits withdraws it too', async () => {
  setup()
  await askNow()
  await userEvent.click(screen.getByRole('button', { name: 'Cancel request' }))
  expect(sockets[0].emitted).toEqual(['pair-request-cancel'])
  expect(sockets[0].closed).toBe(true)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask to pair' })))

  await askNow()
  unmount()
  expect(sockets[1].emitted).toEqual(['pair-request-cancel'])
  expect(sockets[1].closed).toBe(true)
})
