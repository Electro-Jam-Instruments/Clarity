/**
 * DEFAULT SAYS THE MODEL REALLY ANSWERING. WORKSTATION, photo-sorter, model
 * 'default': the page said "Default (Opus 5.5), 1M context" - Claude Code's own
 * description of its default - while every reply since 2026-11-05 came from
 * claude-sonnet-5-5, as the session's own init row said. Now, from the session's
 * own events (each turn's init, its replies; not a sub-agent's):
 *   - a running 'default' session says "Default, now Sonnet 5.5, 1M context" in
 *     the prompt box (grey text and name), the status line and its sentence,
 *     and to the model menu;
 *   - before any model is known, "Default (Claude Code chooses), 1M context" -
 *     no model claimed;
 *   - a session set to Opus 5.5 by name is unchanged.
 * The page's chain is real: events -> messageNormalizer -> SessionView ->
 * SessionUI -> the names; only the leaf controls are stand-ins.
 */
import React from 'react'
import { render } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { messagesOfEvent } from '../../../shared/utils/messageNormalizer.js'

let mockEditor = null
let mockStatus = null
let mockSwitcher = null
jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('../../src/components/PromptEditor', () => {
  const R = require('react')
  return { __esModule: true, default: R.forwardRef((p, ref) => { mockEditor = p; return null }) }
})
jest.mock('../../src/components/messages/UnifiedMessageDisplay', () => {
  const R = require('react')
  return { UnifiedMessageDisplay: R.forwardRef(() => null) }
})
jest.mock('../../src/components/toolbar/ModelSwitcher', () => ({ ModelSwitcher: (p) => { mockSwitcher = p; return null } }))
jest.mock('../../src/components/toolbar/EffortSwitcher', () => ({ EffortSwitcher: () => null }))
jest.mock('../../src/components/SessionStatusBar.jsx', () => ({ SessionStatusBar: (p) => { mockStatus = p; return null } }))
// The model the session runs, as the view gives it (running, else the saved one).
let mockCurrentModel = 'default'
jest.mock('../../src/hooks/useSessionView', () => ({
  useSessionView: () => ({
    promptRef: { current: null }, bannerContainerRef: { current: null }, messageAreaRef: { current: null }, messageListRef: { current: null },
    normalizedMessages: [], announceToScreenReader: () => {}, announceProgress: () => {},
    currentModel: mockCurrentModel, currentModelRef: { current: mockCurrentModel },
    isSending: false, setIsSending: () => {}, setShouldScrollToTop: () => {}, setEditorHeight: () => {}
  })
}))

// The session as the server gives it (useUnifiedSession).
let mockUnified
jest.mock('../../src/hooks/useUnifiedSession', () => ({ useUnifiedSession: () => mockUnified }))
const { SessionView } = require('../../src/components/SessionView.jsx')
const { loadModelCatalog, __resetModelCatalogForTests } = require('../../src/services/modelCatalog.js')
const { statusSentence } = require('../../src/utils/sessionStatus.js')

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const SERVER = 'http://office-server'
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
  await loadModelCatalog(SERVER)
})

// The session's own events, as Claude Code sends them.
const init = (model) => ({ type: 'system', subtype: 'init', model, tools: ['Read'], uuid: `init-${model}` })
const reply = (model, text, more = {}) => ({ type: 'assistant', uuid: `a-${model}-${text}`, message: { role: 'assistant', model, content: [{ type: 'text', text }] }, ...more })
const messagesOf = (events) => events.flatMap(e => messagesOfEvent(e) || [])

