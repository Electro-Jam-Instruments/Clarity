/**
 * A TURN AN AGENT OR A PROGRAM STARTED IS THERE TO READ, AND NOT TOLD (#168): not
 * in the live region, no voice, not marked unread, nothing in the prompt box.
 * What the server still tells in it comes without turn_sent_by, and is as ever.
 *
 * The real view, hooks and live region; only the socket and the drawing are
 * stand-ins.
 */
import React from 'react'
import { render, act } from '@testing-library/react'

const mockSocket = { connected: true, io: { on: jest.fn(), off: jest.fn() }, off: jest.fn(), disconnect: jest.fn(), handlers: {} }
mockSocket.on = (event, handler) => { mockSocket.handlers[event] = handler }
jest.mock('socket.io-client', () => ({ io: () => mockSocket }))
jest.mock('../../src/services/loadQueue.js', () => ({
  loadQueue: { request: (key, opts, run) => run(), finish: () => {}, abort: () => {}, isRunning: () => false, stateOf: () => null }
}))
let mockProps = null
jest.mock('../../src/components/SessionUI', () => ({ SessionUI: (p) => { mockProps = p; return null } }))

const { SessionView } = require('../../src/components/SessionView.jsx')
const ttsManager = require('../../src/services/tts/TTSManager.js').default
const { __resetUnifiedSocketRegistry } = require('../../src/hooks/useUnifiedSession.js')

const SESSION = 'codex-1f0e8c22-0000-4000-8000-000000000001'
const REPLY = 'The second half ends it.'
const TURN = { kind: 'agent', name: 'night-runner', message_id: 'u1' }

const text = (id, content, metadata, more) => ({
  id, type: 'text', role: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'assistant_text',
  message_type: 'ASSISTANT:assistant_text', content, text_content: content, metadata, ...more
})
const turnEnd = (id, content, more) => ({
  id, type: 'session_result', role: 'system', primary_category: 'SESSION', secondary_type: 'session_result',
  message_type: 'SESSION:session_result', content, text_content: content, metadata: {}, ...more
})
const prompt = (id, more) => ({
  id, type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text', message_type: 'USER:user_text',
  content: 'The tests are ready.', text_content: 'The tests are ready.', metadata: { source: 'user' }, ...more
})

let box, unread, speak, joined
const message = (event) => mockSocket.handlers['unified:message'](event)
const working = (on, more) => mockSocket.handlers['unified:working']({ session_id: SESSION, working: on, ...more })
const said = () => [...document.getElementById('sr-announcements').children].map(l => l.textContent)
const spoken = () => speak.mock.calls.map(([words]) => words)

async function open({ isVisible = true } = {}) {
  render(<SessionView projectId="laptop:lab" serverUrl="http://laptop:3001" sessionType="codex" isVisible={isVisible}
    updateProjectState={(_id, u) => { if (u.hasUnreadResponse) unread += 1 }} />)
  await act(async () => { mockSocket.handlers.connect() })
  mockProps.promptRef.current = {
    getMarkdown: () => box, getContentWithImages: () => null, clear: () => { box = '' }, insertText: (t) => { box += t }, focus: () => {}
  }
}
/** A whole turn, as the server sends it. */
async function turn(id, words, { mark = {}, sent = {}, end = mark } = {}) {
  await act(async () => { message(prompt(`u${id}`, sent)); working(true, mark) })
  await act(async () => { message(text(`a${id}`, words.slice(0, 12), { is_delta: true }, mark)) })
  await act(async () => { message(text(`a${id}`, words.slice(12), { is_delta: true }, mark)) })
  await act(async () => { message(text(`a${id}`, words, { is_final: true }, mark)); working(false, end); message(turnEnd(`r${id}`, words, mark)) })
}
const MARKED = { mark: { turn_sent_by: TURN }, sent: { sent_by: { kind: 'agent', name: 'night-runner' } } }

beforeEach(() => {
  __resetUnifiedSocketRegistry()
  localStorage.clear()
  // Every voice on, so silence is the page's choice and not a switch.
  localStorage.setItem('voiceSettings-session-laptop:lab', JSON.stringify({ assistant: { enabled: true, voiceName: 'local:default' }, session: { enabled: true, voiceName: 'local:default' } }))
  box = ''; unread = 0; joined = {}
  mockSocket.handlers = {}
  mockSocket.emit = (event, data, ack) => ack?.(event === 'unified:join-project' ? { ok: true, running: true, session_id: SESSION, working: false, buffered_events: [], ...joined } : { ok: true })
  mockSocket.emitWithAck = async () => ({ ok: true, running: true, session_id: SESSION })
  document.body.innerHTML = '<div id="sr-announcements" aria-live="polite"></div>'
  jest.spyOn(document, 'hasFocus').mockReturnValue(true)
  speak = jest.spyOn(ttsManager, 'speak').mockResolvedValue()
})
afterEach(() => jest.restoreAllMocks())

