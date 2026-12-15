/**
 * Test 2: messageNormalizer Integration Tests
 *
 * Validates that the messageType composite key is added correctly
 * to normalized messages.
 *
 * NOTE: normalizeMessage returns an ARRAY of messages (to support splitting content blocks)
 * Tests access [0] to get the first/primary message.
 *
 * Run after: Phase 1.2 (messageType field added)
 * Duration: ~3 seconds
 */

import { describe, it, expect } from '@jest/globals';
import {
  normalizeMessage,
  extractTextContent,
  isDoneEnoughMessage,
  SUMMARY_HEADING_PATTERN,
  PRIMARY_CATEGORIES,
  SECONDARY_TYPES
} from '../../../shared/utils/messageNormalizer.js';

// Normalize and return the first message (normalizeMessage always returns an array;
// some events return [null] or [] — those are asserted directly, not via first()).
const first = (input) => normalizeMessage(input)[0];

describe('messageNormalizer - messageType Field', () => {
  it('should add messageType field to normalized message', () => {
    // Use 'assistant' type which the normalizer recognizes
    const rawMessage = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }]
      }
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0]; // normalizeMessage returns array

    expect(msg).toHaveProperty('message_type');
    // Format should be PRIMARY:secondary
    expect(msg.message_type).toMatch(/^[A-Z]+:[a-z_]+$/);
  });

  it('should generate correct messageType for assistant text', () => {
    const rawMessage = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }]
      }
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg.message_type).toBe('ASSISTANT:assistant_text');
    expect(msg.primary_category).toBe('ASSISTANT');
    expect(msg.secondary_type).toBe('assistant_text');
  });

  it('categorizes sub-agent narration as SUBAGENT (regression: not a plain assistant reply, not hidden)', () => {
    // Task tool_use first, so the agent type is cached for the sub-agent.
    normalizeMessage({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_task_regression', name: 'Task',
          input: { subagent_type: 'Explore', description: 'trace the bug' } }]
      }
    });

    // The sub-agent's live narration: an assistant-role text event carrying a top-level
    // parent_tool_use_id. The parent-link check MUST beat the assistant-role check so it
    // is categorized SUBAGENT (→ colored/iconed), not a plain assistant reply.
    const narration = normalizeMessage({
      type: 'assistant',
      parent_tool_use_id: 'toolu_task_regression',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Getting line counts...' }]
      }
    })[0];

    expect(narration.primary_category).toBe('SUBAGENT');
    // Agent type is carried so the sub-agent icon resolves...
    expect(narration.metadata.agent_type).toBe('Explore');
    // ...but parent_tool_use_id must NOT be copied onto metadata, or the display's
    // collapsed-group filter would hide the narration from the list entirely.
    expect(narration.metadata.parent_tool_use_id).toBeUndefined();
  });

  it('should generate correct messageType for user text', () => {
    const rawMessage = {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Hello' }]
      },
      content: 'Hello'
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg.message_type).toBe('USER:user_text');
    expect(msg.primary_category).toBe('USER');
    expect(msg.secondary_type).toBe('user_text');
  });

  it('should generate correct messageType for tool_use', () => {
    const rawMessage = {
      type: 'tool_use',
      name: 'Read',
      input: { file_path: '/test.js' }
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg.message_type).toBe('TOOL:tool_call');
    expect(msg.primary_category).toBe('TOOL');
    expect(msg.secondary_type).toBe('tool_call');
  });

  it('should generate correct messageType for tool_result', () => {
    const rawMessage = {
      type: 'tool_result',
      tool_use_id: 'tool_123',
      content: 'File contents here'
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg.message_type).toBe('TOOL:tool_result');
    expect(msg.primary_category).toBe('TOOL');
    expect(msg.secondary_type).toBe('tool_result');
  });

  it('should generate correct messageType for session_init', () => {
    const rawMessage = {
      type: 'system',
      subtype: 'init',
      cwd: '/test',
      model: 'claude-3-sonnet',
      tools: ['Read', 'Write'],
      agents: ['Explore'],
      slash_commands: ['help']
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg.message_type).toBe('SYSTEM:session_init');
    expect(msg.primary_category).toBe('SYSTEM');
    expect(msg.secondary_type).toBe('session_init');
  });

  it('should generate correct messageType for error', () => {
    const rawMessage = {
      type: 'error',
      error: 'Something went wrong'
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg.message_type).toBe('SYSTEM:error');
    expect(msg.primary_category).toBe('SYSTEM');
    expect(msg.secondary_type).toBe('error');
  });

  it('should maintain messageType consistency with primaryCategory:secondaryType', () => {
    const testCases = [
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] } },
      { type: 'user', content: 'Hello' },
      { type: 'tool_use', name: 'Read', input: {} },
      { type: 'tool_result', tool_use_id: 'test', content: 'result' },
      { type: 'error', error: 'error' }
    ];

    testCases.forEach(rawMessage => {
      const normalized = normalizeMessage(rawMessage);
      const msg = normalized[0];

      // messageType should always be primaryCategory:secondaryType
      const expected = `${msg.primary_category}:${msg.secondary_type}`;
      expect(msg.message_type).toBe(expected);
    });
  });
});

