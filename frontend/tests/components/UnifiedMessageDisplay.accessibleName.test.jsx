/**
 * No markdown markers in the message list's accessible names (2026-09-26).
 *
 * With punctuation reading on, a list row whose accessible name carried the raw
 * markdown — "**Done**", "`SEQ.cpp`" — was heard as "star star Done star star".
 * The visible row still renders the markdown; only what a screen reader is given
 * (the row's aria-label, and the hidden plain-text copy inside it) is stripped.
 *
 * Renders the REAL list (real Fluent Listbox/Option) with messages built by the
 * real normalizer.
 */
import React from 'react'
import { render, cleanup } from '@testing-library/react'

// Real Fluent components; the all-in-one barrel cannot load under this jest
// setup (see ModelSwitcher.escape.test.jsx), so map it to the sub-packages used.
// The message menu is not under test here (it needs real Fluent menus); see the msgmouse browser check.
jest.mock('../../src/components/messages/MessageContextMenu', () => ({ MessageContextMenu: () => null }))
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))

// The VISIBLE markdown renderer (marked + DOMPurify; `marked` ships ESM this
// jest setup does not transform). It draws the aria-hidden visual copy only —
// not what a screen reader is given, which is what these tests check.
jest.mock('../../src/components/messages/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }) => <div data-testid="visual-markdown">{content}</div>
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { UnifiedMessageDisplay } = require('../../src/components/messages/UnifiedMessageDisplay.jsx')
const { normalizeMessage } = require('../../../shared/utils/messageNormalizer.js')

const assistant = (text) => normalizeMessage({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text }] }
})[0]

function renderList(messages) {
  return render(
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay messages={messages} autoScroll={false} />
    </FluentProvider>
  )
}

const rows = () => [...document.querySelectorAll('[role="option"]')]
const MARKERS = /[*`~]/

afterEach(cleanup)

test('a row whose text is bold is named WITHOUT the stars', () => {
  renderList([assistant('**Done.** The build passed and **all tests** are green.')])
  const [row] = rows()
  expect(row).toBeTruthy()
  const name = row.getAttribute('aria-label')
  expect(name).toContain('Done. The build passed and all tests are green.')
  expect(name).not.toMatch(MARKERS)
})

test('inline code, strikethrough and headings are named as plain words', () => {
  renderList([assistant('## Summary\nFixed `SEQ.cpp` and removed ~~old~~ code.')])
  const name = rows()[0].getAttribute('aria-label')
  expect(name).not.toMatch(MARKERS)
  expect(name).not.toMatch(/^#|\n#/)
  expect(name).toContain('SEQ.cpp')
})

test('the hidden plain-text copy inside the row is stripped too', () => {
  renderList([assistant('**Bold** and `code`')])
  const hidden = rows()[0].querySelector('.markdown-text-content')
  expect(hidden).toBeTruthy()
  expect(hidden.textContent).not.toMatch(MARKERS)
  expect(hidden.textContent).toContain('Bold and code')
})

test('paths and snake_case survive — only markdown syntax is removed', () => {
  renderList([assistant('Edited C:\\Projects\\GardenApp and my_var_name.')])
  const name = rows()[0].getAttribute('aria-label')
  expect(name).toContain('C:\\Projects\\GardenApp')
  expect(name).toContain('my_var_name')
})

test('the list is named only "Messages": nothing around it adds a group name', () => {
  const { container } = renderList([assistant('Hello')])
  const list = container.querySelector('[role="listbox"]')
  expect(list.getAttribute('aria-label')).toBe('Messages')
  const named = []
  for (let el = list.parentElement; el && el !== container; el = el.parentElement) {
    if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) named.push(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby'))
  }
  expect(named).toEqual([])
})
