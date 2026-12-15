/**
 * Test 5: Regression Tests
 *
 * Ensures existing functionality still works after the refactor.
 * Automates Phase 4 context overlay and performance checklist items.
 *
 * Run after: Phase 2 complete
 * Duration: ~8 seconds
 */

import { describe, it, expect } from '@jest/globals';
import { MESSAGE_TYPE_CONFIG, getMessageTypeConfig } from '../../../shared/config/messageTypeConfig.js';

describe('Regression - Context Overlays (Phase 4: lines 495-501)', () => {
  // Phase 4: Message with context: ['compact'] becomes expandable
  it('compact context makes message expandable', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: ['compact']
    };

    const config = getMessageTypeConfig(message);

    // Message with context: ['compact'] becomes expandable
    expect(config.visual.expandable).toBe(true);
  });

  // Phase 4: Message with context: ['compact'] default collapsed
  it('compact context defaults to collapsed', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: ['compact']
    };

    const config = getMessageTypeConfig(message);

    // Message with context: ['compact'] default collapsed
    expect(config.visual.defaultExpanded).toBe(false);
  });

  // Phase 4: Message with context: ['compact'] does not announce
  it('compact context disables announcements', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: ['compact']
    };

    const config = getMessageTypeConfig(message);

    // Message with context: ['compact'] does not announce
    expect(config.aria.announce).toBe(false);
  });

  // Phase 4: showTools toggle enables TOOL announcements
  it('showTools toggle enables TOOL announcements', () => {
    const message = { primary_category: 'TOOL', secondary_type: 'tool_call' };

    const configHidden = getMessageTypeConfig(message, { showTools: false });
    const configVisible = getMessageTypeConfig(message, { showTools: true });

    expect(configHidden.aria.announce).toBe(false);

    // showTools toggle enables TOOL announcements
    expect(configVisible.aria.announce).toBe(true);
  });

  // Phase 4: showTools toggle enables TOOL auto-read
  it('showTools toggle enables TOOL auto-read', () => {
    const message = { primary_category: 'TOOL', secondary_type: 'tool_call' };

    const configHidden = getMessageTypeConfig(message, { showTools: false });
    const configVisible = getMessageTypeConfig(message, { showTools: true });

    expect(configHidden.tts.autoRead).toBe(false);

    // showTools toggle enables TOOL auto-read
    expect(configVisible.tts.autoRead).toBe(true);
  });
});

describe('Regression - Performance Validation (Phase 4: lines 529-544)', () => {
  // Phase 4: Single config lookup per message render (not 3)
  it('config lookup should be fast (< 1ms per 1000 calls)', () => {
    const message = { primary_category: 'ASSISTANT', secondary_type: 'assistant_text' };

    const start = performance.now();
    for (let i = 0; i < 1000; i++) {
      getMessageTypeConfig(message);
    }
    const end = performance.now();

    const avgTime = (end - start) / 1000;

    // Single config lookup per message render (not 3)
    // Fast lookup speed
    expect(avgTime).toBeLessThan(1); // Should be microseconds
  });

  // Phase 4: No memory leaks
  it('config lookups should not mutate base config (prevents memory leaks)', () => {
    const message = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: ['compact']
    };

    const config1 = getMessageTypeConfig(message);
    const config2 = getMessageTypeConfig(message);

    // Should return new object instances (no mutation)
    expect(config1).not.toBe(config2);

    // Base config should remain unchanged
    const baseConfig = MESSAGE_TYPE_CONFIG['ASSISTANT:assistant_text'];
    expect(baseConfig.visual.expandable).toBe(false); // Not mutated to true
    expect(baseConfig.aria.announce).toBe(true); // Not mutated to false
  });

  it('overlay application should not affect subsequent lookups', () => {
    const message1 = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      context: ['compact']
    };
    const message2 = {
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text'
    };

    // Get config with overlay first
    const configWithOverlay = getMessageTypeConfig(message1);
    expect(configWithOverlay.visual.expandable).toBe(true);

    // Get config without overlay second
    const configWithoutOverlay = getMessageTypeConfig(message2);
    expect(configWithoutOverlay.visual.expandable).toBe(false);
  });
});

