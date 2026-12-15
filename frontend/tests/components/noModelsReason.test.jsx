/**
 * WHY AN AGENT OFFERS NO MODELS IS SAID, where the agent is (review H2): the
 * server's own reason - not installed, not signed in, did not answer - in the
 * model menu, in the agent switch and in Add project. It is said once when it is
 * first known, not on every open of the menu.
 *
 * Rendered for real against what a server answers at /api/agents and /api/models
 * (the real services, a stubbed network), as onlyPresentAgents.test.jsx does.
 */
import React from 'react'
import { render, screen, waitFor, cleanup, act } from '@testing-library/react'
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
const { announce } = require('../../src/services/liveRegion')
const { ModelSwitcher } = require('../../src/components/toolbar/ModelSwitcher.jsx')
const { AddProjectDialog } = require('../../src/components/dialogs/AddProjectDialog.jsx')
const { loadAgents, __resetAgentsForTests } = require('../../src/services/agents.js')
const { loadModelCatalog, __resetModelCatalogForTests } = require('../../src/services/modelCatalog.js')
const { catalogOffering } = require('../fixtures/agentModelLists.js')

const SERVER = 'http://home-server:3001'

/**
 * A server where Claude Code is installed and answers, and Codex is installed
 * but its query failed with `codexReason`; Copilot and Grok are not installed.
 */
function serverWhereCodexSaid(codexReason) {
  const agents = {
    claude: { state: 'ready', detail: 'signed in' },
    codex: { state: 'ready', detail: 'signed in' },
    copilot: { state: 'missing', detail: 'Copilot is not installed' },
    grok: { state: 'missing', detail: 'Grok CLI is not installed' }
  }
  const catalog = catalogOffering('claude')
  catalog.agents.codex = { models: [], default_model: null, source: 'none', reason: codexReason }
  global.fetch = jest.fn(async (url) => {
    const route = String(url).replace(SERVER, '')
    const json = (body) => ({ ok: true, status: 200, json: async () => body })
    if (route === '/api/agents') return json({ agents })
    if (route === '/api/models') return json(catalog)
    if (route === '/api/reload-models') return json({ success: true, catalog })
    throw new Error(`unexpected request: ${route}`)
  })
}

async function serverHasAnswered() {
  await act(async () => { await loadAgents(SERVER); await loadModelCatalog(SERVER) })
}

const menus = () => [...document.querySelectorAll('[role="menu"]')]

function renderSwitcher(sessionType) {
  return render(
    <FluentProvider theme={webLightTheme}>
      <ModelSwitcher currentModel={null} onModelChange={jest.fn()} sessionType={sessionType} serverUrl={SERVER} onProviderChange={jest.fn()} />
    </FluentProvider>
  )
}

async function openModelMenu(user) {
  screen.getByRole('button', { name: /^Select model/ }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(menus()).toHaveLength(1))
  return menus()[0]
}

beforeEach(() => {
  __resetAgentsForTests()
  __resetModelCatalogForTests()
  announce.mockClear()
})
afterEach(() => {
  cleanup()
  delete global.fetch
})

