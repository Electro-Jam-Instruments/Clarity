/**
 * The three calls behind the server's update menu.
 *
 * WHAT THIS PROTECTS:
 *   - A check a PERSON asked for must bypass the server's 24h cache, or a
 *     stale "no update" is indistinguishable from a working check.
 *   - Starting an update must send the role this client last READ from that
 *     server, so a stale client cannot update a production machine it believes
 *     is a test one. An unknown role is sent as 'prod' - the careful default
 *     everywhere else in the system.
 *   - Every call must survive a server that is gone, because the server is
 *     about to go away on purpose. A thrown error here would leave the user
 *     with no spoken outcome at all.
 */
import React from 'react'
import { renderHook, act, waitFor } from '@testing-library/react'

const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')

const URL = 'http://home-server:3001'

let fetchMock
beforeEach(() => {
  fetchMock = jest.fn()
  global.fetch = fetchMock
  localStorage.clear()
})

const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
// The provider reads the fleet list on mount, a tick later; let that request
// go first, or it would take the answer a test queued for its own call.
const setup = async () => {
  const hook = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(callTo('/api/fleet')).toBeTruthy())
  return hook
}

const jsonOnce = (body, ok = true, status = 200) =>
  fetchMock.mockResolvedValueOnce({ ok, status, json: async () => body })

// The provider polls health on its own, so the call we care about is found by
// its URL rather than by position - asserting on calls[0] silently tested a
// health check instead.
const callTo = (fragment) =>
  fetchMock.mock.calls.find(([url]) => String(url).includes(fragment))

describe('checking a server for a new version', () => {
  it('forces a fresh check instead of accepting a cached answer', async () => {
    const { result } = await setup()
    jsonOnce({ available: true, current: '0.7.27-beta', latest: '0.7.28-beta' })

    let out
    await act(async () => { out = await result.current.checkServerForUpdate(URL) })

    expect(callTo('/api/updates?force=1')).toBeTruthy()
    expect(out.ok).toBe(true)
    expect(out.available).toBe(true)
  })

  it('remembers the answer against that server, so the rail can show it', async () => {
    const { result } = await setup()
    jsonOnce({ available: true, current: '0.7.27-beta', latest: '0.7.28-beta' })

    await act(async () => { await result.current.checkServerForUpdate(URL) })

    await waitFor(() => {
      expect(result.current.serverStatus[URL]?.update).toMatchObject({
        available: true, latest: '0.7.28-beta'
      })
    })
  })

  it('reports a failure rather than throwing', async () => {
    const { result } = await setup()
    // Failing twice: a person's check is tried once more before it is reported.
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))

    let out
    await act(async () => { out = await result.current.checkServerForUpdate(URL) })

    expect(out.ok).toBe(false)
    expect(out.error).toMatch(/ECONNREFUSED/)
  })

  it('treats a non-200 as a failure, not as "no update"', async () => {
    const { result } = await setup()
    jsonOnce({}, false, 500)
    jsonOnce({}, false, 500)

    let out
    await act(async () => { out = await result.current.checkServerForUpdate(URL) })

    expect(out.ok).toBe(false)
    expect(out.error).toMatch(/500/)
  })
})

describe('one blip is not a failure (2026-10-18)', () => {
  it('a check that fails once and then answers is reported as the answer', async () => {
    const { result } = await setup()
    fetchMock.mockRejectedValueOnce(new Error('socket hang up'))
    jsonOnce({ available: false, current: '0.7.31-beta' })

    let out
    await act(async () => { out = await result.current.checkServerForUpdate(URL) })

    expect(out.ok).toBe(true)
    expect(out.current).toBe('0.7.31-beta')
  })
})

describe('a check that could not be done', () => {
  // The server says checked:false when it could not reach its channel. Storing
  // that as an answer would put "Up to date" in the menu and speak it - the
  // silent wrong answer the check exists to avoid (code review, 2026-10-18).
  it('is a failure, and nothing is remembered as "up to date"', async () => {
    const { result } = await setup()
    jsonOnce({ available: false, checked: false, current: '0.7.27-beta', error: 'The beta channel answered HTTP 404' })
    jsonOnce({ available: false, checked: false, current: '0.7.27-beta', error: 'The beta channel answered HTTP 404' })

    let out
    await act(async () => { out = await result.current.checkServerForUpdate(URL) })

    expect(out.ok).toBe(false)
    expect(out.error).toMatch(/404/)
    expect(result.current.serverStatus[URL]?.update).toBeUndefined()
  })
})

