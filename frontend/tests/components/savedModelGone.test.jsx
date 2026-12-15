/**
 * A PROJECT SAVED ON A MODEL ITS AGENT NO LONGER OFFERS HERE (2026-12-01): the
 * server starts it on Default and keeps the saved model. The page says so once
 * per project and saved model - when the list that lacks it arrives, at load or
 * from 'models-changed' - and shows it on the model button and in its menu.
 * Choosing a model clears it.
 *
 * Rendered for real against what a server answers (the real catalog service, a
 * stubbed network), as noModelsReason.test.jsx does.
 */
import React, { useState } from 'react'
import { render, screen, waitFor, cleanup, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The all-in-one barrel cannot load under this jest setup (see
// ModelSwitcher.escape.test.jsx); it is mapped to the real sub-packages used.
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-menu'),
  ...jest.requireActual('@fluentui/react-toolbar'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-button'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { announce } = require('../../src/services/liveRegion')
const { ModelSwitcher } = require('../../src/components/toolbar/ModelSwitcher.jsx')
const { loadModelCatalog, takeModelCatalog, offeredModel, __resetModelCatalogForTests } = require('../../src/services/modelCatalog.js')
const { catalogOffering } = require('../fixtures/agentModelLists.js')

const SERVER = 'http://home-server:3001'
const SAID = "PhotoSorter was saved on Claude Opus 5 1M, which Claude Code doesn't offer here now, so it is starting on Default. Choose a model to change it."

// Claude Code's list as it answered, with or without Opus 5.
function claudeCatalog({ withOpus5 }) {
  const catalog = catalogOffering('claude')
  if (!withOpus5) catalog.agents.claude.models = catalog.agents.claude.models.filter(m => m.id !== 'claude-opus-5')
  return catalog
}

async function serverAnswers(catalog) {
  global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => catalog }))
  await act(async () => { await loadModelCatalog(SERVER) })
}

// The session view's part: the saved model is what choosing one saves.
function Project({ projectId, saved }) {
  const [savedModel, setSavedModel] = useState(saved)
  return (
    <FluentProvider theme={webLightTheme}>
      <ModelSwitcher
        currentModel={offeredModel('claude', savedModel, SERVER)}
        onModelChange={setSavedModel}
        sessionType="claude"
        serverUrl={SERVER}
        projectId={projectId}
        projectName="PhotoSorter"
        savedModel={savedModel}
      />
    </FluentProvider>
  )
}

const said = () => announce.mock.calls.filter(c => c[0] === SAID)
const button = () => screen.getByRole('button', { name: /^Select model/ })
const menus = () => [...document.querySelectorAll('[role="menu"]')]

async function openModelMenu(user) {
  button().focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(menus()).toHaveLength(1))
  return menus()[0]
}

beforeEach(() => {
  __resetModelCatalogForTests()
  announce.mockClear()
})
afterEach(() => {
  cleanup()
  delete global.fetch
})

test('a saved model the list no longer has is said once, politely, and shown on the button and in the menu', async () => {
  await serverAnswers(claudeCatalog({ withOpus5: false }))
  const user = userEvent.setup()
  render(<Project projectId="srv:photosorter-1" saved="claude-opus-5[1m]" />)

  expect(said()).toHaveLength(1)
  expect(said()[0][1]).toBeUndefined()
  expect(button()).toHaveAttribute('aria-description', SAID)
  expect(button()).toHaveAttribute('title', SAID)
  const menu = await openModelMenu(user)
  expect(menu).toHaveTextContent(SAID)

  // Opening the menu again, or the same list arriving again, says nothing more.
  await user.keyboard('{Escape}')
  await openModelMenu(user)
  act(() => { takeModelCatalog(SERVER, claudeCatalog({ withOpus5: false })) })
  expect(said()).toHaveLength(1)
})

test('a saved model the list has says nothing and shows nothing', async () => {
  await serverAnswers(claudeCatalog({ withOpus5: true }))
  render(<Project projectId="srv:photosorter-2" saved="claude-opus-5[1m]" />)

  expect(announce.mock.calls.filter(c => /was saved on/.test(c[0]))).toHaveLength(0)
  expect(button()).not.toHaveAttribute('aria-description')
  expect(button()).toHaveAttribute('title', 'Select model')
})

test("'models-changed' bringing a list without the saved model says it once", async () => {
  await serverAnswers(claudeCatalog({ withOpus5: true }))
  render(<Project projectId="srv:photosorter-3" saved="claude-opus-5[1m]" />)
  expect(said()).toHaveLength(0)

  act(() => { takeModelCatalog(SERVER, claudeCatalog({ withOpus5: false })) })
  act(() => { takeModelCatalog(SERVER, claudeCatalog({ withOpus5: false })) })

  expect(said()).toHaveLength(1)
  expect(button()).toHaveAttribute('aria-description', SAID)
})

test('choosing a model clears it', async () => {
  await serverAnswers(claudeCatalog({ withOpus5: false }))
  const user = userEvent.setup()
  render(<Project projectId="srv:photosorter-4" saved="claude-opus-5[1m]" />)
  expect(button()).toHaveAttribute('aria-description', SAID)

  await openModelMenu(user)
  await user.click(screen.getByRole('menuitemradio', { name: 'Sonnet 5.5' }))

  expect(button()).not.toHaveAttribute('aria-description')
  expect(button()).toHaveAttribute('title', 'Select model')
  expect(said()).toHaveLength(1)
})
