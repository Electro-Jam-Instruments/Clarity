/**
 * "Read progress while agents work" (2026-09-27).
 *
 * Progress chatter — sub-agent task counts ("List files - 2 tasks") and tool
 * steps — can be switched off in Voice Settings. Two things must hold for that:
 *  1. the setting survives loading saved settings (applyFallbackDefaults
 *     rebuilds the object and used to drop anything it did not list), and
 *  2. the message list sends its progress lines through `announceProgress`
 *     (the gated announcer), not the plain one.
 */
import React from 'react'
import { render, cleanup } from '@testing-library/react'
import { applyFallbackDefaults, DEFAULT_VOICE_SETTINGS } from '../../src/utils/voiceSettingsDefaults.js'

// The message menu is not under test here (it needs real Fluent menus); see the msgmouse browser check.
jest.mock('../../src/components/messages/MessageContextMenu', () => ({ MessageContextMenu: () => null }))
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  makeStyles: jest.requireActual('@griffel/react').makeStyles
}))
jest.mock('../../src/components/messages/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }) => <div>{content}</div>
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { UnifiedMessageDisplay } = require('../../src/components/messages/UnifiedMessageDisplay.jsx')
const { normalizeMessage } = require('../../../shared/utils/messageNormalizer.js')

afterEach(cleanup)

describe('the setting is kept when saved settings load', () => {
  it('is ON by default', () => {
    expect(DEFAULT_VOICE_SETTINGS.announceProgress).toBe(true)
    expect(applyFallbackDefaults({ voiceMode: 'screenReader' }).announceProgress).toBe(true)
  })

  it('a saved OFF stays OFF (not silently dropped on load)', () => {
    expect(applyFallbackDefaults({ voiceMode: 'screenReader', announceProgress: false }).announceProgress).toBe(false)
  })

  it('a malformed value falls back to the default', () => {
    expect(applyFallbackDefaults({ voiceMode: 'tts', announceProgress: 'no' }).announceProgress).toBe(true)
  })
})

describe('the message list routes progress through the gated announcer', () => {
  // A sub-agent launch plus one line of its work: the list forms a group and
  // announces "<description> - Running".
  const subagentRun = () => [
    ...normalizeMessage({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_prog_1', name: 'Agent', input: { description: 'List files', subagent_type: 'general-purpose', prompt: 'x' } }] }
    }),
    ...normalizeMessage({
      type: 'assistant',
      parent_tool_use_id: 'toolu_prog_1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Reading the directory' }] }
    })
  ]

  function renderList(props) {
    return render(
      <FluentProvider theme={webLightTheme}>
        <UnifiedMessageDisplay messages={subagentRun()} autoScroll={false} {...props} />
      </FluentProvider>
    )
  }

  it('sub-agent progress goes to announceProgress, not the plain announcer', () => {
    const announceToScreenReader = jest.fn()
    const announceProgress = jest.fn()
    renderList({ announceToScreenReader, announceProgress })

    expect(announceProgress).toHaveBeenCalled()
    expect(announceProgress.mock.calls.some(([t]) => /List files/.test(t))).toBe(true)
    expect(announceToScreenReader.mock.calls.some(([t]) => /List files/.test(t))).toBe(false)
  })

  it('without announceProgress (older callers) it still announces through the plain one', () => {
    const announceToScreenReader = jest.fn()
    renderList({ announceToScreenReader })
    expect(announceToScreenReader.mock.calls.some(([t]) => /List files/.test(t))).toBe(true)
  })
})

