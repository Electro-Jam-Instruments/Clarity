/**
 * Sub-agent reading (2026-09-21).
 *
 * Symptom: while sub-agents were shown, nothing a sub-agent said was ever read.
 * Causes, each fenced below with events shaped exactly like a real capture
 * from the 2026 CLI (stream-json, background agent):
 *  1. The launching tool is now `Agent` (was `Task`) — launches degraded to
 *     plain tool calls.
 *  2. The finish arrives as system/task_notification carrying `summary` (the
 *     server used to swallow it as progress; see the DirectCli test).
 *  3. Sub-agent messages were silent by design, relying on a group summary
 *     that point 1 broke — and narration marked the group "complete" early.
 * Rule now: the FINISHED line (the same first line the collapsed row shows)
 * is read aloud — only while the session's "show sub agent" toggle is on.
 */
import { describe, it, expect } from '@jest/globals'
import { normalizeMessage, SECONDARY_TYPES } from '../../../shared/utils/messageNormalizer.js'
import { decideAnnouncement, ROUTE_NONE, ROUTE_LIVE_REGION } from '../../src/reading/announceDecision.js'
import { isMessageShown } from '../../src/components/messages/messageVisibility.js'

const ctx = (overrides = {}) => ({
  voiceSettings: { voiceMode: 'screenReader' },
  isVisible: true,
  browserHasFocus: true,
  lastAssistantNormalized: null,
  lastAssistantRoute: null,
  streamingDedupPending: false,
  isIOS: false,
  allowedToAppend: false,
  ...overrides
})

// Unique ids per test: the normalizer's agent caches are module-level.
let n = 0
const ids = () => { n += 1; return { tool: `toolu_test_${n}`, task: `task_${n}` } }

const agentLaunch = (tool) => ({
  type: 'assistant',
  message: {
    role: 'assistant',
    content: [{ type: 'tool_use', id: tool, name: 'Agent', input: { description: 'List files', subagent_type: 'general-purpose', prompt: 'List the files' } }]
  },
  parent_tool_use_id: null
})
const launchAck = (tool) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: [{ type: 'text', text: 'Async agent launched successfully. (This tool result is internal metadata.)' }] }] },
  parent_tool_use_id: null
})
const narration = (tool, text) => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text }] },
  parent_tool_use_id: tool
})
const finished = (tool, task, summary, status = 'completed') => ({
  type: 'system', subtype: 'task_notification', task_id: task, tool_use_id: tool, status,
  output_file: 'C:\\tmp\\x.output', summary
})

const SUMMARY = 'The crash-lab directory contains only a single README file.\n\n**Contents:**\n- README.txt'

describe('sub-agent launch and finish are recognised (Agent = 2026 name of Task)', () => {
  it('an Agent tool_use is a subagent_start, not a plain tool call', () => {
    const { tool } = ids()
    const msgs = normalizeMessage(agentLaunch(tool))
    expect(msgs.some(m => m.secondary_type === SECONDARY_TYPES.subagent_start)).toBe(true)
  })

  it('the background launch ack is NOT the finish', () => {
    const { tool } = ids()
    normalizeMessage(agentLaunch(tool))
    const [ack] = normalizeMessage(launchAck(tool))
    expect(ack.secondary_type).toBe(SECONDARY_TYPES.subagent_result)
    expect(ack.metadata.launchAck).toBe(true)
  })

  it('task_notification becomes ONE subagent_complete carrying the summary and the agent description', () => {
    const { tool, task } = ids()
    normalizeMessage(agentLaunch(tool))
    const [done] = normalizeMessage(finished(tool, task, SUMMARY))
    expect(done.primary_category).toBe('SUBAGENT')
    expect(done.secondary_type).toBe(SECONDARY_TYPES.subagent_complete)
    expect(done.text_content).toBe(SUMMARY)
    expect(done.metadata).toMatchObject({ parent_tool_use_id: tool, description: 'List files', is_error: false })
  })

  it('a background SHELL command finishing is NOT a sub-agent finish (caught by the live-region run)', () => {
    // The CLI reports background Bash/PowerShell tasks with task_notification
    // too, summary = the command description. It must not be read as
    // "Sub-agent finished: <command description>".
    const { tool, task } = ids()
    normalizeMessage({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'PowerShell', input: { command: 'Get-ChildItem', description: 'List all files and directories in the current working directory', run_in_background: true } }] },
      parent_tool_use_id: 'toolu_some_agent'
    })
    const msgs = normalizeMessage(finished(tool, task, 'List all files and directories in the current working directory'))
    expect(msgs.some(m => m && m.secondary_type === SECONDARY_TYPES.subagent_complete)).toBe(false)
    for (const m of msgs.filter(Boolean)) {
      expect(decideAnnouncement(m, ctx()).route).toBe(ROUTE_NONE)
    }
  })

  it('a repeat of the same finish (reconnect replay) still displays, silently', () => {
    const { tool, task } = ids()
    normalizeMessage(agentLaunch(tool))
    normalizeMessage(finished(tool, task, SUMMARY))
    const [again] = normalizeMessage(finished(tool, task, SUMMARY))
    expect(again.secondary_type).toBe(SECONDARY_TYPES.subagent_result)
  })

  it('a FOREGROUND agent (answer in its tool_result) also finishes once', () => {
    const { tool } = ids()
    normalizeMessage(agentLaunch(tool))
    const [done] = normalizeMessage({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: [{ type: 'text', text: 'Found 3 files.\nDetails follow.' }] }] }
    })
    expect(done.secondary_type).toBe(SECONDARY_TYPES.subagent_complete)
  })
})

