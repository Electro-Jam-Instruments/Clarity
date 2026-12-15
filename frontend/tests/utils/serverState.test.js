/**
 * shared/config/serverState.js - a server's state in words, one source for the
 * rail's row, its tooltip and GET /api/fleet/status.
 *
 * What this protects: the tooltip says what the row says (the same state word)
 * and then the detail - since when it is offline, how to fix a missing key,
 * how many sessions run, the version once known.
 */
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { serverStateWord, serverTooltipText, sessionCountWords, SERVER_STATES, NEEDS_KEY_FIX } from '@shared/config/serverState.js'

it('names every state with the word the row says', () => {
  expect(SERVER_STATES.map(s => serverStateWord(s))).toEqual(['connected', 'connecting', 'not answering', 'Needs pairing', 'Refuses this page', 'Offline', 'updating', 'needs update', 'needs to rejoin'])
  expect(serverStateWord('needs_key', { key_rejected: true })).toBe('Key not accepted')
  expect(sessionCountWords(1)).toBe('1 session')
  expect(sessionCountWords(0)).toBe('0 sessions')
})

it('connected: state, sessions with how many run, and the builds', () => {
  expect(serverTooltipText({ name: 'dev-a', state: 'connected', sessions: 6, running: 2, version: '0.8.21-beta', app_version: '0.8.21-beta' }))
    .toBe('Server: dev-a\nState: connected\nSessions: 6 sessions, 2 running\nVersion: 0.8.21-beta (this app 0.8.21-beta)')
})

it('needs a key: says how to fix it; no version line until one is known', () => {
  expect(serverTooltipText({ name: 'dev-b', state: 'needs_key', sessions: 0 }))
    .toBe(`Server: dev-b\nState: Needs pairing\nTo fix: ${NEEDS_KEY_FIX}\nSessions: 0 sessions`)
  expect(NEEDS_KEY_FIX).toMatch(/^open a pairing link from a browser that has the key/)
  expect(serverTooltipText({ name: 'dev-b', state: 'needs_key', key_rejected: true, sessions: 1 })).toMatch(/^Server: dev-b\nState: Key not accepted\nTo fix: /)
})

it('offline: since when it last answered', () => {
  const at = new Date(2026, 10, 15, 9, 5).toISOString()
  const clock = new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  expect(serverTooltipText({ name: 'dev-a', state: 'offline', sessions: 3, last_seen: at, version: '0.8.21-beta' }))
    .toBe(`Server: dev-a\nState: Offline since ${clock}\nSessions: 3 sessions\nVersion: 0.8.21-beta (this app development build)`)
  expect(serverTooltipText({ name: 'dev-a', state: 'offline', sessions: 3 })).toMatch(/\nState: Offline\n/)
})

it('updating: the phase; an update on offer and a refused action are their own lines', () => {
  expect(serverTooltipText({ name: 'dev-a', state: 'updating', sessions: 1, updating_detail: 'to 0.8.22, installing', update_available: '0.8.22' }))
    .toBe('Server: dev-a\nState: updating to 0.8.22, installing\nSessions: 1 session')
  expect(serverTooltipText({ name: 'dev-a', state: 'connected', sessions: 1, update_available: '0.8.22', notice: { title: 'Update refused', detail: 'a session is working' } }))
    .toBe('Server: dev-a\nState: connected\nSessions: 1 session\nUpdate available: 0.8.22\nUpdate refused: a session is working')
})

it('a different version: the words say which side is older (Brett, 2026-11-18)', () => {
  // Older than this page: a lower wire_version, or none (0.8.21 and earlier).
  expect(serverStateWord('different_version', { wire_version: null })).toBe('needs update')
  expect(serverStateWord('different_version', { wire_version: WIRE_VERSION - 1 })).toBe('needs update')
  // Newer than this page.
  expect(serverStateWord('different_version', { wire_version: WIRE_VERSION + 1 })).toBe('newer version, reload this page')
  expect(serverTooltipText({ name: 'old-a', address: 'http://localhost:3001', state: 'different_version', sessions: 0, version: '0.8.21-beta' }))
    .toBe('Server: old-a\nState: needs update\nRuns an older Clarity; open its own page at http://localhost:3001, or update it\nSessions: 0 sessions\nVersion: 0.8.21-beta (this app development build)')
  expect(serverTooltipText({ name: 'new-a', address: 'http://localhost:3001', state: 'different_version', wire_version: WIRE_VERSION + 1, sessions: 0 }))
    .toBe('Server: new-a\nState: newer version, reload this page\nRuns a newer Clarity; reload this page, or open its own page at http://localhost:3001\nSessions: 0 sessions')
  // The address is said only where it is the way forward.
  expect(serverTooltipText({ name: 'dev-a', address: 'http://localhost:3002', state: 'connected', sessions: 0 })).not.toMatch(/own page/)
})

describe('one live status per server, for the rail and Settings > Servers', () => {
  const { liveServerStatus, serverStateOf } = require('@shared/config/serverState.js')
  it('a server that refuses this browser reads needs pairing, whatever its refused socket says', () => {
    for (const socket of ['error', 'disconnected', 'reconnecting', 'connecting', undefined]) expect(serverStateOf(liveServerStatus(socket, 'needs-key'))).toBe('needs_key')
    expect(liveServerStatus('error', 'different_version')).toBe('different_version')
  })
  it('otherwise a socket that knows something shows at once; one still dialling does not override a health answer', () => {
    expect(liveServerStatus('reconnecting', 'connected')).toBe('reconnecting')
    expect(liveServerStatus('connecting', 'connected')).toBe('connected')
    expect(liveServerStatus('disconnected', undefined)).toBe('connecting')
    expect(liveServerStatus(undefined, undefined)).toBe('connecting')
  })
})
