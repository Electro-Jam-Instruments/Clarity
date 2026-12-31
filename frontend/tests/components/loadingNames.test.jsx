/**
 * WHILE SESSIONS LOAD, EACH PLACE SAYS SO (Brett, 2026-11-17). A rail row's
 * name carries its load state before its name ("Connecting, Alpha",
 * "Connecting, getting messages, Alpha"), then its usual state; a server still being tried whose
 * last attempt failed says "not answering". The session on screen: its prompt
 * box is named "Message <name>, loading" and stays typeable, its one list row
 * says "Loading recent messages", and a send before it is ready is held, said
 * "queued, will send when connected", and goes once it is ready.
 */
import React from 'react'
import { render, act, fireEvent, screen } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'
import { buildRailItems } from '../../src/utils/railItems.js'
import { loadQueue } from '../../src/services/loadQueue.js'

let mockEditor = null
let mockList = null
jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('../../src/components/PromptEditor', () => {
  const R = require('react')
  return { __esModule: true, default: R.forwardRef((p, ref) => { mockEditor = p; return null }) }
})
jest.mock('../../src/components/messages/UnifiedMessageDisplay', () => {
  const R = require('react')
  return { UnifiedMessageDisplay: R.forwardRef((p, ref) => { mockList = p; return null }) }
})
jest.mock('../../src/components/toolbar/ModelSwitcher', () => ({ ModelSwitcher: () => null }))
jest.mock('../../src/components/toolbar/EffortSwitcher', () => ({ EffortSwitcher: () => null }))
jest.mock('../../src/components/SessionStatusBar.jsx', () => ({ SessionStatusBar: () => null }))
const { SessionUI } = require('../../src/components/SessionUI.jsx')

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

const URL = 'http://workstation'
const proj = (id, name) => ({ project_id: id, name, composite_key: `workstation:${id}`, server_id: 'workstation', server_name: 'WORKSTATION', server_url: URL })

function railNames({ loadStates, socketStatus = 'connected', projects = [proj('a', 'Alpha'), proj('b', 'Beta'), proj('c', 'Gamma')], railSnapshot = [], listedServers = new Set() }) {
  const { items } = buildRailItems({
    projects,
    allProjectStates: { 'workstation:a': { sessionStatus: 'active', status_known: true }, 'workstation:b': { sessionStatus: 'idle' }, 'workstation:c': { sessionStatus: 'idle' } },
    serverStatuses: { [URL]: { status: socketStatus } },
    serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION' } },
    enabledServers: [{ url: URL }], activeSort: 'newest', loadStates, railLoaded: true, listedServers,
    seenLive: new Set(), railSnapshot, rememberedReply: {}, railNames: {},
    displayStatusOf: (k) => (k === 'workstation:a' ? 'connected' : 'idle'), appVersion: 'test'
  })
  const { container, unmount } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} /></FluentProvider>)
  const names = [...container.querySelectorAll('[role="treeitem"]')].map(e => e.getAttribute('aria-label'))
  unmount()
  return names
}

