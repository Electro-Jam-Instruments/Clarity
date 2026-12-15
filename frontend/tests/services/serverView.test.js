/**
 * diagnostics: one description of what the page sees of its servers, and
 * the changes between two of them (services/serverView.js). Plus the one state
 * phrase the rail's tooltip and Settings > Servers share.
 */
import { describeServerView, viewChanges } from '../../src/services/serverView.js'
import { serverStateText } from '@shared/config/serverState.js'

const LAPTOP = 'http://192.168.1.146:3001'
const servers = (extra = {}) => [
  { url: 'http://localhost:3001', server_id: 'home-server', name: 'home-server', self: true, enabled: true, addresses: [] },
  { url: LAPTOP, server_id: 'laptop', name: 'laptop', enabled: true, addresses: [LAPTOP, 'http://laptop:3001'], ...extra }
]

test('one entry per fleet entry: its address, state, who answered there, and whether it has a rail row', () => {
  const v = describeServerView({ servers: servers(), serverStatus: { [LAPTOP]: { status: 'stopped', server_id: 'laptop', other_answered: 'office-server', last_seen: '2026-12-10T10:00:00Z' } } })
  const l = v.servers.find(s => s.server_id === 'laptop')
  expect(l).toMatchObject({ address: LAPTOP, other_addresses: 1, state: 'offline', other_answered: 'office-server', rail_row: true })
  expect(JSON.stringify(v)).not.toMatch(/key/i)
  const hidden = describeServerView({ servers: servers({ enabled: false, not_shown: 'quiet' }), serverStatus: {} }).servers[1]
  expect(hidden).toMatchObject({ rail_row: false, no_row: 'quiet' })
})

test('changes: state, address, other server answering, shown/hidden, added/removed', () => {
  const a = describeServerView({ servers: servers(), serverStatus: { [LAPTOP]: { status: 'connected' } } })
  const b = describeServerView({ servers: servers({ url: 'http://laptop:3001' }), serverStatus: { 'http://laptop:3001': { status: 'connecting', other_answered: 'office-server' } } })
  expect(viewChanges(a, b).map(c => c.change).sort()).toEqual(['address', 'other_answered', 'state'])
  expect(viewChanges({ servers: [] }, a).map(c => c.change)).toEqual(['added', 'added'])
  expect(viewChanges(a, { servers: [a.servers[0]] }).map(c => c.change)).toEqual(['removed'])
  expect(viewChanges(a, a)).toEqual([])
})

test('the state phrase says since when an offline server last answered', () => {
  expect(serverStateText('offline', { last_seen: '2026-12-10T10:05:00Z' })).toMatch(/^Offline since \d{1,2}:\d\d/)
  expect(serverStateText('offline')).toBe('Offline')
  expect(serverStateText('connected', { last_seen: '2026-12-10T10:05:00Z' })).toBe('connected')
})
