/**
 * WHAT THE PAGE SHOWS FIRST (TODO 023, 5.5): a locked server's link -> the link
 * page; this page's own locked server refusing it -> the "needs pairing" page,
 * whatever else is connected; otherwise the app, at once.
 */
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme')
}))
jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://home-server:3001', isServedByServer: () => true }))
jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn() }))
jest.mock('../../src/theme/appearance.js', () => ({ useAppearance: () => ({}), buildTheme: () => ({}) }))
jest.mock('../../src/components/pairing/LinkPage.jsx', () => ({ LinkPage: () => <div>the link page</div> }))
jest.mock('../../src/components/pairing/NeedsPairingPage.jsx', () => ({ NeedsPairingPage: () => <div>the needs pairing page</div> }))

const { useServerContext } = require('../../src/contexts/ServerContext')
const { PairingGate } = require('../../src/components/pairing/PairingGate.jsx')

const OWN = 'http://home-server:3001'
const show = ({ status = {}, checked = [] } = {}) => {
  useServerContext.mockReturnValue({ serverStatus: status, checkServerHealth: jest.fn(), checkedServers: new Set(checked) })
  return render(<PairingGate><div>the app</div></PairingGate>)
}

beforeEach(() => { localStorage.clear(); window.history.replaceState(null, '', '/') })
afterEach(cleanup)

it('the app starts at once, as before - the gate never holds it back', () => {
  show()
  expect(screen.getByText('the app')).toBeTruthy()
})

it('its own locked server refusing it: the needs pairing page', () => {
  show({ checked: [OWN], status: { [OWN]: { status: 'needs-key', locked: true } } })
  expect(screen.getByText('the needs pairing page')).toBeTruthy()
})

it('a locked server\'s link in the address bar: the link page, before anything else', () => {
  const one = Buffer.from(JSON.stringify({ server: OWN, id: 'home-server', code: 'c'.repeat(43) })).toString('base64url')
  window.history.replaceState(null, '', `/#pair=${one}`)
  show()
  expect(screen.getByText('the link page')).toBeTruthy()
})
