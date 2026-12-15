/**
 * Test 1: messageTypeConfig Unit Tests
 *
 * Validates config structure, lookups, and overlays for the new
 * unified message type configuration system.
 *
 * Run after: Phase 1.1 (config file created)
 * Duration: ~5 seconds
 */

import { describe, it, expect } from '@jest/globals';
import { MESSAGE_TYPE_CONFIG, getMessageTypeConfig } from '../../../shared/config/messageTypeConfig.js';

describe('messageTypeConfig - Config Structure', () => {
  it('should have all required message types defined', () => {
    const requiredTypes = [
      'USER:user_text',
      'USER:user_command',
      'ASSISTANT:assistant_text',
      'ASSISTANT:thinking',
      'TOOL:tool_call',
      'TOOL:tool_result',
      'TOOL:tool_error',
      'TOOL:bash_output',
      'TOOL:web_search',
      'SUBAGENT:subagent_prompt',
      'SUBAGENT:subagent_result',
      'SYSTEM:session_init',
      'SYSTEM:error',
      'SYSTEM:system_notification',
      'SESSION:session_result',
      'SESSION:session_stopped',
      'SESSION:compact_summary',
      'SESSION:session_continuation',
      'SESSION:todo',
      'SESSION:copilot_plan',
      '_DEFAULT'
    ];

    requiredTypes.forEach(type => {
      expect(MESSAGE_TYPE_CONFIG[type]).toBeDefined();
      expect(MESSAGE_TYPE_CONFIG[type]).toHaveProperty('visual');
      expect(MESSAGE_TYPE_CONFIG[type]).toHaveProperty('aria');
      expect(MESSAGE_TYPE_CONFIG[type]).toHaveProperty('tts');
    });
  });

  it('should have valid visual config for each type', () => {
    Object.entries(MESSAGE_TYPE_CONFIG).forEach(([key, config]) => {
      expect(config.visual).toHaveProperty('show');
      expect(config.visual).toHaveProperty('expandable');
      expect(config.visual).toHaveProperty('defaultExpanded');
      expect(typeof config.visual.show).toBe('boolean');
      expect(typeof config.visual.expandable).toBe('boolean');
      expect(typeof config.visual.defaultExpanded).toBe('boolean');
    });
  });

  it('should have valid aria config for each type', () => {
    Object.entries(MESSAGE_TYPE_CONFIG).forEach(([key, config]) => {
      expect(config.aria).toHaveProperty('announce');
      expect(config.aria).toHaveProperty('politeness');
      expect(config.aria).toHaveProperty('readingMode');
      expect(typeof config.aria.announce).toBe('boolean');
      expect(['polite', 'assertive']).toContain(config.aria.politeness);
      expect(['all', 'first_line', 'summary']).toContain(config.aria.readingMode);
    });
  });

  it('should have valid tts config for each type', () => {
    Object.entries(MESSAGE_TYPE_CONFIG).forEach(([key, config]) => {
      expect(config.tts).toHaveProperty('autoRead');
      expect(config.tts).toHaveProperty('readingMode');
      expect(typeof config.tts.autoRead).toBe('boolean');
      expect(['all', 'first_line', 'summary']).toContain(config.tts.readingMode);
    });
  });
});

describe('messageTypeConfig - Config Lookup', () => {
  it('should return correct config for valid composite key', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text'
    };

    const config = getMessageTypeConfig(message);

    expect(config).toBeDefined();
    expect(config.visual.show).toBe(true);
    expect(config.visual.expandable).toBe(false);
    expect(config.aria.announce).toBe(true);
    expect(config.tts.autoRead).toBe(true);
  });

  it('should return _DEFAULT config for unknown type', () => {
    const message = {
      primary_category: 'UNKNOWN',
      secondary_type: 'unknown_type'
    };

    const config = getMessageTypeConfig(message);

    expect(config).toBeDefined();
    expect(config).toEqual(MESSAGE_TYPE_CONFIG._DEFAULT);
  });

  it('should handle missing secondaryType gracefully', () => {
    const message = {
      primary_category: 'ASSISTANT'
    };

    const config = getMessageTypeConfig(message);

    // Should get default config when key doesn't match
    expect(config).toBeDefined();
  });

  it('should handle missing primaryCategory gracefully', () => {
    const message = {
      secondary_type: 'assistant_text'
    };

    const config = getMessageTypeConfig(message);

    // Should get default config when key doesn't match
    expect(config).toBeDefined();
  });

  it('should handle empty message gracefully', () => {
    const config = getMessageTypeConfig({});

    expect(config).toBeDefined();
    expect(config).toEqual(MESSAGE_TYPE_CONFIG._DEFAULT);
  });
});

