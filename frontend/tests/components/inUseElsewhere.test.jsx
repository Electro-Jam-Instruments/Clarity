/**
 * A PROJECT IN USE ON ANOTHER CLARITY SERVER ON ITS MACHINE (rc20; Laptop
 * rc19: production on 3001 and a test server on 3009 share one projects folder).
 *
 * What this protects, for a screen-reader user above all:
 *   - the rail shows it BEFORE anyone tries: "In use on production, port 3001,
 *     Root Session" - the state first - with its own icon, never "Error", and
 *     the row stays inside its server's section;
 *   - the status line says the same words, and the model and effort controls
 *     stay reachable, disabled, saying "Running on production, port 3001:
 *     change it there.";
 *   - a send that would start a session asks first: in use elsewhere, the text
 *     stays in the box, nothing is sent, and the page says "<Project> is
 *     already running on Clarity production, port 3001. Stop it there first,
 *     or use it there." - a fact, not an error;
 *   - when another server took the folder after that check, the start's
 *     refusal does the same: nothing shown as sent, not an error.
 */
import React from 'react'
import { render, act, screen } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'
import { buildRailItems } from '../../src/utils/railItems.js'
import { EffortSwitcher } from '../../src/components/toolbar/EffortSwitcher.jsx'

let mockModelSwitcher = null
let mockEffortSwitcher = null
let mockStatusBar = null
jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('../../src/components/PromptEditor', () => {
  const R = require('react')
  return { __esModule: true, default: R.forwardRef(() => null) }
})
jest.mock('../../src/components/messages/UnifiedMessageDisplay', () => {
  const R = require('react')
  return { UnifiedMessageDisplay: R.forwardRef(() => null) }
})
jest.mock('../../src/components/toolbar/ModelSwitcher', () => ({ ModelSwitcher: (p) => { mockModelSwitcher = p; return null } }))
jest.mock('../../src/components/SessionStatusBar.jsx', () => ({ SessionStatusBar: (p) => { mockStatusBar = p; return null } }))
const { SessionUI } = require('../../src/components/SessionUI.jsx')

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const URL = 'http://laptop:3009'
const PROD_RUNS_IT = { project: 'Root Session', role: 'prod', port: 3001, server_name: 'laptop' }
const SENTENCE = 'Root Session is already running on Clarity production, port 3001. Stop it there first, or use it there.'
const CHANGE_IT_THERE = 'Running on production, port 3001: change it there.'
const project = (id, name, extra = {}) => ({ project_id: id, name, composite_key: `laptop:${id}`, server_id: 'laptop', server_name: 'laptop', server_url: URL, ...extra })

describe('the rail, before anyone tries', () => {
  const rail = (projects, states = {}) => {
    const { items } = buildRailItems({
      projects,
      allProjectStates: states,
      serverStatuses: { [URL]: { status: 'connected' } },
      serverStatus: { [URL]: { status: 'connected', server_id: 'laptop', server_name: 'laptop' } },
      enabledServers: [{ url: URL }], activeSort: 'newest', loadStates: {}, railLoaded: true,
      seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
      displayStatusOf: () => 'idle', appVersion: 'test'
    })
    return items
  }

  it('"In use on production, port 3001, Root Session": the state first, its own icon, inside its server section, never Error', () => {
    const items = rail([project('root-session', 'Root Session', { elsewhere: PROD_RUNS_IT }), project('other', 'Other')],
      { 'laptop:root-session': { sessionStatus: 'idle' } })
    const row = items.find(i => i.id === 'laptop:root-session')
    expect(row.connectionStatus).toBe('elsewhere')
    const header = items.find(i => i.type === 'server-header')
    expect(row.parent_id).toBe(header.id)

    const { container } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} /></FluentProvider>)
    const names = [...container.querySelectorAll('[role="treeitem"]')].map(e => e.getAttribute('aria-label'))
    expect(names).toEqual(['Active sessions, 0 sessions', 'Server laptop, connected, 2 sessions', 'In use on production, port 3001, Root Session', 'Other'])
    const el = [...container.querySelectorAll('[role="treeitem"]')].find(e => e.getAttribute('aria-label').endsWith('Root Session'))
    // Inside its section: a row of the server's group, not one drawn on its own above it.
    expect(el.closest('[role="group"]')).not.toBeNull()
    expect(el.getAttribute('aria-level')).toBe('2')
    const icon = el.querySelector('.tree-item-icon')
    expect(icon).not.toBeNull()
    expect(icon.classList.contains('tree-item-icon-error')).toBe(false)
  })

  it('free again (the list read after the event says no one runs it): its usual state', () => {
    const items = rail([project('root-session', 'Root Session', { elsewhere: null })], { 'laptop:root-session': { sessionStatus: 'idle' } })
    expect(items.find(i => i.id === 'laptop:root-session').connectionStatus).toBe('idle')
  })
})

