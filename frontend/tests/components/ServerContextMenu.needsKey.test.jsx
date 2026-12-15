/**
 * A SERVER THAT NEEDS PAIRING: its menu leads to a key.
 *
 * WHAT THIS PROTECTS. A server that answers but will not take this browser's
 * key used to show as "connecting" for ever, its menu offering "Stop retries"
 * - nothing that helped. It is there; what is missing is a key. Its menu
 * offers exactly that: pair this browser, or check again once you have.
 * Nothing that only makes sense for a reachable, accepting server (updates,
 * Disconnect) and nothing for an unreachable one (Connect, Stop retries).
 */
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
// Real Fluent menus, mapped to their sub-packages (see ServerContextMenu.update.test.jsx).
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-menu'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme')
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const ServerContextMenu = require('../../src/components/ServerContextMenu.jsx').default

const renderMenu = (props = {}) => render(
  <FluentProvider theme={webLightTheme}>
    <ServerContextMenu open onOpenChange={() => {}} position={{ x: 10, y: 10 }}
      status="needs-key" serverUrl="http://workstation:3001" canUpdateAgents
      updateInfo={{ available: true, current: '0.7.55-beta', latest: '0.7.56-beta' }} {...props} />
  </FluentProvider>
)

afterEach(cleanup)

it('offers Pair this browser and Check again', async () => {
  const onPairBrowser = jest.fn()
  const onConnect = jest.fn()
  renderMenu({ onPairBrowser, onConnect })
  await userEvent.click(await screen.findByRole('menuitem', { name: /pair this browser/i }))
  expect(onPairBrowser).toHaveBeenCalledWith('http://workstation:3001')
  await userEvent.click(screen.getByRole('menuitem', { name: /check again/i }))
  expect(onConnect).toHaveBeenCalledWith('http://workstation:3001')
})

it('offers nothing that needs an accepted key, and nothing for an unreachable server', async () => {
  renderMenu()
  await screen.findByRole('menuitem', { name: /pair this browser/i })
  const names = screen.getAllByRole('menuitem').map(i => i.textContent)
  expect(names).toEqual(['Pair this browser', 'Check again', 'Remove'])
})

// TODO 023, 5.7: the item opens its own dialog, so its name says only what it does.
it('the item is named "Pair this browser"', async () => {
  renderMenu()
  expect(await screen.findByRole('menuitem', { name: 'Pair this browser' })).toBeTruthy()
})

it('a refused update is shown first in the menu, with why (2026-10-30)', async () => {
  renderMenu({ status: 'connected', notice: { title: 'Update refused', detail: 'Updating this server needs a valid key' } })
  const items = await screen.findAllByRole('menuitem')
  expect(items[0].textContent).toBe('Update refused: Updating this server needs a valid key')
  expect(items[0].getAttribute('aria-disabled')).toBe('true')
})
