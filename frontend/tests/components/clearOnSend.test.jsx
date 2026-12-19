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

const { RootSessionUI } = require('../../src/components/RootSessionUI.jsx')
const { CopilotSessionUI } = require('../../src/components/CopilotSessionUI.jsx')

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }

describe('Claude (RootSessionUI)', () => {
  const SERVER = 'http://home-server:3001'
  let ack, hook
  beforeEach(() => {
    mockBox = makeBox('hello')
    mockSaid.length = 0
    ack = deferred()
    hook = {
      allProjectStates: { 'home-server:proj': { currentSession: { session_id: 's1' }, sessionStatus: 'active', isWorking: false, messages: [] } },
      serverStatuses: { [SERVER]: { status: 'connected', error: null } },
      isConnected: true, connectionStatus: 'connected', connectionError: null,
      startSession: jest.fn(), stopSession: jest.fn(), restartSession: jest.fn(), interruptSession: jest.fn(),
      sendInput: jest.fn((input, id, key, serverId, { onSend } = {}) => { onSend?.(); return ack.promise }), clearSessionHistory: jest.fn(), clearError: jest.fn(), setSessionError: jest.fn()
    }
    render(<RootSessionUI projectId="home-server:proj" serverUrl={SERVER} hook={hook} />)
  })

  it('the box is empty before the server answers', async () => {
    let sending
    act(() => { sending = mockProps.onSend(true) })
    expect(mockBox.text).toBe('')                 // emptied by the press itself
    await act(async () => { await Promise.resolve() })
    expect(hook.sendInput).toHaveBeenCalledWith('hello', 's1', 'home-server:proj', null, expect.objectContaining({ onSend: expect.any(Function) }))
    expect(mockBox.text).toBe('')                 // the answer has still not come
    await act(async () => { ack.resolve({ success: true }); await sending })
    expect(mockBox.text).toBe('')
    expect(mockBox.restoreIfEmpty).not.toHaveBeenCalled()
  })

  it('a refused send gives the text back to an empty box', async () => {
    let sending
    act(() => { sending = mockProps.onSend(true) })
    expect(mockBox.text).toBe('')
    await act(async () => { ack.resolve({ success: false, error: 'refused' }); await sending })
    expect(mockBox.text).toBe('hello')
  })

  it('a refused send never overwrites what was typed since', async () => {
    let sending
    act(() => { sending = mockProps.onSend(true) })
    mockBox.text = 'something new'
    await act(async () => { ack.resolve({ success: false, error: 'refused' }); await sending })
    expect(mockBox.text).toBe('something new')
  })

  it('a send that throws gives the text back and says so on the error path', async () => {
    let sending
    act(() => { sending = mockProps.onSend(true) })
    await act(async () => { ack.reject(new Error('boom')); await sending })
    expect(mockBox.text).toBe('hello')
    expect(hook.setSessionError).toHaveBeenCalledWith('boom', 'home-server:proj')
  })

  it('Send & Keep keeps the text', async () => {
    let sending
    act(() => { sending = mockProps.onSend(false) })
    expect(mockBox.text).toBe('hello')
    await act(async () => { ack.resolve({ success: true }); await sending })
    expect(mockBox.clear).not.toHaveBeenCalled()
    expect(mockBox.text).toBe('hello')
  })
})

describe('ACP agents (CopilotSessionUI)', () => {
  const hookWith = (sendMessage) => ({
    session_id: 'a1', joinRunning: jest.fn(async () => true), messages: [], isStreaming: false, error: null, sessionState: 'ready', viewState: 'idle',
    streamingMessageId: null, streamingContent: '', streamingType: null, usage: null,
    connect: jest.fn(), disconnect: jest.fn(), startSession: jest.fn(), sendMessage, cancelPrompt: jest.fn(),
    stopSession: jest.fn(), setEffort: jest.fn(), clearError: jest.fn(), clearMessages: jest.fn(),
    checkResumable: jest.fn(async () => false), registerStreamingAnnouncer: jest.fn(), unregisterStreamingAnnouncer: jest.fn()
  })
  const ui = () => <CopilotSessionUI projectId="home-server:lab" serverUrl="http://home-server:3001" sessionType="copilot" updateProjectState={() => {}} />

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
})