describe('rail names while sessions load', () => {
  test('each row says its load state before its name, then its usual state once loaded', () => {
    expect(railNames({ loadStates: { 'workstation:a': 'loading', 'workstation:b': 'connecting' } })).toEqual([
      'Active sessions, 1 session',
      'Connecting, getting messages, Alpha',
      'Server WORKSTATION, connected, 2 sessions',
      'Connecting, Beta',
      'Gamma'
    ])
    expect(railNames({ loadStates: {} })).toEqual(['Active sessions, 1 session', 'Ready, Alpha', 'Server WORKSTATION, connected, 2 sessions', 'Beta', 'Gamma'])
    // A join answered with a failure: Error, not Connecting for good.
    expect(railNames({ loadStates: { 'workstation:b': 'error' } })).toContain('Error, Beta')
  })

  test("a row from last time's list, its server not yet answered, says Connecting", () => {
    const snap = { composite_key: 'workstation:z', project_id: 'z', name: 'Zeta', server_url: URL, server_id: 'workstation' }
    expect(railNames({ loadStates: {}, projects: [], railSnapshot: [snap] })).toContain('Connecting, Zeta')
  })

  // Issue 158: archived or removed elsewhere, it said Connecting for good.
  test("a row from last time's list leaves once its server has answered without it", () => {
    const snap = { composite_key: 'workstation:z', project_id: 'z', name: 'Zeta', server_url: URL, server_id: 'workstation' }
    const listedServers = new Set([URL])
    expect(railNames({ loadStates: {}, railSnapshot: [snap], listedServers }).join()).not.toContain('Zeta')
    // A server with no projects left has answered too.
    expect(railNames({ loadStates: {}, projects: [], railSnapshot: [snap], listedServers }).join()).not.toContain('Zeta')
    // Another server's list says nothing about it.
    const other = { ...proj('d', 'Delta'), server_url: 'http://laptop' }
    expect(railNames({ loadStates: {}, projects: [other], railSnapshot: [snap], listedServers: new Set(['http://laptop']) })).toContain('Connecting, Zeta')
  })

  test("a server row's description reads the tooltip lines its name does not already say", () => {
    const { items } = buildRailItems({
      projects: [proj('a', 'Alpha'), proj('b', 'Beta')],
      allProjectStates: { 'workstation:a': { sessionStatus: 'active', status_known: true }, 'workstation:b': { sessionStatus: 'idle' } },
      serverStatuses: { [URL]: { status: 'connected' } },
      serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION', version: '0.8.21-beta' } },
      enabledServers: [{ url: URL }], activeSort: 'newest', loadStates: {}, railLoaded: true,
      seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
      displayStatusOf: (k) => (k === 'workstation:a' ? 'connected' : 'idle'), appVersion: '0.8.22-beta'
    })
    const { container, unmount } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} /></FluentProvider>)
    const row = [...container.querySelectorAll('[role="treeitem"]')].find(e => (e.getAttribute('aria-label') || '').startsWith('Server '))
    const described = container.querySelector(`[id="${row.getAttribute('aria-describedby')}"]`)
    const words = described && described.textContent
    unmount()
    expect(words).toContain('Version: 0.8.21-beta (this app 0.8.22-beta)')
    expect(words).not.toContain('Server: WORKSTATION')
  })

  test('a server still being tried says connecting, or not answering when its last attempt failed', () => {
    const server = (names) => names.find(n => n.startsWith('Server '))
    expect(server(railNames({ loadStates: {}, socketStatus: 'reconnecting' }))).toBe('Server WORKSTATION, connecting, 2 sessions')
    expect(server(railNames({ loadStates: {}, socketStatus: 'error' }))).toBe('Server WORKSTATION, not answering, 2 sessions')
  })
})

describe('the session on screen while it loads', () => {
  const view = (onSend, announce) => (
    <FluentProvider theme={webLightTheme}>
      <SessionUI projectId="workstation:v" sessionName="Crash Lab" sessionType="claude" messages={[]}
        promptRef={{ current: null }} messageListRef={{ current: null }}
        announceToScreenReader={announce} onSend={onSend} />
    </FluentProvider>
  )

  test('box named "Message <name>, loading", typeable; the list says what is coming; then as usual', async () => {
    let run = null
    loadQueue.request('workstation:v', {}, () => { run = true })
    const { rerender } = render(view(jest.fn(), jest.fn()))
    await flush()
    expect(run).toBe(true)
    expect(mockEditor.ariaLabel).toBe('Message Crash Lab, loading')
    expect(mockEditor.disabled).toBe(false)
    expect(mockList.emptyText).toBe('Loading recent messages')
    act(() => { loadQueue.finish('workstation:v') })
    rerender(view(jest.fn(), jest.fn()))
    // Loaded, the box is named for its session (Brett, 2026-12-22).
    expect(mockEditor.ariaLabel).toBe('Crash Lab')
    expect(mockList.emptyText).toBeUndefined()
  })

  test('a send before it is ready is held and said, then sent once it is ready', async () => {
    const onSend = jest.fn()
    const announce = jest.fn()
    loadQueue.request('workstation:v', {}, () => {})
    render(view(onSend, announce))
    await flush()
    act(() => { mockEditor.onSend() })
    expect(onSend).not.toHaveBeenCalled()
    expect(announce).toHaveBeenCalledWith('queued, will send when connected')
    act(() => { loadQueue.finish('workstation:v') })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith(true)
  })

  test('the toolbar Send button is held the same way as Ctrl+Enter', async () => {
    const onSend = jest.fn()
    const announce = jest.fn()
    loadQueue.request('workstation:v', {}, () => {})
    render(view(onSend, announce))
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).not.toHaveBeenCalled()
    expect(announce).toHaveBeenCalledWith('queued, will send when connected')
    act(() => { loadQueue.finish('workstation:v') })
    expect(onSend).toHaveBeenCalledTimes(1)
  })
})
