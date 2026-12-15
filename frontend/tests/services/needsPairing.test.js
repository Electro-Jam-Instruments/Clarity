/**
 * WHEN THE "NEEDS PAIRING" PAGE REPLACES THE APP (TODO 023, 5.5): this page's
 * own server refuses this browser - whatever other servers take it.
 * Otherwise the app loads, with each refusing server a row in the rail (5.7).
 */
import { showsNeedsPairingPage } from '../../src/services/needsPairing.js'

const OWN = 'http://home-server:3001'

it('shows when its own server refuses this browser, though another server is connected', () => {
  expect(showsNeedsPairingPage(OWN, { [OWN]: { status: 'needs-key' } })).toBe(true)
  expect(showsNeedsPairingPage(OWN, { [OWN]: { status: 'needs-key' }, 'http://workstation:3001': { status: 'connected' } })).toBe(true)
  expect(showsNeedsPairingPage(OWN, { [OWN]: { status: 'connecting' } })).toBe(false)
  expect(showsNeedsPairingPage(OWN, {})).toBe(false)
  expect(showsNeedsPairingPage(OWN, { [OWN]: { status: 'connected' }, 'http://workstation:3001': { status: 'needs-key' } })).toBe(false)
})
