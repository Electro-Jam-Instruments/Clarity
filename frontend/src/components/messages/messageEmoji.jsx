import {
  Wrench16Regular, Person20Regular, Lightbulb20Regular, Wrench20Regular, Checkmark20Regular,
  HourglassHalf20Regular, Info20Regular, ErrorCircle20Regular, Bot20Regular, FlagCheckered20Regular,
  CheckmarkCircle20Regular, FolderSearch20Regular, TaskListLtr20Regular, Target20Regular,
  GlobeSearch20Regular, Accessibility20Regular, Bug20Regular, BotSparkle20Regular, ArrowSwap20Regular
} from '@fluentui/react-icons'
import { isSubagentStart } from '@shared/utils/rowKinds.js'
import { isExchangeRow } from '@shared/config/sentBy.js'

/**
 * ONE home for message → emoji resolution.
 *
 * These emojis feed screen-reader labels (aria-label / document-mode text) as
 * well as the visual bubbles, so output must stay stable. `getMessageEmoji`
 * returns plain emoji strings for every arm except `hasToolUse`, which renders
 * a React wrench icon visually — pass { asString: true } wherever the result
 * lands in text/aria content (never React elements).
 */

// Helper: Get emoji for subagent based on agent type
export const getSubagentEmoji = (message) => {
  const agentType = message.metadata?.agent_type
  if (!agentType) return '📨'  // Default for unknown agent type

  // Map agent types to emojis
  // Note: agentType can be "general-purpose", "Explore", "Plan", etc.
  const agentTypeNormalized = agentType.toLowerCase()

  if (agentTypeNormalized === 'explore') return '🔭'
  if (agentTypeNormalized === 'plan') return '📋'
  if (agentTypeNormalized === 'general-purpose') return '🎯'
  if (agentTypeNormalized === 'websearch' || agentTypeNormalized === 'web_search') return '🔍'
  if (agentTypeNormalized === 'strategic-planner') return '📋'
  if (agentTypeNormalized === 'fluent-ui-accessibility-expert') return '♿'
  if (agentTypeNormalized === 'bug-fix-specialist') return '🐛'

  // Default for any other agent type
  return '📨'
}

// Helper: Get emoji for message type
export const getMessageEmoji = (message, { asString = false } = {}) => {
  if (isExchangeRow(message)) return ''   // its words say it all: who to whom, and what (#148)
  if (message.type === 'user') return '👤'
  if (message.type === 'thinking') return '💭'
  if (message.type === 'tool_call' && !['Task', 'Agent'].includes(message.metadata?.tool_name)) return '🔧'
  if (message.type === 'tool' || message.type === 'tool_result') return '✓'
  if (message.type === 'tool_progress') return '⏳'
  // Subagent messages - use agent-specific emoji
  if (isSubagentStart(message)) {
    // For subagent_start, get emoji from toolInput.subagent_type
    const agentType = message.metadata?.tool_input?.subagent_type
    return getSubagentEmoji({ metadata: { agent_type: agentType } })
  }
  if (message.type === 'subagent_prompt' || message.secondary_type === 'subagent_prompt') return getSubagentEmoji(message)
  if (message.type === 'subagent_result' || message.secondary_type === 'subagent_result') return getSubagentEmoji(message)
  if (message.type === 'subagent_complete' || message.secondary_type === 'subagent_complete') return getSubagentEmoji(message)
  // Sub-agent narration: streaming assistant text nested under a Task is category
  // SUBAGENT but type text/assistant — give it the agent icon, not the generic 🤖.
  if (message.primary_category === 'SUBAGENT') return getSubagentEmoji(message)
  if (message.type === 'system') return 'ℹ️'
  if (message.type === 'error') return '❌'
  if (message.type === 'text' || message.type === 'assistant') return '🤖'
  if (message.type === 'session_result') return '🏁'
  if (message.metadata?.has_tool_use) {
    return asString
      ? '🔧'
      : <Wrench16Regular style={{ color: 'var(--colorPaletteYellowForeground1)' }} />
  }
  return '🤖'
}

// WHAT IS DRAWN: LINE ICONS, NOT EMOJI (Brett, 2026-10-31: the checkered-flag
// emoji "reads poorly against the dark theme ... would love for all of our
// icons to look more like" the Ready status icon - Fluent's stroke style). Each
// emoji above has its Fluent line icon here, drawn in the row's own text colour
// (so it has the text's contrast) - an error in the theme's red. Only the
// PICTURE changes: the emoji strings above still feed each row's spoken name,
// so what a screen reader says is unchanged. aria-hidden: the row's name says it.
const SUBAGENT_ICON = {
  explore: FolderSearch20Regular,
  plan: TaskListLtr20Regular,
  'strategic-planner': TaskListLtr20Regular,
  'general-purpose': Target20Regular,
  websearch: GlobeSearch20Regular,
  web_search: GlobeSearch20Regular,
  'fluent-ui-accessibility-expert': Accessibility20Regular,
  'bug-fix-specialist': Bug20Regular
}
const ICON_BY_EMOJI = {
  '👤': Person20Regular, '💭': Lightbulb20Regular, '🔧': Wrench20Regular, '✓': Checkmark20Regular,
  '⏳': HourglassHalf20Regular, 'ℹ️': Info20Regular, '❌': ErrorCircle20Regular, '🤖': Bot20Regular,
  '🏁': FlagCheckered20Regular, '✅': CheckmarkCircle20Regular
}
const iconStyle = { fontSize: '1.25em', flexShrink: 0 }

/** The line icon for a message (or a progress group's done mark), as React. */
export const getMessageIcon = (message, { done = false } = {}) => {
  if (isExchangeRow(message)) return <ArrowSwap20Regular aria-hidden="true" style={iconStyle} />
  const emoji = done ? '✅' : getMessageEmoji(message, { asString: true })
  let Icon = ICON_BY_EMOJI[emoji]
  if (!Icon) {
    // A sub-agent: by its kind (where the emoji came from), else the generic one.
    const kind = String(message.metadata?.agent_type || message.metadata?.tool_input?.subagent_type || '').toLowerCase()
    Icon = SUBAGENT_ICON[kind] || BotSparkle20Regular
  }
  const color = emoji === '❌' ? 'var(--colorPaletteRedForeground1)' : 'currentColor'
  return <Icon aria-hidden="true" style={{ ...iconStyle, color }} />
}

/** The icon for the in-flight streaming bubble: thinking or the reply. */
export const getStreamingIcon = (isThinking) => {
  const Icon = isThinking ? Lightbulb20Regular : Bot20Regular
  return <Icon aria-hidden="true" style={iconStyle} />
}