describe('the session view', () => {
  const said = []
  const onSend = jest.fn()
  const view = (props = {}) => render(
    <FluentProvider theme={webLightTheme}>
      <SessionUI projectId="laptop:root-session" sessionName="Root Session" sessionType="claude" serverUrl={URL} serverProjectId="root-session"
        announceToScreenReader={(m) => said.push(m)} onSend={onSend} onEffortChange={() => {}} isConnected {...props} />
    </FluentProvider>
  )
  let asked
  beforeEach(() => {
    said.length = 0
    onSend.mockClear()
    asked = []
    global.fetch = jest.fn(async (url) => {
      asked.push(String(url))
      return { ok: true, status: 200, json: async () => ({ success: true, elsewhere: global.__elsewhere ?? null }) }
    })
    global.__elsewhere = null
  })

  it('the status line says where it runs, and its settings are changed there', () => {
    view({ elsewhere: PROD_RUNS_IT })
    expect(mockStatusBar.state).toBe('In use on production, port 3001')
    expect(mockModelSwitcher.lockedReason).toBe(CHANGE_IT_THERE)
    view({ elsewhere: null })
    expect(mockModelSwitcher.lockedReason).toBeNull()
  })

  it("controls follow the agent's capabilities: no model switcher or Stop when it cannot do them", () => {
    mockModelSwitcher = null
    view({ hasLiveSession: true, canChangeModel: false, canStop: false })
    expect(mockModelSwitcher).toBeNull()
    expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull()
    view({ hasLiveSession: true })
    expect(mockModelSwitcher).not.toBeNull()
    expect(screen.getByRole('button', { name: /^Stop/ })).toBeTruthy()
  })

  it('a send that would start a session asks first; in use elsewhere: nothing is taken, the sentence is said, not an error', async () => {
    global.__elsewhere = PROD_RUNS_IT
    view({ hasLiveSession: false })
    const send = screen.getByRole('button', { name: /^Send/ })
    await act(async () => { send.click(); await new Promise(r => setTimeout(r, 0)) })
    expect(asked).toEqual([`${URL}/api/projects/root-session/elsewhere`])
    expect(onSend).not.toHaveBeenCalled()
    expect(said).toEqual([SENTENCE])
  })

  it('free: the send goes on as always; a live session here is never asked', async () => {
    view({ hasLiveSession: false })
    await act(async () => { screen.getByRole('button', { name: /^Send/ }).click(); await new Promise(r => setTimeout(r, 0)) })
    expect(onSend).toHaveBeenCalledWith(true)
    expect(said).toEqual([])
    onSend.mockClear()
    asked.length = 0
    view({ hasLiveSession: true })
    await act(async () => { screen.getAllByRole('button', { name: /^Send/ }).pop().click(); await new Promise(r => setTimeout(r, 0)) })
    expect(asked).toEqual([])
    expect(onSend).toHaveBeenCalled()
  })
})

describe('the effort control of a project run elsewhere', () => {
  it('stays reachable, says why, and does not open', () => {
    render(<FluentProvider theme={webLightTheme}><EffortSwitcher currentEffort="medium" onEffortChange={jest.fn()} lockedReason={CHANGE_IT_THERE} sessionType="claude" serverUrl={URL} /></FluentProvider>)
    const button = screen.getByRole('button', { name: /^Select effort/ })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.disabled).toBe(false)   // reachable by Tab
    expect(button.getAttribute('aria-description')).toBe(CHANGE_IT_THERE)
    act(() => { button.click() })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