describe('messageNormalizer - sub-agent categorization paths', () => {
  it('assistant narration nested under a sub-agent → SUBAGENT (the fix)', () => {
    const [m] = normalizeMessage({
      type: 'assistant', parent_tool_use_id: 'p_sa',
      message: { role: 'assistant', content: [{ type: 'text', text: 'working...' }] }
    });
    expect(m.primary_category).toBe('SUBAGENT');
  });

  it('user prompt sent to a sub-agent (user role + parent link) → SUBAGENT, not USER', () => {
    const msgs = normalizeMessage({
      type: 'user', parent_tool_use_id: 'p_prompt',
      message: { role: 'user', content: [{ type: 'text', text: 'go explore' }] }
    });
    expect(msgs.some(m => m.primary_category === 'SUBAGENT')).toBe(true);
  });

  it('Task tool_use (sub-agent launch) → SUBAGENT', () => {
    const msgs = normalizeMessage({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_launch', name: 'Task',
        input: { subagent_type: 'Plan', description: 'plan it' } }] }
    });
    expect(msgs.some(m => m.primary_category === 'SUBAGENT')).toBe(true);
  });

  it('GUARD: a normal assistant reply (no parent link) stays ASSISTANT', () => {
    const [m] = normalizeMessage({
      type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }
    });
    expect(m.primary_category).toBe('ASSISTANT');
  });

  it('GUARD: a normal user message (no parent link) stays USER', () => {
    const [m] = normalizeMessage({
      type: 'user', content: 'hi', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }
    });
    expect(m.primary_category).toBe('USER');
  });
});

describe('messageNormalizer - Backward Compatibility', () => {
  it('should still include primaryCategory field', () => {
    const rawMessage = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }]
      }
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg).toHaveProperty('primary_category');
    expect(msg.primary_category).toBe('ASSISTANT');
  });

  it('should still include secondaryType field', () => {
    const rawMessage = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }]
      }
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg).toHaveProperty('secondary_type');
    expect(msg.secondary_type).toBe('assistant_text');
  });

  it('should still include context field', () => {
    const rawMessage = {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }]
      }
    };

    const normalized = normalizeMessage(rawMessage);
    const msg = normalized[0];

    expect(msg).toHaveProperty('context');
    expect(Array.isArray(msg.context)).toBe(true);
  });
});

// ===========================================================================
// CHARACTERIZATION TESTS (docs/research/014 H2 — fence the SR-feeding module)
//
// These PIN current behavior of the branches the coverage number (55.69%) said
// were dark: the done-detection gate, the category/secondaryType routing table,
// null/skip decisions, shape differences (Claude CLI vs already-normalized vs
// API), question detection, extractTextContent, and context flags. They assert
// what the code DOES today; a few pin genuine quirks (see "pinned quirks" block)
// so a future behavior change trips a red test rather than silently altering
// what the screen reader hears.
// ===========================================================================

