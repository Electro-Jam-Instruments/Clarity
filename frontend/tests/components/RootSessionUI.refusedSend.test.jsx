/**
 * A SEND REFUSED BEFORE IT WENT NEVER SAYS "SENDING". On rc9 a send was
 * refused ("Cannot send input - no connection to server for project: ...");
 * sending again said "sending" and then nothing - the same refusal, already on
 * the error banner, is no change, so the banner did not say it again - and the
 * user waited for a reply to a message that had gone nowhere. Now "sending" is
 * said as the message goes (the hook's onSend), and a refusal the banner
 * already shows is said again by the send.
 */
import React from 'react'
import { render, act } from '@testing-library/react'

let mockSessionUIProps
jest.mock('../../src/components/SessionUI', () => ({
  SessionUI: (props) => { mockSessionUIProps = props; return null }
}))
const mockAnnounce = jest.fn()
const mockRestore = jest.fn()
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: () => ({
    promptRef: { current: { getContentWithImages: () => 'are you here', getContent: () => 'are you here', clear: () => 'are you here', restoreIfEmpty: mockRestore } },
    announceToScreenReader: mockAnnounce,
    announceProgress: jest.fn(),
    currentModel: null,
    currentModelRef: { current: null },
    isSending: false,
    setIsSending: jest.fn(),
    setShouldScrollToTop: jest.fn()
  })
}))
jest.mock('../../src/services/liveRegion', () => ({
  ...jest.requireActual('../../src/services/liveRegion'),
  resetForNewTurn: jest.fn()
}))

const { RootSessionUI } = require('../../src/components/RootSessionUI.jsx')

const SERVER = 'http://home-server:3001'
const KEY = 'home-server:recipebook'
const REFUSAL = `Cannot send input - no connection to server for project: ${KEY}`
const hookWith = (sessionError, sendInput) => ({
  allProjectStates: { [KEY]: { currentSession: { session_id: 's1' }, sessionStatus: 'active', isWorking: false, sessionError, messages: [] } },
  serverStatuses: { [SERVER]: { status: 'connected', error: null } },
  isConnected: true, connectionStatus: 'connected', connectionError: null,
  startSession: jest.fn(), stopSession: jest.fn(), restartSession: jest.fn(), interruptSession: jest.fn(),
  sendInput, clearSessionHistory: jest.fn(), clearError: jest.fn(), setSessionError: jest.fn()
})

beforeEach(() => { mockAnnounce.mockClear(); mockRestore.mockClear(); mockSessionUIProps = null })

it('sent again after a refusal, refused again: never "sending" - the refusal is said again and the text given back', async () => {
  const hook = hookWith(REFUSAL, jest.fn(async () => ({ success: false, error: REFUSAL })))
  render(<RootSessionUI projectId={KEY} serverUrl={SERVER} hook={hook} />)
  await act(async () => { await mockSessionUIProps.onSend(true) })
  expect(mockAnnounce).not.toHaveBeenCalledWith('sending')
  expect(mockAnnounce).toHaveBeenCalledWith(REFUSAL)
  expect(mockRestore).toHaveBeenCalledWith('are you here')
})

it('a first refusal: never "sending", and said once (by the error banner, not twice)', async () => {
  const hook = hookWith(null, jest.fn(async () => ({ success: false, error: REFUSAL })))
  render(<RootSessionUI projectId={KEY} serverUrl={SERVER} hook={hook} />)
  await act(async () => { await mockSessionUIProps.onSend(true) })
  expect(mockAnnounce).not.toHaveBeenCalledWith('sending')
  expect(mockAnnounce).not.toHaveBeenCalledWith(REFUSAL)
  expect(mockRestore).toHaveBeenCalledWith('are you here')
})

it('a send that goes: "sending" as it goes', async () => {
  const hook = hookWith(REFUSAL, jest.fn(async (input, id, key, serverId, { onSend } = {}) => { onSend?.(); return { success: true } }))
  render(<RootSessionUI projectId={KEY} serverUrl={SERVER} hook={hook} />)
  await act(async () => { await mockSessionUIProps.onSend(true) })
  expect(mockAnnounce).toHaveBeenCalledWith('sending')
  expect(mockAnnounce).not.toHaveBeenCalledWith(REFUSAL)
})
