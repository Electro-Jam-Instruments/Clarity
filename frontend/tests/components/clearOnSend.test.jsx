/**
 * THE BOX EMPTIES AS SEND IS PRESSED (2026-11-17). On a slow link the server's
 * answer can take seconds; the box used to hold the text until it came. Now it
 * empties at once. Send & Keep keeps it. A send that fails gives the text back
 * - into an empty box only, so nothing typed since is overwritten.
 */
import React from 'react'
import { render, act } from '@testing-library/react'

// A stand-in prompt box with PromptEditor's handle: clear() returns what was
// there, restoreIfEmpty() puts it back only into an empty box.
let mockBox
const makeBox = (text) => {
  const box = { text }
  box.getContentWithImages = () => box.text
  box.getMarkdown = () => box.text
  box.clear = jest.fn(() => { const was = { text: box.text }; box.text = ''; return was })
  box.restoreIfEmpty = jest.fn((saved) => {
    if (!saved || box.text.trim()) return false
    box.text = saved.text
    return true
  })
  return box
}

let mockProps
jest.mock('../../src/components/SessionUI', () => ({ SessionUI: (p) => { mockProps = p; return null } }))
const mockSaid = []
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: () => ({
    promptRef: { current: mockBox },
    announceToScreenReader: (m) => mockSaid.push(m),
    announceProgress: () => {}, routeAnnouncement: () => {},
    currentModel: null, setCurrentModel: () => {}, currentModelRef: { current: null },
    isSending: false, setIsSending: () => {}, setShouldScrollToTop: () => {}, resetTracking: () => {}
  })
}))
jest.mock('../../src/services/liveRegion', () => ({
  ...jest.requireActual('../../src/services/liveRegion'),
  resetForNewTurn: () => {}
}))
let mockUnified
jest.mock('../../src/hooks/useUnifiedSession', () => ({ useUnifiedSession: () => mockUnified }))

const { SessionView } = require('../../src/components/SessionView.jsx')
const { START_NEW_PROMPT, RESUME_PROMPT } = require('../../src/config/sessionPrompts.js')

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

describe('Every agent (SessionView)', () => {
  const hookWith = (sendMessage) => ({
    session_id: 'a1', joinRunning: jest.fn(async () => true), messages: [], isStreaming: false, error: null, sessionState: 'ready', viewState: 'idle',
    streamingMessageId: null, streamingContent: '', streamingType: null, usage: null,
    connect: jest.fn(), disconnect: jest.fn(), startSession: jest.fn(), sendMessage, cancelPrompt: jest.fn(),
    stopSession: jest.fn(), setEffort: jest.fn(), clearError: jest.fn(), clearMessages: jest.fn(),
    checkResumable: jest.fn(async () => false), registerStreamingAnnouncer: jest.fn(), unregisterStreamingAnnouncer: jest.fn()
  })
  const ui = () => <SessionView projectId="home-server:lab" serverUrl="http://home-server:3001" sessionType="copilot" updateProjectState={() => {}} />

  it('the box is empty before the server answers; a refused send gives it back', async () => {
    mockBox = makeBox('hello')
    const ack = deferred()
    mockUnified = hookWith(jest.fn(() => ack.promise))
    render(ui())
    let sending
    act(() => { sending = mockProps.onSend(true) })
    expect(mockBox.text).toBe('')
    await act(async () => { await sending })
    expect(mockUnified.sendMessage).toHaveBeenCalledWith('hello')
    expect(mockBox.text).toBe('')
    await act(async () => { ack.reject(new Error('Send failed')); await ack.promise.catch(() => {}) })
    expect(mockBox.text).toBe('hello')
  })

  it('Send & Keep keeps the text', async () => {
    mockBox = makeBox('hello')
    mockUnified = hookWith(jest.fn(async () => ({ ok: true })))
    render(ui())
    await act(async () => { await mockProps.onSend(false) })
    expect(mockBox.clear).not.toHaveBeenCalled()
    expect(mockBox.text).toBe('hello')
  })

  it('a start lost with the connection gives the text back, says so, and the next send starts again', async () => {
    mockBox = makeBox('hello')
    mockSaid.length = 0
    const lost = 'Connection lost to http://home-server:3001: transport close'
    mockUnified = { ...hookWith(jest.fn(async () => ({ ok: true }))), sessionState: 'connected' }
    mockUnified.startSession = jest.fn()
      .mockRejectedValueOnce(new Error(lost))
      .mockResolvedValueOnce({ ok: true })
    render(ui())
    await act(async () => { await mockProps.onSend(true) })
    expect(mockBox.text).toBe('hello')
    expect(mockSaid).toContain(`Error: ${lost}`)
    expect(mockUnified.sendMessage).not.toHaveBeenCalled()

    await act(async () => { await mockProps.onSend(true) })
    expect(mockUnified.startSession).toHaveBeenCalledTimes(2)
    expect(mockUnified.sendMessage).toHaveBeenCalledWith('hello')
  })

  // Typed alone, these words only choose how a session that is not running
  // starts (they did so for Claude Code; now for every agent).
  it.each([
    ['new', false, START_NEW_PROMPT],
    ['Fresh', false, START_NEW_PROMPT],
    ['resume', true, RESUME_PROMPT],
    ['continue', true, RESUME_PROMPT]
  ])('typed alone with no session running, "%s" starts it (resume: %s) and asks it to say it is ready', async (word, resume, prompt) => {
    mockBox = makeBox(word)
    mockUnified = { ...hookWith(jest.fn(async () => ({ ok: true }))), sessionState: 'connected' }
    mockUnified.startSession = jest.fn(async () => ({ ok: true }))
    render(ui())
    await act(async () => { await mockProps.onSend(true) })
    expect(mockUnified.startSession).toHaveBeenCalledWith({ resume })
    expect(mockUnified.sendMessage).toHaveBeenCalledWith(prompt)
    expect(mockUnified.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('to a running session, "new" is sent as it is', async () => {
    mockBox = makeBox('new')
    mockUnified = hookWith(jest.fn(async () => ({ ok: true })))
    render(ui())
    await act(async () => { await mockProps.onSend(true) })
    expect(mockUnified.startSession).not.toHaveBeenCalled()
    expect(mockUnified.sendMessage).toHaveBeenCalledWith('new')
  })
})