describe('messageNormalizer - isDoneEnoughMessage (done-detection gate)', () => {
  it('SESSION + session_result → done', () => {
    expect(isDoneEnoughMessage({
      primary_category: PRIMARY_CATEGORIES.SESSION,
      secondary_type: SECONDARY_TYPES.session_result
    })).toBe(true);
  });

  it('SUBAGENT is NEVER done — even a subagent session_result (work continues after)', () => {
    expect(isDoneEnoughMessage({
      primary_category: PRIMARY_CATEGORIES.SUBAGENT,
      secondary_type: SECONDARY_TYPES.session_result
    })).toBe(false);
  });

  it('ASSISTANT text with a SUMMARY heading → done', () => {
    expect(isDoneEnoughMessage({
      primary_category: PRIMARY_CATEGORIES.ASSISTANT,
      text_content: '# SUMMARY\nAll finished.'
    })).toBe(true);
  });

  it('ASSISTANT text without a SUMMARY heading → not done', () => {
    expect(isDoneEnoughMessage({
      primary_category: PRIMARY_CATEGORIES.ASSISTANT,
      text_content: 'just a normal reply'
    })).toBe(false);
  });

  it('no primaryCategory + SUMMARY heading → done (the !primaryCategory branch)', () => {
    expect(isDoneEnoughMessage({ text_content: '## BRIEF SUMMARY: shipped' })).toBe(true);
  });

  it('TOOL output with a SUMMARY heading → NOT done (heading guard excludes tool/subagent)', () => {
    expect(isDoneEnoughMessage({
      primary_category: PRIMARY_CATEGORIES.TOOL,
      text_content: '# SUMMARY of the file'
    })).toBe(false);
  });

  it('reads primaryCategory/secondaryType from metadata when top-level fields absent', () => {
    expect(isDoneEnoughMessage({
      metadata: { primary_category: PRIMARY_CATEGORIES.SESSION, secondary_type: SECONDARY_TYPES.session_result }
    })).toBe(true);
  });

  it('falls back to message.content when textContent is absent', () => {
    expect(isDoneEnoughMessage({
      primary_category: PRIMARY_CATEGORIES.ASSISTANT,
      content: '# SUMMARY via content field'
    })).toBe(true);
  });

  it('non-string textContent does not throw and is not done', () => {
    expect(isDoneEnoughMessage({ primary_category: PRIMARY_CATEGORIES.ASSISTANT, text_content: 123 })).toBe(false);
    expect(isDoneEnoughMessage({ primary_category: PRIMARY_CATEGORIES.ASSISTANT, text_content: null })).toBe(false);
  });
});

describe('messageNormalizer - SUMMARY_HEADING_PATTERN', () => {
  it.each([
    ['# SUMMARY', true],
    ['## SUMMARY', true],
    ['# BRIEF SUMMARY:', true],
    ['#SUMMARY', true],            // \s* allows zero spaces
    ['# summary', true],          // case-insensitive
    ['## Brief Summary', true],
    ['prose then\n# SUMMARY\nmore', true],  // multiline: ^ matches line start
    ['### SUMMARY', false],       // only 1-2 leading # allowed
    ['not a summary heading', false],
    ['some # SUMMARY inline', false]        // # must be at line start
  ])('%j → %s', (text, expected) => {
    // Fresh-test the regex each time: it carries no global flag so lastIndex is stable.
    expect(SUMMARY_HEADING_PATTERN.test(text)).toBe(expected);
  });
});

