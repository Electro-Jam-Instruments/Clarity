/**
 * THE SESSION STATUS: what it shows, the one sentence a screen reader
 * hears at its single stop (and Ctrl+Alt+I reads), and the promises that keep it
 * quiet - not a live region, the context bar drawn only (NVDA beeps for visible
 * progress bars), everything drawn hidden from the screen reader.
 */
import React from 'react'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-progress'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme')
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webDarkTheme } = require('@fluentui/react-theme')
const { SessionStatusBar } = require('../../src/components/SessionStatusBar.jsx')
const { sessionStateWord, contextUse, statusSentence } = require('../../src/utils/sessionStatus.js')

afterEach(cleanup)

const at = new Date(2026, 9, 23, 6, 44, 26).toISOString()
// The percentage first, then the tokens. The state first.
const SENTENCE = 'Working, Codex, GPT-5.2 Codex, context 44 percent, 209k of 475k tokens, updated 06:44:26'
const renderBar = (props) => render(
  <FluentProvider theme={webDarkTheme}>
    <SessionStatusBar agentName="Codex" modelName="GPT-5.2 Codex" state="Working" usage={{ used: 209000, size: 475000, at }} {...props} />
  </FluentProvider>
)
const status = () => screen.getByTestId('session-status')

// What is drawn: the parts after the spoken sentence (.sr-only).
const drawnParts = () => [...status().children].filter(e => !e.classList.contains('sr-only'))

test('draws two short lines: the state; then the model, a small bar and the percentage (Brett, 2026-12-25)', () => {
  renderBar()
  expect(drawnParts().map(p => p.textContent).join(' | ')).toBe('Working | GPT-5.2 Codex44%')
  expect(status().textContent).not.toMatch(/Updated/)
  expect(drawnParts()[1].querySelector('.fui-ProgressBar')).toBeTruthy()   // the little bar stays
})

test('is ONE stop that a screen reader hears as one sentence', () => {
  renderBar()
  expect(status().getAttribute('tabindex')).toBe('0')
  expect(status().querySelectorAll('[tabindex]')).toHaveLength(0)            // no stops inside it
  expect(status().querySelector('.sr-only').textContent).toBe(`Session status: ${SENTENCE}`)
  for (const p of drawnParts()) expect(p.getAttribute('aria-hidden')).toBe('true')
  expect(status().getAttribute('role')).toBeNull()                           // not a toolbar any more
})

test('is quiet: no live region, and the context bar is hidden from the screen reader', () => {
  renderBar()
  expect(status().querySelector('[aria-live]')).toBeNull()
  expect(screen.queryByRole('progressbar')).toBeNull()
  expect(status().getAttribute('title')).toBeNull()                          // no tooltip help text
})

test('Ctrl+Alt+I reads the whole status out once', () => {
  const announce = jest.fn()
  renderBar({ announce })
  fireEvent.keyDown(window, { key: 'i', ctrlKey: true, altKey: true })
  expect(announce).toHaveBeenCalledTimes(1)
  expect(announce).toHaveBeenCalledWith(SENTENCE)
  fireEvent.keyDown(window, { key: 'i', ctrlKey: true })   // not the shortcut
  expect(announce).toHaveBeenCalledTimes(1)
})

test('the state carries its icon; with no model the agent is named instead', () => {
  renderBar()
  expect(drawnParts()[0].querySelector('svg')).toBeTruthy()
  renderBar({ model_name: null })
  expect(screen.getAllByTestId('session-status')[1].textContent).toContain('Codex')
})

test('an agent that reports no context says so', () => {
  renderBar({ usage: null, agentName: 'Copilot', model_name: null, state: 'Ready' })
  expect(status().textContent).toContain('not reported yet')
})

test('the state word follows the lifecycle and flags', () => {
  expect(sessionStateWord({ lifecycle: 'active' })).toBe('Ready')
  expect(sessionStateWord({ lifecycle: 'active', isBusy: true })).toBe('Working')
  expect(sessionStateWord({ lifecycle: 'starting', isBusy: true })).toBe('Starting')
  expect(sessionStateWord({ lifecycle: 'ready', isCompacting: true })).toBe('Compacting')
  expect(sessionStateWord({ lifecycle: 'active', isConnected: false })).toBe('Disconnected')
  expect(sessionStateWord({ lifecycle: 'idle' })).toBe('Not started')
  expect(sessionStateWord({ lifecycle: 'active', sessionError: 'boom' })).toBe('Error')
})

