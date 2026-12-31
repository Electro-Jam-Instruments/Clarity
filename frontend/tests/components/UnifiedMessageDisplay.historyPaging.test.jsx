/**
 * OLDER HISTORY, A PAGE AT A TIME. A long session
 * opens with its newest page; Up on the oldest loaded message asks for the one
 * before. What this protects:
 *   - "N of M" counts the session's WHOLE history: the newest of 312 says
 *     "312 of 312" with only the newest loaded, and keeps its number as older
 *     pages arrive;
 *   - Up on the oldest loaded message says "Loading older messages" ONCE and
 *     asks once, however often it is pressed while the page comes;
 *   - the page goes in ABOVE and focus stays on the message you were on: no
 *     move, nothing re-read; the next Up goes into the new messages;
 *   - Home says "start of loaded messages, Up for older" while older exist;
 *   - the numbers are exact with rows hidden: the server sends the rows it has
 *     not sent BY KIND (older_counts), and the list counts those its show
 *     options draw - so hidden tool calls are not counted, and showing them
 *     recomputes every place at once;
 *   - aria-posinset / aria-setsize are on every row as it is drawn, so the active
 *     row is right in the very render that puts a page above it.
 * Fluent's Listbox never moves its active row under jsdom, so the active row
 * is set as Fluent would set it (aria-activedescendant); the real keys are
 * checked in a browser by `headless-devtest.mjs paging`.
 */
import React from 'react'
import { render, cleanup, fireEvent, act } from '@testing-library/react'

jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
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
const { HISTORY_WORDS } = require('../../src/utils/messageLimit.js')

