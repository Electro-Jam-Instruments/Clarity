/**
 * A SEND NEVER REPLACES A RUNNING SESSION (issue #65). The view knows a
 * session runs (ready or streaming) but not its name, and asks the server to
 * join it. When that ask fails (the socket is down, say), the send must go on
 * to the running session and fail there if it must: it must never fall
 * through to a start, which would replace the running session.
 */
import React from 'react'
import { render, act } from '@testing-library/react'

let mockHook
jest.mock('../../src/hooks/useUnifiedSession', () => ({ useUnifiedSession: () => mockHook }))
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: () => ({
    promptRef: { current: { getMarkdown: () => 'hello', getContentWithImages: () => null, clear: () => {} } },
    announceToScreenReader: () => {}, announceProgress: () => {}, routeAnnouncement: () => {},
    currentModel: null, setCurrentModel: () => {}, currentModelRef: { current: null }, setShouldScrollToTop: () => {}, resetTracking: () => {}
  })
}))
let mockProps = null
jest.mock('../../src/components/SessionUI', () => ({ SessionUI: (p) => { mockProps = p; return null } }))
jest.mock('../../src/services/liveRegion', () => ({ resetForNewTurn: () => {}, announce: () => {} }))

const { SessionView } = require('../../src/components/SessionView.jsx')

const hook = (over = {}) => ({
  session_id: null, messages: [], isStreaming: false, error: null, sessionState: 'ready', viewState: 'active',
  streamingMessageId: null, streamingContent: '', streamingType: null, usage: null,
  joinRunning: jest.fn(async () => false),
  connect: jest.fn(), reconnect: jest.fn(), disconnect: jest.fn(), startSession: jest.fn(async () => ({})),
  sendMessage: jest.fn(async () => { throw new Error('Socket not connected') }), cancelPrompt: jest.fn(),
  stopSession: jest.fn(), setEffort: jest.fn(), clearError: jest.fn(), clearMessages: jest.fn(),
  checkResumable: jest.fn(async () => false), registerStreamingAnnouncer: jest.fn(), unregisterStreamingAnnouncer: jest.fn(),
  ...over
})

const send = async () => {
  render(<SessionView projectId="laptop:lab" serverUrl="http://laptop:3001" sessionType="grok" updateProjectState={() => {}} />)
  await act(async () => { await mockProps.onSend(true); await new Promise(r => setTimeout(r, 0)) })
}

test.each(['ready', 'streaming'])('a running session (%s) whose join fails: no start, the send goes to it', async (state) => {
  mockHook = hook({ sessionState: state })
  await send()
  expect(mockHook.joinRunning).toHaveBeenCalled()
  expect(mockHook.startSession).not.toHaveBeenCalled()
  expect(mockHook.sendMessage).toHaveBeenCalled()
})

test('back from a drop with the session still running, join fails: no start', async () => {
  mockHook = hook({ sessionState: 'disconnected', reconnect: jest.fn(async () => ({ success: true, running: true })) })
  await send()
  expect(mockHook.startSession).not.toHaveBeenCalled()
})

// THE SERVER IS DOWN (the restart mode): the send is not tried, the text stays
// in the box, and the press is answered; the status can read Reconnecting.
test.each([['reconnecting', 'reconnecting'], ['stopped', 'not connected']])('server %s: not sent, and said', async (status, word) => {
  mockHook = hook({ sessionState: 'disconnected' })
  const said = []
  const sv = require('../../src/hooks/useSessionView')
  const spy = jest.spyOn(sv, 'useSessionView')
  spy.mockImplementation(() => ({
    promptRef: { current: { getMarkdown: () => 'hello', getContentWithImages: () => null, clear: jest.fn() } },
    announceToScreenReader: (t) => said.push(t), announceProgress: () => {}, routeAnnouncement: () => {},
    currentModel: null, setCurrentModel: () => {}, currentModelRef: { current: null }, setShouldScrollToTop: () => {}, resetTracking: () => {}
  }))
  render(<SessionView projectId="laptop:lab" serverUrl="http://laptop:3001" sessionType="claude" serverConnectionStatus={status} updateProjectState={() => {}} />)
  expect(mockProps.connectionStatus).toBe(status)
  await act(async () => { await mockProps.onSend(true) })
  expect(said).toEqual([`Not sent: laptop is ${word}. Your text is still there to send again.`])
  expect(mockHook.reconnect).not.toHaveBeenCalled()
  expect(mockHook.sendMessage).not.toHaveBeenCalled()
  spy.mockRestore()
})
