/**
 * useClaudeCodeSession - what a project removed or deleted here leaves behind
 * (docs/research/020 L8), and the one sentence said when a server comes back
 * with its sessions resumed.
 *
 * Same socket mock as useClaudeCodeSession.lostAck.test.js; the hook keeps a
 * module-level socket pool, so each test uses its own server URL.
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
    on: jest.fn((event, handler) => { handlers[event] = handler }),
    // one-time handlers kept apart, so a pending join cannot replace the page's own 'connect'
    _once: {},
    once: jest.fn(function (event, handler) { (this._once[event] = this._once[event] || []).push(handler) }),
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
import { getModelsForSessionType, __resetModelCatalogForTests } from '../../src/services/modelCatalog.js'

// The page's one load queue: nothing a test left in it may hold the next.
afterEach(() => loadQueue.abort(() => true))

beforeEach(() => {
  jest.clearAllMocks()
  io.mockImplementation(() => makeSocket())
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})

it('a project removed here is forgotten - its state, and its room on the next reconnect - and the others are kept', async () => {
  const serverUrl = 'http://workstation:3001'
  const { result } = renderHook(() => useClaudeCodeSession(serverUrl, 'srv:keep'))
  act(() => {
    result.current.joinProjectRoom('srv:keep', 'srv')
    result.current.joinProjectRoom('srv:gone', 'srv')
    result.current.updateProjectState('srv:keep', { currentWorkingDir: '/keep' })
    result.current.updateProjectState('srv:gone', { currentWorkingDir: '/gone' })
  })
  expect(Object.keys(result.current.allProjectStates)).toEqual(expect.arrayContaining(['srv:keep', 'srv:gone']))

  act(() => { result.current.forgetProjects((key) => key === 'srv:gone') })
  expect(result.current.allProjectStates['srv:gone']).toBeUndefined()
  expect(result.current.allProjectStates['srv:keep']).toBeTruthy()

  // A reconnect rejoins only what is still there.
  lastSocket.emit.mockClear()
  lastSocket.connected = true
  act(() => { lastSocket._handlers.connect() })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })   // the load queue picks at the end of a task
  expect(loadQueue.getSnapshot()).toEqual({ 'srv:keep': 'loading' })
  const joined = lastSocket.emit.mock.calls.filter(c => c[0] === 'join-project').map(c => c[1].project_id)
  expect(joined).toContain('keep')
  expect(joined).not.toContain('gone')
})

it('"sessions resumed" is said once, by a page that saw its server go', () => {
  const serverUrl = 'http://server-4:3001'
  renderHook(() => useClaudeCodeSession(serverUrl, 'srv:p'))
  act(() => { lastSocket._handlers.connect?.() })
  const notice = { server_name: 'home-server', server_started_at: 'S2', restored: [{ name: 'SongSketch' }], failed: [] }

  act(() => { lastSocket._handlers['sessions-restored'](notice) })   // opened after the restart: quiet
  expect(announce).not.toHaveBeenCalledWith(expect.stringMatching(/is back/), expect.anything())
  expect(announce.mock.calls.filter(c => /is back/.test(c[0]))).toHaveLength(0)

  act(() => { lastSocket._handlers.disconnect('transport close') })
  act(() => { lastSocket._handlers['sessions-restored']({ ...notice, server_started_at: 'S3' }) })
  act(() => { lastSocket._handlers['sessions-restored']({ ...notice, server_started_at: 'S3' }) })
  expect(announce.mock.calls.filter(c => /is back/.test(c[0])).map(c => c[0])).toEqual(['home-server is back: 1 session resumed, SongSketch.'])
})

// Code review, 2026-11-18: Stop retries left that server's joins in the load
// queue, waiting on a socket that was no longer trying.
it('Stop retries ends that server\'s queued joins, so nothing waits on them', async () => {
  const serverUrl = 'http://server-5:3001'
  const { result } = renderHook(() => useClaudeCodeSession(serverUrl, 'stop:a'))
  act(() => {
    result.current.joinProjectRoom('stop:a', 'stop')
    result.current.joinProjectRoom('stop:b', 'stop')
  })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  expect(loadQueue.getSnapshot()).toEqual({ 'stop:a': 'connecting', 'stop:b': 'connecting' })

  act(() => { result.current.disconnectServer(serverUrl) })
  expect(loadQueue.getSnapshot()).toEqual({})
})

// 2026-12-01: after an install or update the menu took several tries to show
// the new models. The server now sends them when it has asked its agents.
it('the lists a server sends when it has asked its agents are in the menu at once', () => {
  __resetModelCatalogForTests()
  const serverUrl = 'http://office-server:3001'
  renderHook(() => useClaudeCodeSession(serverUrl, 'srv:p'))
  const catalog = { agents: { claude: { models: [{ id: 'fresh-model', name: 'Fresh', short_name: 'Fresh' }], default_model: 'fresh-model', source: 'live-query' } } }

  act(() => { lastSocket._handlers['models-changed']({ catalog }) })

  expect(getModelsForSessionType('claude', serverUrl).map(m => m.id)).toEqual(['fresh-model'])
})