const reply = (n) => ({ ...normalizeMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Reply ${n}.` }] } })[0], id: `m${n}`, is_history: true })
const replies = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => reply(from + i))

afterEach(cleanup)

const view = (props) => (
  <FluentProvider theme={webLightTheme}>
    <UnifiedMessageDisplay autoScroll={false} {...props} />
  </FluentProvider>
)
const listbox = () => document.querySelector('[role="listbox"]')
const drawn = () => [...document.querySelectorAll('[role="option"]')]
const place = (option) => `${option.getAttribute('aria-posinset')} of ${option.getAttribute('aria-setsize')}`
const rowOf = (n) => document.querySelector(`[data-message-id="m${n}"]`)
// Where Fluent would put the active row; the list hears of it as it does from Fluent.
const settleOn = async (option) => {
  await act(async () => { listbox().setAttribute('aria-activedescendant', option.id); await Promise.resolve() })
}
const press = (key) => fireEvent.keyDown(listbox(), { key, code: key })

test('"N of M" counts the whole history: the newest of 312 is "312 of 312" with 20 loaded', () => {
  render(view({ messages: replies(293, 312), olderCounts: { always: 292 }, onLoadOlder: jest.fn() }))
  const rows = drawn()
  expect(rows).toHaveLength(20)
  expect(place(rows[19])).toBe('312 of 312')
  expect(place(rows[0])).toBe('293 of 312')
})

test('Up on the oldest loaded message: said once, asked once; the page goes above and focus stays put', async () => {
  const say = jest.fn()
  let land
  const onLoadOlder = jest.fn(() => new Promise(r => { land = r }))
  const { rerender } = render(view({ messages: replies(293, 312), olderCounts: { always: 292 }, onLoadOlder, announceToScreenReader: say }))
  await settleOn(rowOf(293))

  press('ArrowUp')
  press('ArrowUp')
  press('ArrowUp')
  expect(onLoadOlder).toHaveBeenCalledTimes(1)
  expect(say.mock.calls).toEqual([[HISTORY_WORDS.loading]])

  // The page arrives: 50 older messages above.
  rerender(view({ messages: replies(243, 312), olderCounts: { always: 242 }, onLoadOlder, announceToScreenReader: say }))
  await act(async () => { land(true); await Promise.resolve() })

  // Focus has not moved, and its row still says the same place.
  expect(listbox().getAttribute('aria-activedescendant')).toBe(rowOf(293).id)
  expect(place(rowOf(293))).toBe('293 of 312')
  expect(place(rowOf(312))).toBe('312 of 312')
  // Nothing drawn above it yet - nothing moved under the reader...
  expect(drawn()[0]).toBe(rowOf(293))
  expect(say).toHaveBeenCalledTimes(1)

  // ...and the next Up goes into the new messages: they are drawn above, with no new ask.
  press('ArrowUp')
  expect(onLoadOlder).toHaveBeenCalledTimes(1)
  expect(rowOf(292)).not.toBeNull()
  expect(place(rowOf(292))).toBe('292 of 312')
  expect(new Set(drawn().map(o => o.getAttribute('data-message-id'))).size).toBe(drawn().length)   // no row twice
})

test('a page that could not be had is said once, and Up can ask again', async () => {
  const say = jest.fn()
  const onLoadOlder = jest.fn(() => Promise.resolve(false))
  render(view({ messages: replies(293, 312), olderCounts: { always: 292 }, onLoadOlder, announceToScreenReader: say }))
  await settleOn(rowOf(293))
  press('ArrowUp')
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(say.mock.calls).toEqual([[HISTORY_WORDS.loading], [HISTORY_WORDS.failed]])
  press('ArrowUp')
  expect(onLoadOlder).toHaveBeenCalledTimes(2)
})

test('Up on a message far from the top, or with nothing older, is the list\'s own move: no ask, nothing said', async () => {
  const say = jest.fn()
  const onLoadOlder = jest.fn(() => Promise.resolve(true))
  const { rerender } = render(view({ messages: replies(293, 312), olderCounts: { always: 292 }, onLoadOlder, announceToScreenReader: say }))
  await settleOn(rowOf(305))   // the 13th loaded: further than PREFETCH_ROWS from the top
  press('ArrowUp')
  rerender(view({ messages: replies(1, 20), olderCounts: null, onLoadOlder: null, announceToScreenReader: say }))
  await settleOn(rowOf(1))
  press('ArrowUp')
  expect(onLoadOlder).not.toHaveBeenCalled()
  expect(say).not.toHaveBeenCalled()
})

test('Home says "start of loaded messages, Up for older" while older exist - and only then', async () => {
  const say = jest.fn()
  const { rerender } = render(view({ messages: replies(293, 312), olderCounts: { always: 292 }, onLoadOlder: jest.fn(), announceToScreenReader: say }))
  await settleOn(rowOf(310))
  press('Home')
  expect(say.mock.calls).toEqual([[HISTORY_WORDS.top]])
  expect(HISTORY_WORDS.top).toBe('start of loaded messages, Up for older')
  rerender(view({ messages: replies(1, 20), olderCounts: null, onLoadOlder: null, announceToScreenReader: say }))
  press('Home')
  expect(say).toHaveBeenCalledTimes(1)
})

// A tool call: hidden while "show tool calls" is off.
const toolCall = (n) => ({ ...normalizeMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `tu${n}`, name: 'Read', input: { file_path: `f${n}.txt` } }] } })[0], id: `t${n}`, is_history: true })
// Replies and tool calls in turn: reply n, tool call n, ...
const mixed = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => [reply(from + i), toolCall(from + i)]).flat()

test('with tool calls hidden the places are exact before any older page, and stay so after one', async () => {
  // 100 replies and 100 tool calls not loaded yet; replies 101-110 and their tool calls loaded.
  const props = { showToolCalls: false, onLoadOlder: jest.fn(), announceToScreenReader: jest.fn() }
  const { rerender } = render(view({ ...props, messages: mixed(101, 110), olderCounts: { always: 100, tool: 100 } }))
  expect(drawn()).toHaveLength(10)                       // the tool calls are not rows
  expect(place(rowOf(110))).toBe('110 of 110')           // not 210: the hidden ones are not counted
  expect(place(rowOf(101))).toBe('101 of 110')
  await settleOn(rowOf(101))

  // The page before it: replies and tool calls 91-100.
  rerender(view({ ...props, messages: mixed(91, 110), olderCounts: { always: 90, tool: 90 } }))
  // The SAME render: the active row is still the active row, and its place is there and unchanged.
  const active = document.getElementById(listbox().getAttribute('aria-activedescendant'))
  expect(active).toBe(rowOf(101))
  expect(active.getAttribute('aria-posinset')).toBe('101')
  expect(active.getAttribute('aria-setsize')).toBe('110')
  expect(place(rowOf(110))).toBe('110 of 110')
})

test('showing tool calls recomputes every place at once, loaded and not', () => {
  const props = { onLoadOlder: jest.fn(), messages: mixed(101, 110), olderCounts: { always: 100, tool: 100 } }
  const { rerender } = render(view({ ...props, showToolCalls: false }))
  expect(place(rowOf(110))).toBe('110 of 110')
  rerender(view({ ...props, showToolCalls: true }))
  expect(place(document.querySelector('[data-message-id="t110"]'))).toBe('220 of 220')
  expect(place(rowOf(110))).toBe('219 of 220')
  rerender(view({ ...props, showToolCalls: false }))
  expect(place(rowOf(110))).toBe('110 of 110')
})

test('every drawn row carries its place as it is drawn - none is left without one', () => {
  render(view({ messages: mixed(101, 110), olderCounts: { always: 100, tool: 100 }, showToolCalls: true, onLoadOlder: jest.fn() }))
  const rows = drawn()
  expect(rows).toHaveLength(20)
  expect(rows.every(o => /^\d+$/.test(o.getAttribute('aria-posinset')) && o.getAttribute('aria-setsize') === '220')).toBe(true)
  expect(rows.map(o => Number(o.getAttribute('aria-posinset')))).toEqual(Array.from({ length: 20 }, (_, i) => 201 + i))
})

// Brett, 2026-11-21: "on keyboard we seem to be slow to load".
test('reading Up near the top asks for the older page ahead, unsaid; at the top it is said once, not asked again', async () => {
  const say = jest.fn()
  let land
  const onLoadOlder = jest.fn(() => new Promise(r => { land = r }))
  render(view({ messages: replies(293, 312), olderCounts: { always: 292 }, onLoadOlder, announceToScreenReader: say }))
  await settleOn(rowOf(298))   // the 6th loaded: within PREFETCH_ROWS
  press('ArrowUp')
  expect(onLoadOlder).toHaveBeenCalledTimes(1)
  expect(say).not.toHaveBeenCalled()
  await settleOn(rowOf(293))
  press('ArrowUp')
  press('ArrowUp')
  expect(onLoadOlder).toHaveBeenCalledTimes(1)
  expect(say.mock.calls).toEqual([[HISTORY_WORDS.loading]])
  await act(async () => { land(true); await Promise.resolve() })
})

// Brett, 2026-11-21: "mouse scroll does not load" and "no visual for a sighted person".
test('scrolling to the top asks for the older page, shows it is loading, and draws the page as it lands', async () => {
  const say = jest.fn()
  let land
  const onLoadOlder = jest.fn(() => new Promise(r => { land = r }))
  const props = { olderCounts: { always: 292 }, onLoadOlder, announceToScreenReader: say }
  const { rerender } = render(view({ ...props, messages: replies(293, 312) }))
  const lb = listbox()
  Object.defineProperty(lb, 'scrollHeight', { configurable: true, get: () => 2000 })
  Object.defineProperty(lb, 'clientHeight', { configurable: true, get: () => 400 })
  lb.scrollTop = 0
  await act(async () => { fireEvent.scroll(lb) })
  expect(onLoadOlder).toHaveBeenCalledTimes(1)
  expect(say).not.toHaveBeenCalled()   // a scroll is not a screen reader's wait
  const bar = document.querySelector('.older-loading')
  expect(bar).not.toBeNull()
  expect(bar.getAttribute('aria-hidden')).toBe('true')
  expect(bar.textContent).toContain(HISTORY_WORDS.loading)

  rerender(view({ ...props, messages: replies(243, 312), olderCounts: { always: 242 } }))
  await act(async () => { land(true); await Promise.resolve() })
  expect(rowOf(292)).not.toBeNull()   // the newest of the new page is drawn
  expect(document.querySelector('.older-loading')).toBeNull()
})

// After a reconnect the newest page was all a background
// sub-agent's own work, hidden while "Show sub-agents" is off - the list held
// messages and drew none. A page that draws nothing loads the ones before it by
// itself, a page at a time, until a row is drawn (or there is nothing older).
const subagentWork = (n) => ({ ...normalizeMessage({ type: 'assistant', parent_tool_use_id: 'agent1', message: { role: 'assistant', content: [{ type: 'text', text: `Sub-agent step ${n}.` }] } })[0], id: `s${n}`, is_history: true })
const steps = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => subagentWork(from + i))

test('a newest page that draws nothing loads older pages by itself until a row is drawn', async () => {
  const pages = []
  const onLoadOlder = jest.fn(() => new Promise(r => pages.push(r)))
  const props = { showSubagents: false, onLoadOlder, announceToScreenReader: jest.fn() }
  const { rerender } = render(view({ ...props, messages: steps(51, 100), olderCounts: { always: 100 } }))
  expect(drawn()).toHaveLength(0)
  expect(onLoadOlder).toHaveBeenCalledTimes(1)

  // Still nothing to draw in the page before: the next is asked for.
  rerender(view({ ...props, messages: steps(1, 100), olderCounts: { always: 50 } }))
  await act(async () => { pages.shift()(true); await Promise.resolve() })
  expect(onLoadOlder).toHaveBeenCalledTimes(2)

  // The main conversation's last reply comes: it is drawn, and no more is asked.
  rerender(view({ ...props, messages: [reply(1), ...steps(1, 100)], olderCounts: { always: 49 } }))
  await act(async () => { pages.shift()(true); await Promise.resolve() })
  expect(drawn().map(o => o.getAttribute('data-message-id'))).toEqual(['m1'])
  expect(onLoadOlder).toHaveBeenCalledTimes(2)
})

test('a page that draws nothing and could not load older does not ask again by itself; a fresh list does', async () => {
  const onLoadOlder = jest.fn(() => Promise.resolve(false))
  const props = { showSubagents: false, onLoadOlder, olderCounts: { always: 100 } }
  const { rerender } = render(view({ ...props, messages: steps(51, 100) }))
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(onLoadOlder).toHaveBeenCalledTimes(1)
  rerender(view({ ...props, messages: steps(52, 101) }))   // the rejoin's newest page
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(onLoadOlder).toHaveBeenCalledTimes(2)
})
