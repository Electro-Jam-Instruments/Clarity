/**
 * THE LIST FOLLOWS A SEND, EVEN AT THE MESSAGE LIMIT (Brett, 2026-10-29: "when I
 * send ... I don't see the list move up"). A view keeps at most MESSAGE_LIMIT
 * messages; at the limit a new one drops the oldest and the count stays the
 * same - the list followed the count, so it did not move.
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

const view = (messages) => (
  <FluentProvider theme={webLightTheme}>
    <UnifiedMessageDisplay messages={messages} autoScroll={false} />
  </FluentProvider>
)

test('a new message at the limit still scrolls the list to the newest row', () => {
  jest.useFakeTimers()
  try {
    const full = replies(MESSAGE_LIMIT)
    const { rerender } = render(view(full))
    const listbox = document.querySelector('[role="listbox"]')
    const scrolledTo = []
    Object.defineProperty(listbox, 'scrollHeight', { configurable: true, get: () => 5000 })
    Object.defineProperty(listbox, 'scrollTop', { configurable: true, get: () => 0, set: (v) => scrolledTo.push(v) })
    jest.runOnlyPendingTimers()
    scrolledTo.length = 0

    const sent = keepRecent([...full, reply(MESSAGE_LIMIT + 1)])
    expect(sent).toHaveLength(MESSAGE_LIMIT)          // the count did not change
    rerender(view(sent))
    jest.runOnlyPendingTimers()
    expect(scrolledTo).toContain(5000)
  } finally {
    jest.useRealTimers()
  }
})
