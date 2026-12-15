/**
 * Escape backs out of the model (brain) menu one level at a time (2026-09-22).
 *
 * Bug: in the model menu, Escape did nothing useful — inside the Opus submenu it
 * did not close the submenu, and in the main menu it did not close the menu and
 * return focus to the model button. The app's global Escape shortcut (focus the
 * project tree) runs in the capture phase ahead of everything and took the key.
 *
 * These tests render the REAL ModelSwitcher (real Fluent menus) with the app's
 * REAL global shortcut installed exactly as AppWithSidebar installs it
 * (createGlobalEscapeHandler, document, capture phase), and drive it only with
 * the keyboard — the way it is used.
 *
 * Expected, and what a screen-reader user relies on:
 *   Escape in a submenu  → that submenu closes, focus on the item that opened it
 *   Escape in the menu   → the menu closes, focus back on the model button
 *   Escape on the button → the global shortcut still applies (focus the tree)
 */
import React from 'react'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// REAL Fluent menus, not a mock — a mocked menu would prove nothing about
// Escape. The all-in-one '@fluentui/react-components' barrel cannot load under
// this jest setup (its react-tree part breaks when transformed), so the barrel is
// mapped to the real sub-packages ModelSwitcher actually uses.
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-menu'),
  ...jest.requireActual('@fluentui/react-toolbar'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { ModelSwitcher } = require('../../src/components/toolbar/ModelSwitcher.jsx')
const { createGlobalEscapeHandler } = require('../../src/utils/escapeOwnership.js')
const { loadModelCatalog, __resetModelCatalogForTests } = require('../../src/services/modelCatalog.js')
const { catalogOffering } = require('../fixtures/agentModelLists.js')

const openMenus = () => document.querySelectorAll('[role="menu"]').length

let removeShortcut = () => {}
let tree

function renderWithAppShortcut() {
  const utils = render(
    <FluentProvider theme={webLightTheme}>
      <button type="button" data-testid="project-tree">Project tree</button>
      <ModelSwitcher currentModel="opus" onModelChange={jest.fn()} sessionType="claude" />
    </FluentProvider>
  )
  tree = screen.getByTestId('project-tree')
  // Installed exactly as AppWithSidebar does it: document, CAPTURE phase.
  const handler = createGlobalEscapeHandler({ focusTree: () => { tree.focus(); return true } })
  document.addEventListener('keydown', handler, { capture: true })
  removeShortcut = () => document.removeEventListener('keydown', handler, { capture: true })
  return utils
}

/**
 * Real browsers move focus INTO a menu when it opens (Fluent does it with
 * tabster); jsdom does not. The hidden Edge run (scripts/headless-devtest.mjs
 * escape) proves the real focus movement; here it is reproduced by hand so the
 * Escape that follows comes from where a user's would.
 */
const menus = () => [...document.querySelectorAll('[role="menu"]')]
const focusFirstItemOf = (menu) => {
  const first = menu.querySelector('[role^="menuitem"]')
  first.focus()
  return first
}

/** Open the model menu from its button, then open the submenu of older Claude models. */
async function openMenuAndSubmenu(user) {
  const button = screen.getByRole('button', { name: /^Select model/ })
  button.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(openMenus()).toBe(1))
  focusFirstItemOf(menus()[0])

  const branch = [...menus()[0].querySelectorAll('[role="menuitem"][aria-haspopup]')]
    .find(i => /^Claude/.test(i.textContent))
  expect(branch).toBeTruthy()
  branch.focus()
  await user.keyboard('{ArrowRight}')
  await waitFor(() => expect(openMenus()).toBe(2))
  const submenu = menus().find(m => !m.contains(branch))
  const inSubmenu = focusFirstItemOf(submenu) // e.g. "Fable"
  return { button, branch, inSubmenu }
}

// The menu lists what the server's Claude Code offers; nothing is built in.
beforeEach(async () => {
  __resetModelCatalogForTests()
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => catalogOffering() }))
  await loadModelCatalog()
})
afterEach(() => {
  removeShortcut()
  cleanup()
})

test('Escape in a submenu closes ONLY that submenu and returns focus to the item that opened it', async () => {
  const user = userEvent.setup()
  renderWithAppShortcut()
  const { branch } = await openMenuAndSubmenu(user)

  await user.keyboard('{Escape}')

  await waitFor(() => expect(openMenus()).toBe(1)) // the main menu is still open
  expect(document.activeElement).toBe(branch)      // on "Claude", ready to arrow on
  expect(tree).not.toHaveFocus()                    // the global shortcut stood aside
})

test('a second Escape closes the menu and returns focus to the model (brain) button', async () => {
  const user = userEvent.setup()
  renderWithAppShortcut()
  const { button } = await openMenuAndSubmenu(user)

  await user.keyboard('{Escape}') // submenu
  await waitFor(() => expect(openMenus()).toBe(1))
  await user.keyboard('{Escape}') // menu

  await waitFor(() => expect(openMenus()).toBe(0))
  expect(button).toHaveFocus()
  expect(tree).not.toHaveFocus()
})

test('Escape from the top level of the menu closes it and returns focus to the model button', async () => {
  const user = userEvent.setup()
  renderWithAppShortcut()
  const button = screen.getByRole('button', { name: /^Select model/ })
  button.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(openMenus()).toBe(1))
  focusFirstItemOf(menus()[0])

  await user.keyboard('{Escape}')

  await waitFor(() => expect(openMenus()).toBe(0))
  expect(button).toHaveFocus()
  expect(tree).not.toHaveFocus()
})

test('Escape while the menu is open but focus is still on the model button closes the menu, focus stays on the button', async () => {
  const user = userEvent.setup()
  renderWithAppShortcut()
  const button = screen.getByRole('button', { name: /^Select model/ })
  button.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(openMenus()).toBe(1))
  button.focus() // e.g. just opened, focus not moved in yet

  await user.keyboard('{Escape}')

  await waitFor(() => expect(openMenus()).toBe(0))
  expect(button).toHaveFocus()
  expect(tree).not.toHaveFocus()
})

test('with the menu CLOSED, Escape still does the global shortcut (focus the project tree)', async () => {
  const user = userEvent.setup()
  renderWithAppShortcut()
  screen.getByRole('button', { name: /^Select model/ }).focus()

  await user.keyboard('{Escape}')

  expect(tree).toHaveFocus()
})

// The EFFORT menu claims Escape the same targeted way (2026-09-29).
const { EffortSwitcher } = require('../../src/components/toolbar/EffortSwitcher.jsx')

test('effort menu: Escape closes it and returns focus to the effort button', async () => {
  const user = userEvent.setup()
  render(
    <FluentProvider theme={webLightTheme}>
      <button type="button" data-testid="project-tree">Project tree</button>
      <EffortSwitcher currentEffort="high" onEffortChange={jest.fn()} currentModel="opus" sessionType="claude" />
    </FluentProvider>
  )
  tree = screen.getByTestId('project-tree')
  const handler = createGlobalEscapeHandler({ focusTree: () => { tree.focus(); return true } })
  document.addEventListener('keydown', handler, { capture: true })
  removeShortcut = () => document.removeEventListener('keydown', handler, { capture: true })

  const button = screen.getByRole('button', { name: /^Select effort/ })
  button.focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(openMenus()).toBe(1))
  focusFirstItemOf(menus()[0])

  await user.keyboard('{Escape}')

  await waitFor(() => expect(openMenus()).toBe(0))
  expect(button).toHaveFocus()
  expect(tree).not.toHaveFocus()
})