describe('Regression - Existing Behaviors', () => {
  it('should provide fallback for unknown types', () => {
    const unknownMessage = {
      primary_category: 'UNKNOWN',
      secondary_type: 'unknown'
    };

    const config = getMessageTypeConfig(unknownMessage);

    expect(config).toBeDefined();
    expect(config.visual.show).toBe(true);
    expect(config.aria.announce).toBe(true);
  });

  it('should not affect non-TOOL messages with showTools toggle', () => {
    const message = { primary_category: 'ASSISTANT', secondary_type: 'assistant_text' };

    const configHidden = getMessageTypeConfig(message, { showTools: false });
    const configVisible = getMessageTypeConfig(message, { showTools: true });

    // showTools should only affect TOOL messages
    expect(configHidden.aria.announce).toBe(configVisible.aria.announce);
    expect(configHidden.tts.autoRead).toBe(configVisible.tts.autoRead);
  });

  it('should handle multiple overlays correctly', () => {
    const message = {
      primary_category: 'TOOL',
      secondary_type: 'tool_call',
      context: ['compact']
    };

    // With showTools true and compact context
    const config = getMessageTypeConfig(message, { showTools: true });

    // compact should still disable announcements even with showTools
    expect(config.visual.expandable).toBe(true);
    expect(config.aria.announce).toBe(false); // compact overrides showTools
  });
});

describe('Regression - All Message Types Have Required Fields', () => {
  const allTypes = [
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
    '_DEFAULT'
  ];

  allTypes.forEach(type => {
    it(`${type} should have all required fields`, () => {
      const config = MESSAGE_TYPE_CONFIG[type];

      expect(config).toBeDefined();

      // Visual config
      expect(config.visual).toBeDefined();
      expect(typeof config.visual.show).toBe('boolean');
      expect(typeof config.visual.expandable).toBe('boolean');
      expect(typeof config.visual.defaultExpanded).toBe('boolean');

      // ARIA config
      expect(config.aria).toBeDefined();
      expect(typeof config.aria.announce).toBe('boolean');
      expect(['polite', 'assertive']).toContain(config.aria.politeness);
      expect(['all', 'first_line', 'summary']).toContain(config.aria.readingMode);

      // TTS config
      expect(config.tts).toBeDefined();
      expect(typeof config.tts.autoRead).toBe('boolean');
      expect(['all', 'first_line', 'summary']).toContain(config.tts.readingMode);
    });
  });
});

describe('Regression - Expandable Types Have Summary Functions', () => {
  const expandableTypes = [
    { type: 'ASSISTANT:thinking', category: 'ASSISTANT', secondary: 'thinking' },
    { type: 'TOOL:tool_call', category: 'TOOL', secondary: 'tool_call' },
    { type: 'TOOL:tool_result', category: 'TOOL', secondary: 'tool_result' },
    { type: 'TOOL:tool_error', category: 'TOOL', secondary: 'tool_error' },
    { type: 'TOOL:bash_output', category: 'TOOL', secondary: 'bash_output' },
    { type: 'TOOL:web_search', category: 'TOOL', secondary: 'web_search' },
    { type: 'SUBAGENT:subagent_prompt', category: 'SUBAGENT', secondary: 'subagent_prompt' },
    { type: 'SUBAGENT:subagent_result', category: 'SUBAGENT', secondary: 'subagent_result' },
    { type: 'SYSTEM:session_init', category: 'SYSTEM', secondary: 'session_init' },
    { type: 'SESSION:compact_summary', category: 'SESSION', secondary: 'compact_summary' },
    { type: 'SESSION:session_continuation', category: 'SESSION', secondary: 'session_continuation' }
  ];

  expandableTypes.forEach(({ type, category, secondary }) => {
    it(`${type} should have getShortSummary function`, () => {
      const message = { primary_category: category, secondary_type: secondary };
      const config = getMessageTypeConfig(message);

      expect(config.visual.expandable).toBe(true);
      expect(config.getShortSummary).toBeDefined();
      expect(typeof config.getShortSummary).toBe('function');
    });
  });
});
