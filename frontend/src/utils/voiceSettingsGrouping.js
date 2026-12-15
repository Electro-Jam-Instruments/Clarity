/**
 * Voice Settings Grouping for Settings UI
 *
 * Organizes voice categories into logical groups for the Voice Preferences UI.
 * Groups: Assistant, Tools, System
 * Hidden: text (user messages - never read own messages)
 */

/**
 * Voice category groups for Settings UI display
 */
export const VOICE_GROUPS = [
  {
    name: 'Assistant',
    key: 'assistant_group',
    description: 'Voice settings for Claude responses and progress updates',
    categories: [
      'assistant',  // Claude responses
      'todo',       // Task progress (assistant telling progress)
      'thinking',   // Thought process
      'subagent'    // Agent launches
    ]
  },
  {
    name: 'Tools',
    key: 'tools_group',
    description: 'Voice settings for tool operations (respects Show Tools toggle)',
    categories: [
      'bash',        // Bash command output
      'web_search',  // Web search results
      'tool_calls',  // Tool calls and results
      'tool_errors'  // Tool execution errors
    ]
  },
  {
    name: 'System',
    key: 'system_group',
    description: 'Voice settings for system messages and notifications',
    categories: [
      'session_result',      // Session completions
      'session_init',        // Session initialization
      'compact_summary',     // Compact summaries
      'system_notification', // System notifications
      'error'                // System errors
    ]
  }
]
