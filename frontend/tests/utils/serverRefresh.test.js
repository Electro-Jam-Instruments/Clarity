/**
 * — sessions stayed marked offline after their server came back,
 * until a page refresh. These pin the rule that decides when a server's project
 * list is fetched again.
 */

import { serversNeedingRefetch } from '../../src/utils/serverRefresh.js'

const A = 'http://workstation:3001'
const B = 'http://office-server:3001'

describe('serversNeedingRefetch', () => {
  test('a server that comes back with a stale list is re-fetched', () => {
    // The reported case: down at page load, so every project carries
    // server_offline: true — then it reconnects.
    const projects = [{ server_url: A, server_offline: true }]
    expect(serversNeedingRefetch({ [A]: { status: 'disconnected' } }, { [A]: { status: 'connected' } }, projects))
      .toEqual([A])
  })

  test('a list loaded from cache while the server was down counts as stale too', () => {
    const projects = [{ server_url: A, from_cache: true }]
    expect(serversNeedingRefetch({ [A]: { status: 'reconnecting' } }, { [A]: { status: 'connected' } }, projects))
      .toEqual([A])
  })

  test('a server with nothing listed at all is re-fetched — it was down at load', () => {
    expect(serversNeedingRefetch({}, { [A]: { status: 'connected' } }, []))
      .toEqual([A])
  })

  test('a server that was fine at load is NOT fetched a second time when it first connects', () => {
    // Its list is fresh from the load fetch; fetching again is pure waste.
    const projects = [{ server_url: A, server_offline: false }]
    expect(serversNeedingRefetch({}, { [A]: { status: 'connected' } }, projects)).toEqual([])
  })

  test('staying connected never re-fetches, even if the list is still stale', () => {
    // If a re-fetch fails the list stays stale while the socket stays up. A rule
    // of "connected and stale" would then fetch on every render.
    const projects = [{ server_url: A, server_offline: true }]
    expect(serversNeedingRefetch({ [A]: { status: 'connected' } }, { [A]: { status: 'connected' } }, projects))
      .toEqual([])
  })

  test('a server that is not connected is never re-fetched', () => {
    const projects = [{ server_url: A, server_offline: true }]
    for (const status of ['disconnected', 'reconnecting', 'offline', 'error']) {
      expect(serversNeedingRefetch({}, { [A]: { status } }, projects)).toEqual([])
    }
  })

  test('each server is judged on its own projects', () => {
    const projects = [
      { server_url: A, server_offline: true },
      { server_url: B, server_offline: false }
    ]
    const result = serversNeedingRefetch(
      { [A]: { status: 'disconnected' }, [B]: { status: 'disconnected' } },
      { [A]: { status: 'connected' }, [B]: { status: 'connected' } },
      projects
    )
    expect(result).toEqual([A])
  })

  test('survives missing inputs', () => {
    expect(serversNeedingRefetch(undefined, undefined, undefined)).toEqual([])
    expect(serversNeedingRefetch(null, { [A]: { status: 'connected' } }, null)).toEqual([A])
  })
})
