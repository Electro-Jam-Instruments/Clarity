/**
 * ONLY THE AGENTS A SERVER HAS ARE OFFERED (Brett, 2026-11-21: "assume ... you
 * don't know when someone will install, or which client or agent they want").
 *
 * No agent and no model is written into the page. The agent switch in the model
 * menu, and the rail's "Add project" dialog, are rendered for real here against
 * what a server answers at /api/agents and /api/models (the real services, a
 * stubbed network): a server with one agent, of any kind, works in full; one
 * with none says so plainly and makes nothing.
 */
import React from 'react'
import { render, screen, waitFor, cleanup, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The all-in-one barrel cannot load under this jest setup (see
// ModelSwitcher.escape.test.jsx); it is mapped to the real sub-packages used.
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-menu'),
  ...jest.requireActual('@fluentui/react-toolbar'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-dialog'),
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-field'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-text'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { ModelSwitcher } = require('../../src/components/toolbar/ModelSwitcher.jsx')
const { AddProjectDialog } = require('../../src/components/dialogs/AddProjectDialog.jsx')
const { loadAgents, __resetAgentsForTests } = require('../../src/services/agents.js')
const { loadModelCatalog, __resetModelCatalogForTests } = require('../../src/services/modelCatalog.js')
const { catalogOffering } = require('../fixtures/agentModelLists.js')

const SERVER = 'http://home-server:3001'
const SERVERS = [{ url: SERVER, name: 'home-server' }]
const ALL = ['claude', 'copilot', 'grok', 'codex']

let created

/** A server that has exactly these agents installed, as it answers the page. */
function serverWith(...present) {
  const agents = Object.fromEntries(ALL.map(t => [t, present.includes(t)
    ? { state: 'ready', detail: 'signed in' }
    : { state: 'missing', detail: `${t} is not installed` }]))
  created = []
  global.fetch = jest.fn(async (url, options = {}) => {
    const route = String(url).replace(SERVER, '')
    const json = (body) => ({ ok: true, status: 200, json: async () => body })
    if (route === '/api/agents') return json({ agents })
    if (route === '/api/reload-agents') return json({ success: true, agents })
    if (route === '/api/models') return json(catalogOffering(...present, ...(present.length ? [] : ['none'])))
    if (route === '/api/projects' && options.method === 'POST') {
      created.push(JSON.parse(options.body))
      return json({ success: true, project: { project_id: 'new' } })
    }
    throw new Error(`unexpected request: ${route}`)
  })
}

async function serverHasAnswered() {
  await act(async () => { await loadAgents(SERVER); await loadModelCatalog(SERVER) })
}

beforeEach(() => {
  __resetAgentsForTests()
  __resetModelCatalogForTests()
})
afterEach(() => {
  cleanup()
  delete global.fetch
})

// ---------------------------------------------------------------------------
// The agent switch in the model menu
// ---------------------------------------------------------------------------

const menus = () => [...document.querySelectorAll('[role="menu"]')]

/** Open the model menu, then its "Change agent" submenu; answer the agents listed in it. */
async function agentsOfferedInTheSwitch(sessionType, currentModel) {
  const user = userEvent.setup()
  render(
    <FluentProvider theme={webLightTheme}>
      <ModelSwitcher currentModel={currentModel} onModelChange={jest.fn()} sessionType={sessionType} serverUrl={SERVER} onProviderChange={jest.fn()} />
    </FluentProvider>
  )
  screen.getByRole('button', { name: /^Select model/ }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(menus()).toHaveLength(1))
  const door = [...menus()[0].querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'Change agent')
  door.focus()
  await user.keyboard('{ArrowRight}')
  await waitFor(() => expect(menus()).toHaveLength(2))
  const submenu = menus().find(m => !m.contains(door))
  return [...submenu.querySelectorAll(':scope > [role^="menuitem"]')]
    .map(i => i.textContent)
    .filter(text => text !== 'Refresh agent list')
}

describe('the agent switch offers only the agents this server has', () => {
  test('a server with Claude Code and Codex offers those two, and no other', async () => {
    serverWith('claude', 'codex')
    await serverHasAnswered()

    expect(await agentsOfferedInTheSwitch('claude', 'opus')).toEqual(['Claude Code', 'Codex'])
  })

  test('a server with only Grok offers Grok alone - Claude Code is not assumed', async () => {
    serverWith('grok')
    await serverHasAnswered()

    expect(await agentsOfferedInTheSwitch('grok', 'grok-4.6')).toEqual(['Grok'])
  })

  test('the agent a project is already set to stays listed even where it is not installed', async () => {
    serverWith('codex')
    await serverHasAnswered()

    expect(await agentsOfferedInTheSwitch('claude', null)).toEqual(['Claude Code', 'Codex'])
  })

  test('with no model list the model button still has a name', async () => {
    serverWith('codex')
    await serverHasAnswered()
    render(
      <FluentProvider theme={webLightTheme}>
        <ModelSwitcher currentModel={null} onModelChange={jest.fn()} sessionType="claude" serverUrl={SERVER} />
      </FluentProvider>
    )

    expect(screen.getByRole('button', { name: 'Select model' })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// "Add project" on the rail
// ---------------------------------------------------------------------------

async function openAddProject() {
  const onCreated = jest.fn()
  render(
    <FluentProvider theme={webLightTheme}>
      <AddProjectDialog open servers={SERVERS} serverUrl={SERVER} onCancel={jest.fn()} onCreated={onCreated} />
    </FluentProvider>
  )
  // The dialog asks the server itself; wait for both answers to land.
  await waitFor(() => expect(global.fetch.mock.calls.map(c => String(c[0]))).toEqual(expect.arrayContaining([`${SERVER}/api/agents`, `${SERVER}/api/models`])))
  await act(async () => {})
  return onCreated
}

async function nameItAndCreate(name) {
  fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), { target: { value: name } })
  fireEvent.click(screen.getByRole('button', { name: /^Create/ }))
}

describe('Add project makes the project on an agent this server has', () => {
  test('a server with only Codex: the project is a Codex project, offered Codex\'s own models', async () => {
    serverWith('codex')
    const onCreated = await openAddProject()

    // The toolbar's own model picker (Brett, 2026-12-22): one way to pick a model.
    expect(screen.getByRole('button', { name: /^Select model, current: GPT 6 Astra/ })).toBeInTheDocument()
    await nameItAndCreate('Song Sketch')

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    // No model was picked, so none is saved: the project follows Codex's own default.
    expect(created).toEqual([{ name: 'Song Sketch', directory: 'Song-Sketch', session_type: 'codex' }])
  })

  test('a server with Claude Code: its own default is shown, and a picked model is saved', async () => {
    serverWith('claude', 'grok')
    const onCreated = await openAddProject()

    const user = userEvent.setup()
    const model = screen.getByRole('button', { name: /^Select model, current: Default \(Claude Code chooses\)/ })
    model.focus()
    await user.keyboard('{Enter}')
    await user.click(await screen.findByRole('menuitemradio', { name: /^Sonnet 5\.5/ }))
    await nameItAndCreate('Song Sketch')

    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(created).toEqual([{ name: 'Song Sketch', directory: 'Song-Sketch', session_type: 'claude', model: 'sonnet' }])
  })

  // #71: the agents this server has, chosen as in the toolbar - Change agent, then its model.
  test('Change agent picks another agent this server has, and one of its models, in one pick', async () => {
    serverWith('claude', 'grok')
    const onCreated = await openAddProject()
    const user = userEvent.setup()

    screen.getByRole('button', { name: /^Select model/ }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(menus()).toHaveLength(1))
    const door = [...menus()[0].querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'Change agent')
    door.focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(menus()).toHaveLength(2))
    const grok = [...menus().find(m => !m.contains(door)).querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'Grok')
    grok.focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(menus()).toHaveLength(3))
    await user.click([...menus()[2].querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'Grok 4.5'))

    expect(await screen.findByRole('button', { name: /^Select model, current: Grok 4\.5/ })).toBeInTheDocument()
    await nameItAndCreate('Song Sketch')
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(created).toEqual([{ name: 'Song Sketch', directory: 'Song-Sketch', session_type: 'grok', model: 'grok-4.5' }])
  })

  test('a server with no agent says so plainly, looks again, and makes nothing', async () => {
    serverWith()
    await openAddProject()

    const words = 'No agent is installed on home-server. Install Claude Code, Copilot, Grok or Codex there, then open this again.'
    await waitFor(() => expect(screen.getByText(words)).toBeInTheDocument())
    // It asked the server to look again, so installing one and reopening is enough.
    expect(global.fetch.mock.calls.some(c => String(c[0]) === `${SERVER}/api/reload-agents`)).toBe(true)
    expect(screen.queryByRole('button', { name: /^Select model/ })).toBeNull()

    await nameItAndCreate('Song Sketch')

    expect(created).toEqual([])
    expect(screen.getByRole('alert')).toHaveTextContent(words)
  })
})