describe('a remembered update after the server has installed it', () => {
  // It is persisted, so without this the download icon and the Update item
  // outlived the update itself - across reloads - and clicking it restarted
  // the server for nothing.
  it('stops claiming an update is available once the server reports a new version', async () => {
    const { result } = await setup()
    jsonOnce({ available: true, checked: true, current: '0.7.27-beta', latest: '0.7.28-beta' })
    await act(async () => { await result.current.checkServerForUpdate(URL) })
    expect(result.current.serverStatus[URL].update.available).toBe(true)

    // The next health check sees the server on the new version.
    act(() => { result.current.updateServerStatus(URL, { status: 'connected', version: '0.7.28-beta' }) })

    expect(result.current.serverStatus[URL].update.available).toBe(false)
    expect(result.current.serverStatus[URL].update.current).toBe('0.7.28-beta')
  })

  it('keeps the update while the version has not changed (e.g. after a rollback)', async () => {
    const { result } = await setup()
    jsonOnce({ available: true, checked: true, current: '0.7.27-beta', latest: '0.7.28-beta' })
    await act(async () => { await result.current.checkServerForUpdate(URL) })

    act(() => { result.current.updateServerStatus(URL, { status: 'connected', version: '0.7.27-beta' }) })

    expect(result.current.serverStatus[URL].update.available).toBe(true)
  })
})

describe('starting an update', () => {
  it('sends the role this client last read from that server', async () => {
    const { result } = await setup()
    // The client learns the role from a health check...
    act(() => { result.current.updateServerStatus(URL, { status: 'connected', role: 'test' }) })
    jsonOnce({ ok: true, started: true })

    await act(async () => { await result.current.startServerUpdate(URL) })

    const [, init] = callTo('/api/update')
    expect(JSON.parse(init.body)).toEqual({ role: 'test', when: 'now' })
  })

  it('sends prod when it has never learned the role', async () => {
    const { result } = await setup()
    jsonOnce({ ok: true, started: true })

    await act(async () => { await result.current.startServerUpdate(URL) })

    expect(JSON.parse(callTo('/api/update')[1].body).role).toBe('prod')
  })

  it('surfaces the server refusing a role mismatch', async () => {
    const { result } = await setup()
    jsonOnce({ ok: false, error: "This server is 'prod', but the request said 'test'. Refusing." }, false, 409)

    let out
    await act(async () => { out = await result.current.startServerUpdate(URL) })

    expect(out.ok).toBe(false)
    expect(out.error).toMatch(/Refusing/)
  })
})

describe('a refused update is shown until the server is no longer the one it was said about', () => {
  const refuse = async (result, status = { version: '0.8.18-beta', boot_id: 'boot-1' }) => {
    act(() => { result.current.updateServerStatus(URL, status) })
    jsonOnce({ ok: false, error: 'Not allowed from here' }, false, 403)
    await act(async () => { await result.current.startServerUpdate(URL) })
    expect(result.current.serverStatus[URL].notice.title).toBe('Update refused')
  }

  it('stays while the server is the same build and the same boot', async () => {
    const { result } = await setup()
    await refuse(result)
    act(() => { result.current.updateServerStatus(URL, { version: '0.8.18-beta', boot_id: 'boot-1' }) })
    expect(result.current.serverStatus[URL].notice).toBeTruthy()
  })

  it('goes when the server answers as a newer version (updated from the machine itself)', async () => {
    const { result } = await setup()
    await refuse(result)
    act(() => { result.current.updateServerStatus(URL, { version: '0.8.19-beta', boot_id: 'boot-2' }) })
    expect(result.current.serverStatus[URL].notice).toBeNull()
  })

  it('goes when it was kept from an older build that recorded nothing about the server', async () => {
    const { result } = await setup()
    act(() => { result.current.updateServerStatus(URL, { notice: { title: 'Update refused', detail: 'old' } }) })
    expect(result.current.serverStatus[URL].notice).toBeTruthy()
    act(() => { result.current.updateServerStatus(URL, { version: '0.8.18-beta', boot_id: 'boot-1' }) })
    expect(result.current.serverStatus[URL].notice).toBeNull()
  })

  it('goes when the server restarts on the same version', async () => {
    const { result } = await setup()
    await refuse(result)
    act(() => { result.current.updateServerStatus(URL, { version: '0.8.18-beta', boot_id: 'boot-2' }) })
    expect(result.current.serverStatus[URL].notice).toBeNull()
  })
})

describe('asking how the last update went', () => {
  it('returns what the updater recorded', async () => {
    const { result } = await setup()
    jsonOnce({ result: { ok: false, rolledBack: true, fromVersion: '0.7.27-beta' } })

    let out
    await act(async () => { out = await result.current.fetchLastUpdateResult(URL) })

    expect(out.rolledBack).toBe(true)
    expect(out.fromVersion).toBe('0.7.27-beta')
  })

  it('returns null while the server is still down, so the caller keeps waiting', async () => {
    const { result } = await setup()
    fetchMock.mockRejectedValueOnce(new Error('fetch failed'))

    let out
    await act(async () => { out = await result.current.fetchLastUpdateResult(URL) })

    expect(out).toBeNull()
  })
})
