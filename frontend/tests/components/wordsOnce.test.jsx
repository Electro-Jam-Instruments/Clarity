/**
 * WORDS SENT ONCE ARE SHOWN, COPIED, PASTED AND READ AS WHEN THEY WERE SENT TWICE
 * (#130, #72). Recorded sessions, each message in both forms: as the server keeps
 * it, with its words in content and in text_content, and as it sends it
 * (clarity-server/lib/socket/wordsOnce.js). Same rows, folded and open, same
 * copied and pasted text, same announcement, live and as history.
 */
import React from 'react'
import { render, cleanup, fireEvent } from '@testing-library/react'

jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('../../src/components/messages/MessageContextMenu', () => ({ MessageContextMenu: () => null }))
jest.mock('../../src/utils/copyText.js', () => ({ copyText: jest.fn(async () => {}) }))
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))
jest.mock('../../src/components/messages/MarkdownRenderer', () => ({ MarkdownRenderer: ({ content }) => <div>{content}</div> }))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { copyText } = require('../../src/utils/copyText.js')
const { UnifiedMessageDisplay } = require('../../src/components/messages/UnifiedMessageDisplay.jsx')
const { decideAnnouncement } = require('../../src/reading/announceDecision.js')
const { messagesOfEvent } = require('../../../shared/utils/messageNormalizer.js')
const { wordsOnce } = require('../../../clarity-server/lib/socket/wordsOnce.js')
const recorded = (name) => JSON.parse(JSON.stringify(require(`../../../clarity-server/tests/fixtures/${name}.json`).events))

// Three of each kind, from each recording, and the kinds the recordings lack.
const some = (messages) => { const n = {}; return messages.filter(m => (n[m.message_type] = (n[m.message_type] || 0) + 1) <= 3) }
const claude = (events) => events.flatMap(e => messagesOfEvent(e) || [])
const odd = claude([
  { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Look at this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA' } }] } },
  { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '', is_error: false }] } },
  { type: 'user', content: '<local-command-stdout>Compacted</local-command-stdout>' },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Weighing it.\nThe first is newer.' }] } },
  { type: 'result', subtype: 'success', result: '' },
  { type: 'error', error: 'The agent stopped.' }
])
const SESSIONS = {
  'Claude Code, sub-agents': some(claude(recorded('claude-running-subagents'))),
  'Claude Code, background work': some(claude(recorded('claude-background-work'))),
  Codex: some(recorded('codex-long-history')),
  Grok: some(recorded('grok-unasked-tokens')),
  'pictures, empty results, errors': odd
}
const withIds = (messages, is_history) => messages.map((m, i) => ({ ...m, id: `m${i}`, is_history }))

function seen(messages) {
  const out = { rows: [], open: [], copied: [], pasted: [] }
  const paste = jest.fn()
  const { container } = render(
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay messages={messages} autoScroll={false} showToolCalls showThinking showSubagents onPasteToPrompt={paste} announceToScreenReader={() => {}} />
    </FluentProvider>
  )
  const list = container.querySelector('#unified-message-list')
  const look = () => [...container.querySelectorAll('[role="option"]')].map(o => [o.dataset.messageId, o.getAttribute('aria-label'), o.textContent])
  out.rows = look()
  for (const [id] of out.rows) {
    const row = container.querySelector(`[data-message-id="${id}"]`)
    if (!row) continue
    list.setAttribute('aria-activedescendant', row.id)
    copyText.mockClear(); paste.mockClear()
    fireEvent.keyDown(list, { key: 'c', ctrlKey: true })
    fireEvent.keyDown(list, { key: 'v', ctrlKey: true })
    out.copied.push([id, copyText.mock.calls[0]?.[0]])
    out.pasted.push([id, paste.mock.calls[0]?.[0]])
    if (row.getAttribute('aria-expanded')) fireEvent.keyDown(list, { key: 'Enter' })
  }
  out.open = look()
  cleanup()
  return out
}
const said = (m) => {
  const { announcement, appendToPrompt, appendText, lastAssistantNormalized } = decideAnnouncement(m, { voiceSettings: { voiceMode: 'screenReader' }, isVisible: true, browserHasFocus: true })
  // A finished reply not streamed here is read from content (useUnifiedSession, is_final).
  return { announcement, appendToPrompt, appendText, lastAssistantNormalized, whole: m.content }
}

describe.each(Object.entries(SESSIONS))('%s', (_name, messages) => {
  it.each([[false], [true]])('shown, copied and pasted the same (history: %s)', (is_history) => {
    const twice = withIds(messages, is_history), once = twice.map(wordsOnce)
    expect(once.some(m => !('text_content' in m))).toBe(true)
    const before = seen(twice)
    expect(before.rows.length).toBeGreaterThan(0)
    expect(before.copied.some(([, text]) => text)).toBe(true)
    expect(seen(once)).toEqual(before)
  })

  it('read aloud the same, and the same words go into the prompt box', () => {
    for (const m of withIds(messages, false)) expect(said(wordsOnce(m))).toEqual(said(m))
  })
})
