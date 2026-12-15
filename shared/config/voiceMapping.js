/**
 * Voice Category Mapping
 *
 * Maps message categories to voice categories from voiceSettingsDefaults.js
 * Uses hierarchical lookup: exact match → semantic pattern → primary fallback
 */

import { PRIMARY_CATEGORIES, SECONDARY_TYPES } from '../utils/messageNormalizer.js'

/**
 * Voice categories (from frontend/src/utils/voiceSettingsDefaults.js)
 *
 * These are the ONLY valid voice categories.
 * All mappings must return one of these 13 categories.
 */
const VOICE_CATEGORIES = {
  text: 'text',                       // User messages (hidden from UI)
  assistant: 'assistant',             // Claude responses
  todo: 'todo',                       // TODO updates
  thinking: 'thinking',               // Thinking blocks
  subagent: 'subagent',               // Subagent launches and results
  bash: 'bash',                       // Bash command output
  web_search: 'web_search',           // Web search results
  tool_calls: 'tool_calls',           // Tool calls and results
  tool_errors: 'tool_errors',         // Tool execution errors
  session_result: 'session_result',   // Session completion
  session_init: 'session_init',       // Session initialization
  compact_summary: 'compact_summary', // Compact summaries
  system_notification: 'system_notification', // System notifications
  error: 'error'                      // System errors
}

/**
 * Exact match mappings: PRIMARY:SECONDARY → voice category
 *
 * Use for special cases where specific combinations need specific voices.
 * Most specific, highest priority.
 */
const EXACT_MATCH_MAP = {
  // ASSISTANT:thinking → thinking voice
  [`${PRIMARY_CATEGORIES.ASSISTANT}:${SECONDARY_TYPES.thinking}`]: VOICE_CATEGORIES.thinking,

  // SESSION:todo → todo voice
  [`${PRIMARY_CATEGORIES.SESSION}:${SECONDARY_TYPES.todo}`]: VOICE_CATEGORIES.todo,

  // SESSION:session_result → session_result voice
  [`${PRIMARY_CATEGORIES.SESSION}:${SECONDARY_TYPES.session_result}`]: VOICE_CATEGORIES.session_result,

  // SESSION:compact_summary → compact_summary voice
  [`${PRIMARY_CATEGORIES.SESSION}:${SECONDARY_TYPES.compact_summary}`]: VOICE_CATEGORIES.compact_summary,

  // SYSTEM:error → error voice (system errors only)
  [`${PRIMARY_CATEGORIES.SYSTEM}:${SECONDARY_TYPES.error}`]: VOICE_CATEGORIES.error,

  // SYSTEM:session_init → session_init voice
  [`${PRIMARY_CATEGORIES.SYSTEM}:${SECONDARY_TYPES.session_init}`]: VOICE_CATEGORIES.session_init,

  // SYSTEM:system_notification → system_notification voice
  [`${PRIMARY_CATEGORIES.SYSTEM}:${SECONDARY_TYPES.system_notification}`]: VOICE_CATEGORIES.system_notification,

  // TOOL:tool_error → tool_errors voice (separate from system errors)
  [`${PRIMARY_CATEGORIES.TOOL}:${SECONDARY_TYPES.tool_error}`]: VOICE_CATEGORIES.tool_errors
}

/**
 * Semantic pattern mappings: secondary type → voice category
 *
 * Use for cross-cutting concerns (all errors, all summaries, etc.)
 * Applies across multiple primary categories.
 * Medium priority.
 */
