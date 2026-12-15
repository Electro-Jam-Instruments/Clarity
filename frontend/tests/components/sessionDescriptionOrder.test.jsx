/**
 * ONE ORDER FOR EVERY SESSION DESCRIPTION. The rail
 * row's name, its tooltip and the status sentence (Ctrl+Alt+I) say a
 * session's parts in the same order: the error and its short reason, the
 * state, the name (a group's lead with its summary), the sub-agents running -
 * then each place's details (the rail: server, repo, branch; the sentence:
 * agent, model, context). And the sub-agents are said in every state, not only
 * Ready: a send, a reply or a notification starting a turn hid them.
 */

import React from 'react'
import { render, act, screen } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'
import { statusSentence, sessionDescription } from '../../src/utils/sessionStatus.js'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })
afterEach(() => localStorage.clear())

const SERVER = { id: 'server-workstation', label: 'WORKSTATION', type: 'server-header', status: 'connected', serverUrl: 'http://workstation' }
const session = (extra) => ({ id: 'workstation:a', label: 'RecipeBook', parent_id: 'server-workstation', type: 'cli-session', server_name: 'WORKSTATION', gitRepo: 'recipebook', gitBranch: 'main', ...extra })

// The row's name, its description and its tooltip.
function rail(items) {
  const { container, unmount } = render(<FluentProvider theme={webLightTheme}><TreeView items={[SERVER, ...items]} /></FluentProvider>)
  const row = container.querySelector('[id="treeitem-workstation:a"]')
  const describedBy = row.getAttribute('aria-describedby')
  const description = describedBy ? document.getElementById(describedBy)?.textContent : null
  act(() => { row.focus() })
  const tip = screen.getByRole('tooltip').textContent
  const name = row.getAttribute('aria-label')
  unmount()
  return { name, description, tip }
}

// The status sentence for the same session (as SessionUI gives it).
const sentence = (extra) => statusSentence({ agentName: 'Claude Code', model_name: 'Claude Opus 5.5', usage: { used: 80000, size: 200000 }, name: 'RecipeBook', ...extra })
const DETAILS = 'Claude Code, Claude Opus 5.5, context 40 percent, 80k of 200k tokens'

describe('one order: the rail row, its tooltip and the status sentence agree', () => {
  test('working with a sub-agent running', () => {
    const r = rail([session({ connectionStatus: 'working', background_agents: 1 })])
    expect(r.name).toBe('Working, RecipeBook, 1 sub-agent running')
    expect(r.description).toBe('WORKSTATION, recipebook, main')
    expect(r.tip).toBe('Working, RecipeBook, 1 sub-agent running\nServer: WORKSTATION\nRepo: recipebook\nBranch: main')
    expect(sentence({ state: 'Working', subAgents: 1 })).toBe(`Working, RecipeBook, 1 sub-agent running, ${DETAILS}`)
  })

  test('ready with two sub-agents; ready with none', () => {
    expect(rail([session({ connectionStatus: 'connected', background_agents: 2 })]).name).toBe('Ready, RecipeBook, 2 sub-agents running')
    expect(sentence({ state: 'Ready', subAgents: 2 })).toBe(`Ready, RecipeBook, 2 sub-agents running, ${DETAILS}`)
    expect(rail([session({ connectionStatus: 'connected' })]).name).toBe('Ready, RecipeBook')
    expect(sentence({ state: 'Ready' })).toBe(`Ready, RecipeBook, ${DETAILS}`)
  })

  test('the sub-agents are said in every state, not only Ready', () => {
    for (const [connectionStatus, word] of [['working', 'Working'], ['compacting', 'Compacting'], ['disconnected', 'Disconnected, session running'], ['offline', 'Offline']]) {
      expect(rail([session({ connectionStatus, background_agents: 1 })]).name).toBe(`${word}, RecipeBook, 1 sub-agent running`)
    }
  })

  test('an error leads, with its short reason; its full text is the description and in the tooltip', () => {
    const error = 'The folder was not found. Check the path in the project settings.'
    const r = rail([session({ connectionStatus: 'error', errorMessage: error, background_agents: 1 })])
    expect(r.name).toBe('Error: The folder was not found. RecipeBook, 1 sub-agent running')
    expect(r.description).toBe(`${error}, WORKSTATION, recipebook, main`)
    expect(r.tip.startsWith(`Error: The folder was not found. RecipeBook, 1 sub-agent running
${error}
Server: WORKSTATION`)).toBe(true)
    expect(sentence({ state: 'Error', error, subAgents: 1 })).toBe(`Error: The folder was not found. RecipeBook, 1 sub-agent running, ${DETAILS}`)
    // A short error is said whole by the name, so not again in the description.
    expect(rail([session({ connectionStatus: 'error', errorMessage: 'Not found' })])).toMatchObject({ name: 'Error: Not found. RecipeBook', description: 'WORKSTATION, recipebook, main' })
  })

  test("a group's lead keeps its group summary as its name", () => {
    const lead = session({ connectionStatus: 'working', background_agents: 1, groupSummary: 'group, 2 of 4 running', label: 'GardenApp', isGroupLead: true })
    const member = { id: 'workstation:b', label: 'Bed', parent_id: 'workstation:a', type: 'cli-session', connectionStatus: 'idle' }
    expect(rail([lead, member]).name).toBe('Working, GardenApp group, 2 of 4 running, 1 sub-agent running')
  })

  test('the ordering function on its own', () => {
    expect(sessionDescription({ state: 'Working', name: 'RecipeBook', subAgents: 1 })).toBe('Working, RecipeBook, 1 sub-agent running')
    expect(sessionDescription({ state: 'Ready', subAgents: 2 })).toBe('Ready, 2 sub-agents running')
    expect(sessionDescription({ error: 'Boom', state: 'Disconnected', name: 'X' }, ['more'])).toBe('Error: Boom. Disconnected, X, more')
    expect(sessionDescription({ name: 'X' })).toBe('X')
  })
})