describe('messageTypeConfig - Context Overlays', () => {
  it('should apply compact context overlay', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: ['compact']
    };

    const config = getMessageTypeConfig(message);

    expect(config.visual.expandable).toBe(true);
    expect(config.visual.defaultExpanded).toBe(false);
    expect(config.aria.announce).toBe(false);
  });

  it('should not modify base config object when applying overlay', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: ['compact']
    };

    // Get config with overlay
    getMessageTypeConfig(message);

    // Check base config is unchanged
    const baseConfig = MESSAGE_TYPE_CONFIG['ASSISTANT:assistant_text'];
    expect(baseConfig.visual.expandable).toBe(false);
    expect(baseConfig.aria.announce).toBe(true);
  });

  it('should handle empty context array', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: []
    };

    const config = getMessageTypeConfig(message);

    // Should return base config without modification
    expect(config.visual.expandable).toBe(false);
    expect(config.aria.announce).toBe(true);
  });
});

describe('messageTypeConfig - Visibility Overlays', () => {
  it('should enable TOOL announcements when showTools is true', () => {
    const message = {
      primary_category: 'TOOL',
      secondary_type: 'tool_call'
    };

    const configHidden = getMessageTypeConfig(message, { showTools: false });
    const configVisible = getMessageTypeConfig(message, { showTools: true });

    expect(configHidden.aria.announce).toBe(false);
    expect(configHidden.tts.autoRead).toBe(false);

    expect(configVisible.aria.announce).toBe(true);
    expect(configVisible.tts.autoRead).toBe(true);
  });

  it('should not affect non-TOOL messages with showTools', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text'
    };

    const configHidden = getMessageTypeConfig(message, { showTools: false });
    const configVisible = getMessageTypeConfig(message, { showTools: true });

    expect(configHidden.aria.announce).toBe(configVisible.aria.announce);
    expect(configHidden.tts.autoRead).toBe(configVisible.tts.autoRead);
  });

  it('should handle undefined visibility parameter', () => {
    const message = {
      primary_category: 'TOOL',
      secondary_type: 'tool_call'
    };

    const config = getMessageTypeConfig(message);

    // Default behavior: tools don't announce
    expect(config.aria.announce).toBe(false);
  });
});

describe('messageTypeConfig - Short Summary Generators', () => {
  it('should generate short summary for session_init', () => {
    const message = {
      primary_category: 'SYSTEM',
      secondary_type: 'session_init',
      metadata: { model: 'sonnet', tool_count: 45 }
    };

    const config = getMessageTypeConfig(message);
    const emoji = '\u2139\ufe0f'; // ℹ️

    expect(config.getShortSummary).toBeDefined();
    const summary = config.getShortSummary(message, emoji);
    expect(summary).toContain('sonnet');
    expect(summary).toContain(emoji);
  });

  it('should generate short summary for thinking', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'thinking',
      text_content: 'Let me analyze this code and find the issue...'
    };

    const config = getMessageTypeConfig(message);
    const emoji = '\ud83d\udcad'; // 💭

    expect(config.getShortSummary).toBeDefined();
    const summary = config.getShortSummary(message, emoji);
    expect(summary).toContain('Let me analyze this code');
    expect(summary).toContain(emoji);
  });

  it('should generate short summary for tool_call', () => {
    const message = {
      primary_category: 'TOOL',
      secondary_type: 'tool_call',
      metadata: { tool_name: 'Read' }
    };

    const config = getMessageTypeConfig(message);
    const emoji = '\ud83d\udd27'; // 🔧

    expect(config.getShortSummary).toBeDefined();
    const summary = config.getShortSummary(message, emoji);
    expect(summary).toContain('Read');
    expect(summary).toContain(emoji);
  });

  it('should handle missing metadata gracefully in tool_call', () => {
    const message = {
      primary_category: 'TOOL',
      secondary_type: 'tool_call'
    };

    const config = getMessageTypeConfig(message);
    const emoji = '\ud83d\udd27'; // 🔧

    const summary = config.getShortSummary(message, emoji);
    expect(summary).toBeDefined();
    expect(summary).toContain('Tool');
  });

  it('should truncate long thinking summaries', () => {
    const longText = 'A'.repeat(200);
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'thinking',
      text_content: longText
    };

    const config = getMessageTypeConfig(message);
    const summary = config.getShortSummary(message, '\ud83d\udcad');

    // Should be truncated with ellipsis
    expect(summary.length).toBeLessThan(longText.length);
    expect(summary).toContain('...');
  });
});