test('on screen: a marked turn says nothing and leaves the box alone, and is in the list; the same turn unmarked does both', async () => {
  await open()
  await turn(1, REPLY, MARKED)
  expect(said()).toEqual([])
  expect(spoken()).toEqual([])
  expect(box).toBe('')
  expect(mockProps.messages.map(m => m.id)).toEqual(['u1', 'a1', 'r1'])
  await turn(2, REPLY)
  expect(said().join(' ')).toContain('Completed')
  expect(box).toContain(REPLY)
})

test('in the background: no voice and no unread mark; the same turn unmarked has both', async () => {
  await open({ isVisible: false })
  await turn(1, REPLY, MARKED)
  expect(spoken()).toEqual([])
  expect(unread).toBe(0)
  await turn(2, REPLY)
  expect(spoken().length).toBeGreaterThan(0)
  expect(unread).toBe(1)
})

test('a server that says nothing of senders: a person kind and a label in the words are as ever', async () => {
  await open({ isVisible: false })
  await turn(1, 'A2A, night-runner to recipe-book: done.', { sent: { sent_by: { kind: 'person', name: 'laptop' } } })
  expect(unread).toBe(1)
  expect(spoken().length).toBeGreaterThan(0)
})

test('a marked turn that fails is told: the error is said, and the session is unread', async () => {
  await open({ isVisible: false })
  await act(async () => { message(prompt('u1', MARKED.sent)); working(true, MARKED.mark) })
  await act(async () => { working(false); mockSocket.handlers['unified:error']({ session_id: SESSION, error: 'It broke', type: 'prompt' }) })
  expect(unread).toBe(1)
  expect(mockProps.turnError).toBe('It broke')
})

test("the agent's program ends in a marked turn: the session is unread", async () => {
  await open({ isVisible: false })
  await act(async () => { message(prompt('u1', MARKED.sent)); working(true, MARKED.mark) })
  await act(async () => {
    working(false)
    mockSocket.handlers['unified:error']({ session_id: SESSION, error: 'The agent stopped', type: 'process' })
    mockSocket.handlers['unified:session-ended']({ session_id: SESSION, stop_reason: 'crashed' })
  })
  expect(unread).toBe(1)
})

test('an error of the session in a marked turn is said', async () => {
  await open()
  await act(async () => { message(prompt('u1', MARKED.sent)); working(true, MARKED.mark) })
  await act(async () => { message({ id: 'e1', type: 'error', primary_category: 'SYSTEM', secondary_type: 'error', message_type: 'SYSTEM:error', content: 'Signed out', text_content: 'Signed out', metadata: {} }) })
  expect(said().join(' ')).toContain('Signed out')
})

test('a question in a marked turn is said, and nothing before it', async () => {
  await open()
  await act(async () => { message(prompt('u1', MARKED.sent)); working(true, MARKED.mark) })
  await act(async () => { message(text('a1', 'Not told. ', { is_delta: true }, MARKED.mark)) })
  await act(async () => { message(text('a1', 'Which one do you want? ', { is_delta: true })) })
  expect(said()).toEqual(['Which one do you want?'])
})

test("a person's turn is running, the connection drops, and an agent's turn is running after: unread at its end", async () => {
  await open({ isVisible: false })
  await act(async () => { message(prompt('u1')); working(true) })
  await act(async () => { mockSocket.handlers.disconnect('transport close') })
  joined = { working: true, ...MARKED.mark }
  await act(async () => { mockSocket.handlers.connect() })
  expect(unread).toBe(0)
  await act(async () => { working(false, MARKED.mark) })
  expect(unread).toBe(1)
})

test('a page that opens during a marked turn does not mark it unread', async () => {
  joined = { working: true, ...MARKED.mark }
  await open({ isVisible: false })
  await act(async () => { working(false, MARKED.mark) })
  expect(unread).toBe(0)
})

describe('the row of a message', () => {
  const { getMessageTypeConfig } = require('../../../shared/config/messageTypeConfig.js')
  const row = (sent_by) => getMessageTypeConfig({ primary_category: 'USER', secondary_type: 'user_text', content: 'The tests are ready.\nAll 40 of them.', ...(sent_by ? { sent_by } : {}) })

  test.each(['agent', 'program'])('from a sender of the kind %s: shown, collapsed and not read out', (kind) => {
    const config = row({ kind, name: 'night-runner' })
    expect(config).toMatchObject({ visual: { show: true, expandable: true, defaultExpanded: false }, aria: { announce: false }, tts: { autoRead: false } })
    expect(config).not.toEqual(row())
  })
  test.each([['a person', { kind: 'person', name: 'laptop' }], ['a kind the page does not know', { kind: 'owner', name: 'night-runner' }]])('from %s: as a message with no sender', (_who, sent_by) => {
    expect(row(sent_by)).toEqual(row())
  })
})
