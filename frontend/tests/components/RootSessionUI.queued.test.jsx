/**
 * A MESSAGE SENT DURING A CLAUDE REPLY IS "QUEUED" (the speech matrix found it).
 *
 * The CLI holds a message sent while a turn runs until that turn ends. The page
 * said "sending" and emptied the live region - the user hearing the reply heard
 * "sending" and could lose a phrase. Now, as the ACP view does: "queued", and
 * the region is left alone. A send between turns is still "sending" on a fresh
 * region.
 */
import React from 'react'
import { render, act } from '@testing-library/react'

let mockSessionUIProps
jest.mock('../../src/components/SessionUI', () => ({
  SessionUI: (props) => { mockSessionUIProps = props; return null }
}))
const mockAnnounce = jest.fn()
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: () => ({
    promptRef: { current: { getContentWithImages: () => 'hello', getContent: () => 'hello', clear: jest.fn() } },
    announceToScreenReader: mockAnnounce,
    announceProgress: jest.fn(),
    currentModel: null,
    currentModelRef: { current: null },
    isSending: false,
    setIsSending: jest.fn(),
    setShouldScrollToTop: jest.fn()
  })
}))
const mockReset = jest.fn()
jest.mock('../../src/services/liveRegion', () => ({
  ...jest.requireActual('../../src/services/liveRegion'),
  resetForNewTurn: (...a) => mockReset(...a)
}))

const { RootSessionUI } = require('../../src/components/RootSessionUI.jsx')

const SERVER = 'http://home-server:3001'
const hookWith = (isWorking) => ({
  allProjectStates: { 'home-server:proj': { currentSession: { session_id: 's1' }, sessionStatus: 'active', isWorking, messages: [] } },
  serverStatuses: { [SERVER]: { status: 'connected', error: null } },
  isConnected: true, connectionStatus: 'connected', connectionError: null,
  startSession: jest.fn(), stopSession: jest.fn(), restartSession: jest.fn(), interruptSession: jest.fn(),
  sendInput: jest.fn(async (input, id, key, serverId, { onSend } = {}) => { onSend?.(); return { success: true } }), clearSessionHistory: jest.fn(), clearError: jest.fn(), setSessionError: jest.fn()
})

beforeEach(() => { mockAnnounce.mockClear(); mockReset.mockClear(); mockSessionUIProps = null })

it('during a reply: "queued", the live region kept, the message sent', async () => {
  const hook = hookWith(true)
  render(<RootSessionUI projectId="home-server:proj" serverUrl={SERVER} hook={hook} />)
  await act(async () => { await mockSessionUIProps.onSend(true) })
  expect(mockAnnounce).toHaveBeenCalledWith('queued')
  expect(mockAnnounce).not.toHaveBeenCalledWith('sending')
  expect(mockReset).not.toHaveBeenCalled()
  expect(hook.sendInput).toHaveBeenCalled()
})

it('between turns: "sending" on a fresh live region', async () => {
  const hook = hookWith(false)
  render(<RootSessionUI projectId="home-server:proj" serverUrl={SERVER} hook={hook} />)
  await act(async () => { await mockSessionUIProps.onSend(true) })
  expect(mockAnnounce).toHaveBeenCalledWith('sending')
  expect(mockReset).toHaveBeenCalledTimes(1)
  expect(hook.sendInput).toHaveBeenCalled()
})