describe('messageTypeConfig - Custom Announcement Handlers', () => {
  it('should have custom handler for session_init', () => {
    const config = MESSAGE_TYPE_CONFIG['SYSTEM:session_init'];

    expect(config.aria.getAnnouncementText).toBeDefined();
    expect(config.tts.getReadText).toBeDefined();
  });

  it('should return "sent" for new session_init', () => {
    const config = MESSAGE_TYPE_CONFIG['SYSTEM:session_init'];
    const message = { is_history: false };
    const textContent = 'Session initialized with 45 tools...';

    const announcement = config.aria.getAnnouncementText(message, textContent);
    expect(announcement).toBe('sent');
  });

  it('should return null for history session_init', () => {
    const config = MESSAGE_TYPE_CONFIG['SYSTEM:session_init'];
    const message = { is_history: true };
    const textContent = 'Session initialized with 45 tools...';

    const announcement = config.aria.getAnnouncementText(message, textContent);
    expect(announcement).toBeNull();
  });

  it('should return "sent" for TTS on new session_init', () => {
    const config = MESSAGE_TYPE_CONFIG['SYSTEM:session_init'];
    const message = { is_history: false };
    const textContent = 'Session initialized with 45 tools...';

    const ttsText = config.tts.getReadText(message, textContent);
    expect(ttsText).toBe('sent');
  });

  it('should return null for TTS on history session_init', () => {
    const config = MESSAGE_TYPE_CONFIG['SYSTEM:session_init'];
    const message = { is_history: true };
    const textContent = 'Session initialized with 45 tools...';

    const ttsText = config.tts.getReadText(message, textContent);
    expect(ttsText).toBeNull();
  });
});

describe('messageTypeConfig - Copilot Plan', () => {
  it('should have copilot_plan config defined', () => {
    const config = MESSAGE_TYPE_CONFIG['SESSION:copilot_plan'];
    expect(config).toBeDefined();
    expect(config.visual.show).toBe(true);
    expect(config.visual.expandable).toBe(false);
    expect(config.visual.defaultExpanded).toBe(true);
    expect(config.aria.announce).toBe(true);
    expect(config.aria.politeness).toBe('polite');
  });

  it('should generate progress announcement for in-progress plan', () => {
    const config = MESSAGE_TYPE_CONFIG['SESSION:copilot_plan'];
    const msg = {
      metadata: {
        completed_count: 1,
        total_count: 3,
        entries: [
          { content: 'Step 1', status: 'completed' },
          { content: 'Step 2', status: 'in_progress' },
          { content: 'Step 3', status: 'pending' }
        ]
      }
    };

    const announcement = config.aria.getAnnouncementText(msg);
    expect(announcement).toContain('1 of 3');
  });

  it('should announce completion when all steps done', () => {
    const config = MESSAGE_TYPE_CONFIG['SESSION:copilot_plan'];
    const msg = {
      metadata: {
        completed_count: 3,
        total_count: 3,
        entries: []
      }
    };

    const announcement = config.aria.getAnnouncementText(msg);
    expect(announcement).toContain('complete');
    expect(announcement).toContain('3');
  });

  it('should announce "Plan started" for empty plan', () => {
    const config = MESSAGE_TYPE_CONFIG['SESSION:copilot_plan'];
    const msg = { metadata: { completed_count: 0, total_count: 0, entries: [] } };

    const announcement = config.aria.getAnnouncementText(msg);
    expect(announcement).toBe('Plan started');
  });

  it('should generate TTS with active step content', () => {
    const config = MESSAGE_TYPE_CONFIG['SESSION:copilot_plan'];
    const msg = {
      metadata: {
        completed_count: 1,
        total_count: 3,
        entries: [
          { content: 'Read file', status: 'completed' },
          { content: 'Analyze code', status: 'in_progress' },
          { content: 'Respond', status: 'pending' }
        ]
      }
    };

    const ttsText = config.tts.getReadText(msg);
    expect(ttsText).toContain('Analyze code');
    expect(ttsText).toContain('2 of 3');
  });

  it('should generate short summary with step count', () => {
    const config = MESSAGE_TYPE_CONFIG['SESSION:copilot_plan'];
    const msg = {
      metadata: { completed_count: 2, total_count: 5 }
    };

    const summary = config.getShortSummary(msg);
    expect(summary).toBe('Plan: 2/5 steps');
  });
});
