/**
 * THE ACTIVE ROW FOLLOWS ITS ROW (Brett, 2026-11-19). When the row the list's
 * active row named was taken away, Fluent's next arrow key went to the FIRST
 * row: on a reply that finished, on a todo list a newer one replaced.
 *   - a row folded into another (the newest todo list hides the older): the
 *     active row becomes the one that replaced it - never a move Up, never the top;
 *   - a row gone with nothing in its place: the nearest row left, not the first.
 * The active row is made as Fluent makes it - a click on the row - and must stay
 * an element in the list. The arrow keys from it are checked in a real browser
 * (headless-devtest.mjs finalize-focus): Fluent's Listbox never moves under jsdom.
 */
import React from 'react'
import { render, cleanup, fireEvent, act } from '@testing-library/react'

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

const reply = (id) => ({ ...normalizeMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Reply ${id}.` }] } })[0], id })
const todo = (id, text) => ({
  id, type: 'todo', role: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'todo', message_type: 'ASSISTANT:todo',
  content: text, text_content: text, metadata: { subtype: 'todo', status: 'combined', summary: text }
})

afterEach(cleanup)

const view = (messages) => (
  <FluentProvider theme={webLightTheme}>
    <UnifiedMessageDisplay messages={messages} autoScroll={false} />
  </FluentProvider>
)
const listbox = () => document.querySelector('[role="listbox"]')
const rowOf = (id) => document.querySelector(`[role="option"][data-message-id="${id}"]`)
const activeRow = () => document.getElementById(listbox().getAttribute('aria-activedescendant') || '')
// Make a row the active one as Fluent does (a click), and let the list see it (its observer is async).
const choose = (id) => act(async () => { fireEvent.click(rowOf(id)); await Promise.resolve() })

test('on a todo list a newer one replaces: the active row is the new list', async () => {
  const before = [reply('a'), reply('b'), todo('t1', '1 of 3 done'), reply('c')]
  const { rerender } = render(view(before))
  await choose('t1')
  expect(activeRow()?.getAttribute('data-message-id')).toBe('t1')

  rerender(view([...before, reply('d'), todo('t2', '2 of 3 done')]))
  expect(rowOf('t1')).toBeNull()
  expect(activeRow()?.getAttribute('data-message-id')).toBe('t2')

})

test('a row gone with nothing in its place: the nearest row left, not the first', async () => {
  const all = ['a', 'b', 'c', 'd', 'e'].map(reply)
  const { rerender } = render(view(all))
  await choose('c')
  expect(activeRow()?.getAttribute('data-message-id')).toBe('c')

  rerender(view(all.filter(m => m.id !== 'c')))
  expect(activeRow()?.getAttribute('data-message-id')).toBe('d')
})

test('a streamed reply ending keeps its row: the active row is the same element, the finished reply', async () => {
  const earlier = [reply('a'), reply('b')]
  const { rerender } = render(
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay messages={earlier} autoScroll={false} streamingMessageId="srv-7" streamingContent="Hello th" />
    </FluentProvider>
  )
  await choose('srv-7')
  const streamingRow = activeRow()
  expect(streamingRow?.getAttribute('data-message-id')).toBe('srv-7')

  rerender(view([...earlier, { ...reply('srv-7'), content: 'Hello there.', text_content: 'Hello there.' }]))
  expect(activeRow()).toBe(streamingRow)
  expect(activeRow().getAttribute('aria-label')).toMatch(/Hello there\./)
})