function show({ model = 'default', effort = null, running = true, events = [] } = {}) {
  mockCurrentModel = model
  mockUnified = {
    session_id: running ? 'sess-1' : null, joinRunning: jest.fn(), messages: messagesOf(events), isStreaming: false, error: null,
    sessionState: running ? 'ready' : 'connected', viewState: running ? 'active' : 'idle',
    streamingMessageId: null, streamingContent: '', streamingType: null, usage: null,
    reconnect: jest.fn(), disconnect: jest.fn(), startSession: jest.fn(), sendMessage: jest.fn(), cancelPrompt: jest.fn(),
    stopSession: jest.fn(), applyLive: jest.fn(), clearError: jest.fn(), clearMessages: jest.fn(),
    checkResumable: jest.fn(async () => false), loadOlder: jest.fn(), registerStreamingAnnouncer: jest.fn(), unregisterStreamingAnnouncer: jest.fn()
  }
  render(<FluentProvider theme={webLightTheme}><SessionView projectId="office-server:p" savedEffort={effort} sessionType="claude" serverUrl={SERVER} serverConnectionStatus="connected" updateProjectState={() => {}} /></FluentProvider>)
  return {
    placeholder: mockEditor.placeholder,
    boxName: mockEditor.ariaLabel,
    statusLine: mockStatus.modelName,
    sentence: statusSentence({ agentName: mockStatus.agentName, model_name: mockStatus.modelName, state: 'Ready' }),
    menuAnswering: mockSwitcher.answeringModel
  }
}

// The effort is in the status when one is chosen (#165), before the context size; the prompt box keeps the model alone.
test.each([
  ['opus', 'high', 'Opus 5.5 at high, 1M context'],
  ['opus', 'xhigh', 'Opus 5.5 at extra high, 1M context'],
  ['opus', 'ultracode', 'Opus 5.5 at ultracode, 1M context'],
  ['opus', 'default', 'Opus 5.5, 1M context'],
  ['opus', null, 'Opus 5.5, 1M context'],
  ['gpt-9', 'low', 'gpt-9 at low'],
  ['default', 'high', 'Default, now Sonnet 5.5 at high, 1M context']
])('the status of %s at effort %s says "%s"', (model, effort, words) => {
  const said = show({ model, effort, events: model === 'default' ? [init('claude-sonnet-5-5')] : [] })
  expect(said.statusLine).toBe(words)
  expect(said.sentence).toBe(`Ready, Claude Code, ${words}, context not reported yet`)
  expect(said.placeholder).not.toMatch(/ at /)
})

test("a 'default' session answering with Sonnet 5.5 says so everywhere it names its model", () => {
  const said = show({ events: [init('claude-sonnet-5-5'), reply('claude-sonnet-5-5', 'Done.')] })
  expect(said.placeholder).toBe('Default, now Sonnet 5.5, 1M context')
  expect(said.boxName).toBe('Default, now Sonnet 5.5, 1M context')
  expect(said.statusLine).toBe('Default, now Sonnet 5.5, 1M context')
  expect(said.sentence).toBe('Ready, Claude Code, Default, now Sonnet 5.5, 1M context, context not reported yet')
  expect(said.menuAnswering).toBe('claude-sonnet-5-5')
  expect(Object.values(said).join(' ')).not.toMatch(/Opus/)
})

test("its replies count as well as its init rows; a sub-agent's model and Claude Code's <synthetic> do not", () => {
  const said = show({ events: [
    init('claude-opus-5-5'),
    reply('claude-sonnet-5-5', 'Switched over.'),
    reply('claude-haiku-5-5', 'Sub-agent here.', { parent_tool_use_id: 'toolu_1' }),
    reply('<synthetic>', 'API Error')
  ] })
  expect(said.statusLine).toBe('Default, now Sonnet 5.5, 1M context')
})

test('before any model is known, Default claims none', () => {
  expect(show({ events: [] }).placeholder).toBe('Default (Claude Code chooses), 1M context')
  // A session not running: nothing is answering, whatever its history said.
  const idle = show({ running: false, events: [init('claude-sonnet-5-5')] })
  expect(idle.statusLine).toBe('Default (Claude Code chooses), 1M context')
  expect(idle.menuAnswering).toBeFalsy()
})

test('a session set to Opus 5.5 by name is unchanged', () => {
  const said = show({ model: 'opus', events: [init('claude-opus-5-5'), reply('claude-opus-5-5', 'Hi.')] })
  expect(said.placeholder).toBe('Opus 5.5, 1M context')
  expect(said.statusLine).toBe('Opus 5.5, 1M context')
  expect(said.menuAnswering).toBeFalsy()
})
