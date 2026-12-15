/**
 * THE MODEL MENU SAYS WHAT DEFAULT IS REALLY RUNNING. The checked Default
 * of a session answering with Sonnet 5.5 reads "Default, now Sonnet 5.5, 1M
 * context", and so does the model button's name; with nothing known it claims
 * no model; a session on Opus 5.5 by name is unchanged. Real Fluent menus.
 */
import React from 'react'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The barrel cannot load under this jest setup (ModelSwitcher.escape.test.jsx).
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-menu'),
  ...jest.requireActual('@fluentui/react-toolbar'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { ModelSwitcher } = require('../../src/components/toolbar/ModelSwitcher.jsx')
const { loadModelCatalog, __resetModelCatalogForTests } = require('../../src/services/modelCatalog.js')

// Claude Code's list as the server gives it (liveQuery.js parseClaudeModels).
const entry = (id, name, modelName, resolved) => ({ id, name: `${name}, 1M context`, short_name: `${name}, 1M context`, model_name: modelName, resolved_model: resolved, context_window: 1000000 })
const CLAUDE = [
  entry('default', 'Default (Claude Code chooses)', 'Default', 'claude-opus-5-5'),
  entry('opus', 'Opus 5.5', 'Opus 5.5', 'claude-opus-5-5'),
  entry('sonnet', 'Sonnet 5.5', 'Sonnet 5.5', 'claude-sonnet-5-5')
]

beforeEach(async () => {
  __resetModelCatalogForTests()
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ agents: { claude: { models: CLAUDE, default_model: 'default', source: 'live-query' } } }) }))
  await loadModelCatalog()
})
afterEach(cleanup)

async function openMenu(props) {
  render(
    <FluentProvider theme={webLightTheme}>
      <ModelSwitcher onModelChange={jest.fn()} sessionType="claude" {...props} />
    </FluentProvider>
  )
  const button = screen.getByRole('button', { name: /^Select model/ })
  await userEvent.setup().click(button)
  await waitFor(() => expect(screen.getAllByRole('menuitemradio').length).toBe(3))
  return {
    buttonName: button.getAttribute('aria-label'),
    items: screen.getAllByRole('menuitemradio').map(i => i.textContent),
    checked: screen.getAllByRole('menuitemradio').filter(i => i.getAttribute('aria-checked') === 'true').map(i => i.textContent)
  }
}

test("a 'default' session answering with Sonnet 5.5: the checked Default and the button say so", async () => {
  const menu = await openMenu({ currentModel: 'default', answeringModel: 'claude-sonnet-5-5' })
  expect(menu.buttonName).toBe('Select model, current: Default, now Sonnet 5.5, 1M context')
  expect(menu.checked).toEqual(['Default, now Sonnet 5.5, 1M context'])
  expect(menu.items).toEqual(['Default, now Sonnet 5.5, 1M context', 'Opus 5.5, 1M context', 'Sonnet 5.5, 1M context'])
})

test('nothing known yet: Default claims no model', async () => {
  const menu = await openMenu({ currentModel: 'default' })
  expect(menu.buttonName).toBe('Select model, current: Default (Claude Code chooses), 1M context')
  expect(menu.checked).toEqual(['Default (Claude Code chooses), 1M context'])
})

test('a session on Opus 5.5 by name is unchanged', async () => {
  const menu = await openMenu({ currentModel: 'opus' })
  expect(menu.buttonName).toBe('Select model, current: Opus 5.5, 1M context')
  expect(menu.items).toEqual(['Default (Claude Code chooses), 1M context', 'Opus 5.5, 1M context', 'Sonnet 5.5, 1M context'])
})
