/**
 * useClaudeCodeSession - a start refused because another Clarity server on the
 * machine runs the folder (rc20; Laptop rc19). There the typed message was
 * shown as SENT, the session went to Error with "Error Running on laptop;
 * continue it there", and the row left its server's section for the top of the
 * rail. The refusal is a fact, not an error: the message comes off the list (the
 * caller gives the text back to the box), the project is idle - no Error, no
 * banner - and the answer carries who runs it, for the page to say.
 *
 * Same socket mock as useClaudeCodeSession.reconnect.test.js.
 */
import { renderHook, act } from '@testing-library/react'

let lastSocket = null
function makeSocket() {
  const handlers = {}
  const sock = {
    id: 'sock-' + Math.random().toString(36).slice(2),
    _handlers: handlers,
    io: { on: jest.fn() },
    connected: false,
    on: jest.fn((event, handler) => {
      const all = [...(handlers[event]?.all || []), handler]
      handlers[event] = Object.assign((...args) => all.forEach(h => h(...args)), { all })
    }),
    once: jest.fn(),
    off: jest.fn(),
    emit: jest.fn(),
    connect: jest.fn(function () { this.connected = true }),
    disconnect: jest.fn(function () { this.connected = false })
  }
  lastSocket = sock
  return sock
}

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn(), setActiveSession: jest.fn(), clear: jest.fn(), resetForNewTurn: jest.fn() }))

import { io } from 'socket.io-client'
import { announce } from '../../src/services/liveRegion'
import { useClaudeCodeSession } from '../../src/hooks/useClaudeCodeSession.js'
import { loadQueue } from '../../src/services/loadQueue.js'

const SENTENCE = 'Root Session is already running on Clarity production, port 3001. Stop it there first, or use it there.'
const WHO = { project: 'Root Session', role: 'prod', port: 3001, server_name: null }

beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  io.mockImplementation(() => makeSocket())
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})
afterEach(() => loadQueue.abort(() => true))

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

/** A page following project a on server sid, nothing running; the server refuses its start as in use elsewhere. */
async function idlePage(sid) {
  const serverUrl = `http://${sid}:3009`
  const key = `${sid}:a`
  const hook = renderHook(() => useClaudeCodeSession(serverUrl, null, null, key))
  act(() => { hook.result.current.joinProjectRoom(key, sid, '/work/a') })
  lastSocket.emit.mockImplementation((event, data, ack) => {
    if (event === 'join-project') queueMicrotask(() => act(() => {
      lastSocket._handlers['history-loaded']({ project_id: 'a', count: 0, working: false })
      ack?.({ success: true, session_id: null })
    }))
    if (event === 'start-session') queueMicrotask(() => ack?.({ success: false, error: SENTENCE, in_use_elsewhere: WHO }))
  })
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await flush(); await flush()
  return { hook, key }
}

it('nothing is shown as sent, the project is idle - not Error - and the answer says who runs it', async () => {
  const { hook, key } = await idlePage('iu1')
  let result
  await act(async () => { result = await hook.result.current.startSession('/work/a', 'hello there', 'resume', key) })
  expect(result).toMatchObject({ success: false, error: SENTENCE, in_use_elsewhere: WHO })
  const state = hook.result.current.allProjectStates[key]
  expect(state.sessionStatus).toBe('idle')
  expect(state.sessionError).toBeFalsy()
  expect(JSON.stringify(state.messages || [])).not.toContain('hello there')
})

it("the other server's session ends: <Project> is free now, said once even when two servers report it, and the list is read again", async () => {
  const { hook } = await idlePage('iu2')
  const changed = jest.fn()
  window.addEventListener('clarity-projects-changed', changed)
  announce.mockClear()
  const freed = (timestamp, claim) => act(() => {
    lastSocket._handlers['projects-config-changed']({ timestamp, project_count: 2, folders_in_use: true, freed: [{ name: 'Root Session', claim }] })
  })
  freed(1, 'claim-1')
  expect(announce.mock.calls.map(c => c[0])).toEqual(['Root Session is free now. You can start it here.'])
  expect(changed).toHaveBeenCalledTimes(1)
  // a second server sharing the folders reports the same claim going -
  // the list is read again, and nothing more is said.
  announce.mockClear()
  freed(1, 'claim-1')
  expect(announce).not.toHaveBeenCalled()
  // The next time it is freed is a new claim, and said.
  freed(3, 'claim-2')
  expect(announce.mock.calls.map(c => c[0])).toEqual(['Root Session is free now. You can start it here.'])
  changed.mockClear()
  // Taken by another server: the list is read again, and nothing is said.
  announce.mockClear()
  act(() => { lastSocket._handlers['projects-config-changed']({ timestamp: 4, project_count: 2, folders_in_use: true }) })
  expect(announce).not.toHaveBeenCalled()
  expect(changed).toHaveBeenCalledTimes(1)
  window.removeEventListener('clarity-projects-changed', changed)
  expect(hook).toBeTruthy()
})
