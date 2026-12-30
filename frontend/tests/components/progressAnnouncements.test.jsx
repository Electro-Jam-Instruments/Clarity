/**
 * PROGRESS IS READ AS IT IS SHOWN (Brett, 2026-12-21): there is no separate
 * "read progress" setting. The session's own show buttons decide: sub-agent
 * starts follow "Show sub-agents", tool steps follow "Show tool calls", and a
 * sub-agent's own tasks need both.
 * And only news is said, never a replay.
 */
import React from 'react'
import { render, cleanup } from '@testing-library/react'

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

describe('progress follows the session\'s show buttons', () => {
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
  const step = (i) => ({ id: `p-${i}`, type: 'tool_progress', secondary_type: 'tool_progress', primary_category: 'TOOL', message_type: 'TOOL:tool_progress', text_content: `step ${i}`, live: true, metadata: { task_id: 'task-bash', tool_name: 'Bash' } })
  const renderList = (messages, props) => render(
    <FluentProvider theme={webLightTheme}>
      <UnifiedMessageDisplay messages={messages} autoScroll={false} {...props} />
    </FluentProvider>
  )

  it('sub-agent progress is read with "Show sub-agents" on, and not with it off', () => {
    const on = jest.fn()
    renderList(subagentRun(), { announceToScreenReader: on, showSubagents: true })
    expect(on.mock.calls.some(([t]) => /List files/.test(t))).toBe(true)
    cleanup()
    const off = jest.fn()
    renderList(subagentRun(), { announceToScreenReader: off, showSubagents: false })
    expect(off.mock.calls.some(([t]) => /List files/.test(t))).toBe(false)
  })

  it('tool steps are read with "Show tool calls" on, and not with it off', () => {
    const on = jest.fn()
    renderList([step(1)], { announceToScreenReader: on, showToolCalls: true })
    expect(on.mock.calls.map(([t]) => t)).toContain('Bash: step 1')
    cleanup()
    const off = jest.fn()
    renderList([step(1)], { announceToScreenReader: off, showToolCalls: false })
    expect(off.mock.calls.some(([t]) => /^Bash/.test(t))).toBe(false)
  })

  it('nothing of it is read in a turn that an agent started, with everything shown (#168)', () => {
    const say = jest.fn()
    const theirs = (m) => ({ ...m, turn_sent_by: { kind: 'agent', name: 'night-runner', message_id: 'u1' } })
    renderList([...subagentRun(), step(1)].map(theirs), { announceToScreenReader: say, showSubagents: true, showToolCalls: true })
    expect(say.mock.calls).toEqual([])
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
    const props = { announceToScreenReader: announceProgress }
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
    const props = { announceToScreenReader: announceProgress }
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
    const props = { announceToScreenReader: announceProgress }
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
    const props = { announceToScreenReader: announceProgress }
    const view = render(list([task(1)], props))
    view.rerender(list([task(1), task(2)], props))
    view.rerender(list([task(1), task(2), task(3)], props))
    expect(announceProgress.mock.calls.map(([t]) => t)).toEqual([])
  })

  it('hidden sub-agents say nothing; shown again, only the next task is said', () => {
    const announceProgress = jest.fn()
    const props = { announceToScreenReader: announceProgress }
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
    const props = { announceToScreenReader: announceProgress }
    const view = render(list([1, 2, 3, 4].map(i => step(i)), props))
    announceProgress.mockClear()
    view.rerender(list([1, 2, 3, 4, 5, 6].map(i => step(i, true)), props))   // the replay replaces the list in one go
    expect(bashSaid(announceProgress)).toEqual([])
    view.rerender(list([...[1, 2, 3, 4, 5, 6].map(i => step(i, true)), step(7), step(8), step(9)], props))
    expect(bashSaid(announceProgress)).toEqual(['Bash: 9 steps - step 9'])
  })
})

// Issue 157: a sub-agent's own task steps were read whatever the show buttons
// said, and its list took the place of the session's own.
describe('a sub-agent\'s own tasks need "Show sub agent" and "Show tool calls" both on', () => {
  const { messagesOfEvent } = require('../../../shared/utils/messageNormalizer.js')
  const { isTodo, rowKind, shownOf } = require('../../../shared/utils/rowKinds.js')
  const { isMessageShown } = require('../../src/components/messages/messageVisibility.js')
  const todoOf = (parent) => messagesOfEvent({
    type: 'assistant',
    ...(parent ? { parent_tool_use_id: parent } : {}),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${parent}`, name: 'TodoWrite', input: { todos: [
      { content: 'Read the file', activeForm: 'Reading the file', status: 'completed' },
      { content: 'Write the test', activeForm: 'Writing the test', status: 'in_progress' }
    ] } }] }
  }).find(m => m.type === 'todo')
  const both = { showSubagents: true, showToolCalls: true }

  it.each([
    [both, true],
    [{ showSubagents: true, showToolCalls: false }, false],
    [{ showSubagents: false, showToolCalls: true }, false],
    [{ showSubagents: false, showToolCalls: false }, false]
  ])('its task steps with %j: shown and read = %s; the session\'s own always are', (show, expected) => {
    const own = todoOf(null)
    const sub = todoOf('toolu_ap')
    expect(isMessageShown(sub, [own, sub], show)).toBe(expected)
    expect(isMessageShown(own, [own, sub], show)).toBe(true)
    // The rows not loaded yet are counted by the same rule.
    expect(shownOf({ [rowKind(sub)]: 2 }, show)).toBe(expected ? 2 : 0)
  })

  it('its list never replaces the session\'s own', () => {
    expect(isTodo(todoOf('toolu_ap'))).toBe(false)
    expect(isTodo(todoOf(null))).toBe(true)
  })

  it('with tool calls hidden its start is said and its task count is not', () => {
    const start = normalizeMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_ap', name: 'Agent', input: { description: 'Audio packs', subagent_type: 'audio-packs', prompt: 'x' } }] } })[0]
    const task = { id: 'task-1', type: 'subagent_prompt', secondary_type: 'subagent_prompt', primary_category: 'SUBAGENT', message_type: 'SUBAGENT:subagent_prompt', text_content: 'task 1', metadata: { parent_tool_use_id: 'toolu_ap', agent_type: 'audio-packs' } }
    const said = (showToolCalls) => {
      const say = jest.fn()
      const list = (messages) => <FluentProvider theme={webLightTheme}><UnifiedMessageDisplay messages={messages} autoScroll={false} announceToScreenReader={say} showToolCalls={showToolCalls} /></FluentProvider>
      const view = render(list([start]))
      view.rerender(list([start, task]))
      cleanup()
      return say.mock.calls.map(([t]) => t)
    }
    expect(said(false)).toEqual(['Audio packs - Running'])
    expect(said(true)).toEqual(['Audio packs - Running', 'Audio packs - 1 task'])
  })
})
