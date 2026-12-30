/**
 * "COMPLETED" BEFORE "SENT" (issue #131). A prompt queued behind a reply is
 * taken as that reply ends: the server sends the turn's end, then the prompt.
 * "sent" was written as its event arrived and "Completed" only after a render,
 * so with both in one render the page said them the wrong way round - and the
 * start of the next answer too, before the end of the last. A screen reader
 * reads lines in the order they are written.
 *
 * The real view, hooks and live region; only the socket and the drawing are
 * stand-ins. Every event of one act() lands before the page renders.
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

const text = (id, content, metadata) => ({
  id, type: 'text', role: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'assistant_text',
  message_type: 'ASSISTANT:assistant_text', content, text_content: content, metadata
})
const turnEnd = (id, content, metadata = {}) => ({
  id, type: 'session_result', role: 'system', primary_category: 'SESSION', secondary_type: 'session_result',
  message_type: 'SESSION:session_result', content, text_content: content, metadata
})
const prompt = (id, client_message_id, extra = {}) => ({
  id, type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text', message_type: 'USER:user_text',
  content: 'Hello', text_content: 'Hello', metadata: { source: 'user', client_message_id, ...extra }
})

let sentIds
let box
const message = (event) => mockSocket.handlers['unified:message'](event)
const working = (on) => mockSocket.handlers['unified:working']({ session_id: SESSION, working: on })
const said = () => [...document.getElementById('sr-announcements').children].map(l => l.textContent)

async function open() {
  render(<SessionView projectId="laptop:lab" serverUrl="http://laptop:3001" sessionType="codex" isVisible updateProjectState={() => {}} />)
  await act(async () => { mockSocket.handlers.connect() })
  box = 'Hello'
  mockProps.promptRef.current = {
    getMarkdown: () => box, getContentWithImages: () => null, clear: () => { box = '' }, insertText: () => {}, focus: () => {}
  }
}
/** Press Send; the id the page put on the prompt. */
async function send() {
  box = 'Hello'
  await act(async () => { await mockProps.onSend(true) })
  return sentIds[sentIds.length - 1]
}
/** A reply running, "sent" and its words said, and a second prompt queued behind it. */
async function replyWithOneQueued() {
  await open()
  const first = await send()
  await act(async () => { message(prompt('u1', first)) })
  await act(async () => { working(true) })
  await act(async () => { message(text('a1', REPLY, { is_delta: true })) })
  const second = await send()
  await act(async () => { message(prompt('u2', second, { queued: true })) })
  return second
}

beforeEach(() => {
  __resetUnifiedSocketRegistry()
  localStorage.clear()
  sentIds = []
  mockSocket.handlers = {}
  mockSocket.emit = (event, data, ack) => {
    if (event === 'unified:send-message') sentIds.push(data.client_message_id)
    ack?.(event === 'unified:join-project' ? { ok: true, running: true, session_id: SESSION, buffered_events: [] } : { ok: true })
  }
  mockSocket.emitWithAck = async () => ({ ok: true, running: true, session_id: SESSION })
  document.body.innerHTML = '<div id="sr-announcements" aria-live="polite"></div>'
  jest.spyOn(document, 'hasFocus').mockReturnValue(true)
})

test('the end of a turn and the queued prompt arrive together: "Completed", then "sent", then the next answer', async () => {
  const second = await replyWithOneQueued()
  const before = said().length
  await act(async () => {
    message(text('a1', REPLY, { is_final: true }))
    working(false)
    message(turnEnd('r1', REPLY))
    message(prompt('u2', second))
    working(true)
    message(text('a2', 'A short second answer. ', { is_delta: true }))
  })
  const lines = said().slice(before)
  expect(lines.filter(l => l !== REPLY)).toEqual(['Completed', 'sent', 'A short second answer.'])
  // The end is said once: the render that follows does not say it again.
  await act(async () => { message(text('a2', 'A short second answer.', { is_final: true })); working(false); message(turnEnd('r2', 'A short second answer.')) })
  expect(said().filter(l => l === 'Completed')).toHaveLength(2)
  expect(said().filter(l => l === 'sent')).toHaveLength(2)
})

test('they arrive apart, a render between: the same order', async () => {
  const second = await replyWithOneQueued()
  const before = said().length
  await act(async () => { message(text('a1', REPLY, { is_final: true })); working(false); message(turnEnd('r1', REPLY)) })
  await act(async () => { message(prompt('u2', second)) })
  expect(said().slice(before).filter(l => l !== REPLY)).toEqual(['Completed', 'sent'])
})

test('nothing running: "sent" is written as the prompt arrives, before any render', async () => {
  await open()
  const id = await send()
  await act(async () => {
    message(prompt('u1', id))
    expect(said()).toEqual(['sending', 'sent'])
  })
  expect(said()).toEqual(['sending', 'sent'])
})

test('the window in the background: "Completed" still goes to the voice, and "sent" to the live region', async () => {
  const second = await replyWithOneQueued()
  document.hasFocus.mockReturnValue(false)
  const speak = jest.spyOn(ttsManager, 'speak').mockResolvedValue()
  const before = said().length
  await act(async () => { message(text('a1', REPLY, { is_final: true })); working(false); message(turnEnd('r1', REPLY)); message(prompt('u2', second)) })
  expect(speak.mock.calls.filter(([words]) => /Completed$/.test(words))).toHaveLength(1)
  expect(said().slice(before)).toEqual(['sent'])
})
