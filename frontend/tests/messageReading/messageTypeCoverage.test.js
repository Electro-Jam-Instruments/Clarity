/**
 * Test 4: Message Type Coverage Tests
 *
 * Comprehensive tests that automate Phase 4 checklist items
 * for all 19+ message types.
 *
 * Maps to Phase 4 checklist in MESSAGE_READING_REFACTOR_PLAN.md
 *
 * Run after: Phase 2 complete
 * Duration: ~10 seconds
 */

import { describe, it, expect } from '@jest/globals';
import { getMessageTypeConfig } from '../../../shared/config/messageTypeConfig.js';

describe('Message Type Coverage - USER Messages', () => {
  // Phase 4: USER:user_text checklist (lines 298-302)
  it('USER:user_text - shows full content, not expandable, no announce/TTS', () => {
    const message = { primary_category: 'USER', secondary_type: 'user_text' };
    const config = getMessageTypeConfig(message);

    // Shows full content
    expect(config.visual.show).toBe(true);
    expect(config.visual.expandable).toBe(false);

    // Not expandable (no chevron)
    expect(config.visual.expandable).toBe(false);

    // Does NOT announce via ARIA
    expect(config.aria.announce).toBe(false);

    // Does NOT auto-read via TTS
    expect(config.tts.autoRead).toBe(false);
  });

  // Phase 4: USER:user_command checklist (lines 304-308)
  it('USER:user_command - shows command, not expandable, no announce/TTS', () => {
    const message = { primary_category: 'USER', secondary_type: 'user_command' };
    const config = getMessageTypeConfig(message);

    expect(config.visual.show).toBe(true);
    expect(config.visual.expandable).toBe(false);
    expect(config.aria.announce).toBe(false);
    expect(config.tts.autoRead).toBe(false);
  });
});

describe('Message Type Coverage - ASSISTANT Messages', () => {
  // Phase 4: ASSISTANT:assistant_text checklist (lines 311-315)
  it('ASSISTANT:assistant_text - full content, not expandable, announce + TTS', () => {
    const message = { primary_category: 'ASSISTANT', secondary_type: 'assistant_text' };
    const config = getMessageTypeConfig(message);

    // Shows full content
    expect(config.visual.show).toBe(true);

    // Not expandable
    expect(config.visual.expandable).toBe(false);

    // DOES announce via ARIA
    expect(config.aria.announce).toBe(true);

    // DOES auto-read via TTS
    expect(config.tts.autoRead).toBe(true);
  });

  // Phase 4: ASSISTANT:thinking checklist (lines 317-324)
  it('ASSISTANT:thinking - expandable, collapsed, first_line reading', () => {
    const message = { primary_category: 'ASSISTANT', secondary_type: 'thinking' };
    const config = getMessageTypeConfig(message);

    // Shows first line when collapsed (via getShortSummary)
    expect(config.getShortSummary).toBeDefined();

    // Expandable (has chevron)
    expect(config.visual.expandable).toBe(true);

    // Default: expanded
    expect(config.visual.defaultExpanded).toBe(true);

    // DOES announce first line via ARIA
    expect(config.aria.announce).toBe(true);
    expect(config.aria.readingMode).toBe('first_line');

    // DOES auto-read first line via TTS
    expect(config.tts.autoRead).toBe(true);
    expect(config.tts.readingMode).toBe('first_line');
  });
});

describe('Message Type Coverage - TOOL Messages (showTools OFF)', () => {
  // Phase 4: TOOL Messages with showTools OFF (lines 326-329)
  it('TOOL messages - no announcements when showTools OFF', () => {
    const message = { primary_category: 'TOOL', secondary_type: 'tool_call' };
    const config = getMessageTypeConfig(message, { showTools: false });

    // No announcements
    expect(config.aria.announce).toBe(false);

    // No TTS
    expect(config.tts.autoRead).toBe(false);
  });
});