describe('messageNormalizer - normalizeMessage routing table (Claude CLI events)', () => {
  // Each row: label, event, { type, primaryCategory, secondaryType }.
  // Cases that depend on the Task agent-type cache seed the Task tool_use first
  // (see the two "cached" rows below), so ordering inside a row matters.
  const cases = [
    ['assistant text block', {
      type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }
    }, { type: 'text', primary_category: 'ASSISTANT', secondary_type: 'assistant_text' }],

    ['assistant non-Task tool_use', {
      type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't_read1', name: 'Read', input: { file_path: '/a' } }] }
    }, { type: 'tool_call', primary_category: 'TOOL', secondary_type: 'tool_call' }],

    ['assistant Task tool_use → subagent_start', {
      type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't_task1', name: 'Task', input: { subagent_type: 'Plan' } }] }
    }, { type: 'tool_call', primary_category: 'SUBAGENT', secondary_type: 'subagent_start' }],

    ['tool_use event', {
      type: 'tool_use', name: 'Grep', input: { pattern: 'x' }
    }, { type: 'tool_call', primary_category: 'TOOL', secondary_type: 'tool_call' }],

    ['tool_result event', {
      type: 'tool_result', tool_use_id: 'tr1', content: 'output'
    }, { type: 'tool', primary_category: 'TOOL', secondary_type: 'tool_result' }],

    ['web_search_tool_result event', {
      type: 'web_search_tool_result', content: 'results', query: 'q'
    }, { type: 'web_search_result', primary_category: 'TOOL', secondary_type: 'web_search' }],

    ['content_block_start with tool_use', {
      type: 'content_block_start', content_block: { type: 'tool_use', name: 'Read', input: { file_path: '/a' } }
    }, { type: 'tool_call', primary_category: 'TOOL', secondary_type: 'tool_call' }],

    ['tool_progress event', {
      type: 'tool_progress', tool_name: 'Bash', elapsed_time_seconds: 2
    }, { type: 'tool_progress', primary_category: 'TOOL', secondary_type: 'tool_progress' }],

    ['user plain text', {
      type: 'user', text: 'hello', content: 'hello'
    }, { type: 'user', primary_category: 'USER', secondary_type: 'user_text' }],

    ['user slash command → user_command', {
      type: 'user', text: '/clear', content: '/clear'
    }, { type: 'user', primary_category: 'USER', secondary_type: 'user_command' }],

    ['user tool_result block (regular)', {
      type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't_reg1', content: 'done' }] }
    }, { type: 'tool', primary_category: 'TOOL', secondary_type: 'tool_result' }],

    ['user subagent prompt (parent_tool_use_id)', {
      type: 'user', parent_tool_use_id: 'p_prompt1', message: { role: 'user', content: [{ type: 'text', text: 'go' }] }
    }, { type: 'subagent_prompt', primary_category: 'SUBAGENT', secondary_type: 'subagent_prompt' }],

    ['result + parent_tool_use_id → subagent_result', {
      type: 'result', parent_tool_use_id: 'p_res1', result: 'sub done'
    }, { type: 'subagent_result', primary_category: 'SUBAGENT', secondary_type: 'subagent_result' }],

    ['result (session, no parent) → session_result', {
      type: 'result', result: 'all done', num_turns: 2
    }, { type: 'session_result', primary_category: 'SESSION', secondary_type: 'session_result' }],

    ['error event', {
      type: 'error', error: 'boom'
    }, { type: 'error', primary_category: 'SYSTEM', secondary_type: 'error' }],

    ['system init', {
      type: 'system', subtype: 'init', cwd: '/p', model: 'm', tools: ['Read'], agents: [], slash_commands: []
    }, { type: 'system', primary_category: 'SYSTEM', secondary_type: 'session_init' }],

    ['system notification (with text)', {
      type: 'system', subtype: 'notification', message: 'need input'
    }, { type: 'system', primary_category: 'SYSTEM', secondary_type: 'system_notification' }],

    ['system status compacting', {
      type: 'system', subtype: 'status', status: 'compacting'
    }, { type: 'system', primary_category: 'SYSTEM', secondary_type: 'system_notification' }],

    ['rate_limit event', {
      type: 'rate_limit', rate_limit_info: { rateLimitType: 'tokens' }
    }, { type: 'system', primary_category: 'SYSTEM', secondary_type: 'system_notification' }],

    // 2026-09-21: unrecognised events are the collapsed, never-read unknown_event
    // (it used to be a read-aloud system_notification; see systemNoise.test.js).
    ['unknown event type → SYSTEM:unknown_event', {
      type: 'zzz_unknown_evt'
    }, { type: 'system', primary_category: 'SYSTEM', secondary_type: 'unknown_event' }],

    // Session lifecycle asymmetry (pinned quirk): only session_stopped is SESSION-categorized.
    ['session_restarting → SYSTEM', {
      type: 'session_restarting'
    }, { type: 'system', primary_category: 'SYSTEM', secondary_type: 'system_notification' }],

    ['session_started → SYSTEM', {
      type: 'session_started'
    }, { type: 'system', primary_category: 'SYSTEM', secondary_type: 'system_notification' }],

    ['session_stopped → SESSION:session_stopped', {
      type: 'session_stopped'
    }, { type: 'system', primary_category: 'SESSION', secondary_type: 'session_stopped' }]
  ];

  it.each(cases)('%s', (_label, event, expected) => {
    const m = first(event);
    expect(m).not.toBeNull();
    expect({
      type: m.type,
      primary_category: m.primary_category,
      secondary_type: m.secondary_type
    }).toEqual(expected);
    // messageType is always the composite of the two category fields.
    expect(m.message_type).toBe(`${m.primary_category}:${m.secondary_type}`);
  });

  // 2026-09-21: a Task/Agent tool_result that carries the answer (a FOREGROUND
  // agent) IS the agent's finish → subagent_complete, which is read aloud when
  // sub-agents are shown. A background agent's 'Async agent launched…' ack stays a
  // plain subagent_result (see subagentAnnounce.test.js).
  it('cached Task result: user tool_result whose tool_use_id was a Task → subagent_complete', () => {
    // Seed the Task cache, then deliver the matching tool_result.
    normalizeMessage({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 't_cached_task', name: 'Task', input: { subagent_type: 'Explore' } }] }
    });
    const m = first({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't_cached_task', content: 'agent finished' }] }
    });
    expect(m.primary_category).toBe('SUBAGENT');
    expect(m.secondary_type).toBe('subagent_complete');
    expect(m.metadata.agent_type).toBe('Explore');
  });

  it('assistant streaming server_tool_use block stays ASSISTANT (message.type not in TOOL set)', () => {
    // Pinned quirk: server_tool_use is split out with type 'server_tool_use', which
    // getPrimaryCategory does NOT map to TOOL, so it inherits the assistant category.
    const m = first({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'server_tool_use', name: 'web_search', input: { query: 'x' } }] }
    });
    expect(m.type).toBe('server_tool_use');
    expect(m.primary_category).toBe('ASSISTANT');
    expect(m.secondary_type).toBe('assistant_text');
  });
});

