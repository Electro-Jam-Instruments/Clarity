/**
 * Message Type Configuration
 *
 * Single source of truth for ALL message presentation behavior.
 * Keyed by composite type: "PRIMARY:secondary"
 *
 * Each config defines:
 * - visual: show, expandable, defaultExpanded
 * - aria: announce, politeness, readingMode, includeType, getAnnouncementText
 * - tts: autoRead, readingMode, getReadText
 * - getShortSummary: function to generate collapsed summary (optional)
 */

// Helper to get text content safely
const getTextContent = (msg) => msg.text_content || '';

import { describeModelEffort } from './effort.js';
import { exchangeWords, isUnattended } from './sentBy.js';

export const MESSAGE_TYPE_CONFIG = {
  // ============================================
  // USER MESSAGES
  // ============================================

  'USER:user_text': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: false,  // User knows what they typed
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: false,  // No echo needed
      readingMode: 'all'
    },
    getShortSummary: null  // Not expandable, not needed
  },

  // Sent by an agent or a program (sent_by, #168): there to read, never told.
  'USER:agent_message': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: false,
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: false,
      readingMode: 'all'
    },
    // Collapsed: who to whom, and what about - without a subject, the message's first line.
    getShortSummary: (msg) => {
      const text = getTextContent(msg) || (typeof msg.content === 'string' ? msg.content : '');
      const [firstLine] = text.trim().split('\n');
      return exchangeWords(msg.sent_by, msg.sent_by.subject || (firstLine.length <= 80 ? firstLine : `${firstLine.slice(0, 77)}...`));
    }
  },

  'USER:user_command': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: false,
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: false,
      readingMode: 'all'
    },
    getShortSummary: null
  },

  // ============================================
  // ASSISTANT MESSAGES
  // ============================================

  'ASSISTANT:assistant_text': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: true,  // Main content
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: true,  // Main content
      readingMode: 'all'
    },
    getShortSummary: null
  },

  'ASSISTANT:thinking': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: true
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'first_line'
    },
    tts: {
      autoRead: true,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      const text = getTextContent(msg);
      const firstLine = text.split('\n')[0] || text;
      if (firstLine.length <= 80) return `${emoji} ${firstLine}`;
      return `${emoji} ${firstLine.slice(0, 77)}...`;
    }
  },

  // ============================================
  // TOOL MESSAGES
  // ============================================

  'TOOL:tool_call': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: false,  // Verbose, assistant summarizes
      politeness: 'polite',
      readingMode: 'first_line'
    },
    tts: {
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      const toolName = msg.metadata?.tool_name || msg.tool?.name || 'Tool';
      const toolInput = msg.metadata?.tool_input || {};

      // For Read tool, extract just the filename from the path
      if (toolName === 'Read') {
        const filePath = toolInput.file_path;
        if (filePath) {
          const fileName = filePath.split(/[/\\]/).pop();
          return `${emoji} Read ${fileName}`;
        }
      }

      // For Bash tool, use the description if provided
      if (toolName === 'Bash') {
        if (toolInput.description) {
          return `${emoji} ${toolInput.description}`;
        }
        // Fallback: show first part of command
        if (toolInput.command) {
          const cmd = toolInput.command.split(/[\s|&;]/)[0];
          return `${emoji} Bash: ${cmd}`;
        }
      }

      // For Grep tool, show the pattern
      if (toolName === 'Grep') {
        if (toolInput.pattern) {
          const pattern = toolInput.pattern;
          const shortPattern = pattern.length > 30 ? pattern.slice(0, 27) + '...' : pattern;
          return `${emoji} Grep "${shortPattern}"`;
        }
      }

      // For Glob tool, show the pattern
      if (toolName === 'Glob') {
        if (toolInput.pattern) {
          return `${emoji} Glob ${toolInput.pattern}`;
        }
      }

      // For Edit tool, extract the filename
      if (toolName === 'Edit') {
        const filePath = toolInput.file_path;
        if (filePath) {
          const fileName = filePath.split(/[/\\]/).pop();
          return `${emoji} Edit ${fileName}`;
        }
      }

      // For Write tool, extract the filename
      if (toolName === 'Write') {
        const filePath = toolInput.file_path;
        if (filePath) {
          const fileName = filePath.split(/[/\\]/).pop();
          return `${emoji} Write ${fileName}`;
        }
      }

      // Default: just show tool name
      return `${emoji} ${toolName}`;
    }
  },

  'TOOL:tool_result': {
    visual: {
      show: false,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line'
    },
    tts: {
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      const toolName = msg.metadata?.tool_name || msg.tool?.name;
      if (toolName) {
        return `${emoji} ${toolName} result`;
      }
      return `${emoji} Tool result`;
    }
  },

  'TOOL:tool_error': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: true,
      politeness: 'assertive',
      readingMode: 'first_line',
      includeType: true
    },
    tts: {
      autoRead: true,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      const toolName = msg.metadata?.tool_name || 'Tool';
      return `${emoji} ${toolName} error`;
    }
  },

  'TOOL:bash_output': {
    visual: {
      show: false,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line'
    },
    tts: {
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => `${emoji} Bash output`
  },

  'TOOL:tool_progress': {
    visual: {
      show: true,       // Visible but grouped by UnifiedMessageDisplay
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      // Don't announce individual progress — UnifiedMessageDisplay announces
      // grouped progress updates (e.g., "Read - 3 steps complete")
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line'
    },
    tts: {
      // Don't auto-read — grouped announcements handle this
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      const toolName = msg.metadata?.tool_name;
      const text = getTextContent(msg);
      if (toolName && text) return `${emoji} ${toolName}: ${text}`;
      if (text) return `${emoji} ${text}`;
      return `${emoji} Working...`;
    }
  },

  'TOOL:web_search': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line'
    },
    tts: {
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      const query = msg.metadata?.query;
      return query ? `${emoji} Web search: "${query}"` : `${emoji} Web search results`;
    }
  },

  // ============================================
  // SUBAGENT MESSAGES
  // ============================================

  'SUBAGENT:subagent_start': {
    visual: {
      show: true,
      expandable: true,  // This is the collapsible parent for subagent children
      defaultExpanded: false
    },
    aria: {
      // Don't announce individual messages - UnifiedMessageDisplay announces
      // the collapsed summary text (e.g., "Test task - Running (2 tasks)")
      // when task count or status changes, matching the visual display
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line',
      includeType: true
    },
    tts: {
      // Don't auto-read - UnifiedMessageDisplay handles announcements
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      const agentType = msg.metadata?.tool_input?.subagent_type;
      const desc = msg.metadata?.tool_input?.description;
      if (desc) return `${emoji} ${desc}`;
      if (agentType) return `${emoji} ${agentType} agent`;
      return `${emoji} Subagent`;
    }
  },

  'SUBAGENT:subagent_prompt': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      // Don't announce individual messages - UnifiedMessageDisplay announces
      // the collapsed summary text (e.g., "Test task - Running (2 tasks)")
      // when task count or status changes, matching the visual display
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line',
      includeType: true
    },
    tts: {
      // Don't auto-read - UnifiedMessageDisplay handles announcements
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      // Use textContent first line (matches visual display), then description, then agent type
      if (msg.text_content) {
        const firstLine = msg.text_content.split('\n')[0] || msg.text_content;
        const truncated = firstLine.length <= 80 ? firstLine : `${firstLine.slice(0, 77)}...`;
        return `${emoji} ${truncated}`;
      }
      const desc = msg.metadata?.description;
      if (desc) return `${emoji} ${desc}`;
      const agentType = msg.metadata?.agent_type;
      if (agentType) return `${emoji} ${agentType} agent`;
      return `${emoji} Subagent task`;
    }
  },

  'SUBAGENT:subagent_result': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      // Don't announce - UnifiedMessageDisplay already announces "Task agent complete, X tasks"
      // when the subagent group status changes to complete
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line',
      includeType: true
    },
    tts: {
      // Don't auto-read - UnifiedMessageDisplay announces "Task agent complete, X tasks"
      // and the result content would interrupt/overwrite that announcement
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      // Use textContent first line (matches visual display), then agent type
      if (msg.text_content) {
        const firstLine = msg.text_content.split('\n')[0] || msg.text_content;
        const truncated = firstLine.length <= 80 ? firstLine : `${firstLine.slice(0, 77)}...`;
        return `${emoji} ${truncated}`;
      }
      const agentType = msg.metadata?.agent_type;
      return agentType ? `${emoji} ${agentType} result` : `${emoji} Subagent result`;
    }
  },

  'SUBAGENT:subagent_complete': {
    // A subagent FINISHED (system/task_notification, or a foreground Agent's
    // tool_result). Read aloud — but only while sub-agents are SHOWN; the
    // "show sub agent" toggle gates it in announceDecision (ctx.showSubagents).
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'first_line',
      includeType: false
    },
    tts: {
      autoRead: true,
      readingMode: 'first_line',
      // The SAME line the collapsed row shows (its first line), untruncated,
      // prefixed with which agent finished.
      getReadText: (msg, textContent) => {
        const text = textContent || msg.text_content || ''
        const firstLine = (text.split('\n').find(l => l.trim()) || '').trim()
        const who = msg.metadata?.description || (msg.metadata?.agent_type ? `${msg.metadata.agent_type} agent` : 'Sub-agent')
        const verb = msg.metadata?.is_error ? 'failed' : 'finished'
        return firstLine ? `${who} ${verb}: ${firstLine}` : `${who} ${verb}`
      }
    },
    getShortSummary: (msg, emoji) => {
      if (msg.text_content) {
        const firstLine = msg.text_content.split('\n')[0] || msg.text_content;
        const truncated = firstLine.length <= 80 ? firstLine : `${firstLine.slice(0, 77)}...`;
        return `${emoji} ${truncated}`;
      }
      return `${emoji} Sub-agent finished`;
    }
  },

  // ============================================
  // SYSTEM MESSAGES
  // ============================================

  'SYSTEM:session_init': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false  // Collapsed - verbose details
    },
    // NOT READ (Brett, 2026-12-21): "sent" is said once, by the shared path
    // every agent uses, when the agent has the prompt. This row is shown only.
    aria: {
      announce: false,
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: false,
      readingMode: 'all'
    },
    // The row's label: the model by its own name, at its effort - "Opus 5.5 1M
    // at high" (Brett, 2026-10-29). This event comes at the start of every turn.
    getShortSummary: (msg, emoji) => {
      const fullModel = msg.metadata?.model || 'unknown';
      let modelName = msg.metadata?.model_name || null;
      if (!modelName) {
        // A server too old to name it: a friendly guess from the id.
        modelName = 'unknown';
        if (fullModel.includes('opus')) modelName = 'opus';
        else if (fullModel.includes('sonnet')) modelName = 'sonnet';
        else if (fullModel.includes('haiku')) modelName = 'haiku';
      }
      return `${emoji} ${describeModelEffort(modelName, msg.metadata?.effort)}`;
    }
  },

  'SYSTEM:error': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: true,
      politeness: 'assertive',  // Interrupt - errors are important
      readingMode: 'all'
    },
    tts: {
      autoRead: true,
      readingMode: 'all'
    },
    getShortSummary: null
  },

  // An event type this build has no handler for. Shown, because silently
  // dropping an agent's output is how you never find out it exists — but
  // COLLAPSED and announced by name only, because the payload is a protocol
  // frame and reading a JSON blob aloud is worse than useless.
  'SYSTEM:unknown_event': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'all',
      // The NAME, never the payload.
      getAnnouncementText: (msg) => msg.metadata?.short_summary || 'Unknown event'
    },
    tts: {
      autoRead: false,
      readingMode: 'all'
    },
    getShortSummary: (msg, emoji) => `${emoji} ${msg.metadata?.short_summary || 'Unknown event'}`
  },

  // SEEN BUT NEVER HEARD. Agent bookkeeping that carries real text: a hook's
  // own output (one row per hook, not the three the CLI sends), a repeat retry.
  // Collapsed so it costs one line, openable so the text is not lost, and never
  // read aloud — it is not addressed to the user (2026-09-24).
  'SYSTEM:system_quiet': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: false,
      politeness: 'polite',
      readingMode: 'first_line',
      includeType: false
    },
    tts: {
      autoRead: false,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => {
      if (msg.metadata?.short_summary) return `${emoji} ${msg.metadata.short_summary}`;
      const firstLine = getTextContent(msg).split('\n')[0] || 'System notice';
      const truncated = firstLine.length <= 80 ? firstLine : `${firstLine.slice(0, 77)}...`;
      return `${emoji} ${truncated}`;
    }
  },

  'SYSTEM:system_notification': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: true,
      readingMode: 'all'
    },
    getShortSummary: null
  },

  // ============================================
  // SESSION MESSAGES
  // ============================================

  'SESSION:session_result': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: true,
      politeness: 'polite',
      // Screen reader (ARIA live region) must announce the FULL message.
      // 'summary' is only appropriate for the TTS voice engine below — applying
      // it here silently truncated the session-complete re-announcement to its
      // first ~2 sentences, dropping the tail before it reached NVDA.
      readingMode: 'all'
    },
    tts: {
      autoRead: true,
      readingMode: 'summary'  // TTS auto-read keeps the brief summary
    },
    getShortSummary: (msg, emoji) => {
      // Extract first line or use "Completed"
      const text = getTextContent(msg);
      const firstLine = text.split('\n')[0] || 'Completed';
      if (firstLine.length <= 80) return `${emoji} ${firstLine}`;
      return `${emoji} ${firstLine.slice(0, 77)}...`;
    }
  },

  'SESSION:session_stopped': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: true,
      readingMode: 'all'
    },
    getShortSummary: null
  },

  'SESSION:compact_summary': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: false,  // User didn't request compact
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: false,
      readingMode: 'all'
    },
    getShortSummary: (msg, emoji) => `${emoji} Compact summary`
  },

  'SESSION:session_continuation': {
    visual: {
      show: true,
      expandable: true,
      defaultExpanded: false
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'first_line'
    },
    tts: {
      autoRead: true,
      readingMode: 'first_line'
    },
    getShortSummary: (msg, emoji) => `${emoji} Session continued`
  },

  'SESSION:todo': {
    visual: {
      show: true,
      expandable: true,   // Expandable so users can inspect full todo state
      defaultExpanded: true  // Expanded by default — show checklist items
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: true,
      readingMode: 'all'
    },
    getShortSummary: (msg, emoji) => {
      // Use the one-line summary from metadata for collapsed view
      const summary = msg.metadata?.summary
      if (summary) return `${emoji} ${summary}`
      return null  // Fallback to default truncation
    }
  },

  'SESSION:copilot_plan': {
    visual: {
      show: true,
      expandable: false,      // Show full plan always (like TODOs)
      defaultExpanded: true
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'summary',
      getAnnouncementText: (msg) => {
        const meta = msg.metadata || {};
        const completed = meta.completed_count || 0;
        const total = meta.total_count || 0;
        if (total === 0) return 'Plan started';
        if (completed === total) return `Plan complete. ${total} steps done.`;
        return `Plan progress: ${completed} of ${total} steps done.`;
      }
    },
    tts: {
      autoRead: true,
      readingMode: 'summary',
      getReadText: (msg) => {
        const meta = msg.metadata || {};
        const completed = meta.completed_count || 0;
        const total = meta.total_count || 0;
        if (total === 0) return 'Plan started';
        if (completed === total) return `Plan complete. ${total} steps executed.`;
        // Read the in-progress step
        const active = (meta.entries || []).find(e => e.status === 'in_progress');
        return active
          ? `Step ${completed + 1} of ${total}: ${active.content}`
          : `Plan: ${completed} of ${total} steps done.`;
      }
    },
    getShortSummary: (msg) => {
      const meta = msg.metadata || {};
      const completed = meta.completed_count || 0;
      const total = meta.total_count || 0;
      return `Plan: ${completed}/${total} steps`;
    }
  },

  // ============================================
  // DEFAULT FALLBACK
  // ============================================

  '_DEFAULT': {
    visual: {
      show: true,
      expandable: false,
      defaultExpanded: true
    },
    aria: {
      announce: true,
      politeness: 'polite',
      readingMode: 'all'
    },
    tts: {
      autoRead: true,
      readingMode: 'all'
    },
    getShortSummary: null
  }
};


