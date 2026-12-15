/**
 * A Claude session at the 2,000-entry cap, opened from
 * another machine's page, connected and showed NONE of its text. Three
 * background sub-agents launched some 500 entries back were still running; the
 * newest page was all their internals, and the list folds a sub-agent's own
 * messages into its launch's row - a launch the page did not have. With tool
 * calls hidden (the default) nothing at all was left to draw.
 *
 * The events are that session's (clarity-server/tests/fixtures/
 * claude-running-subagents.json, anonymised); the page was opened when they
 * ended at the prompt at index 1988. They are replayed AS HISTORY, the way the
 * server pages them (lib/historyCap.js) and the page takes them
 * (useClaudeCodeSession) and draws them (UnifiedMessageDisplay):
 *   - the newest page shows a row for each running sub-agent;
 *   - a turn later, those rows and the main text;
 *   - walking back through the older pages to the launches, each launch is ONE
 *     row (the copy in its own page takes the place of the one sent ahead), and
 *     "N of M" keeps its M throughout.
 */
import React from 'react'
import { renderHook, render, act, cleanup } from '@testing-library/react'

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), setActiveSession: jest.fn(), clear: jest.fn(), resetForNewTurn: jest.fn() }))
jest.mock('../../src/components/messages/MessageContextMenu', () => ({ MessageContextMenu: () => null }))
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))
jest.mock('../../src/components/messages/MarkdownRenderer', () => ({ MarkdownRenderer: ({ content }) => <div>{content}</div> }))

import { io } from 'socket.io-client'
import { useClaudeCodeSession } from '../../src/hooks/useClaudeCodeSession.js'
import { loadQueue } from '../../src/services/loadQueue.js'
const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { UnifiedMessageDisplay } = require('../../src/components/messages/UnifiedMessageDisplay.jsx')
const { messagesOfEvent } = require('../../../shared/utils/messageNormalizer.js')
const { isSubagentStart } = require('../../../shared/utils/rowKinds.js')
const { historyPage } = require('../../../clarity-server/lib/historyCap.js')

const ALL = require('../../../clarity-server/tests/fixtures/claude-running-subagents.json').events
const OPENED = ALL.slice(0, 1988)

let lastSocket = null
function makeSocket() {
  const handlers = {}
  lastSocket = {
    _handlers: handlers,
    io: { on: jest.fn() },
    connected: false,
    on: jest.fn((event, handler) => {
      const all = [...(handlers[event]?.all || []), handler]
      handlers[event] = Object.assign((...args) => all.forEach(h => h(...args)), { all })
    }),
    once: jest.fn(),
    off: jest.fn(),
    emit: jest.fn(),
    // socket.io's emitWithAck: the server's answer (the emit's ack) resolves it.
    emitWithAck: jest.fn(function (event, ...args) { return new Promise(resolve => this.emit(event, ...args, resolve)) }),
    connect: jest.fn(function () { this.connected = true }),
    disconnect: jest.fn(function () { this.connected = false })
  }
  return lastSocket
}

beforeEach(() => {
  io.mockImplementation(() => makeSocket())
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})
afterEach(() => { cleanup(); drawn = null; loadQueue.abort(() => true); loadQueue.setFront(null); loadQueue.setOrder([]) })

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

// The server's pages of a kept buffer, as getHistoryPage serves Claude's, sent as history.
const serverPage = (buffer, before) => {
  const page = historyPage(buffer, { before, rowsOf: (e) => messagesOfEvent(e) || [], keepRunningSubagents: true })
  return { ...page, events: page.events.map(e => ({ ...e, project_id: 'a', is_history: true })) }
}

// A page that has joined the session's project and been sent its newest page.
async function opened(sid, buffer) {
  const serverUrl = `http://${sid}:3001`
  const hook = renderHook(({ active }) => useClaudeCodeSession(serverUrl, null, null, active), { initialProps: { active: `${sid}:a` } })
  act(() => { hook.result.current.joinProjectRoom(`${sid}:a`, sid, '/work/a') })
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await flush()
  const join = lastSocket.emit.mock.calls.find(c => c[0] === 'join-project')
  act(() => {
    lastSocket._handlers['session-history']({ project_id: 'a', ...serverPage(buffer) })
    lastSocket._handlers['history-loaded']({ project_id: 'a', count: 50, working: true })
    join[2]({ success: true })
  })
  await flush()
  // get-history answers as the server would.
  lastSocket.emit.mockImplementation((event, data, ack) => {
    if (event === 'get-history') ack({ success: true, project_id: 'a', ...serverPage(buffer, data.before) })
  })
  const state = () => hook.result.current.allProjectStates[`${sid}:a`]
  return { hook, state, key: `${sid}:a` }
}

// The list as the page draws it, with its default show options: tool calls hidden.
// Each draw replaces the last one (and only it: the hook stays mounted).
let drawn = null
function drawList(state) {
  drawn?.unmount()
  drawn = render(
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay autoScroll={false} messages={state.messages} olderCounts={state.history_page?.older_counts} onLoadOlder={jest.fn()} showToolCalls={false} />
    </FluentProvider>
  )
  const byId = new Map(state.messages.map(m => [m.id, m]))
  return [...document.querySelectorAll('[role="option"]')].map(o => ({ message: byId.get(o.getAttribute('data-message-id')), setsize: o.getAttribute('aria-setsize') }))
}

it('the newest page as it was opened shows a row for each running sub-agent - not nothing', async () => {
  const { state } = await opened('r1', OPENED)
  const rows = drawList(state())
  expect(rows.length).toBe(3)
  expect(rows.every(r => isSubagentStart(r.message))).toBe(true)
  expect(rows.map(r => r.message.metadata.tool_input.description)).toEqual(['Sub-agent 6', 'Sub-agent 7', 'Sub-agent 8'])
})

it('a turn later: the running sub-agents and the main text', async () => {
  const { state } = await opened('r2', ALL)
  const rows = drawList(state())
  expect(rows.filter(r => isSubagentStart(r.message))).toHaveLength(3)
  expect(rows.map(r => r.message.secondary_type)).toEqual(expect.arrayContaining(['user_text', 'assistant_text', 'session_result']))
})

it('walking back to the launches: each is one row, in its own place, and M never changes', async () => {
  const { hook, state, key } = await opened('r3', OPENED)
  const launchIds = state().messages.filter(isSubagentStart).map(m => m.metadata.tool_id)
  expect(launchIds).toHaveLength(3)
  const M = drawList(state())[0].setsize
  for (let i = 0; i < 11; i++) {
    await act(async () => { await hook.result.current.loadOlderHistory(key) })
    expect(drawList(state())[0].setsize).toBe(M)
  }
  expect(state().history_page.start).toBeLessThan(1468)
  const starts = state().messages.filter(isSubagentStart).map(m => m.metadata.tool_id)
  for (const id of launchIds) expect(starts.filter(s => s === id)).toHaveLength(1)
  // In its place: the first launch now comes after the entries before it, not at the newest page's top.
  const first = state().messages.findIndex(m => m.metadata?.tool_id === launchIds[0])
  expect(first).toBeLessThan(state().messages.length - 40)
})
