/**
 * THE SESSION LIST STAYS STILL WHILE SERVERS RECONNECT (issue #170). A dropped
 * connection says nothing about whether a session runs, so every row keeps its
 * place, and focus its row, until the session's own server has answered.
 *
 * The real session views, connections, load queue and rail, over sockets this
 * file drops and brings back. Every order the rail is drawn in is recorded, so
 * a row that moves and moves back fails too.
 */
import React from 'react'
import { render, act } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'

jest.setTimeout(30000)   // whole pages are drawn, many times: slow on a busy computer

jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn(() => ({})) }))
jest.mock('../../src/components/SessionUI', () => ({ SessionUI: () => null }))
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: () => ({
    promptRef: { current: null }, announceToScreenReader: () => {}, routeAnnouncement: () => {}, currentModel: null,
    currentModelRef: { current: null }, setShouldScrollToTop: () => {}, resetTracking: () => {}
  })
}))

import { io } from 'socket.io-client'
import { SessionView } from '../../src/components/SessionView.jsx'
import { TreeView } from '../../src/components/TreeView.jsx'
import { buildRailItems } from '../../src/utils/railItems.js'
import { useServerConnections } from '../../src/hooks/useServerConnections.js'
import { __resetUnifiedSocketRegistry } from '../../src/hooks/useUnifiedSession.js'
import { loadQueue, stillLoading, useLoadStates } from '../../src/services/loadQueue.js'

const url = (server) => `http://${server}:3001`
const SERVERS = ['home-server', 'laptop', 'workstation']
const proj = (server, id, name) => ({
  project_id: id, name, composite_key: `${server}:${id}`, server_id: server, server_name: server, server_url: url(server), session_type: 'claude'
})
// Two on each server; by their last reply the servers are mixed in the top list.
const PROJECTS = SERVERS.flatMap(s => [proj(s, 'one', `${s} one`), proj(s, 'two', `${s} two`), proj(s, 'off', `${s} stopped`)])
const LAST_REPLY = Object.fromEntries(
  ['laptop:one', 'workstation:two', 'home-server:one', 'laptop:two', 'home-server:two', 'workstation:one'].map((k, i) => [k, 1000 - i]))

let runs      // composite key -> { working } while its session runs on its server
let sockets
let drawn     // every different order the rail was drawn in
let states    // the rail's state per session, as of the last render
let connections
let pinned    // the pinned sessions' keys, in their order

function makeSocket(target) {
  const on = {}
  const sock = {
    target, connected: false, active: true, io: { on: jest.fn(), off: jest.fn() },
    on: (event, fn) => { (on[event] = on[event] || []).push(fn) },
    off: (event, fn) => { on[event] = (on[event] || []).filter(f => f !== fn) },
    removeAllListeners: () => { for (const k of Object.keys(on)) delete on[k] },
    fire: (event, ...args) => { for (const fn of [...(on[event] || [])]) fn(...args) },
    connect: jest.fn(),
    disconnect: () => { if (!sock.connected) return; sock.connected = false; sock.fire('disconnect', 'io client disconnect') },
    emit: (event, data, ack) => {
      if (event === 'unified:check-resumable') queueMicrotask(() => ack?.({ resumable: false }))
      if (event !== 'unified:join-project') return
      queueMicrotask(() => {
        if (!sock.connected) return   // dropped before it answered
        const run = runs[data.project_id]
        ack(run ? { ok: true, running: true, session_id: `run-${data.project_id}`, working: run.working, buffered_events: [] } : { ok: true, running: false })
      })
    }
  }
  sockets.push(sock)
  // A server that is up takes the connection.
  if (!downNow.has(target.replace('/unified', ''))) queueMicrotask(() => act(() => { sock.connected = true; sock.fire('connect') }))
  return sock
}
let downNow