const SEMANTIC_PATTERN_MAP = {
  // All bash outputs → bash voice
  [SECONDARY_TYPES.bash_output]: VOICE_CATEGORIES.bash,

  // All web searches → web_search voice
  [SECONDARY_TYPES.web_search]: VOICE_CATEGORIES.web_search,

  // Tool calls and results → tool_calls voice
  [SECONDARY_TYPES.tool_call]: VOICE_CATEGORIES.tool_calls,
  [SECONDARY_TYPES.tool_result]: VOICE_CATEGORIES.tool_calls,

  // All errors → error voice (if not already matched by exact)
  [SECONDARY_TYPES.error]: VOICE_CATEGORIES.error,
  [SECONDARY_TYPES.tool_error]: VOICE_CATEGORIES.tool_errors,

  // All summaries → compact_summary voice
  [SECONDARY_TYPES.compact_summary]: VOICE_CATEGORIES.compact_summary,
  [SECONDARY_TYPES.session_continuation]: VOICE_CATEGORIES.compact_summary,

  // All TODOs → todo voice
  [SECONDARY_TYPES.todo]: VOICE_CATEGORIES.todo,

  // All subagent messages → subagent voice
  [SECONDARY_TYPES.subagent_prompt]: VOICE_CATEGORIES.subagent,
  [SECONDARY_TYPES.subagent_result]: VOICE_CATEGORIES.subagent,
  // A subagent's FINISHED line speaks in the assistant voice: it is an answer the
  // user asked for, and the 'subagent' voice is off by default. Whether it is read
  // at all follows the "show sub agent" toggle (announceDecision ctx.showSubagents).
  [SECONDARY_TYPES.subagent_complete]: VOICE_CATEGORIES.assistant
}

/**
 * Primary fallback mappings: primary category → voice category
 *
 * Default voice for each primary category.
 * Used when no exact match or semantic pattern found.
 * Lowest priority, always has a value.
 */
const PRIMARY_FALLBACK_MAP = {
  [PRIMARY_CATEGORIES.USER]: VOICE_CATEGORIES.text,
  [PRIMARY_CATEGORIES.ASSISTANT]: VOICE_CATEGORIES.assistant,
  [PRIMARY_CATEGORIES.TOOL]: VOICE_CATEGORIES.tool_calls,  // Tool results use tool_calls voice
  [PRIMARY_CATEGORIES.SUBAGENT]: VOICE_CATEGORIES.subagent,  // Subagent messages use subagent voice
  [PRIMARY_CATEGORIES.SYSTEM]: VOICE_CATEGORIES.system_notification,  // System messages use system_notification voice
  [PRIMARY_CATEGORIES.SESSION]: VOICE_CATEGORIES.session_result
}

/**
 * Get voice category for a message using hierarchical lookup
 *
 * Priority:
 * 1. Exact match (PRIMARY:SECONDARY)
 * 2. Semantic pattern (SECONDARY only)
 * 3. Primary fallback (PRIMARY only)
 *
 * @param {string} primaryCategory - Primary category
 * @param {string} secondaryType - Secondary type
 * @returns {string} Voice category (one of VOICE_CATEGORIES)
 */
export function getVoiceCategoryForMessage(primaryCategory, secondaryType) {
  // 1. Check exact match
  const exactKey = `${primaryCategory}:${secondaryType}`
  if (EXACT_MATCH_MAP[exactKey]) {
    return EXACT_MATCH_MAP[exactKey]
  }

  // 2. Check semantic pattern
  if (SEMANTIC_PATTERN_MAP[secondaryType]) {
    return SEMANTIC_PATTERN_MAP[secondaryType]
  }

  // 3. Primary fallback
  const fallback = PRIMARY_FALLBACK_MAP[primaryCategory]
  if (fallback) {
    return fallback
  }

  // 4. Ultimate fallback (should never reach here)
  console.warn(`[voiceMapping] No mapping found for ${primaryCategory}:${secondaryType}, using assistant`)
  return VOICE_CATEGORIES.assistant
}

// Tombstone: isValidVoiceCategory() and getAvailableVoiceCategories() were removed
// as dead code — both were exported but had zero importers and zero call sites
// anywhere in the repo (frontend, shared, and clarity-server). getVoiceCategoryForMessage
// is the only consumed export here.
