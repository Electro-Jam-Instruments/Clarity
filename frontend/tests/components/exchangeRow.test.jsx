/**
 * AN EXCHANGE BETWEEN AGENTS IS ONE ROW (#148): "night-runner to recipe-book:
 * the tests are ready", collapsed: who, to whom, and what was said (#207). Enter opens and closes it; the message and what
 * its turn brought are inside. What is told in such a turn has a row of its own.
 * The real list; the keys on the active row are checked again in a real browser
 * (headless-devtest.mjs agentmessage).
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
const { rowKind } = require('../../../shared/utils/rowKinds.js')

const FROM = { kind: 'agent', name: 'night-runner', to: 'recipe-book', subject: 'the tests are ready' }
const ROW = 'night-runner to recipe-book: the tests are ready'
const text = (id, content, more) => ({
  id, type: 'text', role: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'assistant_text',
  message_type: 'ASSISTANT:assistant_text', content, text_content: content, metadata: {}, ...more
})
const prompt = (id, content, more) => ({
  id, type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text', message_type: 'USER:user_text',
  content, text_content: content, metadata: { source: 'user' }, ...more
})
const todo = (id, content, more) => ({ ...text(id, content, more), type: 'todo', secondary_type: 'todo', message_type: 'ASSISTANT:todo' })
const of = (id, sender = FROM) => ({ turn_sent_by: { ...sender, message_id: id } })
const exchange = (id, sender = FROM) => [prompt(id, 'All 40 pass.', { sent_by: sender }), text(`${id}-a`, 'Good work.', of(id, sender))]

let said
const view = (messages, props) => (
  <FluentProvider theme={webLightTheme}>
    <UnifiedMessageDisplay messages={messages} autoScroll={false} announceToScreenReader={(t) => said.push(t)} {...props} />
  </FluentProvider>
)
const list = () => document.querySelector('[role="listbox"]')
const rows = () => [...document.querySelectorAll('[role="option"]')]
const names = () => rows().map(r => r.getAttribute('aria-label') ?? r.textContent)
const rowOf = (id) => document.querySelector(`[role="option"][data-message-id="${id}"]`)
const active = () => document.getElementById(list().getAttribute('aria-activedescendant') || '')?.getAttribute('data-message-id')
// A click makes a row the active one, as Fluent does; the mark keeps it from opening the row.
const goTo = (id) => act(async () => { rowOf(id).dataset.noToggle = '1'; fireEvent.click(rowOf(id)); await Promise.resolve() })
const key = (k, more) => act(async () => { fireEvent.keyDown(list(), { key: k, code: k, ...more }); await Promise.resolve() })

beforeEach(() => { said = [] })
afterEach(cleanup)

test('one collapsed row with the agreed words; Enter opens it, with the message and the answer; Enter closes it, and it is the active row all along', async () => {
  render(view([prompt('u0', 'Mine'), ...exchange('u1')]))
  expect(names()).toEqual(['👤 Mine', ROW])
  expect(rowOf('u1').getAttribute('aria-expanded')).toBe('false')
  const hint = (id) => document.getElementById(rowOf(id).getAttribute('aria-describedby'))?.textContent
  expect([hint('u0'), hint('u1')]).toEqual([undefined, 'Enter opens and closes it'])
  await goTo('u1')
  const row = rowOf('u1')
  await key('Enter')
  expect(names()).toEqual(['👤 Mine', `${ROW}\n\nAll 40 pass.`, '🤖 Good work.'])
  expect(rowOf('u1')).toBe(row)
  expect(row.getAttribute('aria-expanded')).toBe('true')
  expect(active()).toBe('u1')
  await key('Enter')
  expect(names()).toEqual(['👤 Mine', ROW])
  expect(active()).toBe('u1')
  expect(said).toEqual([])
})

test.each([
  ['an agent', FROM, 'All 40 pass.', ROW],
  ['a program', { ...FROM, kind: 'program' }, 'All 40 pass.', ROW],
  ['a helper', { ...FROM, name: 'Worker', to: 'night-runner', subject: undefined }, 'The list is done.', 'Worker to night-runner: The list is done.'],
  ['a subject of 200 letters: all of it', { ...FROM, subject: `${'word '.repeat(39)}words` }, 'All 40 pass.', `night-runner to recipe-book: ${'word '.repeat(39)}words`],
  ['no subject: the first words', { ...FROM, subject: undefined }, 'All 40 pass.', 'night-runner to recipe-book: All 40 pass.'],
  ['no subject, two lines', { ...FROM, subject: undefined }, 'The tests are ready.\n\nTwo of them were slow.', 'night-runner to recipe-book: The tests are ready. Two of them were slow.'],
  ['no subject, a very long line: cut at a whole word', { ...FROM, subject: undefined }, 'slowly '.repeat(60), `night-runner to recipe-book: ${'slowly '.repeat(28).trim()}...`],
  ['no subject, one very long word', { ...FROM, subject: undefined }, 'x'.repeat(300), `night-runner to recipe-book: ${'x'.repeat(197)}...`],
  ['no subject, with markdown', { ...FROM, subject: undefined }, '# Ready\n- **All 40** pass, see [the list](list.md)', 'night-runner to recipe-book: Ready All 40 pass, see the list'],
  ['a subject with markdown', { ...FROM, subject: '**All 40** pass' }, 'Go on.', 'night-runner to recipe-book: All 40 pass'],
  ['no subject and no words', { ...FROM, subject: undefined }, '', 'night-runner to recipe-book'],
  ['an old message that does not say to whom', { kind: 'agent', name: 'night-runner' }, 'All 40 pass.', 'night-runner: All 40 pass.']
])('the closed row of %s, shown as it is spoken', (_what, sender, words, name) => {
  // The server sends a message's words once, in content (wordsOnce).
  for (const text_content of [words, undefined]) {
    render(view([prompt('u1', words, { sent_by: sender, text_content })]))
    expect(names()).toEqual([name])
    expect(rowOf('u1').querySelector('.message-visual').textContent).toBe(name)
    expect(rowOf('u1').querySelector('.markdown-text-content').textContent).toBe(name)
    cleanup()
  }
})

test('open, with no subject: the names, and the message once', async () => {
  render(view(exchange('u1', { ...FROM, subject: undefined })))
  await goTo('u1')
  await key('Enter')
  expect(names()).toEqual(['night-runner to recipe-book\n\nAll 40 pass.', '🤖 Good work.'])
})

test('closed, it has room for two whole lines at any text size, and the rest is cut; open, for all of it', async () => {
  render(view(exchange('u1')))
  const { style } = rowOf('u1').querySelector('.message-visual').parentElement
  expect([style.maxHeight, style.lineHeight, style.overflow]).toEqual(['3em', '1.5', 'hidden'])
  await goTo('u1')
  await key('Enter')
  const open = rowOf('u1').querySelector('.message-visual').parentElement.style
  expect([open.maxHeight, open.overflow]).toEqual(['none', 'visible'])
})

test.each([['nobody', undefined], ['a person', { kind: 'person', name: 'laptop' }]])("words that begin like the row, sent by %s: a person's message, and its answer", (_who, sent_by) => {
  render(view([prompt('u1', ROW, { sent_by }), text('a1', 'Good work.')]))
  expect(names()).toEqual([`👤 ${ROW}`, '🤖 Good work.'])
  expect(rowOf('u1').hasAttribute('aria-expanded')).toBe(false)
})

test("Enter on a person's message goes inside it, as ever", async () => {
  render(view([prompt('u0', 'Mine'), ...exchange('u1')]))
  await goTo('u0')
  await key('Enter')
  expect(rowOf('u0').querySelector('[role="document"]')).toBeTruthy()
})

test('two exchanges are two rows, each opened by itself, and the turn of a person between them is a normal one', async () => {
  render(view([...exchange('u1'), prompt('u2', 'Mine'), text('a2', 'For you.'), ...exchange('u3')]))
  expect(names()).toEqual([ROW, '👤 Mine', '🤖 For you.', ROW])
  await goTo('u3')
  await key('Enter')
  expect(names()).toEqual([ROW, '👤 Mine', '🤖 For you.', `${ROW}\n\nAll 40 pass.`, '🤖 Good work.'])
})

test('what is told in such a turn has a row of its own, with the exchange closed', () => {
  const error = { ...text('e1', 'Signed out'), type: 'error', primary_category: 'SYSTEM', secondary_type: 'error', message_type: 'SYSTEM:error' }
  render(view([...exchange('u1'), error, text('q1', 'Which one do you want?')]))
  expect(names()[0]).toBe(ROW)
  expect(names().slice(1).join('\n')).toMatch(/Signed out[^]*Which one do you want\?/)
})

describe('while its answer is being written', () => {
  const streaming = (words) => ({ streamingMessageId: 'a1', streamingContent: words, streamingTurnSentBy: of('u1').turn_sent_by })
  const before = [prompt('u0', 'Mine'), text('a0', 'For you.'), prompt('u1', 'All 40 pass.', { sent_by: FROM })]
  const states = [streaming('Good'), streaming('Good work'), null]

  test.each(['u1', 'a0'])('collapsed, with %s the active row: no row comes, no name changes, the active row stays', async (id) => {
    const { rerender } = render(view(before))
    await goTo(id)
    const was = names()
    for (const s of states) {
      rerender(view(s ? before : [...before, text('a1', 'Good work.', of('u1'))], s))
      expect(names()).toEqual(was)
      expect(rows().map(r => r.getAttribute('aria-posinset') + '/' + r.getAttribute('aria-setsize'))).toEqual(['1/3', '2/3', '3/3'])
      expect(active()).toBe(id)
    }
    expect(said).toEqual([])
  })

  test('open: it grows as the last row and ends in it, and closing from there goes to the row of the exchange', async () => {
    const { rerender } = render(view(before))
    await goTo('u1')
    await key('Enter')
    rerender(view(before, states[0]))
    const row = rowOf('a1')
    await goTo('a1')
    rerender(view([...before, text('a1', 'Good work.', of('u1'))]))
    expect(rowOf('a1')).toBe(row)
    expect(active()).toBe('a1')
    fireEvent.click(rowOf('u1').querySelector('[data-message-chevron]'))
    expect(rowOf('a1')).toBeNull()
    expect(active()).toBe('u1')
  })

  test('open, the reply being written the active row, and closed: the active row is the exchange', async () => {
    render(view(before, states[0]))
    await goTo('u1')
    await key('Enter')
    await goTo('a1')
    await act(async () => { fireEvent.click(rowOf('u1').querySelector('[data-message-chevron]')); await Promise.resolve() })
    expect(rowOf('a1')).toBeNull()
    expect(active()).toBe('u1')
  })

  test("a person's reply being written has its row, as ever", () => {
    render(view(before, { streamingMessageId: 'a9', streamingContent: 'Hello' }))
    expect(rowOf('a9')).toBeTruthy()
  })
})

test('its message is on an older page: the row is there, and stays as it is when that page comes', async () => {
  const newest = [text('u1-a', 'Good work.', of('u1')), prompt('u2', 'Mine')]
  const older = { olderCounts: { always: 3, none: 1 }, onLoadOlder: () => Promise.resolve(true) }
  const { rerender } = render(view(newest, older))
  expect(names()).toEqual([ROW, '👤 Mine'])
  await goTo('u1')
  const place = () => [rowOf('u1').getAttribute('aria-posinset'), rowOf('u1').getAttribute('aria-setsize'), rowOf('u1').getAttribute('aria-label')]
  const was = place()
  expect(was).toEqual(['3', '4', ROW])
  const [message] = exchange('u1')
  rerender(view([prompt('p1', 'Older'), prompt('p2', 'Older too'), message, text('u1-b', 'Hm.', of('u1')), ...newest]))
  expect(place()).toEqual(was)
  expect(active()).toBe('u1')
})

test('the server counts an exchange on a page it has not sent as one row', () => {
  expect(exchange('u1').map(rowKind)).toEqual(['always', 'none'])
})

test("a task list inside an exchange does not take the place of the session's own", async () => {
  render(view([todo('t0', 'Old list'), todo('t1', 'My list'), prompt('u1', 'Go', { sent_by: FROM }), todo('t2', 'Its old list', of('u1')), todo('t3', 'Its list', of('u1'))]))
  expect(rows().map(r => r.getAttribute('data-message-id'))).toEqual(['t1', 'u1'])
  await goTo('u1')
  await key('Enter')
  expect(rows().map(r => r.getAttribute('data-message-id'))).toEqual(['t1', 'u1', 't3'])
})

test('its icon is its own, and hidden from a screen reader', () => {
  render(view([prompt('u0', 'Mine'), ...exchange('u1')]))
  const icon = (id) => rowOf(id).querySelector('svg')
  expect(icon('u1').getAttribute('aria-hidden')).toBe('true')
  expect(icon('u1').innerHTML).not.toBe(icon('u0').innerHTML)
})
