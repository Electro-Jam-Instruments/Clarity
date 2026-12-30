/**
 * A session's menu: Pin or Unpin, and Move (#169). Real Fluent menus, mapped to
 * their own packages as in ServerContextMenu.update.test.jsx.
 */
import React from 'react'
import { render, screen, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-menu'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme')
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { SessionContextMenu } = require('../../src/components/SessionContextMenu.jsx')

const noop = () => {}
const renderMenu = (props = {}) => render(
  <FluentProvider theme={webLightTheme}>
    <SessionContextMenu open onOpenChange={noop} position={{ x: 10, y: 10 }} label="recipe-book" onPin={noop} onOpenFolder={noop} canRemove {...props} />
  </FluentProvider>
)
const itemsOf = (menu) => within(menu).getAllByRole('menuitem').map(i => i.textContent)
const main = () => itemsOf(screen.getAllByRole('menu')[0])
const openMove = async () => {
  await userEvent.click(screen.getByRole('menuitem', { name: 'Move' }))
  return screen.findByRole('menu', { name: 'Move' })
}

afterEach(cleanup)

describe('Pin and Unpin', () => {
  it('offers the one that applies, and does it', async () => {
    const onPin = jest.fn()
    renderMenu({ onPin })
    expect(main()).toContain('Pin')
    expect(main()).not.toContain('Unpin')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pin' }))
    expect(onPin).toHaveBeenCalledTimes(1)
    cleanup()
    renderMenu({ onPin, pinned: true })
    expect(main()).toContain('Unpin')
    expect(main()).not.toContain('Pin')
  })
})

describe('Move', () => {
  it('is above Remove and Delete, and what it holds is nowhere else', async () => {
    renderMenu({ groupCandidates: [{ id: 'garden-app', name: 'garden-app', lead: null }], groupedWith: 'photo-sorter', pinned: true, onMoveUp: noop, onMoveDown: noop })
    expect(main()).toEqual(['New', 'Unpin', 'Move', 'Open Folder', 'Remove', 'Delete'].map(t => expect.stringContaining(t)))
    expect(itemsOf(await openMove())).toEqual(['To group', 'Remove from photo-sorter group', 'Up', 'Down'])
  })

  // [what, props, what Move holds]
  it.each([
    ['the first pinned one', { pinned: true, onMoveDown: noop }, ['Down']],
    ['one in the middle', { pinned: true, onMoveUp: noop, onMoveDown: noop }, ['Up', 'Down']],
    ['the last one', { pinned: true, onMoveUp: noop }, ['Up']],
    ['one not pinned, in a group', { groupedWith: 'photo-sorter' }, ['Remove from photo-sorter group']]
  ])('%s', async (what, props, holds) => {
    renderMenu(props)
    expect(itemsOf(await openMove())).toEqual(holds)
  })

  it.each([
    ['the only pinned one', { pinned: true }],
    ['one not pinned, with no group and no other project', {}]
  ])('is left out when it would be empty: %s', (what, props) => {
    renderMenu(props)
    expect(screen.getByRole('menuitem', { name: props.pinned ? 'Unpin' : 'Pin' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Move' })).toBeNull()
  })

  it('Up, Down, a group and Remove from group each do their own thing', async () => {
    const did = []
    const props = {
      pinned: true, onMoveUp: () => did.push('up'), onMoveDown: () => did.push('down'), onUngroup: () => did.push('out'),
      onGroupWith: (id) => did.push(id), groupedWith: 'photo-sorter', groupCandidates: [{ id: 'garden-app', name: 'garden-app', lead: null }]
    }
    for (const name of ['Up', 'Down', 'Remove from photo-sorter group']) {
      renderMenu(props)
      await userEvent.click(within(await openMove()).getByRole('menuitem', { name }))
      cleanup()
    }
    renderMenu(props)
    await userEvent.click(within(await openMove()).getByRole('menuitem', { name: 'To group' }))
    await userEvent.click(within(await screen.findByRole('menu', { name: 'To group' })).getByRole('menuitem', { name: 'garden-app' }))
    expect(did).toEqual(['up', 'down', 'out', 'garden-app'])
  })
})
