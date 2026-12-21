/**
 * useServerConnections - the page's one connection to each server, for what is
 * server-wide: what a project removed here leaves behind (docs/research/020
 * L8), the one sentence said when a server comes back with its sessions
 * resumed, a folder another server freed, Stop retries, and the model lists.
 *
 * The hook keeps a module-level socket pool, so each test uses its own server URL.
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
      // 'disconnect' has two listeners (the status, and the restart notice)
      const prev = handlers[event]
      handlers[event] = prev ? (...a) => { prev(...a); handler(...a) } : handler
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
import { useServerConnections } from '../../src/hooks/useServerConnections.js'
import { loadQueue } from '../../src/services/loadQueue.js'
import { getModelsForSessionType, __resetModelCatalogForTests } from '../../src/services/modelCatalog.js'

afterEach(() => loadQueue.abort(() => true))

beforeEach(() => {
  jest.clearAllMocks()
  io.mockImplementation(() => makeSocket())
  global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }))
})

it('a project removed here is forgotten, and the others are kept', () => {
  const { result } = renderHook(() => useServerConnections('http://workstation:3001'))
  act(() => {
    result.current.initializeProjectStates([{ compositeKey: 'srv:keep' }, { compositeKey: 'srv:gone' }])
    result.current.updateProjectState('srv:gone', { sessionStatus: 'active' })
  })
  expect(Object.keys(result.current.allProjectStates)).toEqual(expect.arrayContaining(['srv:keep', 'srv:gone']))

  act(() => { result.current.forgetProjects((key) => key === 'srv:gone') })
  expect(result.current.allProjectStates['srv:gone']).toBeUndefined()
  expect(result.current.allProjectStates['srv:keep']).toBeTruthy()
})

it('a removed server takes its connection and every one of its projects', () => {
  const serverUrl = 'http://server-4:3001'
  const { result } = renderHook(() => useServerConnections(serverUrl))
  act(() => { result.current.initializeProjectStates([{ compositeKey: 'two:a' }, { compositeKey: 'other:b' }]) })
  const socket = lastSocket
  act(() => { result.current.cleanupServerResources(serverUrl, 'two') })
  expect(result.current.allProjectStates['two:a']).toBeUndefined()
  expect(result.current.allProjectStates['other:b']).toBeTruthy()
  expect(result.current.getSocketForServer(serverUrl)).toBeNull()
  expect(socket.disconnect).toHaveBeenCalled()
})

it('"sessions resumed" is said once, by a page that saw its server go', () => {
  renderHook(() => useServerConnections('http://server-4:3001'))
  act(() => { lastSocket._handlers.connect?.() })
  const notice = { server_name: 'home-server', server_started_at: 'S2', restored: [{ name: 'SongSketch' }], failed: [] }

  act(() => { lastSocket._handlers['sessions-restored'](notice) })   // opened after the restart: quiet
  expect(announce.mock.calls.filter(c => /is back/.test(c[0]))).toHaveLength(0)

  act(() => { lastSocket._handlers.disconnect('transport close') })
  act(() => { lastSocket._handlers['sessions-restored']({ ...notice, server_started_at: 'S3' }) })
  act(() => { lastSocket._handlers['sessions-restored']({ ...notice, server_started_at: 'S3' }) })
  expect(announce.mock.calls.filter(c => /is back/.test(c[0])).map(c => c[0])).toEqual(['home-server is back: 1 session resumed, SongSketch.'])
})

it("another server's session ends: <Project> is free now, said once even when two servers report it, and the list is read again", () => {
  renderHook(() => useServerConnections('http://server-6:3001'))
  const changed = jest.fn()
  window.addEventListener('clarity-projects-changed', changed)
  announce.mockClear()
  const freed = (timestamp, claim) => act(() => {
    lastSocket._handlers['projects-config-changed']({ timestamp, project_count: 2, folders_in_use: true, freed: [{ name: 'SongSketch', claim }] })
  })
  freed(1, 'claim-1')
  expect(announce.mock.calls.map(c => c[0])).toEqual(['SongSketch is free now. You can start it here.'])
  expect(changed).toHaveBeenCalledTimes(1)
  announce.mockClear()
  freed(1, 'claim-1')
  expect(announce).not.toHaveBeenCalled()
  freed(3, 'claim-2')
  expect(announce.mock.calls.map(c => c[0])).toEqual(['SongSketch is free now. You can start it here.'])
  window.removeEventListener('clarity-projects-changed', changed)
})

// Code review, 2026-11-18: Stop retries left that server's joins in the load
// queue, waiting on a socket that was no longer trying.
it("Stop retries ends that server's queued joins, so nothing waits on them", async () => {
  const serverUrl = 'http://server-5:3001'
  const serverOf = (key) => (key.startsWith('stop:') ? serverUrl : null)
  const { result } = renderHook(() => useServerConnections(serverUrl, serverOf))
  act(() => {
    loadQueue.request('stop:a', { ready: () => false }, () => {})
    loadQueue.request('stop:b', { ready: () => false }, () => {})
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
  renderHook(() => useServerConnections(serverUrl))
  const catalog = { agents: { claude: { models: [{ id: 'fresh-model', name: 'Fresh', short_name: 'Fresh' }], default_model: 'fresh-model', source: 'live-query' } } }

  act(() => { lastSocket._handlers['models-changed']({ catalog }) })

  expect(getModelsForSessionType('claude', serverUrl).map(m => m.id)).toEqual(['fresh-model'])
})