describe('the model menu of an agent with no models says why', () => {
  test('a session not on screen says nothing; it says it once when it is shown', async () => {
    serverWhereCodexSaid('Codex is not signed in, said only on screen')
    await serverHasAnswered()
    const words = 'No models: Codex is not signed in, said only on screen'
    const switcher = (isVisible) => (
      <FluentProvider theme={webLightTheme}>
        <ModelSwitcher currentModel={null} onModelChange={jest.fn()} sessionType="codex" serverUrl={SERVER} onProviderChange={jest.fn()} isVisible={isVisible} />
      </FluentProvider>
    )
    const { rerender } = render(switcher(false))
    expect(announce.mock.calls.filter(c => c[0] === words)).toHaveLength(0)
    rerender(switcher(true))
    expect(announce.mock.calls.filter(c => c[0] === words)).toHaveLength(1)
    rerender(switcher(false))
    rerender(switcher(true))
    expect(announce.mock.calls.filter(c => c[0] === words)).toHaveLength(1)
  })

  test('where the models would be, and said once - not again on opening the menu', async () => {
    serverWhereCodexSaid('Codex did not answer: codex-acp timed out after 10000ms')
    await serverHasAnswered()
    const user = userEvent.setup()
    renderSwitcher('codex')

    const words = 'No models: Codex did not answer: codex-acp timed out after 10000ms'
    expect(announce.mock.calls.filter(c => c[0] === words)).toHaveLength(1)

    const menu = await openModelMenu(user)
    expect(menu).toHaveTextContent(words)
    // Opening lands on a choice, not on the reason, so it is not read on every open.
    expect(document.activeElement.textContent).not.toBe(words)
    await user.keyboard('{Escape}')
    await openModelMenu(user)
    expect(announce.mock.calls.filter(c => c[0] === words)).toHaveLength(1)
  })

  test('refreshing says the reason, not "0 models"', async () => {
    serverWhereCodexSaid('Codex is not signed in')
    await serverHasAnswered()
    const user = userEvent.setup()
    renderSwitcher('codex')

    const menu = await openModelMenu(user)
    await user.click([...menu.querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'Refresh model list'))

    await waitFor(() => expect(announce).toHaveBeenCalledWith('model list refreshed. No models: Codex is not signed in', { assertive: true }))
  })

  test('an agent that offers models says nothing of the kind', async () => {
    serverWhereCodexSaid('Codex is not signed in')
    await serverHasAnswered()
    renderSwitcher('claude')

    expect(announce.mock.calls.some(c => /^No models/.test(c[0]))).toBe(false)
  })
})

describe('the agent switch says why an agent this server has offers no models', () => {
  test('in that agent\'s own list, where its models would be', async () => {
    serverWhereCodexSaid('Codex is not signed in')
    await serverHasAnswered()
    const user = userEvent.setup()
    renderSwitcher('claude')

    const menu = await openModelMenu(user)
    const door = [...menu.querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'Change agent')
    door.focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(menus()).toHaveLength(2))
    const agentsMenu = menus().find(m => !m.contains(door))
    const codex = [...agentsMenu.querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'Codex')
    codex.focus()
    await user.keyboard('{ArrowRight}')
    await waitFor(() => expect(menus()).toHaveLength(3))

    const codexMenu = menus().find(m => !m.contains(door) && !m.contains(codex))
    const reason = [...codexMenu.querySelectorAll('[role="menuitem"]')].find(i => i.textContent === 'No models: Codex is not signed in')
    expect(reason).toBeTruthy()
    expect(reason).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('Add project says why the agent offers no models', () => {
  test('where the model choice would be, and with the Create button', async () => {
    serverWhereCodexSaid('Codex is not signed in')
    // Only Codex here, so the dialog's agent is Codex.
    global.fetch = ((inner) => jest.fn(async (url, options) => {
      const res = await inner(url, options)
      if (String(url).endsWith('/api/agents')) {
        const { agents } = await res.json()
        agents.claude = { state: 'missing', detail: 'Claude Code is not installed' }
        return { ok: true, status: 200, json: async () => ({ agents }) }
      }
      return res
    }))(global.fetch)
    render(
      <FluentProvider theme={webLightTheme}>
        <AddProjectDialog open servers={[{ url: SERVER, name: 'home-server' }]} serverUrl={SERVER} onCancel={jest.fn()} onCreated={jest.fn()} />
      </FluentProvider>
    )

    const words = 'No models: Codex is not signed in'
    await waitFor(() => expect(screen.getByText(words)).toBeInTheDocument())
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull()
    expect(screen.getByRole('button', { name: /^Create/ })).toHaveAccessibleDescription(words)
  })
})
