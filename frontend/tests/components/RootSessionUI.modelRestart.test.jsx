/**
 * A MODEL CHANGE RESTARTS CLAUDE ON THE NEW MODEL.
 * The CLI cannot change the model of a running session; the app used to
 * mockAnnounce "Model switched" while nothing had switched. Now:
 *   - a running session restarts in RESUME mode on the new model (conversation kept);
 *   - if Claude is mid-reply, the restart waits until the reply finishes;
 *   - with no session, the choice is just saved;
 *   - a failed restart says so.
 * SAVED ON THE PROJECT'S SERVER FIRST (2026-10-29): the server restarts on the
 * saved model and effort, so the restart itself carries neither; a change the
 * server refuses changes nothing and says why.
 */
import React from 'react'
import { render, act } from '@testing-library/react'
import { RESUME_PROMPT } from '../../src/config/sessionPrompts.js'

let mockSessionUIProps
jest.mock('../../src/components/SessionUI', () => ({
  SessionUI: (props) => { mockSessionUIProps = props; return null }
}))
const mockAnnounce = jest.fn()
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: () => ({
    promptRef: { current: null },
    announceToScreenReader: mockAnnounce,
    announceProgress: jest.fn(),
    currentModel: 'claude-sonnet',
    currentModelRef: { current: 'claude-sonnet' },
    isSending: false,
    setIsSending: jest.fn(),
    setShouldScrollToTop: jest.fn()
  })
}))

const { RootSessionUI } = require('../../src/components/RootSessionUI.jsx')

function makeHook({ session_id: sessionId = 'sess-1', isWorking = false, restartResult = { success: true } } = {}) {
  return {
    allProjectStates: { 'server-a:proj': { currentSession: sessionId ? { session_id: sessionId } : null, sessionStatus: sessionId ? 'active' : 'idle', messages: [], isWorking } },
    restartSession: jest.fn(async () => restartResult),
    startSession: jest.fn(), stopSession: jest.fn(), interruptSession: jest.fn(), sendInput: jest.fn(),
    clearSessionHistory: jest.fn(), clearError: jest.fn(), setSessionError: jest.fn(),
    isConnected: true, connectionStatus: 'connected', connectionError: null
  }
}

let save
beforeEach(() => { mockAnnounce.mockClear(); mockSessionUIProps = null; save = jest.fn(async () => ({ ok: true })) })
const view = (hook) => <RootSessionUI projectId="server-a:proj" hook={hook} onSaveSettings={save} />

it('a running, idle session: saved, then restarted in resume mode on it', async () => {
  const hook = makeHook()
  render(view(hook))
  await act(async () => { await mockSessionUIProps.onModelChange('claude-opus') })
  expect(save).toHaveBeenCalledWith({ model: 'claude-opus' })
  // Claude is only asked to say it is ready (Brett, 2026-12-14: keep "Ready...", drop the rest).
  expect(hook.restartSession).toHaveBeenCalledWith('sess-1', RESUME_PROMPT, 'resume', 'server-a:proj')
  expect(mockAnnounce).toHaveBeenCalledWith('Restarting Claude on claude-opus. The conversation continues.')
  expect(mockAnnounce.mock.calls.map(c => c[0]).join(' ')).not.toMatch(/Model switched/)
})

it('mid-reply, the restart waits until the reply finishes', async () => {
  const hook = makeHook({ isWorking: true })
  const { rerender } = render(view(hook))
  await act(async () => { await mockSessionUIProps.onModelChange('claude-opus') })
  expect(hook.restartSession).not.toHaveBeenCalled()
  expect(mockAnnounce).toHaveBeenCalledWith('Now claude-opus. Claude restarts on it when this reply finishes.')
  hook.allProjectStates['server-a:proj'] = { ...hook.allProjectStates['server-a:proj'], isWorking: false }
  await act(async () => { rerender(view({ ...hook })) })
  expect(hook.restartSession).toHaveBeenCalledTimes(1)
})

it('not saved: nothing restarts, and it says why', async () => {
  save = jest.fn(async () => ({ ok: false, error: 'server unreachable' }))
  const hook = makeHook()
  render(view(hook))
  await act(async () => { await mockSessionUIProps.onModelChange('claude-opus') })
  expect(hook.restartSession).not.toHaveBeenCalled()
  expect(mockAnnounce).toHaveBeenLastCalledWith('Could not change to claude-opus: server unreachable')
})

it('a model without the saved effort: the server puts it back to default, and it is said', async () => {
  save = jest.fn(async () => ({ ok: true, effort_cleared: true }))
  const idle = makeHook({ session_id: null })
  render(<RootSessionUI projectId="server-a:proj" hook={idle} onSaveSettings={save} savedEffort="ultracode" />)
  await act(async () => { await mockSessionUIProps.onModelChange('claude-haiku') })
  expect(mockAnnounce).toHaveBeenLastCalledWith('Now claude-haiku. Its effort is back to default')
})

it('with no session the choice is only saved, and a failed restart says so', async () => {
  const idle = makeHook({ session_id: null })
  render(view(idle))
  await act(async () => { await mockSessionUIProps.onModelChange('claude-opus') })
  expect(idle.restartSession).not.toHaveBeenCalled()
  expect(mockAnnounce).toHaveBeenCalledWith('Now claude-opus')

  mockAnnounce.mockClear()
  const failing = makeHook({ restartResult: { success: false, error: 'Server not connected' } })
  render(view(failing))
  await act(async () => { await mockSessionUIProps.onModelChange('claude-haiku') })
  expect(mockAnnounce).toHaveBeenLastCalledWith('Could not restart on claude-haiku: Server not connected. It applies on the next session.')
})

// EFFORT RESTARTS TOO (Brett, 2026-10-29: "we do when we select an agent but not
// effort level"): a launch-time flag, so the running session restarts with it -
// now if idle, after the reply if Claude is working; one restart for both
// changes made during one reply.
it('a new effort restarts the running session with it, on the same conversation', async () => {
  const hook = makeHook()
  render(view(hook))
  await act(async () => { await mockSessionUIProps.onEffortChange('high') })
  expect(save).toHaveBeenCalledWith({ effort: 'high' })
  expect(hook.restartSession).toHaveBeenCalledTimes(1)
  const call = hook.restartSession.mock.calls[0]
  expect(call[1]).toBe(RESUME_PROMPT)
  expect(call[2]).toBe('resume')
  expect(call).toHaveLength(4)
  expect(mockAnnounce.mock.calls.map(c => c[0]).join(' ')).toMatch(/Restarting Claude on .* at high. The conversation continues./)
})

it('a model and an effort chosen during one reply: one restart', async () => {
  const hook = makeHook({ isWorking: true })
  const { rerender } = render(view(hook))
  await act(async () => { await mockSessionUIProps.onModelChange('claude-opus') })
  await act(async () => { await mockSessionUIProps.onEffortChange('high') })
  expect(hook.restartSession).not.toHaveBeenCalled()
  expect(save.mock.calls).toEqual([[{ model: 'claude-opus' }], [{ effort: 'high' }]])
  hook.allProjectStates['server-a:proj'] = { ...hook.allProjectStates['server-a:proj'], isWorking: false }
  await act(async () => { rerender(view({ ...hook })) })
  expect(hook.restartSession).toHaveBeenCalledTimes(1)
  expect(hook.restartSession.mock.calls[0][1]).toBe(RESUME_PROMPT)
})