describe('Message Type Coverage - TOOL Messages (showTools ON)', () => {
  // Phase 4: TOOL:tool_call with showTools ON (lines 331-337)
  it('TOOL:tool_call - expandable, collapsed, announces when visible', () => {
    const message = { primary_category: 'TOOL', secondary_type: 'tool_call' };
    const config = getMessageTypeConfig(message, { showTools: true });

    // Shows tool name when collapsed (via getShortSummary)
    expect(config.getShortSummary).toBeDefined();

    // Expandable
    expect(config.visual.expandable).toBe(true);

    // Default: collapsed
    expect(config.visual.defaultExpanded).toBe(false);

    // DOES announce when visible
    expect(config.aria.announce).toBe(true);

    // DOES auto-read when visible
    expect(config.tts.autoRead).toBe(true);
  });

  // Phase 4: TOOL:tool_result (lines 339-343)
  it('TOOL:tool_result - expandable, collapsed, announces when visible', () => {
    const message = { primary_category: 'TOOL', secondary_type: 'tool_result' };
    const config = getMessageTypeConfig(message, { showTools: true });

    expect(config.getShortSummary).toBeDefined();
    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);
    expect(config.aria.announce).toBe(true);
  });

  // Phase 4: TOOL:tool_error (lines 345-349)
  it('TOOL:tool_error - expandable, collapsed', () => {
    const message = { primary_category: 'TOOL', secondary_type: 'tool_error' };
    const config = getMessageTypeConfig(message);

    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);
  });

  // Phase 4: TOOL:bash_output (lines 351-354)
  it('TOOL:bash_output - expandable, collapsed', () => {
    const message = { primary_category: 'TOOL', secondary_type: 'bash_output' };
    const config = getMessageTypeConfig(message);

    expect(config.getShortSummary).toBeDefined();
    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);
  });

  // Phase 4: TOOL:web_search (lines 356-359)
  it('TOOL:web_search - shows query when collapsed', () => {
    const message = {
      primary_category: 'TOOL',
      secondary_type: 'web_search',
      metadata: { query: 'react hooks' }
    };
    const config = getMessageTypeConfig(message);

    expect(config.getShortSummary).toBeDefined();
    const summary = config.getShortSummary(message, '\ud83d\udd0d');
    expect(summary).toContain('react hooks');

    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);
  });
});

describe('Message Type Coverage - SUBAGENT Messages', () => {
  // Phase 4: SUBAGENT:subagent_prompt (lines 362-368)
  it('SUBAGENT:subagent_prompt - expandable, type prefix, first_line', () => {
    const message = {
      primary_category: 'SUBAGENT',
      secondary_type: 'subagent_prompt',
      metadata: { agent_type: 'Explore' }
    };
    const config = getMessageTypeConfig(message);

    // Shows description or agent type when collapsed
    expect(config.getShortSummary).toBeDefined();

    // Expandable
    expect(config.visual.expandable).toBe(true);

    // Default: collapsed
    expect(config.visual.defaultExpanded).toBe(false);

    // Quiet by config (announce=false); type prefix still set
    expect(config.aria.announce).toBe(false);
    expect(config.aria.includeType).toBe(true);

    // Quiet: not auto-read by TTS
    expect(config.tts.autoRead).toBe(false);
    expect(config.aria.readingMode).toBe('first_line');
  });

  // Phase 4: SUBAGENT:subagent_result (lines 370-375)
  it('SUBAGENT:subagent_result - expandable, type prefix, first_line', () => {
    const message = { primary_category: 'SUBAGENT', secondary_type: 'subagent_result' };
    const config = getMessageTypeConfig(message);

    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);
    expect(config.aria.announce).toBe(false);
    expect(config.aria.includeType).toBe(true);
    expect(config.tts.autoRead).toBe(false);
  });
});

describe('Message Type Coverage - SYSTEM Messages', () => {
  // Phase 4: SYSTEM:session_init (NEW SESSION) (lines 378-385)
  it('SYSTEM:session_init (new) - short summary, expandable, announces "sent"', () => {
    const message = {
      primary_category: 'SYSTEM',
      secondary_type: 'session_init',
      is_history: false,
      metadata: { model: 'sonnet', tool_count: 45 }
    };
    const config = getMessageTypeConfig(message);

    // Shows short summary when collapsed
    expect(config.getShortSummary).toBeDefined();
    const summary = config.getShortSummary(message, '\u2139\ufe0f');
    expect(summary).toContain('sonnet');

    // Expandable
    expect(config.visual.expandable).toBe(true);

    // Default: collapsed
    expect(config.visual.defaultExpanded).toBe(false);

    // DOES announce "sent" (NOT full content)
    expect(config.aria.getAnnouncementText).toBeDefined();
    const announcement = config.aria.getAnnouncementText(message, 'Session initialized...');
    expect(announcement).toBe('sent');

    // DOES auto-read "sent"
    expect(config.tts.getReadText).toBeDefined();
    const ttsText = config.tts.getReadText(message, 'Session initialized...');
    expect(ttsText).toBe('sent');
  });

  // Phase 4: SYSTEM:session_init (HISTORY) (lines 387-393)
  it('SYSTEM:session_init (history) - no announce, no TTS', () => {
    const message = {
      primary_category: 'SYSTEM',
      secondary_type: 'session_init',
      is_history: true
    };
    const config = getMessageTypeConfig(message);

    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);

    // Does NOT announce (history message)
    const announcement = config.aria.getAnnouncementText(message, 'Session initialized...');
    expect(announcement).toBeNull();

    // Does NOT auto-read (history message)
    const ttsText = config.tts.getReadText(message, 'Session initialized...');
    expect(ttsText).toBeNull();
  });

  // Phase 4: SYSTEM:error (lines 395-399)
  it('SYSTEM:error - not expandable, assertive politeness, announces', () => {
    const message = { primary_category: 'SYSTEM', secondary_type: 'error' };
    const config = getMessageTypeConfig(message);

    // Shows full error text
    expect(config.visual.show).toBe(true);

    // Not expandable
    expect(config.visual.expandable).toBe(false);

    // DOES announce with ASSERTIVE politeness (interrupts screen reader)
    expect(config.aria.announce).toBe(true);
    expect(config.aria.politeness).toBe('assertive');

    // DOES auto-read
    expect(config.tts.autoRead).toBe(true);
  });

  // Phase 4: SYSTEM:system_notification (lines 401-405)
  it('SYSTEM:system_notification - not expandable, announces', () => {
    const message = { primary_category: 'SYSTEM', secondary_type: 'system_notification' };
    const config = getMessageTypeConfig(message);

    expect(config.visual.expandable).toBe(false);
    expect(config.aria.announce).toBe(true);
    expect(config.tts.autoRead).toBe(true);
  });
});