test('context use: percent when the size is known, plain count when not', () => {
  expect(contextUse({ used: 31239, size: 200000 })).toMatchObject({ percent: 16, text: '31k of 200k tokens (16%)' })
  expect(contextUse({ used: 940 })).toMatchObject({ percent: null, text: '940 tokens' })
  expect(contextUse(null)).toBeNull()
  expect(statusSentence({ agentName: 'Claude Code', model_name: null, state: 'Ready', usage: null })).toBe('Ready, Claude Code, context not reported yet')
})

it('a pipe coming back on its own is "Reconnecting", not a final-sounding "Disconnected" (2026-10-30)', () => {
  expect(sessionStateWord({ lifecycle: 'active', isConnected: false, connectionStatus: 'reconnecting' })).toBe('Reconnecting')
  expect(sessionStateWord({ lifecycle: 'active', isConnected: false, connectionStatus: 'disconnected' })).toBe('Disconnected')
})

it('socket.io reasons are said in words', () => {
  const { describeDisconnect } = require('../../src/utils/sessionStatus.js')
  expect(describeDisconnect('io server disconnect')).toBe('the server closed the connection - it may be restarting')
  expect(describeDisconnect('ping timeout')).toBe('the server stopped answering')
  expect(describeDisconnect('something new')).toBe('something new')
})

it('nothing is on the state\'s line but the state, so no state word moves the rest; the model gives way first (Brett, 2026-12-25)', () => {
  for (const state of ['Ready', 'Working', 'Reconnecting']) {
    cleanup()
    renderBar({ state })
    const [first, second] = drawnParts()
    expect(first.textContent).toBe(state)
    expect(first.style.width).toBe('')
    expect(second.textContent).toBe('GPT-5.2 Codex44%')
    const [model, context] = second.children
    expect([model.style.minWidth, model.style.overflow, context.style.flex]).toEqual(['0', 'hidden', '0 0 auto'])
    expect([...context.querySelectorAll('span')].pop().style.fontVariantNumeric).toBe('tabular-nums')
  }
})

// The session is Ready (you can talk to it) while background
// sub-agents are still running. Said, and drawn, in EVERY state - a send, a
// reply or a notification starting a turn made it Working and hid the count.
describe('sub-agents still running', () => {
  test('the sentence says how many, in every state', () => {
    const { statusSentence, subAgentWords } = require('../../src/utils/sessionStatus.js')
    expect(subAgentWords(0)).toBeNull()
    expect(subAgentWords(1)).toBe('1 sub-agent running')
    expect(subAgentWords(3)).toBe('3 sub-agents running')
    for (const state of ['Ready', 'Working', 'Compacting', 'Disconnected']) {
      expect(statusSentence({ agentName: 'Claude Code', model_name: 'Opus', state, usage: null, subAgents: 2 }))
        .toBe(`${state}, 2 sub-agents running, Claude Code, Opus, context not reported yet`)
    }
    expect(statusSentence({ agentName: 'Claude Code', model_name: 'Opus', state: 'Ready', usage: null }))
      .not.toMatch(/sub-agent/)
  })

  test('draws the count beside the state, Ready or Working, and nothing extra when there are none', () => {
    const { unmount } = renderBar({ state: 'Ready', subAgents: 2 })
    expect(drawnParts()[0].textContent).toBe('Ready2')
    expect(status().textContent).toMatch(/Ready, 2 sub-agents running/)
    unmount()
    const again = renderBar({ state: 'Working', subAgents: 1 })
    expect(drawnParts()[0].textContent).toBe('Working1')
    expect(status().textContent).toMatch(/Working, 1 sub-agent running/)
    again.unmount()
    renderBar({ state: 'Ready', subAgents: 0 })
    expect(drawnParts()[0].textContent).toBe('Ready')
  })

  test('the sentence: the error, the state, the name, the sub-agents, then the agent, model and context', () => {
    const { unmount } = renderBar({ state: 'Working', subAgents: 1, name: 'RecipeBook', agentName: 'Claude Code', modelName: 'Claude Opus 5.5', usage: { used: 80000, size: 200000 } })
    expect(status().querySelector('.sr-only').textContent)
      .toBe('Session status: Working, RecipeBook, 1 sub-agent running, Claude Code, Claude Opus 5.5, context 40 percent, 80k of 200k tokens')
    unmount()
    renderBar({ state: 'Error', error: 'The folder was not found. Check the path.', name: 'RecipeBook', agentName: 'Claude Code', modelName: null, usage: null })
    expect(status().querySelector('.sr-only').textContent)
      .toBe('Session status: Error: The folder was not found. RecipeBook, Claude Code, context not reported yet')
  })
})
