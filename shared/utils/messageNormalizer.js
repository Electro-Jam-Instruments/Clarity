// shared/utils/messageNormalizer.js

import { logger, LOG_CATEGORIES } from './logging/logger.js';
import { describeModelEffort } from '../config/effort.js';

/**
 * Message Normalizer - SINGLE source of truth for message transformation
 * Used by the frontend only: Claude output is normalised in the browser, while
 * ACP agents (Copilot, Grok, Codex) are normalised on the server
 * (clarity-server/src/providers/copilot/CopilotNormalizer.js).
 *
 * Converts any message source (Claude Code CLI, API responses) into StandardMessage format.
 * NOW RETURNS ARRAYS to support splitting content blocks into separate messages.
 *
 * StandardMessage format:
 * {
 *   id: string,
 *   type: 'user' | 'text' | 'tool_call' | 'tool' | 'system' | 'error' | 'thinking',
 *   content: string | array,  // For UnifiedMessageDisplay compatibility
 *   textContent: string,      // Always present - extracted text
 *   timestamp: string,
 *   metadata: object          // Contains parentId, blockIndex for split messages
 * }
 */

/**
 * Message Category System
 *
 * Every message gets assigned:
 * - primaryCategory: WHO or WHAT SYSTEM (6 types)
 * - secondaryType: SPECIFIC PURPOSE (17 types)
 * - context: Array of context flags (compact, error_recovery, etc.)
 */

// Primary categories (6 types)
export const PRIMARY_CATEGORIES = {
  USER: 'USER',           // Messages from human user
  ASSISTANT: 'ASSISTANT', // Claude's responses and reasoning
  TOOL: 'TOOL',          // Tool execution results
  SUBAGENT: 'SUBAGENT',  // Agent-to-agent communication
  SYSTEM: 'SYSTEM',      // System notifications and events
  SESSION: 'SESSION'     // Session lifecycle messages
}

// Secondary types (17 types)
export const SECONDARY_TYPES = {
  // USER types
  user_text: 'user_text',
  user_command: 'user_command',

  // ASSISTANT types
  assistant_text: 'assistant_text',
  thinking: 'thinking',
  // analysis: 'analysis',  // NOT CURRENTLY USED - Placeholder for future feature

  // TOOL types
  tool_call: 'tool_call',
  tool_result: 'tool_result',
  tool_error: 'tool_error',
  bash_output: 'bash_output',
  web_search: 'web_search',

  // SUBAGENT types
  subagent_start: 'subagent_start',    // Task tool launch - the parent/container
  subagent_prompt: 'subagent_prompt',  // Prompt sent to subagent
  subagent_result: 'subagent_result',  // Result from subagent
  subagent_complete: 'subagent_complete', // Subagent FINISHED (task_notification) — its answer, spoken

  // TOOL PROGRESS types
  tool_progress: 'tool_progress',      // Progress updates from tool execution (task_progress events)

  // SYSTEM types
  system_notification: 'system_notification',
  error: 'error',
  session_init: 'session_init',
  // An agent sent something this build does not understand. Its own type so it
  // can render COLLAPSED with the payload inside — a bare "Unknown event: x"
  // told you a name and threw the data away, which is the one thing you need to
  // work out what it was. system_notification could not be reused: it is the
  // generic fallback for several other messages and renders fully expanded and
  // read aloud, which is exactly wrong for a protocol frame.
  unknown_event: 'unknown_event',
  // A system notice worth SEEING but never worth hearing: shown collapsed, never
  // read aloud. For agent bookkeeping that carries real text (a hook's output, a
  // repeat retry) — as opposed to unknown_event, which is a frame nobody
  // recognised at all.
  system_quiet: 'system_quiet',

  // SESSION types
  session_result: 'session_result',
  session_stopped: 'session_stopped',
  compact_summary: 'compact_summary',
  session_continuation: 'session_continuation',
  todo: 'todo',
  copilot_plan: 'copilot_plan'
}

// Context flags (backend-provided). Module-internal: de-exported in the 2026-07
// convergence pass (zero external importers in either the ESM or CJS surface;
// only in-file use is the compact flag push in normalizeMessage).
const CONTEXT_FLAGS = {
  compact: 'compact',              // Part of compact summary
  error_recovery: 'error_recovery', // Part of error recovery (future)
  agent_chain: 'agent_chain'       // Part of agent chain (future)
}

/**
 * SUMMARY heading pattern - detects markdown summary headings
 * Matches: # BRIEF SUMMARY:, ## SUMMARY, # SUMMARY (case-insensitive, at line start)
 */
export const SUMMARY_HEADING_PATTERN = /^#{1,2}\s*(BRIEF\s+)?SUMMARY:?/im

/**
 * Check if a message is "done enough" to trigger:
 * - Copy to edit field
 * - Bold/bright text in session list
 * - Reorder to top of session list
 *
 * A message is "done enough" if:
 * 1. It's a session_result (session complete), OR
 * 2. It contains a SUMMARY heading (# BRIEF SUMMARY:, ## SUMMARY, # SUMMARY)
 *
 * @param {Object} message - Normalized message object
 * @returns {boolean} True if message is "done enough"
 */
export function isDoneEnoughMessage(message) {
  const primaryCategory = message.primary_category || message.metadata?.primary_category
  const secondaryType = message.secondary_type || message.metadata?.secondary_type

  // NEVER consider subagent messages as "done enough"
  // Subagent completion doesn't mean the main session is done - work continues after
  if (primaryCategory === PRIMARY_CATEGORIES.SUBAGENT) {
    return false
  }

  // Session complete (Claude finished responding)
  if (primaryCategory === PRIMARY_CATEGORIES.SESSION &&
      secondaryType === SECONDARY_TYPES.session_result) {
    return true
  }

  // Check for SUMMARY heading in text content
  // Only for ASSISTANT messages - not subagent results or tool outputs
  const textContent = message.text_content || message.content || ''
  if (typeof textContent === 'string' && SUMMARY_HEADING_PATTERN.test(textContent)) {
    // Additional guard: only match if this is assistant text, not tool/subagent content
    if (primaryCategory === PRIMARY_CATEGORIES.ASSISTANT || !primaryCategory) {
      return true
    }
  }

  return false
}

/**
 * Agent Type Cache
 *
 * Maps tool_use_id → agent type for subagent messages.
 * When a Task tool is called, we store the agent type (Explore, Plan, etc.)
 * so when the subagent_prompt arrives, we can look it up.
 *
 * Cleared on session reset to prevent memory leaks.
 */
const agentTypeCache = new Map()

/**
 * Is this the subagent-launching tool? Claude Code renamed `Task` to `Agent`
 * (2026); every subagent check must accept both, or launches degrade to plain
 * tool calls and nothing about the subagent is announced.
 */
export function isAgentToolName(name) {
  return name === 'Task' || name === 'Agent'
}

/** tool_use_id → the Agent call's `description` (e.g. "List files") for spoken labels */
const agentDescriptionCache = new Map()

/** tool_use_ids already reported as finished — one subagent_complete per agent */
const completedAgentIds = new Set()

/**
 * Sub-agents whose finish was SAID (Brett, 2026-11-28): a sub-agent woken again
 * finishes again and again; its row still shows running and done each time, but
 * "<description> finished: ..." is said only the first time. Never cleared by a
 * wake (completedAgentIds is). A later finish carries metadata.said_before.
 */
const saidFinishIds = new Set()
const finishSaid = (id) => { if (!id) return false; const before = saidFinishIds.has(id); saidFinishIds.add(id); return before }

/**
 * A sub-agent's id (the CLI's agentId, a notification's task_id) → the Agent
 * tool_use id that launched it. A background agent that ended its turn
 * can be woken again by its own Monitors, background tasks or a SendMessage;
 * the notification of each later finish names it ONLY by its agentId. Learnt
 * from its own events (agent_id beside parent_tool_use_id) and from the launch
 * acknowledgement ("Async agent launched ... agentId: <id>").
 */
const agentToolIds = new Map()

/** The launch id of the sub-agent whose own work this event is, or null (its progress is not work). */
const agentWorkOf = (event) => (event?.parent_tool_use_id && event.type !== 'system') ? event.parent_tool_use_id : null

/**
 * Cache for tool names by tool_use_id
 * Used to look up tool name when processing tool_result messages
 */
const toolNameCache = new Map()

/**
 * Store agent type for a tool_use_id
 * @param {string} toolUseId - The tool_use_id from the Task tool
 * @param {string} agentType - The subagent_type (Explore, Plan, general-purpose, etc.)
 */
function cacheAgentType(toolUseId, agentType) {
  if (toolUseId && agentType) {
    agentTypeCache.set(toolUseId, agentType)
  }
}

/**
 * Get cached agent type for a parent_tool_use_id
 * @param {string} parentToolUseId - The parent_tool_use_id from subagent message
 * @returns {string|null} The agent type or null if not found
 */
