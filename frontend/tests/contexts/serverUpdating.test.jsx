/**
 * A server updating, as every client sees it.
 *
 * WHAT THIS PROTECTS, for a screen-reader user above all:
 *   - the update is visible from the first moment to the last, on EVERY client,
 *     from what the server pushes - not only on the client that clicked;
 *   - each moment that matters is said ONCE: "is updating", "is restarting",
 *     then the outcome read from the updater's own result (a rollback included);
 *   - a server that is updating is expected to vanish for a moment: the rail
 *     never gives up on it, and it is never shown as merely offline;
 *   - a plain shutdown pushed by the server is said straight away.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, act, waitFor } from '@testing-library/react'

jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')

const URL = 'http://home-server:3001'
// Spoken by the name the server list gives it - Home-Server, not its address -
// before the server has reported one itself.
const NAME = 'Home-Server'
let health, last

beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('clarity_fleet', JSON.stringify({ server_id: 'workstation', servers: [{ server_id: 'home-server', name: 'Home-Server', addresses: [URL], self: false }] }))
  health = { status: 'ok', wire_version: WIRE_VERSION, version: '0.7.31-beta', role: 'prod', locked: false, update: null, boot_id: 'b-old' }
  last = null
  global.fetch = jest.fn(async (url, init = {}) => {
    const u = String(url)
    const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })
    if (u.endsWith('/api/health')) return health ? reply(health) : Promise.reject(new Error('down'))
    if (u.endsWith('/api/update/last')) return reply({ result: last })
    if (u.endsWith('/api/update') && init.method === 'POST') return reply({ ok: true, started: true })
    return reply({}, 404)
  })
})

const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
// Wait for the provider's first health check, so a pushed event is never
// overtaken by the answer to a request sent before it.
const setup = async () => {
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(hook.result.current.serverStatus[URL]?.status).toBe('connected'))
  return hook
}
const push = (name, detail) => act(async () => { window.dispatchEvent(new CustomEvent(name, { detail: { serverUrl: URL, ...detail } })) })
const said = () => announce.mock.calls.map(c => c[0])

it('shows each pushed step and says each one once - downloading included', async () => {
  const { result } = await setup()
  await push('clarity-server-update-state', { phase: 'starting' })
  await push('clarity-server-update-state', { phase: 'starting' })          // a repeat says nothing new
  await push('clarity-server-update-state', { phase: 'downloading', to: '0.7.40-beta' })
  expect(result.current.serverStatus[URL].updating).toMatchObject({ phase: 'downloading', to: '0.7.40-beta' })
  await push('clarity-server-update-state', { phase: 'installing', to: '0.7.40-beta' })
  await push('clarity-server-update-state', { phase: 'building', to: '0.7.40-beta' })
  await push('clarity-server-update-state', { phase: 'verifying', to: '0.7.40-beta' })
  await push('clarity-server-update-state', { phase: 'switching', to: '0.7.40-beta' })
  expect(said()).toEqual([
    `${NAME} is updating`,
    `${NAME}: downloading 0.7.40-beta`,
    `${NAME}: installing packages`,
    `${NAME}: building`,
    `${NAME}: checking the new version`,
    `${NAME} is restarting to finish the update to 0.7.40-beta`
  ])
})

it('the single "staging" step older servers report is still understood', async () => {
  const { result } = await setup()
  await push('clarity-server-update-state', { phase: 'staging', to: '0.7.39-beta' })
  expect(result.current.serverStatus[URL].updating).toMatchObject({ phase: 'staging' })
  expect(said()).toEqual([`${NAME}: building the new version`])
})

it('"going offline" during an update keeps it UPDATING, not offline', async () => {
  const { result } = await setup()
  await push('clarity-server-update-state', { phase: 'starting' })
  await push('clarity-server-going-offline', { reason: 'update' })
  expect(result.current.serverStatus[URL]).toMatchObject({ status: 'connecting', updating: { phase: 'switching' } })
})

it('when it is back, reads the updater\'s result and says it once', async () => {
  jest.useFakeTimers()
  try {
    const { result } = await setup()
    await push('clarity-server-update-state', { phase: 'switching', to: '0.7.32-beta' })
    last = { ok: true, toVersion: '0.7.32-beta', fromVersion: '0.7.31-beta' }
    health = { ...health, version: '0.7.32-beta', update: null }
    await act(async () => { jest.advanceTimersByTime(30000) })
    await waitFor(() => expect(said()).toContain(`${NAME} updated to 0.7.32-beta`))
    expect(result.current.serverStatus[URL].updating).toBeNull()
  } finally {
    jest.useRealTimers()
  }
})

it('says plainly when the update rolled back', async () => {
  jest.useFakeTimers()
  try {
    await setup()
    await push('clarity-server-update-state', { phase: 'switching', to: '0.7.32-beta' })
    last = { ok: false, rolledBack: true, toVersion: '0.7.32-beta', fromVersion: '0.7.31-beta' }
    await act(async () => { jest.advanceTimersByTime(30000) })
    await waitFor(() => expect(said()).toContain(`${NAME}: the update to 0.7.32-beta failed and was rolled back to 0.7.31-beta`))
  } finally {
    jest.useRealTimers()
  }
})

it('never gives up on a server that is updating, however many checks fail', async () => {
  jest.useFakeTimers()
  try {
    const { result } = await setup()
    await push('clarity-server-update-state', { phase: 'switching' })
    health = null   // gone while it switches
    for (let i = 0; i < 5; i++) await act(async () => { jest.advanceTimersByTime(30000) })
    expect(result.current.serverStatus[URL].status).toBe('connecting')   // never 'stopped'
  } finally {
    jest.useRealTimers()
  }
})

it('starting an update from this client shows it at once, without a second announcement', async () => {
  const { result } = await setup()
  await act(async () => { await result.current.startServerUpdate(URL) })
  expect(result.current.serverStatus[URL].updating).toMatchObject({ phase: 'starting' })
  expect(said()).toEqual([])   // the menu action already said it
})

it('a failed update (before the switch) clears the state and says nothing changed', async () => {
  const { result } = await setup()
  await push('clarity-server-update-state', { phase: 'starting' })
  await push('clarity-server-update-state', { phase: 'failed', message: 'npm install failed' })
  expect(result.current.serverStatus[URL].updating).toBeNull()
  expect(said()).toContain(`${NAME}: the update failed before switching, nothing changed. npm install failed`)
})

it('an update that ends unseen - same version, no gap - is not left "Updating" (2026-10-28)', async () => {
  jest.useFakeTimers()
  try {
    const { result } = await setup()
    await push('clarity-server-update-state', { phase: 'starting' })
    // It ran, restarted on the same version between two checks, and is idle.
    last = { ok: true, phase: 'agents', fromVersion: '0.7.31-beta', toVersion: '0.7.31-beta' }
    await act(async () => { jest.advanceTimersByTime(30000) })
    await waitFor(() => expect(result.current.serverStatus[URL].updating).toBeNull())
    expect(said()).toContain(`${NAME}: agents updated, still on 0.7.31-beta`)
  } finally {
    jest.useRealTimers()
  }
})

// The server marks an update before it answers the request that started it,
// so a check sent after that answer reporting none means it is over. 2026-10-29:
// this client's own "starting", never confirmed by the server, said "Updating"
// for good.
it('this client\'s own start ends when a later check reports no update', async () => {
  jest.useFakeTimers()
  try {
    const { result } = await setup()
    await act(async () => { await result.current.startServerUpdate(URL) })
    expect(result.current.serverStatus[URL].updating).toMatchObject({ phase: 'starting' })
    // health.update stays null: it ended - failed, or the updater died.
    await act(async () => { jest.advanceTimersByTime(30000) })
    await waitFor(() => expect(result.current.serverStatus[URL].updating).toBeNull())
  } finally {
    jest.useRealTimers()
  }
})

it('a check sent before this page knew of the update does not end it', async () => {
  jest.useFakeTimers()
  try {
    const { result } = await setup()
    // The next health check goes out and is held...
    let answer
    const real = global.fetch.getMockImplementation()
    global.fetch.mockImplementation((url, init) => String(url).endsWith('/api/health')
      ? new Promise(r => { answer = r }) : real(url, init))
    await act(async () => { jest.advanceTimersByTime(30000) })
    expect(answer).toBeDefined()
    // ...the update starts meanwhile...
    await push('clarity-server-update-state', { phase: 'starting' })
    // ...and the old check's "no update" arrives late.
    await act(async () => { answer({ ok: true, status: 200, json: async () => ({ ...health, update: null }) }) })
    expect(result.current.serverStatus[URL].updating).toMatchObject({ phase: 'starting' })
  } finally {
    jest.useRealTimers()
  }
})

it('a plain shutdown pushed by the server is said straight away', async () => {
  const { result } = await setup()
  await push('clarity-server-going-offline', { reason: 'shutdown' })
  expect(said()).toEqual([`${NAME} went offline`])
  expect(result.current.serverStatus[URL].status).toBe('connecting')
})

it('an "Updating" remembered from an earlier page is not shown again', async () => {
  // Saved while an update ran; the page closed before it finished.
  localStorage.setItem('clarity_server_status', JSON.stringify({ [URL]: { server_name: 'Home-Server', updating: { phase: 'switching', to: '0.7.32-beta' } } }))
  const { result } = await setup()
  expect(result.current.serverStatus[URL].updating).toBeFalsy()
})

it('a server still updating when the page opens shows it, from its health answer', async () => {
  health = { ...health, update: { phase: 'downloading', to: '0.7.32-beta' } }
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(hook.result.current.serverStatus[URL]?.updating).toMatchObject({ phase: 'downloading' }))
})

// A SERVER THAT CANNOT BE REACHED IS SAID ONCE: only the rail's icon
// showed it. Said when the retries give up; again only after it answered.
it('a server that never answers is said once, when the retries give up', async () => {
  jest.useFakeTimers()
  try {
    health = null                                                   // down from the start
    renderHook(() => useServerContext(), { wrapper })
    // The rail's own health poll: every 30s, giving up after a few failures.
    for (let i = 0; i < 6; i++) await act(async () => { await jest.advanceTimersByTimeAsync(30000) })
    expect(said().filter(t => /can't be reached/.test(t))).toEqual([`${NAME} can't be reached. Connect from its menu to try again.`])
  } finally {
    jest.useRealTimers()
  }
})

// A REFUSED UPDATE IS SHOWN, NOT ONLY SAID (Brett, 2026-10-30): the reason
// stays on the server's row until an update there starts.
it('a refused update leaves its reason on the server; one that starts clears it', async () => {
  const { result } = await setup()
  const ok = global.fetch
  global.fetch = jest.fn(async (url, init = {}) => (String(url).endsWith('/api/update') && init.method === 'POST')
    ? { ok: false, status: 401, json: async () => ({ error: 'Updating this server needs a valid key' }) }
    : ok(url, init))
  await act(async () => { await result.current.startServerUpdate(URL) })
  expect(result.current.serverStatus[URL].notice).toMatchObject({ title: 'Update refused', detail: 'Updating this server needs a valid key' })
  global.fetch = ok
  await act(async () => { await result.current.startServerUpdate(URL) })
  expect(result.current.serverStatus[URL].notice).toBeNull()
})
