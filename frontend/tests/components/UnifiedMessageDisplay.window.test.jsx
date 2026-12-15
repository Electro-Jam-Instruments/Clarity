/**
 * THE MESSAGE LIST DRAWS ONLY THE NEWEST ROWS (docs/research/020 M6, Brett
 * 2026-10-23). What this protects:
 *   - only the newest MESSAGE_WINDOW rows are drawn, each saying its place in
 *     the WHOLE list ("41 of 60"), not in the drawn part;
 *   - a view keeps at most MESSAGE_LIMIT messages.
 * The KEYS (Up on the oldest drawn row carries on into earlier rows; Home goes to
 * the very first) are checked in a real browser - `headless-devtest.mjs window` -
 * because Fluent's Listbox never moves its active row under jsdom.
 */
import React from 'react'
import { render, cleanup } from '@testing-library/react'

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
const { MESSAGE_WINDOW, MESSAGE_LIMIT, keepRecent } = require('../../src/utils/messageLimit.js')

const reply = (n) => ({ ...normalizeMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Reply ${n}.` }] } })[0], id: `m${n}` })
const replies = (count) => Array.from({ length: count }, (_, i) => reply(i + 1))

afterEach(cleanup)

const renderList = (messages) => {
  render(
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay messages={messages} autoScroll={false} />
    </FluentProvider>
  )
  return document.querySelector('[role="listbox"]')
}
const drawn = () => [...document.querySelectorAll('[role="option"]')]
const place = (option) => `${option.getAttribute('aria-posinset')} of ${option.getAttribute('aria-setsize')}`

test('only the newest rows are drawn, each saying its place in the whole list', () => {
  renderList(replies(60))
  const rows = drawn()
  expect(rows).toHaveLength(MESSAGE_WINDOW)
  expect(rows[0].getAttribute('aria-label')).toMatch(/Reply 41\./)
  expect(place(rows[0])).toBe('41 of 60')
  expect(place(rows[rows.length - 1])).toBe('60 of 60')
})

test('a short list is drawn whole', () => {
  renderList(replies(5))
  expect(drawn().map(place)).toEqual(['1 of 5', '2 of 5', '3 of 5', '4 of 5', '5 of 5'])
})

test(`a view keeps at most ${MESSAGE_LIMIT} messages - the newest`, () => {
  const many = Array.from({ length: MESSAGE_LIMIT + 5 }, (_, i) => ({ id: `x${i}` }))
  const kept = keepRecent(many)
  expect(kept).toHaveLength(MESSAGE_LIMIT)
  expect(kept[0].id).toBe('x5')
  const few = [{ id: 'a' }]
  expect(keepRecent(few)).toBe(few)
})
