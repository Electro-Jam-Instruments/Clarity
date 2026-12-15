/**
 * ONE RAIL ROW PER FLEET ENTRY, KEYED BY ITS OWN ID. The laptop's DHCP
 * address came to answer as office-server; the page keyed the laptop's row by the id
 * that answered, so office-server's row overwrote it and the laptop vanished.
 */
import { buildRailItems } from '../../src/utils/railItems.js'

const LAPTOP_OLD = 'http://192.168.1.146:3001'
const OFFICE = 'http://office-server:3001'
const rows = (serverStatus, railNames = {}) => buildRailItems({
  projects: [], allProjectStates: {}, serverStatuses: {}, serverStatus,
  enabledServers: [{ url: LAPTOP_OLD, server_id: 'laptop', name: 'laptop' }, { url: OFFICE, server_id: 'office-server', name: 'office-server' }],
  activeSort: 'newest', railLoaded: true, seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames,
  displayStatusOf: () => 'unknown', appVersion: 'test'
}).items.filter(i => i.type === 'server-header')

test('a member whose address answers as another keeps its own row, under its own name', () => {
  // As an older page left it stored: office-server's id and name under the laptop's address.
  const headers = rows({
    [LAPTOP_OLD]: { status: 'connected', server_id: 'office-server', server_name: 'office-server' },
    [OFFICE]: { status: 'connected', server_id: 'office-server', server_name: 'office-server' }
  })
  expect(headers.map(h => [h.id, h.label]).sort()).toEqual([['server-laptop', 'laptop'], ['server-office-server', 'office-server']])
})

test("another server's name is never remembered as the member's", () => {
  const railNames = {}
  rows({ [LAPTOP_OLD]: { status: 'connecting', server_id: 'office-server', server_name: 'office-server' } }, railNames)
  expect(railNames.laptop).toBeUndefined()
  rows({ [LAPTOP_OLD]: { status: 'connected', server_id: 'laptop', server_name: 'LAPTOP' } }, railNames)
  expect(railNames.laptop).toBe('LAPTOP')
})