describe('what is read aloud', () => {
  // The launch and the finish, as the list holds them.
  const run = (summary = SUMMARY, status) => {
    const { tool, task } = ids()
    const [launch] = normalizeMessage(agentLaunch(tool))
    const [done] = normalizeMessage(finished(tool, task, summary, status))
    return { launch, done, list: [launch, done] }
  }
  const finishMsg = (summary, status) => run(summary, status).done
  // Read only when shown: the list's own rule (messageVisibility.js).
  const decide = (message, list, showSubagents, extra = {}) =>
    decideAnnouncement(message, ctx({ shown: isMessageShown(message, list, { showToolCalls: false, showThinking: false, showSubagents }), ...extra }))

  it('puts the finished line — the same first line the collapsed row shows — into the LIVE REGION when sub-agents are SHOWN', () => {
    // Screen-reader user, Clarity focused, this session visible: the live region.
    const { done, list } = run()
    const d = decide(done, list, true)
    expect(d.route).toBe(ROUTE_LIVE_REGION)
    expect(d.announcement).toBe('List files finished: The crash-lab directory contains only a single README file.')
  })

  it('puts nothing in the live region when sub-agents are HIDDEN', () => {
    const { done, list } = run()
    const d = decide(done, list, false)
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.announcement).toBeNull()
    expect(d.trace.map(t => t.name)).toContain('a11y_announce.not_shown')
  })

  // ONLY WHAT IS SHOWN IS READ (Brett, 2026-11-17): a background agent whose
  // launch has dropped off the front of the list has no row - its finish is
  // not on screen, so it is not said, even with sub-agents shown.
  it('puts nothing in the live region for an agent whose launch is not in the list', () => {
    const { done } = run()
    const d = decide(done, [done], true)
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.trace.map(t => t.name)).toContain('a11y_announce.not_shown')
  })

  it('says "failed" for a failed agent', () => {
    const d = decideAnnouncement(finishMsg('Could not read the directory.', 'failed'), ctx())
    expect(d.announcement).toBe('List files failed: Could not read the directory.')
  })

  it('in TTS mode it speaks in the ASSISTANT voice (the subagent voice is off by default)', () => {
    const d = decideAnnouncement(finishMsg(), ctx({ voiceSettings: { voiceMode: 'tts' }, isVisible: false }))
    expect(d.voiceCategory).toBe('assistant')
  })

  it('sub-agent NARRATION stays silent even when shown (only the finish is read)', () => {
    const { tool } = ids()
    normalizeMessage(agentLaunch(tool))
    const [chatter] = normalizeMessage(narration(tool, 'Now reading README.txt'))
    const d = decideAnnouncement(chatter, ctx())
    expect(d.route).toBe(ROUTE_NONE)
  })

})
