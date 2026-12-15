/**
 * CREATE A PROJECT HERE from the app: a GitHub repo fills in the name and
 * folder; the request carries the repo and the chosen agent; only agents the
 * chosen server can run are offered; the server's refusal is shown and said.
 * No agent is assumed (2026-11-21): the one sent is one that server has, and a
 * server with none is told so, with nothing made.
 */
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-checkbox'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-theme')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
// What the chosen server has installed. The service that asks it is its own
// suite (tests/services/agents.test.js); its words for "none" are the real ones.
let mockInstalled = ['claude', 'copilot', 'grok']
jest.mock('../../src/services/agents.js', () => ({
  loadAgentsForNewProject: jest.fn(async () => {}),
  subscribeToAgents: jest.fn(() => () => {}),
  offerableAgents: jest.fn(() => mockInstalled),
  noAgentMessage: jest.requireActual('../../src/services/agents.js').noAgentMessage
}))
// The chosen agent's models, for the "no models, and why" line under Agent. That
// is its own suite (tests/components/noModelsReason.test.jsx); here every agent
// offers models, so nothing is said.
jest.mock('../../src/services/modelCatalog.js', () => ({
  loadModelCatalog: jest.fn(async () => null),
  subscribeToModelCatalog: jest.fn(() => () => {}),
  noModelsReason: jest.fn(() => null)
}))

const { announce } = require('../../src/services/liveRegion')
const { AddProjectForm } = require('../../src/components/Settings/AddProjectForm.jsx')

const SERVERS = [{ url: 'http://home-server:3001', server_id: 'home-server', server_name: 'home-server' }]

beforeEach(() => {
  jest.clearAllMocks()
  require('../../src/services/modelCatalog.js').noModelsReason.mockImplementation(() => null)
  mockInstalled = ['claude', 'copilot', 'grok']
})

it('a repo fills in name and folder, and the request carries the repo and the agent', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, project: { project_id: 'clarity-demo' } }) }))
  const onCreated = jest.fn()
  render(<AddProjectForm servers={SERVERS} onProjectCreated={onCreated} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Project' }))
  fireEvent.change(screen.getByLabelText('From a GitHub repo (optional)'), { target: { value: 'https://github.com/Electro-Jam-Instruments/clarity-demo.git' } })
  expect(screen.getByLabelText('Project Name')).toHaveValue('clarity-demo')
  expect(screen.getByLabelText('Directory Name')).toHaveValue('clarity-demo')

  fireEvent.click(screen.getByRole('combobox', { name: 'Agent' }))
  expect(screen.queryByRole('option', { name: 'Codex' })).toBeNull()   // this server cannot run it
  fireEvent.click(screen.getByRole('option', { name: 'Grok' }))

  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  await waitFor(() => expect(onCreated).toHaveBeenCalled())
  const body = JSON.parse(global.fetch.mock.calls[0][1].body)
  expect(body).toMatchObject({ name: 'clarity-demo', directory: 'clarity-demo', repo: 'https://github.com/Electro-Jam-Instruments/clarity-demo.git', session_type: 'grok' })
  expect(announce).toHaveBeenCalledWith(expect.stringMatching(/^Cloning https:\/\/github\.com\/Electro-Jam-Instruments\/clarity-demo\.git/))
})

it('an agent with no models here says why, with the agent choice (review H2)', () => {
  const { noModelsReason } = require('../../src/services/modelCatalog.js')
  noModelsReason.mockImplementation((type) => (type === 'claude' ? 'No models: Claude Code did not answer in 30 seconds' : null))
  render(<AddProjectForm servers={SERVERS} onProjectCreated={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Project' }))

  expect(screen.getByText('No models: Claude Code did not answer in 30 seconds')).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Agent' })).toHaveAccessibleDescription('No models: Claude Code did not answer in 30 seconds')
})

it('an empty-folder project sends no repo, and the first agent this server has', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, project: { project_id: 'x' } }) }))
  render(<AddProjectForm servers={SERVERS} onProjectCreated={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Project' }))
  fireEvent.change(screen.getByLabelText('Project Name'), { target: { value: 'Plain Thing' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  const body = JSON.parse(global.fetch.mock.calls[0][1].body)
  expect(body).toEqual({ name: 'Plain Thing', directory: 'Plain-Thing', chrome: false, session_type: 'claude' })
})

it('a server with only Codex makes a Codex project - Claude Code is not assumed', async () => {
  mockInstalled = ['codex']
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ success: true, project: { project_id: 'x' } }) }))
  render(<AddProjectForm servers={SERVERS} onProjectCreated={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Project' }))
  expect(screen.getByRole('combobox', { name: 'Agent' })).toHaveValue('Codex')
  fireEvent.change(screen.getByLabelText('Project Name'), { target: { value: 'Plain Thing' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  expect(JSON.parse(global.fetch.mock.calls[0][1].body).session_type).toBe('codex')
})

it('a server with no agent: nothing is made, and it says why', async () => {
  mockInstalled = []
  global.fetch = jest.fn()
  render(<AddProjectForm servers={SERVERS} onProjectCreated={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Project' }))
  fireEvent.change(screen.getByLabelText('Project Name'), { target: { value: 'Plain Thing' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  const words = 'No agent is installed on home-server. Install Claude Code, Copilot, Grok or Codex there, then open this again.'
  await waitFor(() => expect(screen.getByText(words)).toBeInTheDocument())
  expect(announce).toHaveBeenCalledWith(`Error: ${words}`)
  expect(global.fetch).not.toHaveBeenCalled()
})

it('the server\'s refusal is shown and said', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ success: false, error: 'repo_not_allowed', message: 'This server only clones repos owned by: Electro-Jam-Instruments' }) }))
  render(<AddProjectForm servers={SERVERS} onProjectCreated={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add Project' }))
  fireEvent.change(screen.getByLabelText('From a GitHub repo (optional)'), { target: { value: 'someone/payload' } })
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  // Shown on screen, and said once through the one live region (no second alert region).
  await waitFor(() => expect(screen.getByText(/only clones repos owned by: Electro-Jam-Instruments/)).toBeInTheDocument())
  expect(document.querySelector('[role="alert"]')).toBeNull()
  expect(announce).toHaveBeenLastCalledWith('Error: This server only clones repos owned by: Electro-Jam-Instruments')
})
