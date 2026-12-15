/**
 * A running background sub-agent showed as not
 * running. It had ended its turn - the CLI said so (task_notification, status
 * completed, with the launch's tool_use_id) - and then its own Monitors and
 * background tasks woke it again and again. Each later finish names it ONLY by
 * its agentId (task_id, no tool_use_id): none was taken for its finish, nothing
 * turned it back to running, and a page that joined while it worked had no row
 * for it.
 *
 * The events are that session's, from the launch to the end, anonymised
 * (clarity-server/tests/fixtures/claude-woken-subagent.json), replayed:
 *   - LIVE, one event at a time, through the page's session (useClaudeCodeSession)
 *     and its list (UnifiedMessageDisplay): every finish is its finish, under its
 *     launch; and woken again it is running again - its new tasks are said;
 *   - AS HISTORY, the way the server pages them (lib/historyCap.js): a page
 *     opened while it is woken again has its row; one opened after it is done
 *     does not reach back for it.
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

const FIXTURE = JSON.stringify(require('../../../clarity-server/tests/fixtures/claude-woken-subagent.json').events)
// The normalizer remembers agents by id for the whole page: each test its own ids.
const eventsFor = (tag) => JSON.parse(FIXTURE.replaceAll('_woken_', `_woken${tag}_`))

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
    connect: jest.fn(function () { this.connected = true }),
    disconnect: jest.fn(function () { this.connected = false })
  }
  return lastSocket
}

beforeEach(() => {
  io.mockImplementation(() => makeSocket())
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})
afterEach(() => { cleanup(); loadQueue.abort(() => true); loadQueue.setFront(null); loadQueue.setOrder([]) })

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

// The server's newest page of a kept buffer, as getHistoryPage serves Claude's, sent as history.
const serverPage = (buffer) => {
  const page = historyPage(buffer, { rowsOf: (e) => messagesOfEvent(e) || [], keepRunningSubagents: true })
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
    lastSocket._handlers['history-loaded']({ project_id: 'a', count: 50, working: false })
    join[2]({ success: true })
  })
  await flush()
  return () => hook.result.current.allProjectStates[`${sid}:a`]
}

// The list as the page draws it, sub-agents shown; kept mounted, so what it says follows each change.
function listOf(announceProgress) {
  const ui = (messages) => (
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay autoScroll={false} messages={messages} showSubagents announceToScreenReader={jest.fn()} announceProgress={announceProgress} />
    </FluentProvider>
  )
  let view = null
  return (messages) => { if (view) view.rerender(ui(messages)); else view = render(ui(messages)) }
}

const launchOf = (events) => events[0].message.content[0].id
const finishesOf = (events) => events.map((e, i) => (e.subtype === 'task_notification' && /^agent_/.test(e.task_id) ? i : -1)).filter(i => i >= 0)

it('live: each of its ten finishes is its finish, and woken again it is running again - its new tasks are said', async () => {
  const events = eventsFor('L')
  const launch = launchOf(events)
  const finishes = finishesOf(events)
  const state = await opened('w1', [])
  const said = jest.fn()
  const draw = listOf(said)
  const saidAt = []   // [event index, what was said]
  for (let i = 0; i < events.length; i++) {
    act(() => { lastSocket._handlers['session-output']({ ...events[i], project_id: 'a' }) })
    const before = said.mock.calls.length
    draw(state().messages)
    for (const [t] of said.mock.calls.slice(before)) saidAt.push([i, t])
  }
  const done = state().messages.filter(m => m.type === 'subagent_complete' && m.metadata.parent_tool_use_id === launch)
  expect(done).toHaveLength(finishes.length)
  // Its tasks rise each time it is woken (a wake is a new instruction to it); while running, each rise is said.
  const afterFirstFinish = saidAt.filter(([i, t]) => i > finishes[0] && /^Sub-agent 1 - \d+ tasks$/.test(t))
  expect(afterFirstFinish.length).toBeGreaterThanOrEqual(finishes.length - 1)
  // Said between a finish and the next one: while it really ran again.
  for (const [i] of afterFirstFinish) {
    const last = finishes.filter(f => f < i).pop()
    expect(events.slice(last + 1, i + 1).some(e => e.parent_tool_use_id === launch)).toBe(true)
  }
}, 120000)

it('history: a page opened while it is woken again has its row; one opened after it is done does not reach back', async () => {
  const events = eventsFor('H')
  const launch = launchOf(events)
  const finishes = finishesOf(events)
  const woken = events.findIndex((e, i) => i > finishes[7] && e.parent_tool_use_id === launch)
  const state = await opened('w2', events.slice(0, woken + 1))
  expect(state().messages.filter(isSubagentStart).map(m => m.metadata.tool_id)).toContain(launch)
  // Then it finishes: done (its finish under its launch).
  act(() => { lastSocket._handlers['session-output']({ ...events[finishes[8]], project_id: 'a' }) })
  expect(state().messages.filter(m => m.type === 'subagent_complete').map(m => m.metadata.parent_tool_use_id)).toContain(launch)

  const later = eventsFor('H2')
  const doneState = await opened('w3', later)
  expect(doneState().messages.filter(isSubagentStart).map(m => m.metadata.tool_id)).not.toContain(launchOf(later))
}, 120000)

// Brett, 2026-11-28 (rc15 item 5): woken again, it finishes again - its row shows each finish,
// but "<description> finished: ..." is said only the first time.
it("a woken sub-agent's finish is said only the first time; every later finish still marks its row done", () => {
  const { decideAnnouncement } = require('../../src/reading/announceDecision.js')
  const msgs = eventsFor('said').flatMap(e => messagesOfEvent(e) || [])
  const finishes = msgs.filter(m => m.type === 'subagent_complete' || m.secondary_type === 'subagent_complete')
  expect(finishes.length).toBeGreaterThan(1)
  const byAgent = new Map()
  for (const m of finishes) byAgent.set(m.metadata.parent_tool_use_id, [...(byAgent.get(m.metadata.parent_tool_use_id) || []), m])
  for (const list of byAgent.values()) {
    expect(list.map(m => !!m.metadata.said_before)).toEqual(list.map((_, i) => i > 0))
    const said = list.map(m => decideAnnouncement(m, { showSubagents: true, shown: true, isVisible: true, browserHasFocus: true }))
    expect(said[0].route).not.toBe('none')
    for (const d of said.slice(1)) expect(d.route).toBe('none')
  }
})