function getCachedAgentType(parentToolUseId) {
  return agentTypeCache.get(parentToolUseId) || null
}

/**
 * Get primary category from event
 * @param {Object} event - Raw event from the Claude CLI stream
 * @param {Object} message - Optional message object (for split blocks)
 * @returns {string} Primary category (one of PRIMARY_CATEGORIES)
 */
function getPrimaryCategory(event, message = null) {
  // SUBAGENT - Task tool launches are subagent parents, not regular tools
  // Check this FIRST before the general TOOL check
  if (message && message.type === 'tool_call' && isAgentToolName(message.metadata?.tool_name)) {
    return PRIMARY_CATEGORIES.SUBAGENT
  }

  // A standalone thinking event ({type:'thinking'}) is the assistant thinking,
  // not a system notice - the same shape as a split thinking block (see
  // getSecondaryType; Brett, 2026-10-31).
  if (event?.type === 'thinking' && message?.type === 'thinking') {
    return PRIMARY_CATEGORIES.ASSISTANT
  }

  // Check message type first (overrides event type for split blocks)
  // This handles tool_use and tool_result blocks that are split from assistant/user messages
  // Also handles web_search_result messages which are tool outputs
  if (message && (message.type === 'tool_call' || message.type === 'tool' || message.type === 'tool_result' || message.type === 'web_search_result')) {
    return PRIMARY_CATEGORIES.TOOL
  }

  // SUBAGENT - check message type for subagent prompts/results (created from user events with parent_tool_use_id)
  if (message && (message.type === 'subagent_prompt' || message.type === 'subagent_result' || message.type === 'subagent_start' || message.type === 'subagent_complete')) {
    return PRIMARY_CATEGORIES.SUBAGENT
  }

  // SUBAGENT - any event nested under a parent tool_use is a sub-agent message,
  // INCLUDING the sub-agent's streaming assistant narration. This MUST be checked
  // before the USER/ASSISTANT checks below: sub-agent narration arrives as
  // type 'assistant' WITH a parent_tool_use_id, so the assistant check would
  // otherwise claim it first and it would render as a plain, uncolored reply.
  if (event.parent_tool_use_id) {
    return PRIMARY_CATEGORIES.SUBAGENT
  }

  // USER - messages from human
  if (event.role === 'user' || event.message?.role === 'user' || event.type === 'user') {
    return PRIMARY_CATEGORIES.USER
  }

  // ASSISTANT - Claude's responses
  if (event.role === 'assistant' || event.message?.role === 'assistant' || event.type === 'assistant') {
    return PRIMARY_CATEGORIES.ASSISTANT
  }

  // TOOL - tool execution results and progress
  if (event.type === 'tool_use' || event.type === 'tool_result' || event.type === 'server_tool_use' || event.type === 'web_search_tool_result' || event.type === 'task_progress' || event.type === 'task_started' || event.type === 'tool_progress') {
    return PRIMARY_CATEGORIES.TOOL
  }

  // System with task_* subtypes are tool progress (subagent progress updates)
  if (event.type === 'system' && event.subtype?.startsWith('task_')) {
    return PRIMARY_CATEGORIES.TOOL
  }

  // SESSION - session lifecycle events
  // Check both event.type AND message.type since 'result' events get normalized to 'session_result' messages
  if (event.type === 'session_result' || event.type === 'result' || event.type === 'session_stopped' || event.subtype === 'compact_summary') {
    return PRIMARY_CATEGORIES.SESSION
  }
  // Also check message.type for already-normalized session_result messages
  if (message && message.type === 'session_result') {
    return PRIMARY_CATEGORIES.SESSION
  }

  // SYSTEM - everything else (errors, notifications, etc.)
  return PRIMARY_CATEGORIES.SYSTEM
}

/**
 * Get secondary type from event and metadata
 * @param {Object} event - Raw event from the Claude CLI stream
 * @param {Object} metadata - Metadata object being built
 * @param {Object} message - Optional message object (for split blocks)
 * @returns {string} Secondary type (one of SECONDARY_TYPES)
 */
function getSecondaryType(event, metadata, message = null) {
  const primaryCategory = getPrimaryCategory(event, message)

  // USER types
  if (primaryCategory === PRIMARY_CATEGORIES.USER) {
    // Check if it's a slash command or regular text
    if (event.text && event.text.trim().startsWith('/')) {
      return SECONDARY_TYPES.user_command
    }
    return SECONDARY_TYPES.user_text
  }

  // ASSISTANT types
  if (primaryCategory === PRIMARY_CATEGORIES.ASSISTANT) {
    // NOTE: thinking blocks are split into their own `type:'thinking'` messages
    // upstream — the assistant content-block iterator (~:870) and the top-level
    // thinking handler (~:1180) — so an assistant message never reaches here carrying
    // a thinking block. A former `event.content.some(...=== 'thinking')` check lived
    // here but was doubly dead: assistant blocks live on `event.message.content`, and
    // coverage over the full 98-test normalizer corpus confirmed it never executed.
    // Removed 2026-07-17 (proven unreachable).
    //
    // THOSE SPLIT-OUT THINKING MESSAGES ARE THINKING (Brett, 2026-10-31: "should
    // be the same when it lands in the message list"). They reached here as
    // ASSISTANT and were tagged assistant_text, so a Claude session's thinking
    // was ASSISTANT:assistant_text while Codex/Copilot/Grok's is
    // ASSISTANT:thinking - and everything keyed on the type (the Show thinking
    // toggle, the reading rules, the row's look) treated it as an answer.
    if (message?.type === 'thinking') return SECONDARY_TYPES.thinking
    return SECONDARY_TYPES.assistant_text
  }

  // TOOL types
  if (primaryCategory === PRIMARY_CATEGORIES.TOOL) {
    // Tool progress events — both SDK types
    if (event.type === 'task_progress' || event.type === 'task_started' ||
        event.type === 'tool_progress' ||
        (event.type === 'system' && event.subtype?.startsWith('task_')) ||
        (message && message.type === 'tool_progress')) {
      return SECONDARY_TYPES.tool_progress
    }

    // Check message type first (handles split blocks from assistant/user messages)
    if (message) {
      if (message.type === 'tool_call') {
        return SECONDARY_TYPES.tool_call
      }
      // Web search results
      if (message.type === 'web_search_result') {
        return SECONDARY_TYPES.web_search
      }
      if (message.type === 'tool' || message.type === 'tool_result') {
        // Check for tool errors
        if (event.is_error || event.error) {
          return SECONDARY_TYPES.tool_error
        }
        return SECONDARY_TYPES.tool_result
      }
    }

    // Check for tool errors
    if (event.is_error || event.error) {
      return SECONDARY_TYPES.tool_error
    }

    // Check for web_search_tool_result event type
    if (event.type === 'web_search_tool_result' || metadata.is_web_search) {
      return SECONDARY_TYPES.web_search
    }

    // Check specific tool types by tool name
    if (event.tool && event.tool.name) {
      if (event.tool.name === 'bash' || event.tool.name === 'Bash') {
        return SECONDARY_TYPES.bash_output
      }
      if (event.tool.name === 'web_search' || event.tool.name === 'WebSearch') {
        return SECONDARY_TYPES.web_search
      }
    }

    // Default to tool_result
    return SECONDARY_TYPES.tool_result
  }

  // SUBAGENT types
  if (primaryCategory === PRIMARY_CATEGORIES.SUBAGENT) {
    // Task tool_call is the parent/start of subagent work
    if (message && message.type === 'tool_call' && isAgentToolName(message.metadata?.tool_name)) {
      return SECONDARY_TYPES.subagent_start
    }
    // Check message type first (handles messages created with explicit type)
    if (message && message.type === 'subagent_prompt') {
      return SECONDARY_TYPES.subagent_prompt
    }
    if (message && message.type === 'subagent_result') {
      return SECONDARY_TYPES.subagent_result
    }
    if (message && message.type === 'subagent_start') {
      return SECONDARY_TYPES.subagent_start
    }
    if (message && message.type === 'subagent_complete') {
      return SECONDARY_TYPES.subagent_complete
    }
    // A sub-agent's thinking is thinking (issue #69): the Show thinking
    // button hides it, as it does the main conversation's (rowKinds.js
    // subagent_thinking).
    if (message && message.type === 'thinking') {
      return SECONDARY_TYPES.thinking
    }
    // Check if it's a prompt to subagent or result from subagent based on event
    if (event.type === 'tool_use' || event.type === 'server_tool_use') {
      return SECONDARY_TYPES.subagent_prompt
    }
    return SECONDARY_TYPES.subagent_result
  }

  // SYSTEM types
  if (primaryCategory === PRIMARY_CATEGORIES.SYSTEM) {
    // Check for errors
    if (event.type === 'error' || event.is_error) {
      return SECONDARY_TYPES.error
    }

    // Check for session init (backend sends 'init', not 'session_init')
    if (event.subtype === 'init' || event.subtype === 'session_init' || metadata.is_session_init) {
      return SECONDARY_TYPES.session_init
    }

    // Seen, understood, and deliberately silent (hook output, repeat retries).
    if (metadata.quiet) {
      return SECONDARY_TYPES.system_quiet
    }

    // Unrecognised event / system subtype: collapsed, named, never read aloud
    if (metadata.unknown) {
      return SECONDARY_TYPES.unknown_event
    }

    // Default to system_notification
    return SECONDARY_TYPES.system_notification
  }

  // SESSION types
  if (primaryCategory === PRIMARY_CATEGORIES.SESSION) {
    // Check for compact summary
    if (metadata.is_compact_summary) {
      return SECONDARY_TYPES.compact_summary
    }

    // Check for session continuation (compact summary context)
    if (metadata.is_session_continuation) {
      return SECONDARY_TYPES.session_continuation
    }

    // Check for session result
    // 'result' event type gets normalized to 'session_result' message type
    if (event.type === 'session_result' || event.type === 'result' || (message && message.type === 'session_result')) {
      return SECONDARY_TYPES.session_result
    }

    // Check for session stopped (expected during model switch)
    if (event.type === 'session_stopped') {
      return SECONDARY_TYPES.session_stopped
    }

    // Check for TODO (injected by frontend, but handle here for completeness)
    if (event.type === 'todo' || metadata.is_todo) {
      return SECONDARY_TYPES.todo
    }

    // Default to session_result
    return SECONDARY_TYPES.session_result
  }

  // Fallback (should never reach here)
  logger.warn(LOG_CATEGORIES.ERRORS, 'errors.parsing', `[messageNormalizer] Unknown category for event type: ${event.type}`)
  return SECONDARY_TYPES.system_notification
}