describe('messageNormalizer - null / skipped events', () => {
  // These skip events return a raw null (NOT [null]); the session hooks .flat()
  // then .filter(Boolean), so a bare null is dropped from the message list.
  it.each([
    ['signature_delta suppressed', { type: 'text_delta', delta: { type: 'signature_delta' } }],
    ['input_json_delta suppressed', { type: 'content_block_delta', delta: { type: 'input_json_delta' } }],
    ['message_start', { type: 'message_start' }],
    ['content_block_start (no tool_use)', { type: 'content_block_start' }],
    ['content_block_stop', { type: 'content_block_stop' }],
    ['message_delta', { type: 'message_delta' }],
    ['message_stop', { type: 'message_stop' }],
    ['ping', { type: 'ping' }],
    ['system status (non-compacting)', { type: 'system', subtype: 'status', status: 'idle' }],
    ['compact_boundary', { type: 'system', subtype: 'compact_boundary' }],
    ['thinking_tokens', { type: 'system', subtype: 'thinking_tokens' }],
    ['synthetic user message', { type: 'user', isSynthetic: true, content: 'x' }],
    ['notification with no usable text', { type: 'system', subtype: 'notification' }]
  ])('%s → null (dropped)', (_label, event) => {
    expect(normalizeMessage(event)).toBeNull();
  });

  it('normal text_delta emits a text message (categorized SYSTEM — pinned quirk)', () => {
    const m = first({ type: 'text_delta', delta: { type: 'text_delta', text: 'Hi' } });
    expect(m.type).toBe('text');
    expect(m.text_content).toBe('Hi');
    expect(m.primary_category).toBe('SYSTEM');
  });

  it('empty/redacted thinking block is dropped → empty array (not [null])', () => {
    expect(normalizeMessage({
      type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '   ' }] }
    })).toEqual([]);
  });
});

describe('messageNormalizer - shape differences (Claude CLI vs already-normalized vs API vs invalid)', () => {
  it('invalid (null) message → SYSTEM:error "Invalid message"', () => {
    const m = first(null);
    expect(m.type).toBe('error');
    expect(m.primary_category).toBe('SYSTEM');
    expect(m.secondary_type).toBe('error');
    expect(m.text_content).toBe('Invalid message');
  });

  it('already-normalized message (textContent + role) is wrapped, keeps role as type', () => {
    const m = first({ role: 'assistant', text_content: 'hi', content: 'hi', type: 'assistant' });
    expect(m.type).toBe('assistant');
    expect(m.primary_category).toBe('ASSISTANT');
    expect(m.secondary_type).toBe('assistant_text');
    expect(m.text_content).toBe('hi');
  });

  it('Anthropic API shape (role + content, no type) → extracts text + hasToolUse flag', () => {
    const m = first({ role: 'user', content: [{ type: 'text', text: 'hi' }] });
    expect(m.primary_category).toBe('USER');
    expect(m.secondary_type).toBe('user_text');
    expect(m.text_content).toBe('hi');
    expect(m.metadata.has_tool_use).toBe(false);
  });

  it('API shape with a tool_use block sets hasToolUse true', () => {
    const m = first({ role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: {} }] });
    expect(m.metadata.has_tool_use).toBe(true);
  });
});