const seenLive = new Set()
function Page() {
  const conn = useServerConnections(url('home-server'), (key) => url(key.split(':')[0]))
  connections = conn
  const loadStates = useLoadStates()
  React.useEffect(() => { for (const s of SERVERS) conn.ensureConnection(url(s)) }, [])   // eslint-disable-line react-hooks/exhaustive-deps
  states = conn.allProjectStates
  const { items } = buildRailItems({
    projects: PROJECTS, allProjectStates: states, serverStatuses: conn.serverStatuses,
    serverStatus: Object.fromEntries(SERVERS.map(s => [url(s), { status: 'connected', server_id: s, server_name: s }])),
    enabledServers: SERVERS.map(s => ({ url: url(s), name: s })), activeSort: 'newest', pinned, loadStates, hasLoaded: loadQueue.hasLoaded,
    railLoaded: true, seenLive, railSnapshot: [], rememberedReply: LAST_REPLY, railNames: {},
    displayStatusOf: (k) => (states[k]?.sessionStatus === 'active' ? 'connected' : 'idle'), appVersion: 'test'
  })
  const order = items.map(i => `${i.label} <- ${i.parent_id ?? 'top'}`).join('\n')
  if (drawn[drawn.length - 1] !== order) drawn.push(order)
  return (
    <FluentProvider theme={webLightTheme}>
      <TreeView items={items} />
      {PROJECTS.map(p => <SessionView key={p.composite_key} projectId={p.composite_key} serverUrl={p.server_url} sessionType="claude"
        isVisible={false} updateProjectState={conn.updateProjectState} serverConnectionStatus={conn.serverStatuses[p.server_url]?.status} />)}
    </FluentProvider>
  )
}

// Each step rendered on its own, until no session waits for its answer.
const flush = async () => {
  for (let quiet = 0; quiet < 3;) {
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    quiet = Object.values(loadQueue.getSnapshot()).some(stillLoading) ? 0 : quiet + 1
  }
}
const of = (server) => sockets.filter(s => s.target.startsWith(url(server)))
const topList = () => drawn[drawn.length - 1].split('\n').filter(r => r.endsWith('<- top') && !SERVERS.some(s => r === `${s} <- top`)).map(r => r.replace(' <- top', ''))
const row = (key) => document.querySelector(`[data-fui-tree-item-value="${key}"]`)
const focused = () => document.activeElement?.getAttribute('data-fui-tree-item-value')

// The network goes: every socket to the server closes, and a first retry fails.
const drop = async (server) => {
  downNow.add(url(server))
  act(() => { for (const s of of(server)) { s.connected = false; s.fire('disconnect', 'transport close') } })
  await flush()
  act(() => { for (const s of of(server)) s.fire('connect_error', new Error('websocket error')) })
  await flush()
}
const restore = async (server) => {
  downNow.delete(url(server))
  act(() => { for (const s of of(server)) { s.connected = true; s.fire('connect') } })
  await flush()
}

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })
beforeEach(async () => {
  localStorage.clear()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'debug').mockImplementation(() => {})
  // Each row's tooltip asks on every drawing what scrolls around it, and jsdom walks all
  // style rules for the answer: half of this file's time. Nothing scrolls without a layout.
  jest.spyOn(window, 'getComputedStyle').mockReturnValue(document.createElement('div').style)
  sockets = []; pinned = []; drawn = []; downNow = new Set(); seenLive.clear()
  runs = Object.fromEntries(Object.keys(LAST_REPLY).map(k => [k, { working: false }]))
  __resetUnifiedSocketRegistry()
  io.mockImplementation(makeSocket)
})
let page
afterEach(async () => { page.unmount(); await flush(); loadQueue.abort(() => true); jest.restoreAllMocks() })
const open = async () => {
  page = render(<Page />)
  await flush()
  expect(topList()).toEqual(['laptop one', 'workstation two', 'home-server one', 'laptop two', 'home-server two', 'workstation one'])
  drawn = [drawn[drawn.length - 1]]
}