/**
 * Get config for a message
 *
 * @param {Object} message - Normalized message with primaryCategory and secondaryType
 * @param {Object} visibility - Optional visibility overrides (e.g., { showTools: true })
 * @returns {Object} Config for this message type
 */
export function getMessageTypeConfig(message, visibility = {}) {
  // The server sends every message of the person's side as user_text; one an agent
  // or a program sent has a type of its own here (#168).
  const key = message.secondary_type === 'user_text' && isUnattended(message.sent_by)
    ? 'USER:agent_message'
    : `${message.primary_category}:${message.secondary_type}`;
  const baseConfig = MESSAGE_TYPE_CONFIG[key] || MESSAGE_TYPE_CONFIG['_DEFAULT'];

  // Deep clone the config to avoid mutations
  let config = {
    ...baseConfig,
    visual: { ...baseConfig.visual },
    aria: { ...baseConfig.aria },
    tts: { ...baseConfig.tts }
  };

  // Copy function references (spread doesn't copy these correctly for our needs)
  if (baseConfig.getShortSummary) {
    config.getShortSummary = baseConfig.getShortSummary;
  }
  if (baseConfig.aria.getAnnouncementText) {
    config.aria.getAnnouncementText = baseConfig.aria.getAnnouncementText;
  }
  if (baseConfig.tts.getReadText) {
    config.tts.getReadText = baseConfig.tts.getReadText;
  }

  // Apply visibility overrides (showToolCalls toggle) FIRST
  // When tools are visible, enable announcements for TOOL messages
  if (visibility.showTools && message.primary_category === 'TOOL') {
    config.aria.announce = true;
    config.tts.autoRead = true;
  }

  // Apply context overlays (e.g., compact flag) AFTER visibility
  // Context overlays take priority - compact always disables announcements
  if (message.context?.includes('compact')) {
    config.visual.expandable = true;
    config.visual.defaultExpanded = false;
    config.aria.announce = false;
  }

  return config;
}