describe('messageNormalizer - requiresUserInput (question detection)', () => {
  const q = (text) => first({
    type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }
  }).requires_user_input;

  it('emoji-prefixed question → true', () => {
    expect(q('❓ what should I do?')).toBe(true);
  });
  it('"Open Questions" header → true', () => {
    expect(q('## Open Questions\nsomething')).toBe(true);
  });
  it('three or more "Option X:" → true', () => {
    expect(q('Option A: red\nOption B: green\nOption C: blue')).toBe(true);
  });
  it('fewer than three options → false', () => {
    expect(q('Option A: red\nOption B: green')).toBe(false);
  });
  it('plain prose → false', () => {
    expect(q('Here is the answer, all done.')).toBe(false);
  });
});

describe('messageNormalizer - extractTextContent', () => {
  it('passes a plain string through', () => {
    expect(extractTextContent('hello')).toBe('hello');
  });
  it('collapses a "ran without output" system wrapper to "Succeeded"', () => {
    expect(extractTextContent('<system>Tool ran without output or errors</system>')).toBe('Succeeded');
  });
  it('joins text blocks in an array', () => {
    expect(extractTextContent([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('a\nb');
  });
  it('formats a tool_use block', () => {
    expect(extractTextContent([{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }])).toBe('Tool: Bash\nls');
  });
  it('notes image blocks', () => {
    expect(extractTextContent([{ type: 'image' }])).toBe('[Image]');
  });
  it('reads text off a bare object', () => {
    expect(extractTextContent({ text: 'x' })).toBe('x');
  });
  it('returns empty string for unusable input', () => {
    expect(extractTextContent(undefined)).toBe('');
    expect(extractTextContent(42)).toBe('');
  });
});

describe('messageNormalizer - context flags (compact)', () => {
  it('a compact-continuation user message carries the "compact" context flag', () => {
    const m = first({ type: 'user', content: 'Session Continuation Summary here' });
    expect(m.context).toContain('compact');
    expect(m.metadata.is_session_continuation).toBe(true);
  });

  it('an explicit compact-summary user message flags isCompactSummary + compact context', () => {
    const m = first({ type: 'user', content: 'This session is being continued from a previous conversation' });
    expect(m.metadata.is_compact_summary).toBe(true);
    expect(m.context).toContain('compact');
  });

  it('a normal assistant reply has no context flags', () => {
    const m = first({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } });
    expect(m.context).toEqual([]);
  });
});

describe('messageNormalizer - PINNED QUIRKS (report, do not "fix" — announce path is frozen)', () => {
  // THINKING IS ONE SHAPE (fixed 2026-10-31, Brett: "should be the same when it
  // lands in the message list"). Both were pinned quirks: a split thinking block
  // was ASSISTANT:assistant_text and a top-level thinking event
  // SYSTEM:system_notification - while Codex/Copilot/Grok thinking is
  // ASSISTANT:thinking. Now every Claude thinking message is ASSISTANT:thinking.
  it('a split thinking block is ASSISTANT:thinking', () => {
    const m = first({
      type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'reasoning' }] }
    });
    expect(m.type).toBe('thinking');
    expect(m.secondary_type).toBe(SECONDARY_TYPES.thinking);
    expect(m.message_type).toBe('ASSISTANT:thinking');
  });

  it('a top-level thinking event is ASSISTANT:thinking too', () => {
    const m = first({ type: 'thinking', content: 'reasoning' });
    expect(m.type).toBe('thinking');
    expect(m.primary_category).toBe('ASSISTANT');
    expect(m.message_type).toBe('ASSISTANT:thinking');
  });

  // QUIRK 2: a compact-summary USER message is categorized USER:user_text (never
  // SESSION:compact_summary), because getPrimaryCategory classifies by role before the
  // compact metadata is consulted. The metadata/context still mark it compact.
  it('QUIRK: compact-summary user message is USER:user_text despite isCompactSummary metadata', () => {
    const m = first({ type: 'user', content: 'This session is being continued from a previous conversation' });
    expect(m.primary_category).toBe('USER');
    expect(m.secondary_type).toBe('user_text');
    expect(m.metadata.is_compact_summary).toBe(true);
  });
});