// ONLY NEWS IS SAID (Brett, 2026-11-01: on a send he heard "sending ... audio
// packs agent"). The list keeps only its newest messages, so a send drops the
// oldest - a sub-agent's start or an old task. That is not news and is never
// said; a task added live still is.
describe('a send that trims old messages announces nothing about sub-agents', () => {
  const start = () => normalizeMessage({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ap', name: 'Agent', input: { description: 'Audio packs', subagent_type: 'audio-packs', prompt: 'x' } }] }
  })[0]
  const task = (i) => ({ id: `task-${i}`, type: 'subagent_prompt', secondary_type: 'subagent_prompt', primary_category: 'SUBAGENT', message_type: 'SUBAGENT:subagent_prompt', text_content: `task ${i}`, metadata: { parent_tool_use_id: 'toolu_ap', agent_type: 'audio-packs' } })
  const user = (i) => ({ id: `user-${i}`, type: 'user', secondary_type: 'user_text', primary_category: 'USER', message_type: 'USER:user_text', text_content: `send ${i}`, metadata: {} })
  const list = (messages, props) => (
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay messages={messages} autoScroll={false} {...props} />
    </FluentProvider>
  )
  const audioSaid = (fn) => fn.mock.calls.map(([t]) => t).filter(t => /audio/i.test(t))

  it('dropping the start, or a task, is silent; a task added live is said', () => {
    const announceProgress = jest.fn()
    const props = { announceToScreenReader: jest.fn(), announceProgress }
    const s = start()
    const view = render(list([s, task(1), task(2)], props))
    expect(audioSaid(announceProgress).length).toBeGreaterThan(0)      // it started live
    announceProgress.mockClear()

    view.rerender(list([s, task(2), user(1)], props))                    // a send drops task 1
    view.rerender(list([task(2), user(1), user(2)], props))              // ... then the start
    expect(audioSaid(announceProgress)).toEqual([])

    view.rerender(list([s, task(1), task(2), task(3), user(1), user(2)], props))  // a new task, live
    expect(audioSaid(announceProgress).some(t => /3 tasks/.test(t))).toBe(true)
  })

  // TASKREREAD (Brett, 2026-11-17: after a reload on a slow link "only the
  // sub-agent tasks are read again"). A history that comes in pieces - one
  // socket message per event, as 0.8.21 sent it - grows the group a render at
  // a time; each rise was said as if it were a new task.
  it('a history that arrives one event at a time says no task; the next live task is said', () => {
    const announceProgress = jest.fn()
    const props = { announceToScreenReader: jest.fn(), announceProgress }
    const old = (m) => ({ ...m, is_history: true })
    const s = old(start())
    const view = render(list([s], props))
    view.rerender(list([s, old(task(1))], props))
    view.rerender(list([s, old(task(1)), old(task(2))], props))
    view.rerender(list([s, old(task(1)), old(task(2)), old(task(3))], props))
    expect(audioSaid(announceProgress)).toEqual([])

    view.rerender(list([s, old(task(1)), old(task(2)), old(task(3)), task(4)], props))
    expect(audioSaid(announceProgress)).toEqual(['Audio packs - 4 tasks'])
  })

  it('a rejoin that replays the history over what is shown says nothing again', () => {
    const announceProgress = jest.fn()
    const props = { announceToScreenReader: jest.fn(), announceProgress }
    const old = (m) => ({ ...m, is_history: true })
    const s = start()
    const view = render(list([s, task(1), task(2)], props))     // live: said
    announceProgress.mockClear()
    view.rerender(list([], props))                                // the replay replaces what is shown...
    view.rerender(list([old(s)], props))                          // ...and comes back a piece at a time
    view.rerender(list([old(s), old(task(1))], props))
    view.rerender(list([old(s), old(task(1)), old(task(2)), old(task(3))], props))  // task 3 came while away
    expect(audioSaid(announceProgress)).toEqual([])

    view.rerender(list([old(s), old(task(1)), old(task(2)), old(task(3)), task(4)], props))
    expect(audioSaid(announceProgress)).toEqual(['Audio packs - 4 tasks'])
  })

  // ONLY WHAT IS SHOWN IS SAID (Brett, 2026-11-17: background sub-agents' tasks
  // were counted out while nothing of them was on his screen). A group whose
  // launch is not in the list (dropped off the front) has no row: its tasks,
  // live or not, are not said. Nor are any while sub-agents are hidden.
  it('a sub-agent with no row - its launch not in the list - says nothing, live tasks included', () => {
    const announceProgress = jest.fn()
    const props = { announceToScreenReader: jest.fn(), announceProgress }
    const view = render(list([task(1)], props))
    view.rerender(list([task(1), task(2)], props))
    view.rerender(list([task(1), task(2), task(3)], props))
    expect(announceProgress.mock.calls.map(([t]) => t)).toEqual([])
  })

  it('hidden sub-agents say nothing; shown again, only the next task is said', () => {
    const announceProgress = jest.fn()
    const props = { announceToScreenReader: jest.fn(), announceProgress }
    const s = start()
    const view = render(list([s, task(1)], { ...props, showSubagents: false }))
    view.rerender(list([s, task(1), task(2)], { ...props, showSubagents: false }))
    expect(audioSaid(announceProgress)).toEqual([])
    view.rerender(list([s, task(1), task(2)], props))
    view.rerender(list([s, task(1), task(2), task(3)], props))
    expect(audioSaid(announceProgress)).toEqual(['Audio packs - 3 tasks'])
  })

  it('a sub-agent seen only in history is not announced when the list loads', () => {
    const announceProgress = jest.fn()
    const old = (m) => ({ ...m, is_history: true })
    render(list([old(start()), old(task(1))], { announceToScreenReader: jest.fn(), announceProgress }))
    expect(audioSaid(announceProgress)).toEqual([])
  })
})

// A REPLAYED TOOL STEP IS NOT NEWS (review, 2026-11-18): after a reconnect the
// replay brought back more steps than were said, and a count divisible by 3 was
// announced from history. Like sub-agents, only a group whose newest step is live speaks.
describe('tool progress replayed after a reconnect says nothing', () => {
  const step = (i, history = false) => ({ id: `p-${i}`, type: 'tool_progress', secondary_type: 'tool_progress', primary_category: 'TOOL', message_type: 'TOOL:tool_progress', text_content: `step ${i}`, metadata: { task_id: 'task-bash', tool_name: 'Bash' }, ...(history ? { is_history: true } : {}) })
  const list = (messages, props) => (
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay messages={messages} autoScroll={false} {...props} />
    </FluentProvider>
  )
  const bashSaid = (fn) => fn.mock.calls.map(([t]) => t).filter(t => /^Bash/.test(t))

  it('a replay that brings back more steps is silent; the next live third step is said', () => {
    const announceProgress = jest.fn()
    const props = { announceToScreenReader: jest.fn(), announceProgress }
    const view = render(list([1, 2, 3, 4].map(i => step(i)), props))
    announceProgress.mockClear()
    view.rerender(list([1, 2, 3, 4, 5, 6].map(i => step(i, true)), props))   // the replay replaces the list in one go
    expect(bashSaid(announceProgress)).toEqual([])
    view.rerender(list([...[1, 2, 3, 4, 5, 6].map(i => step(i, true)), step(7), step(8), step(9)], props))
    expect(bashSaid(announceProgress)).toEqual(['Bash: 9 steps - step 9'])
  })
})