/**
 * Get context flags from event and metadata
 * @param {Object} event - Raw event from the Claude CLI stream
 * @param {Object} metadata - Metadata object being built
 * @returns {Array<string>} Array of context flags
 */
function getContext(event, metadata) {
  const context = []

  // Compact context - message is part of compact summary
  if (metadata.is_compact_summary || metadata.is_session_continuation) {
    context.push(CONTEXT_FLAGS.compact)
  }

  // Future contexts (placeholders)
  // error_recovery - message is part of error recovery flow
  // agent_chain - message is part of agent chain

  return context
}

/**
 * Add category fields to a message object
 * @param {Object} message - Message object to augment
 * @param {Object} event - Original event for category detection
 * @param {Object} metadata - Message metadata
 * @returns {Object} Message with category fields added
 */
function addCategories(message, event, metadata) {
  const primaryCategory = getPrimaryCategory(event, message)
  const secondaryType = getSecondaryType(event, metadata, message)
  const context = getContext(event, metadata)

  // Composite messageType for config lookup: "PRIMARY:secondary"
  const messageType = `${primaryCategory}:${secondaryType}`

  return {
    ...message,
    primary_category: primaryCategory,
    secondary_type: secondaryType,
    message_type: messageType,
    context
  }
}

/**
 * Generate unique message ID
 */
