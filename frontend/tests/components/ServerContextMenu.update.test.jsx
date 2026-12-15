/**
 * The server right-click menu: checking for, and starting, an update.
 *
 * WHAT THIS PROTECTS, for a screen-reader user above all:
 *   - "Update" only appears when there IS one. An item that is usually a no-op
 *     trains you to ignore it, and an ignored item is the one you need.
 *   - The menu item stays SHORT. The version belongs in the tooltip and in the
 *     accessible name, not in the visible label: the rail is narrow, and a
 *     status sentence as a menu item is read out in full every time you pass it.
 *   - The accessible name still carries the version and the consequence,
 *     because a tooltip cannot be reached from the keyboard. For a sighted user
 *     the tooltip is the detail; for a blind user the aria-label IS the tooltip.
 *   - Neither item is offered for a server that cannot answer.
 */
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
// REAL Fluent menus, not mocks - a mocked menu would prove nothing about what
// a screen reader actually reaches. The all-in-one barrel cannot load under
// this jest setup (its react-tree part breaks when transformed), so it is
// mapped to the real sub-packages this component uses - exactly as
// ModelSwitcher.escape.test.jsx does.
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
    <ServerContextMenu
      open
      onOpenChange={() => {}}
      position={{ x: 10, y: 10 }}
      status="connected"
      serverUrl="http://home-server:3001"
      {...props}
    />
  </FluentProvider>
)

afterEach(cleanup)

describe('checking for a new version', () => {
  it('offers a short item when nothing is known yet', async () => {
    renderMenu()
    const item = await screen.findByRole('menuitem', { name: /check for update/i })
    expect(item).toBeTruthy()
    expect(item.textContent).toBe('Check for update')
  })

  it('once an update is known, offers ONLY Update - no redundant "Update available"', async () => {
    renderMenu({ updateInfo: { available: true, current: '0.7.27-beta', latest: '0.7.28-beta' } })
    expect(await screen.findByRole('menuitem', { name: /update this server to 0\.7\.28-beta/i })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /check for update|update available/i })).toBeNull()
  })

  it('says it is up to date, with the version only in the accessible name', async () => {
    renderMenu({ updateInfo: { available: false, current: '0.7.27-beta' } })
    const item = await screen.findByRole('menuitem', { name: /up to date: 0\.7\.27-beta/i })
    expect(item.textContent).toBe('Check for update')
  })

  it('asks the server it was opened on', async () => {
    const onCheckUpdate = jest.fn()
    renderMenu({ onCheckUpdate })
    await userEvent.click(await screen.findByRole('menuitem', { name: /check for update/i }))
    expect(onCheckUpdate).toHaveBeenCalledWith('http://home-server:3001')
  })
})

describe('starting an update', () => {
  it('is NOT offered when there is no update', async () => {
    renderMenu({ updateInfo: { available: false, current: '0.7.27-beta' } })
    expect(screen.queryByRole('menuitem', { name: /^update this server/i })).toBeNull()
  })

  it('is NOT offered before anyone has checked', async () => {
    renderMenu()
    expect(screen.queryByRole('menuitem', { name: /^update this server/i })).toBeNull()
  })

  it('appears when an update exists, and warns what it costs', async () => {
    renderMenu({ updateInfo: { available: true, current: '0.7.27-beta', latest: '0.7.28-beta' } })
    const item = await screen.findByRole('menuitem', { name: /update this server to 0\.7\.28-beta/i })
    // The consequence is in the name, because there is no confirmation dialog.
    expect(item.getAttribute('aria-label')).toMatch(/restarts and sessions end/i)
    expect(item.textContent).toBe('Update')
  })

  it('updates the server it was opened on', async () => {
    const onUpdate = jest.fn()
    renderMenu({ onUpdate, updateInfo: { available: true, latest: '0.7.28-beta' } })
    await userEvent.click(await screen.findByRole('menuitem', { name: /update this server/i }))
    expect(onUpdate).toHaveBeenCalledWith('http://home-server:3001')
  })
})

describe('a server that cannot answer', () => {
  it('offers neither checking nor updating when offline', async () => {
    renderMenu({ status: 'disconnected', updateInfo: { available: true, latest: '0.7.28-beta' } })
    expect(screen.queryByRole('menuitem', { name: /check for update/i })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /update this server/i })).toBeNull()
    // ...but it can still be connected or removed.
    expect(await screen.findByRole('menuitem', { name: /connect to this server/i })).toBeTruthy()
  })
})

describe('while an update is in progress', () => {
  it('offers no update action at all - one dimmed item says what is happening', async () => {
    renderMenu({
      updateInfo: { available: true, current: '0.7.31-beta', latest: '0.7.32-beta' },
      updating: { phase: 'downloading', to: '0.7.32-beta' }
    })
    const item = await screen.findByRole('menuitem', { name: /updating to 0\.7\.32-beta, downloading, in progress/i })
    expect(item.getAttribute('aria-disabled')).toBe('true')
    expect(screen.queryByRole('menuitem', { name: /^update this server/i })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /check for update/i })).toBeNull()
  })
})

describe('the agents (2026-10-28)', () => {
  const available = { available: true, current: '0.7.46-beta', latest: '0.7.47-beta' }

  it('are not offered by a server that cannot update them - it would run a plain update instead', async () => {
    renderMenu({ updateInfo: available })
    await screen.findByRole('menuitem', { name: /update this server to 0\.7\.47-beta\./i })
    expect(screen.queryByRole('menuitem', { name: /agents/i })).toBeNull()
  })

  it('"Update with agents" does both; "Update agents" only them - each saying the server restarts', async () => {
    const onUpdate = jest.fn()
    renderMenu({ onUpdate, updateInfo: available, canUpdateAgents: true })
    const both = await screen.findByRole('menuitem', { name: /update this server to 0\.7\.47-beta and update its agents\. the server restarts/i })
    expect(both.textContent).toBe('Update with agents')
    await userEvent.click(both)
    expect(onUpdate).toHaveBeenCalledWith('http://home-server:3001', { agents: 'update' })
  })

  it('"Update agents" is there with no Clarity update too', async () => {
    const onUpdate = jest.fn()
    renderMenu({ onUpdate, canUpdateAgents: true })
    const only = await screen.findByRole('menuitem', { name: /update the agents on this server\. the server restarts/i })
    expect(only.textContent).toBe('Update agents')
    expect(screen.queryByRole('menuitem', { name: /update with agents/i })).toBeNull()
    await userEvent.click(only)
    expect(onUpdate).toHaveBeenCalledWith('http://home-server:3001', { agents: 'only' })
  })

  it('not while updating, nor for a server that cannot answer', async () => {
    renderMenu({ canUpdateAgents: true, updating: { phase: 'agents' } })
    await screen.findByRole('menuitem', { name: /updating, restarting to update the agents, in progress/i })
    expect(screen.queryByRole('menuitem', { name: /^update the agents/i })).toBeNull()
    cleanup()
    renderMenu({ canUpdateAgents: true, status: 'stopped' })
    await screen.findByRole('menuitem', { name: /^connect/i })
    expect(screen.queryByRole('menuitem', { name: /^update the agents/i })).toBeNull()
  })
})