describe('servers drop and come back', () => {
  test.each([
    ['all three, back in the same order', SERVERS, SERVERS],
    ['all three, back in the opposite order', SERVERS, [...SERVERS].reverse()],
    ['all three, back in a third order', ['workstation', 'home-server', 'laptop'], ['laptop', 'workstation', 'home-server']],
    ['two of them', ['laptop', 'home-server'], ['home-server', 'laptop']]
  ])('%s: no row moves at any moment, and focus stays on its row', async (_, down, back) => {
    await open()
    act(() => { row('laptop:two').focus() })
    expect(focused()).toBe('laptop:two')
    for (const s of down) { await drop(s); expect(focused()).toBe('laptop:two') }
    for (const s of back) { await restore(s); expect(focused()).toBe('laptop:two') }
    expect(drawn).toHaveLength(1)
  })

  test('pinned sessions, running and stopped, keep their places and focus (#169)', async () => {
    pinned = ['workstation:off', 'laptop:two']
    page = render(<Page />)
    await flush()
    const order = ['workstation stopped', 'laptop two', 'laptop one', 'workstation two', 'home-server one', 'home-server two', 'workstation one']
    expect(topList()).toEqual(order)
    drawn = [drawn[drawn.length - 1]]
    act(() => { row('laptop:two').focus() })
    for (const s of SERVERS) { await drop(s); expect(focused()).toBe('laptop:two') }
    expect(row('laptop:two').getAttribute('aria-label')).toBe('Offline, laptop two, pinned')
    for (const s of SERVERS) { await restore(s); expect(focused()).toBe('laptop:two') }
    expect(row('laptop:two').getAttribute('aria-label')).toBe('Ready, laptop two, pinned')
    expect(drawn).toHaveLength(1)
  })

  test('a connection that drops again before every session has answered: no row moves', async () => {
    await open()
    await drop('laptop')
    act(() => { for (const s of of('laptop')) { s.connected = true; s.fire('connect') } })
    await drop('laptop')
    await restore('laptop')
    expect(drawn).toHaveLength(1)
  })

  test('a session that ran on this page and was stopped stays in its server\'s section', async () => {
    await open()
    delete runs['laptop:one']
    act(() => { for (const s of of('laptop')) s.fire('unified:session-ended', { session_id: 'run-laptop:one', stop_reason: 'user' }) })
    await flush()
    expect(topList()).not.toContain('laptop one')
    drawn = [drawn[drawn.length - 1]]
    await drop('laptop')
    await restore('laptop')
    expect(drawn).toHaveLength(1)
  })

  test('a session that ended while away moves once, when its server has said so', async () => {
    await open()
    await drop('laptop')
    await drop('workstation')
    delete runs['laptop:one']
    expect(drawn).toHaveLength(1)
    await restore('workstation')
    expect(drawn).toHaveLength(1)
    await restore('laptop')
    expect(drawn).toHaveLength(2)
    expect(topList()).toEqual(['workstation two', 'home-server one', 'laptop two', 'home-server two', 'workstation one'])
  })
})

describe('a reply cut off by the drop', () => {
  const replyStarts = async () => {
    runs['workstation:one'] = { working: true }
    act(() => { for (const s of of('workstation')) s.fire('unified:working', { session_id: 'run-workstation:one', working: true }) })
    await flush()
    expect(states['workstation:one'].isWorking).toBe(true)
  }

  test('gets no reply time and no unread mark, and goes on after the server is back', async () => {
    await open()
    await replyStarts()
    await drop('workstation')
    expect(states['workstation:one']).toMatchObject({ lastReplyTimestamp: null, hasUnreadResponse: false })
    await restore('workstation')
    expect(states['workstation:one']).toMatchObject({ lastReplyTimestamp: null, hasUnreadResponse: false, isWorking: true })
    expect(drawn).toHaveLength(1)
  })

  test('that finished while away is a new reply once the server has said so', async () => {
    await open()
    await replyStarts()
    await drop('workstation')
    runs['workstation:one'] = { working: false }
    expect(drawn).toHaveLength(1)
    await restore('workstation')
    expect(states['workstation:one'].hasUnreadResponse).toBe(true)
    expect(drawn).toHaveLength(2)
    expect(topList()[0]).toBe('workstation one')
  })
})

// The user's own choice in the server's menu, not a lost connection: as before.
test('Disconnect on a server still moves its sessions to its section', async () => {
  await open()
  act(() => { connections.disconnectServer(url('laptop')) })
  await flush()
  expect(topList()).toEqual(['workstation two', 'home-server one', 'home-server two', 'workstation one'])
})