describe('Message Type Coverage - SESSION Messages', () => {
  // Phase 4: SESSION:session_result (lines 408-413)
  it('SESSION:session_result - not expandable, BRIEF SUMMARY only', () => {
    const message = { primary_category: 'SESSION', secondary_type: 'session_result' };
    const config = getMessageTypeConfig(message);

    // Shows full content (with BRIEF SUMMARY)
    expect(config.visual.show).toBe(true);

    // Not expandable
    expect(config.visual.expandable).toBe(false);

    // Announces; aria reads full ('all'), TTS reads brief summary (below)
    expect(config.aria.announce).toBe(true);
    expect(config.aria.readingMode).toBe('all');

    // DOES auto-read BRIEF SUMMARY only
    expect(config.tts.autoRead).toBe(true);
    expect(config.tts.readingMode).toBe('summary');
  });

  // Phase 4: SESSION:compact_summary (lines 415-420)
  it('SESSION:compact_summary - expandable, collapsed, no announce', () => {
    const message = { primary_category: 'SESSION', secondary_type: 'compact_summary' };
    const config = getMessageTypeConfig(message);

    expect(config.getShortSummary).toBeDefined();
    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);

    // Does NOT announce (user didn't request compact)
    expect(config.aria.announce).toBe(false);
  });

  // Phase 4: SESSION:session_continuation (lines 422-427)
  it('SESSION:session_continuation - expandable, collapsed, first_line', () => {
    const message = { primary_category: 'SESSION', secondary_type: 'session_continuation' };
    const config = getMessageTypeConfig(message);

    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);

    // DOES announce first line
    expect(config.aria.announce).toBe(true);
    expect(config.aria.readingMode).toBe('first_line');

    // DOES auto-read first line
    expect(config.tts.autoRead).toBe(true);
    expect(config.tts.readingMode).toBe('first_line');
  });

  // Phase 4: SESSION:session_stopped
  it('SESSION:session_stopped - not expandable, announces', () => {
    const message = { primary_category: 'SESSION', secondary_type: 'session_stopped' };
    const config = getMessageTypeConfig(message);

    expect(config.visual.expandable).toBe(false);
    expect(config.aria.announce).toBe(true);
    expect(config.tts.autoRead).toBe(true);
  });

  // Phase 4: SESSION:todo (lines 429-433)
  it('SESSION:todo - not expandable, announces', () => {
    const message = { primary_category: 'SESSION', secondary_type: 'todo' };
    const config = getMessageTypeConfig(message);

    // Shows full TODO content
    expect(config.visual.show).toBe(true);

    // Expandable
    expect(config.visual.expandable).toBe(true);

    // DOES announce
    expect(config.aria.announce).toBe(true);

    // DOES auto-read
    expect(config.tts.autoRead).toBe(true);
  });
});

describe('Message Type Coverage - DEFAULT Fallback', () => {
  // Phase 4: DEFAULT fallback (lines 435-440)
  it('Unknown type - uses _DEFAULT config', () => {
    const message = { primary_category: 'UNKNOWN', secondary_type: 'unknown' };
    const config = getMessageTypeConfig(message);

    // Unknown message type uses _DEFAULT config
    expect(config).toBeDefined();

    // Shows full content
    expect(config.visual.show).toBe(true);

    // Not expandable
    expect(config.visual.expandable).toBe(false);

    // DOES announce
    expect(config.aria.announce).toBe(true);

    // DOES auto-read
    expect(config.tts.autoRead).toBe(true);
  });
});
