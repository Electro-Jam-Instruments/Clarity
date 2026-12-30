// shared/utils/rowKinds.js
//
// WHAT GETS A ROW IN THE MESSAGE LIST - ONE rule, for both ends,
// so "N of M" is exact from the start. The message list draws its rows
// by it (frontend UnifiedMessageDisplay, messageVisibility.js), and the server
// counts the rows of the history it has NOT sent yet by it, kind by kind
// (clarity-server/lib/historyCap.js), so the page can say each row's place in
// the whole session before the older pages are loaded.
//
// A row's KIND says which of the toolbar's show options it needs:
//   always, tool, thinking, subagent, tool_thinking, tool_subagent, subagent_thinking
// and three kinds the list folds whatever the options:
//   subagent_child  a sub-agent's own message: inside its launch's row
//   todo            only the session's own newest todo list is a row
//   none            never a row (tool output, noise progress, hidden types, a
//                   turn's end that only repeats its reply, what is inside an
//                   exchange between agents: its message is the row, #148)

import { getMessageTypeConfig } from '../config/messageTypeConfig.js'
import { isInExchange } from '../config/sentBy.js'

// A sub-agent's launch (the row its own messages belong to). Agent is the 2026 name of Task.
export const isSubagentStart = (message) =>
  message.secondary_type === 'subagent_start' ||
  message.type === 'subagent_start' ||
  (message.type === 'tool_call' && ['Task', 'Agent'].includes(message.metadata?.tool_name))

// THINKING (the "show thinking" toggle): ONE shape, whichever agent sent it -
// secondary_type 'thinking' (Claude's is tagged so by the normalizer,
// messageNormalizer.js getSecondaryType, Brett 2026-10-31).
export const isThinking = (message) => message?.secondary_type === 'thinking'

/** A sub-agent's own message - shown inside its launch's row, not as one of its own. */
export const isSubagentChild = (message) => !isSubagentStart(message) && !!message.metadata?.parent_tool_use_id

const isTodoList = (message) => message.type === 'todo' || message.secondary_type === 'todo'

// A SUB-AGENT'S OWN TASK STEPS are its detail, not the session's: they need "Show
// sub agent" and "Show tool calls" both on, and never replace the session's list (#157).
const isSubagentTodo = (message) => isTodoList(message) && !!message.metadata?.agent_work

/** The session's own todo list (a TodoWrite's summary): only the newest is a row. */
export const isTodo = (message) => isTodoList(message) && !isSubagentTodo(message)

/** A tool progress step (task_progress from the Claude CLI). */
export const isToolProgress = (message) => message.type === 'tool_progress' || message.secondary_type === 'tool_progress'

// A bare "Working..." step: the raw event had no description, content or tool
// name, so the normalizer fell back to that string. It says nothing: never a row.
export const isNoiseProgress = (message) =>
  isToolProgress(message) && (message.text_content || message.content || '').trim() === 'Working...' && !message.metadata?.tool_name

const isToolMessage = (message) =>
  message.type === 'tool' || message.type === 'tool_result' || message.type === 'tool_call'

// Tool steps ("Bash: 3 steps") and the end-of-turn "Working... N tool
// operations completed" line belong to the tool calls: "Show tool calls" shows
// and reads them, or neither (Brett, 2026-12-21: the session's show buttons
// decide what is read; there is no separate progress setting).
const isToolCount = (message) => message.metadata?.subtype === 'progress_summary'

/** A turn's end that only repeats the turn's last reply (AcpProviderBase _noteRepeat): that reply is its row. */
export const isRepeatedReply = (message) => message.metadata?.repeats_reply === true

/** The show options each kind needs, all of them on. */
export const ROW_KINDS = Object.freeze({
  always: [],
  tool: ['showToolCalls'],
  thinking: ['showThinking'],
  subagent: ['showSubagents'],
  tool_thinking: ['showToolCalls', 'showThinking'],
  tool_subagent: ['showToolCalls', 'showSubagents'],
  subagent_thinking: ['showThinking', 'showSubagents']
})
const KIND_OF_NEEDS = Object.fromEntries(Object.entries(ROW_KINDS).map(([kind, needs]) => [needs.join(','), kind]))

// The show options a message's row needs, or null: it is never a row.
function needs(message) {
  // Tool results and command output are never rows (the tool call stands for them).
  if (message.type === 'tool' && (message.secondary_type === 'tool_result' || message.secondary_type === 'bash_output')) return null
  if (isRepeatedReply(message)) return null
  if (!getMessageTypeConfig(message).visual.show) return null
  const n = []
  // Tool calls follow their toggle; a sub-agent's launch is a sub-agent, not a tool.
  if (((isToolMessage(message) || isToolProgress(message) || isToolCount(message)) && message.primary_category !== 'SUBAGENT') || isSubagentTodo(message)) n.push('showToolCalls')
  if (isThinking(message)) n.push('showThinking')
  if (message.primary_category === 'SUBAGENT' || isSubagentTodo(message)) n.push('showSubagents')
  return n
}

/**
 * Does a message of this kind get a row, with these show options?
 * show: the toolbar's options - { showToolCalls, showThinking, showSubagents } (unset: on).
 */
export function isShownKind(message, show = {}) {
  const n = needs(message)
  return !!n && n.every(option => show[option] !== false)
}

/** The kind of row a message makes (the keys above). */
export function rowKind(message) {
  const n = isNoiseProgress(message) || isInExchange(message) ? null : needs(message)
  if (!n) return 'none'
  if (isSubagentChild(message)) return 'subagent_child'
  if (isTodo(message)) return 'todo'
  return KIND_OF_NEEDS[n.join(',')]
}

/**
 * How many rows the not-yet-loaded part of a history makes with these show
 * options. counts: rows by kind (the server's older_counts); todo_loaded: a todo
 * list is among the loaded messages (then none of the older ones is a row;
 * otherwise the newest of them is).
 */
export function shownOf(counts, show = {}, { todo_loaded = false } = {}) {
  let rows = 0
  for (const [kind, count] of Object.entries(counts || {})) {
    if (kind === 'todo') rows += todo_loaded ? 0 : Math.min(1, count)
    else if (ROW_KINDS[kind]?.every(option => show[option] !== false)) rows += count
  }
  return rows
}
