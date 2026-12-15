/**
 * Left arrow / Escape from the message list go back to the left rail (2026-09-29).
 *
 * REGRESSION from 0.7.14: to fix Escape in the model menu, the global Escape
 * shortcut was told to stand aside for "listboxes" — but the message list is an
 * always-visible listbox, so it stood aside there too. Escape in the list did
 * nothing, and so did Left arrow (the list turns Left into an Escape for exactly
 * this shortcut). Nothing tested the list with the real shortcut installed.
 *
 * These tests render the REAL message list (real Fluent Listbox) with the app's
 * REAL global shortcut installed as AppWithSidebar installs it, and drive it by
 * keyboard. Paired with ModelSwitcher.escape.test.jsx, which pins the menu side.
 */
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The message menu is not under test here (it needs real Fluent menus); see the msgmouse browser check.
jest.mock('../../src/components/messages/MessageContextMenu', () => ({ MessageContextMenu: () => null }))
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))
jest.mock('../../src/components/messages/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }) => <div>{content}</div>
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { UnifiedMessageDisplay } = require('../../src/components/messages/UnifiedMessageDisplay.jsx')
const { normalizeMessage } = require('../../../shared/utils/messageNormalizer.js')
const { createGlobalEscapeHandler } = require('../../src/utils/escapeOwnership.js')

const assistant = (text) => normalizeMessage({
  type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }
})[0]

let removeShortcut = () => {}
let rail

function renderListWithAppShortcut() {
  render(
    <FluentProvider theme={webLightTheme}>
      <button type="button" data-testid="left-rail">Left rail</button>
      <UnifiedMessageDisplay messages={[assistant('First reply.'), assistant('Second reply.')]} autoScroll={false} />
    </FluentProvider>
  )
  rail = screen.getByTestId('left-rail')
  // Installed exactly as AppWithSidebar does it: document, CAPTURE phase.
  const handler = createGlobalEscapeHandler({ focusTree: () => { rail.focus(); return true } })
  document.addEventListener('keydown', handler, { capture: true })
  removeShortcut = () => document.removeEventListener('keydown', handler, { capture: true })
  const list = document.querySelector('[role="listbox"]')
  list.focus()
  return list
}

afterEach(() => { removeShortcut(); cleanup() })

test('Left arrow in the message list goes back to the left rail', async () => {
  const user = userEvent.setup()
  renderListWithAppShortcut()
  await user.keyboard('{ArrowLeft}')
  expect(rail).toHaveFocus()
})

test('Escape in the message list goes back to the left rail', async () => {
  const user = userEvent.setup()
  renderListWithAppShortcut()
  await user.keyboard('{Escape}')
  expect(rail).toHaveFocus()
})
