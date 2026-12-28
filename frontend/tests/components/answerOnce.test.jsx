/**
 * THE ANSWER IS IN THE LIST ONCE (#42). The end of a turn repeats the turn's last
 * reply; the server marks it (repeats_reply). It makes no row, live or from
 * history, and "Completed" is still said. An end that says something else keeps
 * its row.
 */
import React from 'react'
import { render, cleanup, screen } from '@testing-library/react'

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
const { isMessageShown } = require('../../src/components/messages/messageVisibility.js')
const { decideAnnouncement } = require('../../src/reading/announceDecision.js')

afterEach(cleanup)

const reply = (over = {}) => ({ id: 'r', type: 'text', primary_category: 'ASSISTANT', secondary_type: 'assistant_text', message_type: 'ASSISTANT:assistant_text', content: 'Four.', text_content: 'Four.', metadata: {}, ...over })
const end = (text, metadata = {}, over = {}) => ({ id: 'e', type: 'session_result', primary_category: 'SESSION', secondary_type: 'session_result', message_type: 'SESSION:session_result', content: text, text_content: text, metadata, ...over })
const rows = (messages) => {
  render(<FluentProvider theme={webLightTheme}><UnifiedMessageDisplay messages={messages} autoScroll={false} /></FluentProvider>)
  return screen.getAllByRole('option').map(o => o.textContent)
}

it.each([[false], [true]])('an end that repeats the reply makes no row (history: %s)', (is_history) => {
  const list = rows([reply({ is_history }), end('Four.', { repeats_reply: true }, { is_history })])
  expect(list).toHaveLength(1)
  expect(list[0]).toContain('Four.')
})

it.each([['Stopped'], ['Conversation compacted'], ['A summary of its own.']])('an end that says something else keeps its row: %s', (text) => {
  expect(rows([reply(), end(text)])).toHaveLength(2)
})

it('its end is still said, and fills the prompt box once', () => {
  const messages = [reply(), end('Four.', { repeats_reply: true })]
  const ctx = { voiceSettings: { voiceMode: 'screenReader' }, isVisible: true, browserHasFocus: true }
  const said = decideAnnouncement(messages[0], { ...ctx, shown: isMessageShown(messages[0], messages, {}) })
  const done = decideAnnouncement(messages[1], { ...ctx, lastAssistantNormalized: said.lastAssistantNormalized, lastAssistantRoute: said.lastAssistantRoute, shown: isMessageShown(messages[1], messages, {}) })
  expect([said.announcement, done.announcement]).toEqual(['Four.', 'Completed'])
  expect([said.appendToPrompt, done.appendToPrompt]).toEqual([false, true])
  expect(done.appendText).toBe('Four.')
})