function generateMessageId() {
  return `msg-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
}

/**
 * Detect if message content contains questions requiring user input
 * Uses hybrid approach with multiple detection methods for highest reliability
 * @param {string} content - Message content to analyze
 * @returns {boolean} True if message contains questions for user
 */
function detectQuestionsForUser(content) {
  if (!content || typeof content !== 'string') {
    return false;
  }

  // Method 1: Check for emoji prefix (explicit marking)
  const questionEmojis = ['❓', '🤔', '💬'];
  const hasQuestionEmoji = questionEmojis.some(emoji =>
    content.trim().startsWith(emoji)
  );
  if (hasQuestionEmoji) {
    return true;
  }

  // Method 2: Check for explicit question headers (case-insensitive)
  const questionHeaders = [
    /open questions/i,
    /questions for (you|user)/i,
    /please answer/i,
    /provide your answers/i
  ];
  const hasQuestionHeader = questionHeaders.some(pattern =>
    pattern.test(content)
  );
  if (hasQuestionHeader) {
    return true;
  }

  // Method 3: Check for multiple-choice format (at least 3 options)
  // Matches: "Option A:", "option a:", "OPTION A:", etc.
  const optionMatches = content.match(/option [a-z]:/gi);
  if (optionMatches && optionMatches.length >= 3) {
    return true;
  }

  return false;
}

/**
 * Extract text content from various formats
 */
function extractTextContent(content) {
  // Already a string
  if (typeof content === 'string') {
    // Handle system messages like "<system>Tool ran without output or errors</system>"
    if (content.includes('<system>') && content.includes('</system>')) {
      const match = content.match(/<system>(.*?)<\/system>/s)
      if (match && match[1].includes('Tool ran without output')) {
        return 'Succeeded'
      }
    }
    return content
  }

  // Array of content blocks
  if (Array.isArray(content)) {
    const textParts = []

    for (const block of content) {
      // Handle plain strings in array
      if (typeof block === 'string') {
        textParts.push(block)
      } else if (block.type === 'text' && block.text) {
        textParts.push(block.text)
      } else if (block.type === 'tool_use' && block.name) {
        // Format tool input for readability
        const toolInput = block.input || {}
        let formattedInput = ''

        if (typeof toolInput === 'string') {
          formattedInput = toolInput
        } else if (toolInput.command) {
          formattedInput = toolInput.command
        } else if (toolInput.path || toolInput.pattern) {
          formattedInput = toolInput.path || toolInput.pattern || JSON.stringify(toolInput)
        } else if (Object.keys(toolInput).length > 0) {
          formattedInput = JSON.stringify(toolInput, null, 2)
        }

        textParts.push(`Tool: ${block.name}\n${formattedInput}`)
      } else if (block.type === 'tool_result') {
        // Extract from tool_result
        if (typeof block.content === 'string') {
          textParts.push(block.content)
        } else if (Array.isArray(block.content)) {
          textParts.push(extractTextContent(block.content))
        }
      } else if (block.type === 'image') {
        // Image blocks - just note they exist
        textParts.push('[Image]')
      } else if (block.text) {
        // Fallback: any object with a text property
        textParts.push(block.text)
      } else if (block.content) {
        // Fallback: any object with a content property
        textParts.push(typeof block.content === 'string' ? block.content : extractTextContent(block.content))
      } else if (typeof block === 'object' && block !== null) {
        // Last resort: stringify unknown object types
        textParts.push(JSON.stringify(block))
      }
    }

    return textParts.filter(Boolean).join('\n')
  }

  // Object with text property
  if (content && content.text) {
    return content.text
  }

  return ''
}

/**
 * Normalize message from any source to StandardMessage format
 * NOW RETURNS ARRAY of messages (to support splitting content blocks)
 *
 * @param {Object} message - Raw message from Claude Code CLI or API
 * @returns {Array<Object>} Array of StandardMessages
 */
function normalizeMessage(message) {
  const results = _normalizeMessageInner(message)
  return results
}

function _normalizeMessageInner(message) {
  if (!message || typeof message !== 'object') {
    const metadata = { source: 'unknown' }
    // Create fake event for category detection
    const fakeEvent = { type: 'error', role: 'system' }

    return [addCategories({
      id: generateMessageId(),
      type: 'error',
      content: 'Invalid message',
      text_content: 'Invalid message',
      timestamp: new Date().toISOString(),
      metadata,
      // EVERY constructor carries isHistory — a message without it reads as
      // `undefined`, which the announce path treats as LIVE and speaks aloud.
      // This synthetic guard message is never a replay, so it is always live.
      is_history: false
    }, fakeEvent, metadata)]
  }

  const timestamp = message.timestamp || new Date().toISOString()
  const id = message.id || generateMessageId()

  // ALREADY normalized (from current chat system) - wrap in array
  if (message.text_content && message.role) {
    const metadata = message.metadata || {}
    // Create fake event for category detection
    const fakeEvent = { type: message.type || message.role, role: message.role }

    return [addCategories({
      id,
      type: message.role,
      content: message.content,
      text_content: message.text_content,
      timestamp,
      metadata,
      // Carry the replay tag through. This branch previously DROPPED it, so an
      // already-normalized event that was tagged isHistory:true by the server
      // arrived here as `undefined` — and the announce path speaks anything
      // that isn't positively history. That is the re-read-old-content class.
      is_history: message.is_history === true
    }, fakeEvent, metadata)]
  }

  // Claude Code CLI event format - returns array
  if (message.type) {
    return normalizeClaudeCliEvent(message)
  }

  // Anthropic API message format (from current chat) - wrap in array
  if (message.role && message.content) {
    const textContent = extractTextContent(message.content)
    const metadata = {
      source: 'api',
      has_tool_use: Array.isArray(message.content) && message.content.some(b => b.type === 'tool_use'),
      ...(message.metadata || {})
    }
    // Create fake event for category detection
    const fakeEvent = { type: message.role, role: message.role }

    return [addCategories({
      id,
      type: message.role,
      content: message.content,
      text_content: textContent,
      timestamp,
      metadata
    }, fakeEvent, metadata)]
  }

  // Fallback: try to extract whatever we can - wrap in array
  const content = message.content || message.text || message.message || ''
  const textContent = extractTextContent(content)
  const metadata = { source: 'unknown', original_message: message }
  // Create fake event for category detection
  const fakeEvent = { type: message.role || 'text', role: message.role || 'user' }

  return [addCategories({
    id,
    type: message.role || 'text',
    content,
    text_content: textContent,
    timestamp,
    metadata
  }, fakeEvent, metadata)]
}

/**
 * Normalize Claude Code CLI event specifically
 * NOW RETURNS ARRAY of messages (splitting content blocks into individual messages)
 */
function normalizeClaudeCliEvent(event) {
  // Claude Code marks each queued command "started" then "completed"
  // ({command_uuid, state}) — typically right before a turn begins, often one a
  // finished sub-agent triggered. No text, nothing for a person: it used to show
  // as "Unknown event: command_lifecycle" (2026-09-27).
  if (event.type === 'command_lifecycle') return null

  const timestamp = new Date().toISOString()
  const parentId = event.id || generateMessageId()
  const isHistory = event.is_history === true // Preserve isHistory flag from backend

  // A sub-agent's OWN event (its work, under its launch's id). It names the agent
  // (agent_id); and work after a finish means it was woken again: it is
  // running, and its next notification is a finish again, not a repeat.
  const workOf = agentWorkOf(event)
  if (workOf) {
    if (event.agent_id) agentToolIds.set(event.agent_id, workOf)
    completedAgentIds.delete(workOf)
  }

  // System events (skip task_* subtypes — handled by dedicated tool_progress handler below)
  const isTaskSubtype = event.type === 'system' && event.subtype?.startsWith('task_')
  if (event.type === 'system' && !isTaskSubtype) {
    let content = ''

    // Build metadata object first (before using it in if/else chain)
    const metadata = {
      source: 'claude-cli',
      subtype: event.subtype,
      status: event.status,
      compact_metadata: event.compact_metadata,
      cwd: event.cwd,
      model: event.model
    };

    // Handle different system subtypes
    if (event.subtype === 'init') {
      // Build detailed init message with all available info
      const toolCount = Array.isArray(event.tools) ? event.tools.length : 0;
      const agentCount = Array.isArray(event.agents) ? event.agents.length : 0;
      const slashCommandCount = Array.isArray(event.slash_commands) ? event.slash_commands.length : 0;

      // Expanded view (full details)
      const fullDetails = [
        'Session initialized',
        `Directory: ${event.cwd || 'unknown'}`,
        `Model: ${event.model || 'unknown'}`,
        `Version: ${event.claude_code_version || 'unknown'}`,
        `Tools: ${toolCount} available`,
        `Agents: ${agentCount} available`,
        `Slash Commands: ${slashCommandCount} available`,
        '',
        'Available Tools:',
        ...(Array.isArray(event.tools) ? event.tools.map(t => `  • ${t}`) : []),
        '',
        'Available Agents:',
        ...(Array.isArray(event.agents) ? event.agents.map(a => `  • ${a}`) : []),
        '',
        'Available Slash Commands:',
        ...(Array.isArray(event.slash_commands) ? event.slash_commands.map(c => `  • /${c}`) : [])
      ].join('\n');

      content = fullDetails;
    } else if (event.subtype === 'status') {
      // Handle specific status events
      if (event.status === 'compacting') {
        // Announce that compaction is starting
        content = 'Compacting conversation...'
        metadata.is_compacting_status = true
      } else {
        // Skip other status events - these are transient and not useful for display
        // Examples: "null", etc.
        return null
      }
    } else if (event.subtype === 'compact_boundary') {
      // Skip compact_boundary - the session continuation summary will handle the completion announcement
      return null
    } else if (event.subtype === 'thinking_tokens') {
      // Skip thinking_tokens - these are internal token-count metrics with no user-facing content
      return null
    } else if (event.subtype === 'notification') {
      // Notification events signal Claude needs attention (e.g. waiting for input,
      // permission prompt). The text can live in several fields depending on CLI
      // version, so probe the common ones rather than rendering a bare placeholder.
      const fromField = event.message || event.content || event.notification ||
                        event.body || event.text || event.title
      // Handle both string and nested-object shapes (e.g. { message: '...' })
      const notifText = typeof fromField === 'string'
        ? fromField
        : (fromField && typeof fromField === 'object'
            ? (fromField.message || fromField.text || fromField.title || '')
            : '')
      const trimmed = (notifText || '').trim()
      if (!trimmed) {
        // No usable text — skip so we don't show an empty "System: notification".
        // Log the raw keys so we can identify the real field if this recurs.
        try {
          console.warn('[messageNormalizer] notification event with no text; keys:',
            Object.keys(event).join(', '))
        } catch { /* diagnostic logging only; the event is skipped either way */ }
        return null
      }
      content = `Notification: ${trimmed}`
      metadata.is_notification = true
    } else if (event.subtype === 'hook_started' || event.subtype === 'hook_progress') {
      // ONE hook reports itself three times: started (empty), progress (a chunk
      // of its output) and response (the whole output). Showing all three put
      // three rows per hook in the transcript, every turn, saying nothing
      // (2026-09-24). Only the response is kept, below.
      return null
    } else if (event.subtype === 'hook_response') {
      // The hook's own output — real text, but not something to read aloud on
      // every turn. Collapsed, silent, openable.
      const hookName = event.hook_name || event.hook_event || 'hook'
      const output = (event.output || event.stdout || '').trim()
      content = output ? `Hook ${hookName}: ${output}` : `Hook ${hookName} finished`
      metadata.quiet = true
      metadata.hook_name = hookName
      metadata.short_summary = `Hook ${hookName}`
    } else if (event.subtype === 'api_retry') {
      // EVERY retry speaks (asked for explicitly, 2026-09-24). Ten retries is ten
      // announcements on purpose: each one is the session failing to get through,
      // and silence after the first would make a stall look like progress.
      const attempt = Number(event.attempt) || 1
      const max = Number(event.max_retries) || null
      const why = event.error || event.error_status || 'a connection problem'
      content = `Retrying after ${why}${max ? ` (attempt ${attempt} of ${max})` : ` (attempt ${attempt})`}`
    } else if (event.subtype === 'vcs_state_changed') {
      // A git event in the working tree — e.g. a sub-agent committing on its
      // worktree branch, or a rebase. Shown as a quiet row in words instead of
      // "System event: vcs_state_changed"; not read aloud (it arrives mid-work).
      const kind = event.kind || 'change'
      const where = String(event.cwd || '').split(/[\\/]/).filter(Boolean).pop()
      content = `Git ${kind}${event.branch ? ` on ${event.branch}` : ''}${where ? ` in ${where}` : ''}`
      metadata.quiet = true
      metadata.short_summary = content
    } else if (event.subtype === 'background_tasks_changed') {
      // CLI bookkeeping (the list of running background tasks), emitted when a
      // sub-agent starts and again when it ends. No text for a person: it used to
      // be read aloud as "System: background_tasks_changed" (2026-09-21).
      return null
    } else if (event.content || event.message) {
      content = event.content || event.message
    } else {
      // A system subtype this build does not know and that carries no text.
      // Shown COLLAPSED as unknown_event (name only) and never read aloud, rather
      // than announcing a raw protocol name as a system notification.
      content = `System event: ${event.subtype || 'no subtype'}`
      metadata.unknown = true
      metadata.short_summary = content
    }

    // Add enhanced metadata for init messages
    if (event.subtype === 'init') {
      const toolCount = Array.isArray(event.tools) ? event.tools.length : 0;
      const agentCount = Array.isArray(event.agents) ? event.agents.length : 0;
      const slashCommandCount = Array.isArray(event.slash_commands) ? event.slash_commands.length : 0;

      // "Opus 5.5 1M at high" - the server adds the model's own name and the
      // session's effort to Claude's init event (2026-10-29). Init comes at the
      // start of every turn, so it names the model; it does not say "started".
      metadata.model_name = event.clarity_model_name || null;
      metadata.effort = event.clarity_effort || null;
      metadata.short_summary = `${describeModelEffort(event.clarity_model_name || event.model || 'unknown', event.clarity_effort)} • ${toolCount} tools`;
      metadata.version = event.claude_code_version;
      metadata.tool_count = toolCount;
      metadata.agent_count = agentCount;
      metadata.slash_command_count = slashCommandCount;
      metadata.tools = event.tools;
      metadata.agents = event.agents;
      metadata.slash_commands = event.slash_commands;
    }

    const normalizedMessage = addCategories({
      id: parentId,
      type: 'system',
      content,
      text_content: content,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)

    return [normalizedMessage]
  }

  // Assistant messages - SPLIT content blocks into separate messages
  if (event.type === 'assistant' || event.type === 'message') {
    if (event.message && Array.isArray(event.message.content)) {
      const contentBlocks = event.message.content
      const messages = []

      contentBlocks.forEach((block, index) => {
        const blockId = `${parentId}-${index}`

        if (block.type === 'text') {
          // Detect if text contains questions requiring user input
          const requiresUserInput = detectQuestionsForUser(block.text);

          const metadata = {
            source: 'claude-cli',
            parent_id: parentId,
            block_index: index
          }
          // Sub-agent narration: carry the cached agent type so it gets the
          // agent-specific icon. Deliberately do NOT copy parent_tool_use_id onto the
          // metadata — the display filter (UnifiedMessageDisplay) hides any message
          // whose metadata.parent_tool_use_id belongs to a collapsed-by-default
          // sub-agent group, which would hide the narration entirely. We want it shown
          // inline (colored + agent-iconed), not folded into the group.
          // (getPrimaryCategory still marks it SUBAGENT via the raw event's parent link.)
          if (event.parent_tool_use_id) {
            metadata.agent_type = getCachedAgentType(event.parent_tool_use_id)
          } else if (event.message.model) {
            // The model that wrote this reply (Claude Code's `default`
            // picks it itself). The session's own replies only - a sub-agent
            // may run another model (modelContext.js answeringModelOf).
            metadata.model = event.message.model
          }

          messages.push(addCategories({
            id: blockId,
            type: 'text',
            content: block.text,
            text_content: block.text,
            timestamp,
            requires_user_input: requiresUserInput,
            metadata,
            is_history: isHistory
          }, event, metadata))
        } else if (block.type === 'tool_use') {
          const toolName = block.name || 'unknown'
          const toolInput = block.input || {}

          // Cache agent type for Task tool calls
          // This allows subagent_prompt messages to look up their agent type
          if (isAgentToolName(toolName) && block.id && toolInput.subagent_type) {
            cacheAgentType(block.id, toolInput.subagent_type)
          }
          if (isAgentToolName(toolName) && block.id && toolInput.description) {
            agentDescriptionCache.set(block.id, toolInput.description)
          }

          // Cache tool name for later lookup when processing tool_result
          if (block.id && toolName) {
            toolNameCache.set(block.id, toolName)
          }

          let formattedInput = ''
          if (typeof toolInput === 'string') {
            formattedInput = toolInput
          } else if (toolInput.command) {
            formattedInput = toolInput.command
          } else if (toolInput.path || toolInput.pattern) {
            formattedInput = toolInput.path || toolInput.pattern || JSON.stringify(toolInput)
          } else if (Object.keys(toolInput).length > 0) {
            formattedInput = JSON.stringify(toolInput, null, 2)
          }

          const content = `Tool: ${toolName}\n${formattedInput}`

          const metadata = {
            source: 'claude-cli',
            parent_id: parentId,
            block_index: index,
            tool_name: toolName,
            tool_input: toolInput,
            tool_id: block.id  // CRITICAL: Required for subagent group linking
          }

          const toolCallMsg = addCategories({
            id: blockId,
            type: 'tool_call',
            content,
            text_content: content,
            timestamp,
            metadata,
            is_history: isHistory
          }, event, metadata)

          messages.push(toolCallMsg)
        } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
          // Handle extended thinking blocks (including redacted/encrypted ones)
          // Opus 4.7 emits redacted_thinking with no readable content — skip these entirely
          // to avoid "[no content]" noise in the UI
          const thinkingText = block.thinking || block.text || ''
          if (!thinkingText || !thinkingText.trim()) {
            return  // Skip empty/redacted thinking blocks (forEach callback return)
          }
          const metadata = {
            source: 'claude-cli',
            parent_id: parentId,
            block_index: index
          }

          messages.push(addCategories({
            id: blockId,
            type: 'thinking',
            content: thinkingText,
            text_content: thinkingText,
            timestamp,
            metadata,
            is_history: isHistory
          }, event, metadata))
        } else if (block.type === 'server_tool_use') {
          // Handle server-executed tools (e.g., web search)
          const toolName = block.name || 'server_tool'
          const toolInput = block.input || {}

          let formattedInput = ''
          if (typeof toolInput === 'string') {
            formattedInput = toolInput
          } else if (Object.keys(toolInput).length > 0) {
            formattedInput = JSON.stringify(toolInput, null, 2)
          }

          const content = `Server Tool: ${toolName}\n${formattedInput}`

          const metadata = {
            source: 'claude-cli',
            parent_id: parentId,
            block_index: index,
            tool_name: toolName,
            tool_input: toolInput,
            is_server_tool: true
          }

          messages.push(addCategories({
            id: blockId,
            type: 'server_tool_use',
            content,
            text_content: content,
            timestamp,
            metadata,
            is_history: isHistory
          }, event, metadata))
        }
      })

      return messages
    }

    // Fallback for simple text
    const content = event.content || event.text || event.message
    const textContent = typeof content === 'string' ? content : extractTextContent(content)
    const requiresUserInput = detectQuestionsForUser(textContent);
    const metadata = { source: 'claude-cli' }

    return [addCategories({
      id: parentId,
      type: 'text',
      content,
      text_content: textContent,
      timestamp,
      requires_user_input: requiresUserInput,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Text delta (streaming)
  if (event.type === 'text_delta' || event.type === 'content_block_delta') {
    // Suppress non-content deltas that produce noise in the UI
    if (event.delta?.type === 'signature_delta') return null   // Crypto signatures for extended thinking — not user content
    if (event.delta?.type === 'input_json_delta') return null  // Partial tool input JSON fragments — final tool_call has complete input

    // event.delta is an object like {type: "text_delta", text: "Hello"} — extract the text string
    const rawDelta = event.delta || {}
    const deltaText = (typeof rawDelta === 'string' ? rawDelta : rawDelta.text || rawDelta.thinking || event.text || '')
    // Note: For streaming deltas, we detect on each chunk
    // The frontend will need to re-evaluate when streaming completes
    const requiresUserInput = detectQuestionsForUser(deltaText);
    const metadata = {
      source: 'claude-cli',
      streaming: true,
      delta: true
    }

    return [addCategories({
      id: parentId,
      type: 'text',
      content: deltaText,
      text_content: deltaText,
      timestamp,
      requires_user_input: requiresUserInput,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Tool use/call
  if (event.type === 'tool_use' || event.type === 'tool_call') {
    const toolName = event.name || 'unknown'
    const toolInput = event.input || event.parameters || {}

    let formattedInput = ''
    if (typeof toolInput === 'string') {
      formattedInput = toolInput
    } else if (toolInput.command) {
      formattedInput = toolInput.command
    } else if (toolInput.path || toolInput.pattern) {
      formattedInput = toolInput.path || toolInput.pattern || JSON.stringify(toolInput)
    } else if (Object.keys(toolInput).length > 0) {
      formattedInput = JSON.stringify(toolInput, null, 2)
    }

    const content = `Tool: ${toolName}\n${formattedInput}`
    const toolId = event.id || parentId
    const metadata = {
      source: 'claude-cli',
      tool_name: toolName,
      tool_input: toolInput,
      tool_id: toolId  // Include toolId for consistency
    }

    // Cache agent type for Task tools so subagent messages can look it up
    if (isAgentToolName(toolName) && toolId) {
      const agentType = toolInput.subagent_type || toolInput.subagentType || 'general-purpose'
      cacheAgentType(toolId, agentType)
      if (toolInput.description) agentDescriptionCache.set(toolId, toolInput.description)
    }

    return [addCategories({
      id: parentId,
      type: 'tool_call',
      content,
      text_content: content,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Tool result
  if (event.type === 'tool_result') {
    let resultContent = event.content ||
                       event.output ||
                       event.result ||
                       (event.data ? event.data.output : null) ||
                       ''

    if (resultContent && typeof resultContent === 'object' && resultContent.content) {
      resultContent = resultContent.content
    }

    const textContent = extractTextContent(resultContent)
    const metadata = {
      source: 'claude-cli',
      tool_name: event.tool_name || event.name
    }

    return [addCategories({
      id: parentId,
      type: 'tool',
      content: resultContent,
      text_content: textContent || '[Tool execution completed]',
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Web search tool result
  if (event.type === 'web_search_tool_result') {
    let resultContent = event.content ||
                       event.output ||
                       event.result ||
                       event.data ||
                       ''

    if (resultContent && typeof resultContent === 'object' && resultContent.content) {
      resultContent = resultContent.content
    }

    const textContent = extractTextContent(resultContent)
    const metadata = {
      source: 'claude-cli',
      is_web_search: true,
      query: event.query
    }

    return [addCategories({
      id: parentId,
      type: 'web_search_result',
      content: resultContent,
      text_content: textContent || '[Web search completed]',
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Subagent completion result (Task agent finished)
  // Check for parent_tool_use_id FIRST - this indicates it's a subagent result, not session result
  if (event.type === 'result' && event.parent_tool_use_id) {
    let resultContent = event.content ||
                       event.output ||
                       event.result ||
                       (event.data ? event.data.output : null) ||
                       ''

    if (resultContent && typeof resultContent === 'object' && resultContent.content) {
      resultContent = resultContent.content
    }

    const textContent = extractTextContent(resultContent)

    // Look up the agent type from cache
    const agentType = getCachedAgentType(event.parent_tool_use_id)

    const metadata = {
      source: 'claude-cli',
      parent_tool_use_id: event.parent_tool_use_id,
      agent_type: agentType,
      is_error: event.is_error,
      usage: event.usage,
      duration_ms: event.duration_ms
    }

    return [addCategories({
      id: parentId,
      type: 'subagent_result',
      content: resultContent,
      text_content: textContent || 'Task completed',
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Session completion result (main session, not subagent)
  if (event.type === 'result') {
    let resultContent = event.content ||
                       event.output ||
                       event.result ||
                       (event.data ? event.data.output : null) ||
                       ''

    if (resultContent && typeof resultContent === 'object' && resultContent.content) {
      resultContent = resultContent.content
    }

    const textContent = extractTextContent(resultContent)

    // Build session summary
    let sessionSummary = textContent || ''
    // A turn the user STOPPED (interrupt): say so, not "Completed" or
    // an error — nothing went wrong, it was asked to stop.
    if (event.interrupted) sessionSummary = 'Stopped'
    if (!sessionSummary.trim()) {
      // No result content - build summary from metadata
      const turns = event.num_turns ? `${event.num_turns} turns` : ''
      sessionSummary = turns ? `Completed (${turns})` : 'Completed'
    }

    const metadata = {
      source: 'claude-cli',
      session_complete: true,
      usage: event.usage,
      cost: event.total_cost_usd,
      duration_ms: event.duration_ms,
      num_turns: event.num_turns,
      is_error: event.interrupted ? false : event.is_error,
      interrupted: !!event.interrupted,
      // Mark this as the final result to help deduplication
      is_final_result: true
    }

    return [addCategories({
      id: parentId,
      type: 'session_result',
      content: resultContent,
      text_content: sessionSummary,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Error events
  if (event.type === 'error') {
    const errorMsg = event.error || event.message || 'Unknown error'
    const metadata = {
      source: 'claude-cli',
      error_type: event.error_type
    }

    return [addCategories({
      id: parentId,
      type: 'error',
      content: errorMsg,
      text_content: errorMsg,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Thinking events
  if (event.type === 'thinking') {
    const thinkingText = event.content || event.text || ''
    const metadata = { source: 'claude-cli' }

    return [addCategories({
      id: parentId,
      type: 'thinking',
      content: thinkingText,
      text_content: thinkingText,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // User input events - SPLIT tool_result blocks into separate messages
  if (event.type === 'user' || event.type === 'input') {
    // SKIP: Synthetic messages (compact summaries injected by CLI for context)
    // These are only meant for Claude to see, not for display in the UI
    if (event.isSynthetic === true) {
      return null
    }

    // SUBAGENT PROMPT: Messages with parent_tool_use_id are prompts sent TO subagents
    // These are the instructions/tasks given to subagents (e.g., via Task tool)
    // Display them as subagent_prompt messages (SUBAGENT category)
    if (event.parent_tool_use_id) {
      const textContent = typeof event.message?.content === 'string'
        ? event.message.content
        : Array.isArray(event.message?.content)
          ? extractTextContent(event.message.content)
          : '';

      // Look up the agent type from the cache
      const agentType = getCachedAgentType(event.parent_tool_use_id)

      // Extract first line for collapsed summary
      const firstLine = textContent.split('\n')[0].trim();
      // Use first line as summary (truncate if too long), not the technical tool ID
      // NOTE: Emoji display is handled by frontend (UnifiedMessageDisplay.jsx)
      const shortSummary = firstLine.length > 80
        ? `${firstLine.substring(0, 80)}...`
        : firstLine;
      const metadata = {
        source: 'claude-cli',
        parent_tool_use_id: event.parent_tool_use_id,
        agent_type: agentType,  // Explore, Plan, general-purpose, etc.
        short_summary: shortSummary,
        firstLine
      }

      return [addCategories({
        id: parentId,
        type: 'subagent_prompt',
        content: textContent,
        text_content: textContent,
        timestamp,
        metadata,
        is_history: isHistory
      }, event, metadata)];
    }

    if (event.message && Array.isArray(event.message.content)) {
      const contentBlocks = event.message.content
      const messages = []

      const toolResults = contentBlocks.filter(block => block.type === 'tool_result')
      if (toolResults.length > 0) {
        toolResults.forEach((result, index) => {
          const blockId = `${parentId}-${index}`
          let resultContent = ''

          // Use extractTextContent for all cases - it handles strings, arrays, and objects
          resultContent = extractTextContent(result.content)

          // Warn if content extraction failed unexpectedly (content exists but extracted nothing)
          if (!resultContent && result.content !== null && result.content !== undefined && result.content !== '') {
            logger.warn(LOG_CATEGORIES.ERRORS, 'errors.parsing', '[messageNormalizer] Failed to extract text from tool_result content:', {
              tool_use_id: result.tool_use_id,
              content_type: typeof result.content,
              isArray: Array.isArray(result.content),
              content_preview: JSON.stringify(result.content).substring(0, 500)
            })
          }

          // Look up the tool name from cache using tool_use_id
          const cachedToolName = result.tool_use_id ? toolNameCache.get(result.tool_use_id) : null

          // Check if this is a Task tool result (subagent completion)
          const cachedAgentType = result.tool_use_id ? getCachedAgentType(result.tool_use_id) : null
          const isSubagentResult = isAgentToolName(cachedToolName) || cachedAgentType

          if (isSubagentResult) {
            // The Agent/Task tool's own result. A FOREGROUND agent returns its
            // answer here — that is its completion. A BACKGROUND agent (the 2026
            // CLI default) returns only "Async agent launched successfully…"; its
            // completion arrives later as system/task_notification.
            const isLaunchAck = /^\s*Async agent launched/i.test(resultContent)
            const ackedAgentId = isLaunchAck && resultContent.match(/agentId:\s*([\w-]+)/)?.[1]
            if (ackedAgentId && result.tool_use_id) agentToolIds.set(ackedAgentId, result.tool_use_id)
            const isCompletion = !isLaunchAck && !completedAgentIds.has(result.tool_use_id)
            if (isCompletion && result.tool_use_id) completedAgentIds.add(result.tool_use_id)
            const metadata = {
              source: 'claude-cli',
              parent_tool_use_id: result.tool_use_id,  // Link back to the Agent tool_call
              agent_type: cachedAgentType,
              description: agentDescriptionCache.get(result.tool_use_id) || null,
              is_error: result.is_error,
              ...(isLaunchAck && { launchAck: true }),
              ...(isCompletion && finishSaid(result.tool_use_id) && { said_before: true })
            }

            messages.push(addCategories({
              id: blockId,
              type: isCompletion ? 'subagent_complete' : 'subagent_result',
              content: resultContent,
              text_content: resultContent.trim() || 'Task completed',
              timestamp,
              metadata,
              is_history: isHistory
            }, event, metadata))
          } else {
            // Regular tool result
            const metadata = {
              source: 'claude-cli',
              parent_id: parentId,
              block_index: index,
              is_tool_result: true,
              tool_id: result.tool_use_id,
              tool_name: cachedToolName  // Include tool name for friendly announcements
            }

            messages.push(addCategories({
              id: blockId,
              type: 'tool',
              content: resultContent,
              text_content: resultContent.trim() || (result.is_error === false ? 'Succeeded' : 'Error: no content'),
              timestamp,
              metadata,
              is_history: isHistory
            }, event, metadata))
          }
        })

        return messages
      }

      const textContent = extractTextContent(contentBlocks)
      const metadata = { source: 'claude-cli' }

      return [addCategories({
        id: parentId,
        type: 'user',
        content: contentBlocks,
        text_content: textContent,
        timestamp,
        metadata,
        is_history: isHistory
      }, event, metadata)]
    }

    // Fallback for simple text
    const userContent = event.content ||
                       event.input ||
                       event.text ||
                       (event.message && event.message.content) ||
                       event.message ||
                       ''
    const textContent = typeof userContent === 'string' ? userContent : extractTextContent(userContent)

    // Detect compact summary messages - these are long session continuation summaries
    const isCompactSummary = typeof textContent === 'string' &&
                            textContent.includes('This session is being continued from a previous conversation')

    // Detect local command messages
    const isLocalCommand = typeof textContent === 'string' && textContent.startsWith('<local-command-')

    // System messages are either compact summaries or local commands
    const isSystemMessage = isCompactSummary || isLocalCommand

    // Parse local command messages and make them more descriptive
    let displayText = textContent
    if (isLocalCommand) {
      // Extract content from XML tags: <local-command-stdout>Compacted</local-command-stdout>
      const match = textContent.match(/<local-command-[^>]+>(.+?)<\/local-command-[^>]+>/)
      if (match && match[1].trim().toLowerCase() === 'compacted') {
        displayText = 'Conversation compacted' // UI adds ℹ️ emoji
      }
    }

    // Build metadata with subtype for compact summaries
    const metadata = {
      source: 'claude-cli',
      is_local_command: isLocalCommand,
      // The id the sending view put on its prompt (send-input), carried back by
      // the server so the sender knows its own prompt.
      ...(event.client_message_id ? { client_message_id: event.client_message_id } : {})
    }

    if (isCompactSummary) {
      metadata.subtype = 'compact_summary'
      metadata.short_summary = 'Session Continuation Summary' // UI adds ℹ️ emoji
      metadata.is_compact_summary = true
    }

    // Detect session continuation (message after compact summary)
    const isSessionContinuation = textContent && (
      textContent.includes('session is being continued') ||
      textContent.includes('Session Continuation Summary')
    )
    if (isSessionContinuation && !metadata.is_compact_summary) {
      metadata.is_session_continuation = true
      metadata.short_summary = 'Compact Completed' // UI adds ℹ️ emoji
    }

    return [addCategories({
      id: parentId,
      type: isSystemMessage ? 'system' : 'user',
      content: userContent,
      text_content: displayText,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Handle content_block_start with tool_use - create tool_call message
  // This catches Task tool launches and other tool invocations from Claude CLI streaming
  if (event.type === 'content_block_start' && event.content_block?.type === 'tool_use') {
    const contentBlock = event.content_block
    const toolName = contentBlock.name || 'unknown'
    const toolInput = contentBlock.input || {}
    const toolId = contentBlock.id || parentId

    let formattedInput = ''
    if (typeof toolInput === 'string') {
      formattedInput = toolInput
    } else if (toolInput.command) {
      formattedInput = toolInput.command
    } else if (toolInput.description) {
      formattedInput = toolInput.description
    } else if (Object.keys(toolInput).length > 0) {
      formattedInput = JSON.stringify(toolInput, null, 2)
    }

    const content = `Tool: ${toolName}\n${formattedInput}`
    const metadata = {
      source: 'claude-cli',
      tool_name: toolName,
      tool_input: toolInput,
      tool_id: toolId
    }

    // Cache agent type for Task tools so subagent messages can look it up
    if (isAgentToolName(toolName) && toolId) {
      const agentType = toolInput.subagent_type || toolInput.subagentType || 'general-purpose'
      cacheAgentType(toolId, agentType)
      if (toolInput.description) agentDescriptionCache.set(toolId, toolInput.description)
    }

    return [addCategories({
      id: toolId,  // Use toolId as message ID for proper parent-child linking
      type: 'tool_call',
      content,
      text_content: content,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Streaming event types (handled at hook level - return null to skip)
  if (event.type === 'message_start' ||
      event.type === 'content_block_start' ||  // Non-tool_use content blocks still skipped
      event.type === 'content_block_stop' ||
      event.type === 'message_delta' ||
      event.type === 'message_stop' ||
      event.type === 'ping') {
    return null
  }

  // Session lifecycle events
  if (event.type === 'session_restarting') {
    const metadata = {
      source: 'claude-cli',
      event_type: 'session_restarting'
    }
    return [addCategories({
      id: parentId,
      type: 'system',
      content: 'Restarting session...',
      text_content: 'Restarting session...',
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  if (event.type === 'session_started' ||
      event.type === 'session_stopped' ||
      event.type === 'session_ended') {
    const statusMessages = {
      session_started: 'Session started',
      session_stopped: 'Session stopped',
      session_ended: 'Session ended'
    }
    const metadata = {
      source: 'claude-cli',
      event_type: event.type
    }
    return [addCategories({
      id: parentId,
      type: 'system',
      content: statusMessages[event.type],
      text_content: statusMessages[event.type],
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Subagent FINISHED — `system/task_notification` (2026 CLI; background agents).
  // Carries the agent's answer as `summary`. It becomes ONE subagent_complete
  // message in the agent's group; its first line is the same line the collapsed
  // row shows, and that is what gets spoken (when sub-agents are shown).
  // ONLY for a task launched by the Agent/Task tool: background SHELL commands
  // report their finish the same way (summary = the command's description), and
  // announcing those as 'Sub-agent finished' is noise. Anything else falls
  // through to the silent progress handler below.
  // The agent is found by its task_id (its agentId) first: a later finish, after
  // it was woken again, carries no tool_use_id, or a SendMessage's.
  const notifiedToolId = agentToolIds.get(event.task_id) || event.tool_use_id || event.task_id
  const isAgentFinish = event.type === 'system' && event.subtype === 'task_notification' &&
    !!notifiedToolId && (agentToolIds.has(event.task_id) || isAgentToolName(toolNameCache.get(notifiedToolId)) || agentTypeCache.has(notifiedToolId))
  if (isAgentFinish) {
    const toolUseId = notifiedToolId
    // A repeat (the foreground tool_result already reported it, or a reconnect
    // replays history in the same tab) still DISPLAYS — as a silent result.
    const isRepeat = !!toolUseId && completedAgentIds.has(toolUseId)
    if (toolUseId) completedAgentIds.add(toolUseId)
    const failed = event.status && event.status !== 'completed'
    const summary = (typeof event.summary === 'string' && event.summary.trim())
      || (failed ? `Agent ${event.status}` : 'Agent finished')
    const metadata = {
      source: 'claude-cli',
      parent_tool_use_id: toolUseId,
      agent_type: getCachedAgentType(toolUseId),
      description: agentDescriptionCache.get(toolUseId) || event.description || null,
      status: event.status || 'completed',
      is_error: !!failed,
      ...(!isRepeat && finishSaid(toolUseId) && { said_before: true })
    }
    return [addCategories({
      id: parentId,
      type: isRepeat ? 'subagent_result' : 'subagent_complete',
      content: summary,
      text_content: summary,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Tool progress events — two SDK types:
  // 1. type: "tool_progress" — real-time tool execution progress (tool_use_id, tool_name, elapsed_time_seconds)
  // 2. type: "system", subtype: "task_progress" — subagent/task progress (task_id, description, usage, last_tool_name)
  // Both get grouped in the UI rather than flooding chat with individual messages
  if (event.type === 'tool_progress' ||
      event.type === 'task_progress' ||
      event.type === 'task_started' ||
      (event.type === 'system' && event.subtype?.startsWith('task_'))) {

    // Extract content from whichever schema we got
    const toolName = event.tool_name || event.last_tool_name || event.name
    const progressContent = event.description || event.content || event.message
      || (toolName ? `${toolName} in progress...` : 'Working...')

    // taskId drives grouping in UnifiedMessageDisplay — without it, each message shows individually.
    // Raw CLI events (direct bridge) may lack task_id/tool_use_id, so fall back to session_id
    // or a synthetic key so all progress events from the same turn group together.
    const taskId = event.task_id || event.tool_use_id || event.session_id || 'cli-progress'

    const metadata = {
      source: 'claude-cli',
      task_id: taskId,
      tool_name: toolName,
      parent_tool_use_id: event.parent_tool_use_id,
      is_progress: true,
      // Include usage stats from task_progress if available
      ...(event.usage && {
        total_tokens: event.usage.total_tokens,
        tool_uses: event.usage.tool_uses,
        duration_ms: event.usage.duration_ms
      }),
      // Include elapsed time from tool_progress if available
      ...(event.elapsed_time_seconds !== undefined && {
        elapsed_seconds: event.elapsed_time_seconds
      })
    }

    return [addCategories({
      id: parentId,
      type: 'tool_progress',
      content: progressContent,
      text_content: typeof progressContent === 'string' ? progressContent : extractTextContent(progressContent),
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Rate limit events — show as system notification so user hears about throttling
  if (event.type === 'rate_limit_event' || event.type === 'rate_limit') {
    logger.info(LOG_CATEGORIES.SYSTEM, 'system.rate_limit', '[messageNormalizer] Rate limit event:', event)
    const rateLimitInfo = event.rate_limit_info || event
    // The CLI emits this on nearly every turn as a STATUS report. 'allowed' means
    // you are NOT limited — it used to be read aloud as 'Rate limited — resetting
    // now' every turn (2026-09-21). Only a warning or a real limit is worth a line.
    const status = rateLimitInfo.status
    if (status === 'allowed') return null
    const isWarning = status === 'allowed_warning'
    let rateLimitMessage = isWarning ? 'Approaching the usage limit' : 'Rate limited'
    if (isWarning && typeof rateLimitInfo.utilization === 'number') {
      rateLimitMessage += ` (${Math.round(rateLimitInfo.utilization * 100)}% used)`
    }
    if (rateLimitInfo.resetsAt) {
      // resetsAt is epoch SECONDS; read as milliseconds it lands in 1970 and
      // always said 'resetting now'.
      const raw = Number(rateLimitInfo.resetsAt)
      const resetsAt = new Date(raw < 1e12 ? raw * 1000 : raw)
      const now = new Date()
      const secondsUntilReset = Math.max(0, Math.round((resetsAt - now) / 1000))
      if (secondsUntilReset > 60) {
        rateLimitMessage += ` — resets in ${Math.ceil(secondsUntilReset / 60)} minute${Math.ceil(secondsUntilReset / 60) !== 1 ? 's' : ''}`
      } else if (secondsUntilReset > 0) {
        rateLimitMessage += ` — resets in ${secondsUntilReset} second${secondsUntilReset !== 1 ? 's' : ''}`
      } else {
        rateLimitMessage += ' — resetting now'
      }
    }
    if (rateLimitInfo.rateLimitType) {
      rateLimitMessage += ` (${rateLimitInfo.rateLimitType})`
    }
    const metadata = {
      source: 'claude-cli',
      rate_limit_type: rateLimitInfo.rateLimitType,
      utilization: rateLimitInfo.utilization,
      resets_at: rateLimitInfo.resetsAt
    }
    return [addCategories({
      id: parentId,
      type: 'system',
      subtype: 'system_notification',
      content: rateLimitMessage,
      text_content: rateLimitMessage,
      timestamp,
      metadata,
      is_history: isHistory
    }, event, metadata)]
  }

  // Unknown event type
  logger.warn(LOG_CATEGORIES.ERRORS, 'errors.parsing', '[messageNormalizer] Unknown event type:', event.type, event)

  const metadata = {
    source: 'claude-cli',
    unknown: true,
    short_summary: `Unknown event: ${event.type || 'no type'}`,
    original_event: event
  }

  return [addCategories({
    id: parentId,
    type: 'system',
    content: `Unknown event: ${event.type || 'no type'}`,
    text_content: `Unknown event: ${event.type || 'no type'}`,
    timestamp,
    metadata,
    is_history: isHistory
  }, event, metadata)]
}

// Tombstone: normalizeMessages() (batch wrapper over normalizeMessage) was removed
// as dead code — it was exported via both the ES6 and CommonJS blocks but had zero
// importers and zero call sites anywhere in the repo (frontend, shared, clarity-server).
// This is a pure deletion of a never-called function: no behavior changes.

// ES6 exports — the module's single export surface.
// Note: isDoneEnoughMessage / SUMMARY_HEADING_PATTERN / PRIMARY_CATEGORIES /
// SECONDARY_TYPES are already `export function` / `export const` at their
// definitions above. generateMessageId is module-internal (de-exported 2026-07,
// zero external importers). The old CommonJS `module.exports` block was removed
// at the same time. The server imports this ES module as it is (messagesOfEvent,
// to count the rows of history it has not sent - clarity-server/lib/historyCap.js).
/**
 * THE MESSAGES ONE CLAUDE EVENT MAKES, live or from history: the normalized
 * messages, plus a todo summary for a TodoWrite. null: the event shows nothing.
 * The one path for an event, whether it came on its own, in the join's first
 * history page, or in an older page - and the server counts the rows of
 * the history it has not sent by it (clarity-server/lib/historyCap.js).
 */
function messagesOfEvent(event) {
  const normalizedMessages = normalizeMessage(event);
  if (normalizedMessages === null) return null;
  const validMessages = normalizedMessages.filter(msg => msg !== null && msg !== undefined);

  // A sub-agent's own work says whose it is (agent_work: its launch's id), so the
  // row and the server's reach-back see an agent woken again after a finish.
  // Not parent_tool_use_id: its narration deliberately has none (see above).
  const workOf = agentWorkOf(event);
  if (workOf) validMessages.forEach(msg => { msg.metadata = { ...msg.metadata, agent_work: workOf }; });

  // Parse TODO list from TodoWrite tool calls
  // Full todo list is stored in content/textContent for expanded view;
  // one-line summary stored in metadata.summary for collapsed view.
  const todoAnnouncements = [];
  validMessages.forEach(msg => {
    if (msg.type === 'tool_call' && msg.metadata?.tool_name === 'TodoWrite') {
      const toolInput = msg.metadata?.tool_input;
      if (toolInput?.todos) {
        const todos = toolInput.todos;
        const totalCount = todos.length;
        const completedTodos = todos.filter(t => t.status === 'completed');
        const lastCompleted = completedTodos[completedTodos.length - 1];
        const inProgress = todos.find(t => t.status === 'in_progress');
        const inProgressIndex = todos.findIndex(t => t.status === 'in_progress');
        const allCompleted = todos.every(t => t.status === 'completed');
        const inheritedIsHistory = msg.is_history === true;

        // Build full todo list for expanded view
        const statusIcon = (s) => s === 'completed' ? '✅' : s === 'in_progress' ? '🔄' : '⬜';
        const fullTodoList = todos.map((t, i) =>
          `${statusIcon(t.status)} ${i + 1}. ${t.content}`
        ).join('\n');

        if (lastCompleted && inProgress) {
          const position = inProgressIndex + 1;
          const summary = `${lastCompleted.content} done! Now ${inProgress.activeForm.toLowerCase()}... (${position} of ${totalCount})`;
          todoAnnouncements.push({
            id: `todo-combined-${msg.id || Date.now()}`,
            type: 'todo',
            role: 'system',
            content: fullTodoList,
            text_content: fullTodoList,
            timestamp: new Date().toISOString(),
            primary_category: PRIMARY_CATEGORIES.SESSION,
            secondary_type: SECONDARY_TYPES.todo,
            context: [],
            metadata: { subtype: 'todo', status: 'combined', summary },
            is_history: inheritedIsHistory
          });
        } else if (lastCompleted && allCompleted) {
          const summary = `${lastCompleted.content} done! All tasks complete!`;
          todoAnnouncements.push({
            id: `todo-complete-${msg.id || Date.now()}`,
            type: 'todo',
            role: 'system',
            content: fullTodoList,
            text_content: fullTodoList,
            timestamp: new Date().toISOString(),
            primary_category: PRIMARY_CATEGORIES.SESSION,
            secondary_type: SECONDARY_TYPES.todo,
            context: [],
            metadata: { subtype: 'todo', status: 'all_complete', summary },
            is_history: inheritedIsHistory
          });
        } else if (lastCompleted) {
          const completedIndex = todos.findIndex(t => t.content === lastCompleted.content);
          const position = completedIndex + 1;
          const summary = `${lastCompleted.content} done! (${position} of ${totalCount})`;
          todoAnnouncements.push({
            id: `todo-complete-${msg.id || Date.now()}`,
            type: 'todo',
            role: 'system',
            content: fullTodoList,
            text_content: fullTodoList,
            timestamp: new Date().toISOString(),
            primary_category: PRIMARY_CATEGORIES.SESSION,
            secondary_type: SECONDARY_TYPES.todo,
            context: [],
            metadata: { subtype: 'todo', status: 'completed', summary },
            is_history: inheritedIsHistory
          });
        } else if (inProgress) {
          const position = inProgressIndex + 1;
          const summary = `Starting ${inProgress.activeForm.toLowerCase()}... (${position} of ${totalCount})`;
          todoAnnouncements.push({
            id: `todo-progress-${msg.id || Date.now()}`,
            type: 'todo',
            role: 'system',
            content: fullTodoList,
            text_content: fullTodoList,
            timestamp: new Date().toISOString(),
            primary_category: PRIMARY_CATEGORIES.SESSION,
            secondary_type: SECONDARY_TYPES.todo,
            context: [],
            metadata: { subtype: 'todo', status: 'in_progress', summary },
            is_history: inheritedIsHistory
          });
        }
      }
    }
  });

  // A sub-agent's list says whose it is too: it is not the session's own.
  if (workOf) todoAnnouncements.forEach(todo => { todo.metadata.agent_work = workOf; });

  if (todoAnnouncements.length > 0) {
    validMessages.push(...todoAnnouncements);
  }
  return validMessages;
}

export {
  normalizeMessage,
  messagesOfEvent,
  extractTextContent
}

export default normalizeMessage
