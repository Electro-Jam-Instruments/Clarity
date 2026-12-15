/**
 * EACH CLAUDE SESSION READS ITS OWN SERVER'S PIPE (the admin agent for Brett,
 * 2026-10-30).
 *
 * WHAT THIS PROTECTS. The hook's isConnected is one answer for every server:
 * "any socket up". After Home-Server restarted, its Claude sessions showed as
 * connected with Send enabled - Workstation's socket was fine - while Home-Server's pipe
 * was dead, and a typed message went nowhere. Now a session takes its state,
 * its error and its status word from the server it runs on, says the reason
 * in words, and a send while that pipe is down is answered: not sent, still in
 * the box.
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

const { RootSessionUI } = require('../../src/components/RootSessionUI.jsx')

const SERVER_A = 'http://home-server:3001'
const SERVER_C = 'http://workstation:3001'
const hookWith = (serverStatuses) => ({
  allProjectStates: { 'home-server:proj': { currentSession: { session_id: 's1' }, sessionStatus: 'active', messages: [] } },
  serverStatuses,
  // The old aggregate: some socket is up somewhere.
  isConnected: true, connectionStatus: 'partial', connectionError: null,
  startSession: jest.fn(), stopSession: jest.fn(), restartSession: jest.fn(), interruptSession: jest.fn(),
  sendInput: jest.fn(), clearSessionHistory: jest.fn(), clearError: jest.fn(), setSessionError: jest.fn()
})

beforeEach(() => { mockAnnounce.mockClear(); mockSessionUIProps = null })

it('a dead pipe on its own server is not hidden by another server being up', () => {
  render(<RootSessionUI projectId="home-server:proj" serverUrl={SERVER_A}
    hook={hookWith({ [SERVER_A]: { status: 'disconnected', error: 'io server disconnect' }, [SERVER_C]: { status: 'connected', error: null } })} />)
  expect(mockSessionUIProps.isConnected).toBe(false)
  expect(mockSessionUIProps.connectionStatus).toBe('disconnected')
})

it('says why in words, not socket.io\'s', () => {
  render(<RootSessionUI projectId="home-server:proj" serverUrl={SERVER_A}
    hook={hookWith({ [SERVER_A]: { status: 'disconnected', error: 'transport close' } })} />)
  expect(mockSessionUIProps.connectionError).toBe('Connection lost to home-server: the connection dropped')
})

it('another server\'s trouble is not this session\'s', () => {
  render(<RootSessionUI projectId="home-server:proj" serverUrl={SERVER_A}
    hook={hookWith({ [SERVER_A]: { status: 'connected', error: null }, [SERVER_C]: { status: 'disconnected', error: 'transport close' } })} />)
  expect(mockSessionUIProps.isConnected).toBe(true)
  expect(mockSessionUIProps.connectionError).toBeNull()
})

it('a send while its pipe is coming back is answered: not sent, still in the box', async () => {
  const hook = hookWith({ [SERVER_A]: { status: 'reconnecting', error: null } })
  render(<RootSessionUI projectId="home-server:proj" serverUrl={SERVER_A} hook={hook} />)
  await act(async () => { await mockSessionUIProps.onSend(true) })
  expect(hook.sendInput).not.toHaveBeenCalled()
  expect(mockAnnounce).toHaveBeenCalledWith('Not sent: home-server is reconnecting. Your message is still in the box.')
})
