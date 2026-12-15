/**
 * CopilotNormalizer Tests
 *
 * Verifies ACP streaming events are normalized to the same message format
 * used by the Claude path, enabling reuse of UnifiedMessageDisplay.
 */

// `jest` is NOT a global here — this suite runs as native ESM
// (--experimental-vm-modules), so it has to be imported like anything else.
import { jest } from '@jest/globals';
import { normalizeACPEvent, buildSessionResultMessage, withSource, resetIdCounter } from '../../../src/providers/copilot/CopilotNormalizer.js';

beforeEach(() => {
  resetIdCounter();
});

// =============================================
// Common message shape assertions
// =============================================

function assertMessageShape(msg) {
  expect(msg).toHaveProperty('id');
  expect(msg).toHaveProperty('type');
  expect(msg).toHaveProperty('role');
  expect(msg).toHaveProperty('content');
  expect(msg).toHaveProperty('text_content');
  expect(msg).toHaveProperty('timestamp');
  expect(msg).toHaveProperty('primary_category');
  expect(msg).toHaveProperty('secondary_type');
  expect(msg).toHaveProperty('message_type');
  expect(msg).toHaveProperty('context');
  expect(msg).toHaveProperty('metadata');
  expect(msg.message_type).toBe(`${msg.primary_category}:${msg.secondary_type}`);
  expect(typeof msg.timestamp).toBe('string');
  expect(Array.isArray(msg.context)).toBe(true);
}

// =============================================
// agent_message_chunk
// =============================================

describe('agent_message_chunk', () => {
  it('should normalize to ASSISTANT:assistant_text', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello world' }]
        }
      }
    };

    const [msg] = normalizeACPEvent(params);

    assertMessageShape(msg);
    expect(msg.primary_category).toBe('ASSISTANT');
    expect(msg.secondary_type).toBe('assistant_text');
    expect(msg.message_type).toBe('ASSISTANT:assistant_text');
    expect(msg.role).toBe('assistant');
    expect(msg.text_content).toBe('Hello world');
    expect(msg.content).toBe('Hello world');
    expect(msg.metadata.source).toBe('copilot-cli');
    expect(msg.metadata.is_delta).toBe(true);
  });

  it('should concatenate multiple text blocks', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Part 1' },
            { type: 'text', text: ' Part 2' }
          ]
        }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('Part 1 Part 2');
  });

  it('should handle empty content', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { role: 'assistant', content: [] }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('');
    expect(msg.primary_category).toBe('ASSISTANT');
  });
});

// =============================================
// agent_thought_chunk
// =============================================

describe('agent_thought_chunk', () => {
  it('should normalize to ASSISTANT:thinking', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Let me analyze this code...' }
      }
    };

    const [msg] = normalizeACPEvent(params);

    assertMessageShape(msg);
    expect(msg.primary_category).toBe('ASSISTANT');
    expect(msg.secondary_type).toBe('thinking');
    expect(msg.message_type).toBe('ASSISTANT:thinking');
    expect(msg.type).toBe('thinking');
    expect(msg.text_content).toBe('Let me analyze this code...');
  });

  it('should set isDelta: true on thought chunks for streaming accumulation', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'Analyzing...' }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.metadata.is_delta).toBe(true);
  });

  it('should handle missing thought content', () => {
    const params = {
      sessionId: 'sess-1',
      update: { sessionUpdate: 'agent_thought_chunk', content: {} }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('');
    expect(msg.secondary_type).toBe('thinking');
  });
});

// =============================================
// tool_call
// =============================================

describe('tool_call', () => {
  it('should normalize to TOOL:tool_call', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_123',
        title: 'Read file',
        rawInput: '{"path": "/src/main.ts"}',
        status: 'pending',
        locations: [{ path: '/src/main.ts', line: 1 }]
      }
    };

    const [msg] = normalizeACPEvent(params);

    assertMessageShape(msg);
    expect(msg.primary_category).toBe('TOOL');
    expect(msg.secondary_type).toBe('tool_call');
    expect(msg.message_type).toBe('TOOL:tool_call');
    expect(msg.text_content).toBe('Read file');
    expect(msg.metadata.tool_name).toBe('Read file');
    expect(msg.metadata.tool_input).toEqual({ path: '/src/main.ts' });
    expect(msg.metadata.tool_id).toBe('call_123');
    expect(msg.metadata.status).toBe('pending');
    expect(msg.metadata.locations).toHaveLength(1);
    expect(msg.id).toBe('tool-call_123');
  });

  it('should handle invalid rawInput JSON gracefully', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_456',
        title: 'Bash',
        rawInput: 'not json',
        status: 'pending'
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.metadata.tool_input).toEqual({ raw: 'not json' });
  });

  it('should default title if missing', () => {
    const params = {
      sessionId: 'sess-1',
      update: { sessionUpdate: 'tool_call', toolCallId: 'c1' }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('Tool call');
  });
});

// =============================================
// tool_call_update
// =============================================

describe('tool_call_update', () => {
  it('should normalize completed to TOOL:tool_result', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_123',
        status: 'completed',
        rawOutput: 'File contents here'
      }
    };

    const [msg] = normalizeACPEvent(params);

    assertMessageShape(msg);
    expect(msg.primary_category).toBe('TOOL');
    expect(msg.secondary_type).toBe('tool_result');
    expect(msg.message_type).toBe('TOOL:tool_result');
    expect(msg.text_content).toBe('File contents here');
    expect(msg.metadata.tool_id).toBe('call_123');
    expect(msg.id).toBe('result-call_123');
  });

  it('should normalize failed to TOOL:tool_error', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_789',
        status: 'failed',
        rawOutput: 'Permission denied'
      }
    };

    const [msg] = normalizeACPEvent(params);

    expect(msg.primary_category).toBe('TOOL');
    expect(msg.secondary_type).toBe('tool_error');
    expect(msg.message_type).toBe('TOOL:tool_error');
    expect(msg.text_content).toBe('Permission denied');
  });

  it('should extract text from structured content blocks', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_1',
        status: 'completed',
        rawOutput: '',
        content: [
          {
            type: 'content',
            content: [{ type: 'text', text: 'Structured output' }]
          }
        ]
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('Structured output');
  });

  // ---------------------------------------------------------------------------
  // Grok ACP failure shapes (2026-07 hotfix): grok puts the failure detail in
  // bare content blocks and/or an OBJECT rawOutput — none of copilot's flat
  // error/errorMessage/message fields exist. These used to render as an empty
  // "error" for every failed grok tool call.
  // ---------------------------------------------------------------------------

  it('grok failure: extracts error text from bare content blocks (no content wrapper)', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_g1',
        status: 'failed',
        content: [{ type: 'text', text: 'ENOENT: no such file or directory' }],
        rawOutput: { exitCode: 1 }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.secondary_type).toBe('tool_error');
    expect(msg.text_content).toBe('ENOENT: no such file or directory');
  });

  it('grok failure: falls back to object rawOutput structured fields when content is absent', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_g2',
        status: 'failed',
        rawOutput: { error: 'command exited with code 127', exitCode: 127 }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.secondary_type).toBe('tool_error');
    expect(msg.text_content).toBe('command exited with code 127');
  });

  it('grok failure: object rawOutput with nested error.message', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_g3',
        status: 'failed',
        rawOutput: { error: { code: 13, message: 'permission denied opening socket' } }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('permission denied opening socket');
  });

  it('grok failure: object rawOutput with no known fields → truncated JSON, never empty', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_g4',
        status: 'failed',
        rawOutput: { weird: 'shape', code: 42 }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.secondary_type).toBe('tool_error');
    expect(msg.text_content).toBe(JSON.stringify({ weird: 'shape', code: 42 }));
  });

  it('grok success: object rawOutput does NOT leak JSON into a successful result', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_g5',
        status: 'completed',
        rawOutput: { stdout: 'ok', exitCode: 0 }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.secondary_type).toBe('tool_result');
    expect(msg.text_content).toBe('');
  });

  it('copilot failure: flat error fields still win over rawOutput extraction', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_c1',
        status: 'failed',
        error: 'copilot-style failure',
        rawOutput: { error: 'should not be used' }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('copilot-style failure');
  });
});

// =============================================
// plan
// =============================================

describe('plan', () => {
  it('should normalize to SESSION:copilot_plan', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'plan',
        entries: [
          { content: 'Read the file', status: 'completed', priority: 'high' },
          { content: 'Analyze the code', status: 'in_progress', priority: 'high' },
          { content: 'Suggest improvements', status: 'pending', priority: 'medium' }
        ]
      }
    };

    const [msg] = normalizeACPEvent(params);

    assertMessageShape(msg);
    expect(msg.primary_category).toBe('SESSION');
    expect(msg.secondary_type).toBe('copilot_plan');
    expect(msg.message_type).toBe('SESSION:copilot_plan');
    expect(msg.role).toBe('system');

    // Text representation uses status icons
    expect(msg.text_content).toContain('✓ Read the file');
    expect(msg.text_content).toContain('◐ Analyze the code');
    expect(msg.text_content).toContain('○ Suggest improvements');

    // Metadata has structured entries
    expect(msg.metadata.entries).toHaveLength(3);
    expect(msg.metadata.completed_count).toBe(1);
    expect(msg.metadata.total_count).toBe(3);
    expect(msg.metadata.subtype).toBe('copilot_plan');
  });

  it('should handle empty plan', () => {
    const params = {
      sessionId: 'sess-1',
      update: { sessionUpdate: 'plan', entries: [] }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.text_content).toBe('');
    expect(msg.metadata.completed_count).toBe(0);
    expect(msg.metadata.total_count).toBe(0);
  });
});

// =============================================
// user_message_chunk
// =============================================

describe('user_message_chunk', () => {
  it('should normalize to USER:user_text', () => {
    const params = {
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'user_message_chunk',
        content: {
          content: [{ type: 'text', text: 'What is 2+2?' }]
        }
      }
    };

    const [msg] = normalizeACPEvent(params);

    assertMessageShape(msg);
    expect(msg.primary_category).toBe('USER');
    expect(msg.secondary_type).toBe('user_text');
    expect(msg.message_type).toBe('USER:user_text');
    expect(msg.role).toBe('user');
    expect(msg.text_content).toBe('What is 2+2?');
  });
});

// =============================================
// isHistory flag
// =============================================

describe('isHistory flag', () => {
  it('should set isHistory=false by default', () => {
    const params = {
      sessionId: 's1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }
      }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.is_history).toBe(false);
    expect(msg.context).not.toContain('history');
  });

  it('should set isHistory=true when specified', () => {
    const params = {
      sessionId: 's1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }
      }
    };

    const [msg] = normalizeACPEvent(params, { is_history: true });
    expect(msg.is_history).toBe(true);
    expect(msg.context).toContain('history');
  });
});

// =============================================
// Edge cases
// =============================================

describe('edge cases', () => {
  it('should return empty array for missing update', () => {
    expect(normalizeACPEvent({ sessionId: 's1' })).toEqual([]);
  });

  it('should return empty array for update without kind', () => {
    expect(normalizeACPEvent({ sessionId: 's1', update: {} })).toEqual([]);
  });

  it('should handle unknown event kinds gracefully', () => {
    const params = {
      sessionId: 's1',
      update: { sessionUpdate: 'some_new_event', data: 'test' }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.primary_category).toBe('SYSTEM');
    // FENCE UPDATED DELIBERATELY (2026-09-07): was 'system_notification', which
    // renders EXPANDED and is read aloud — wrong for a protocol frame. Its own
    // type renders collapsed and announces the name only.
    expect(msg.secondary_type).toBe('unknown_event');
    expect(msg.text_content).toContain('Unknown event: some_new_event');
    // THE POINT OF THE CHANGE: the payload is kept, not discarded. A bare type
    // name told you something arrived and nothing about what it was — which is
    // how `session_info_update` from Codex showed up as an unreadable row.
    expect(msg.text_content).toContain('some_new_event');
    expect(msg.text_content).toContain('test');
    expect(msg.metadata.short_summary).toBe('Unknown event: some_new_event');
  });

  it('should silently ignore informational ACP notifications (no chat message)', () => {
    expect(normalizeACPEvent({ sessionId: 's1', update: { sessionUpdate: 'available_commands_update', available_commands: [] } })).toEqual([]);
    expect(normalizeACPEvent({ sessionId: 's1', update: { sessionUpdate: 'config_option_update', name: 'model' } })).toEqual([]);
  });

  it('should generate unique IDs for each message', () => {
    const params = {
      sessionId: 's1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { role: 'assistant', content: [{ type: 'text', text: 'a' }] }
      }
    };

    const [msg1] = normalizeACPEvent(params);
    const [msg2] = normalizeACPEvent(params);
    expect(msg1.id).not.toBe(msg2.id);
  });

  it('should use toolCallId-based IDs for tool messages', () => {
    const params = {
      sessionId: 's1',
      update: { sessionUpdate: 'tool_call', toolCallId: 'tc-42', title: 'Read' }
    };

    const [msg] = normalizeACPEvent(params);
    expect(msg.id).toBe('tool-tc-42');
  });
});

// =============================================
// Turn-completion marker (session_result)
// =============================================

describe('buildSessionResultMessage()', () => {
  it('should build a SESSION:session_result message with completion metadata', () => {
    const msg = buildSessionResultMessage({ stop_reason: 'end_turn' });

    assertMessageShape(msg);
    expect(msg.type).toBe('session_result');
    expect(msg.primary_category).toBe('SESSION');
    expect(msg.secondary_type).toBe('session_result');
    expect(msg.message_type).toBe('SESSION:session_result');
    expect(msg.metadata.session_complete).toBe(true);
    expect(msg.metadata.is_final_result).toBe(true);
    expect(msg.metadata.stop_reason).toBe('end_turn');
    // Must NOT be a delta/streaming chunk — it's a discrete final message.
    expect(msg.metadata.is_delta).toBeUndefined();
  });

  it('should default stopReason to end_turn and summary to a completion string', () => {
    const msg = buildSessionResultMessage();
    expect(msg.metadata.stop_reason).toBe('end_turn');
    expect(typeof msg.text_content).toBe('string');
    expect(msg.text_content.length).toBeGreaterThan(0);
  });

  it('should carry usage when provided', () => {
    const usage = { used: 53000, size: 200000, cost: { amount: 0.045, currency: 'USD' } };
    const msg = buildSessionResultMessage({ stop_reason: 'max_tokens', usage });
    expect(msg.metadata.stop_reason).toBe('max_tokens');
    expect(msg.metadata.usage).toEqual(usage);
  });

  it('should use the provided summary as the completion text (what was done)', () => {
    const summary = 'Fixed the login bug and added a regression test.';
    const msg = buildSessionResultMessage({ stop_reason: 'end_turn', summary });
    expect(msg.content).toBe(summary);
    expect(msg.text_content).toBe(summary);
  });

  it('should allow source override for non-Copilot ACP agents (Grok)', () => {
    const msg = buildSessionResultMessage({ stop_reason: 'end_turn', source: 'grok-cli' });
    expect(msg.metadata.source).toBe('grok-cli');
  });
});

describe('withSource()', () => {
  it('retags metadata.source on all messages', () => {
    const msgs = normalizeACPEvent({
      sessionId: 's1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'hi' }
      }
    });
    expect(msgs[0].metadata.source).toBe('copilot-cli');
    const retagged = withSource(msgs, 'grok-cli');
    expect(retagged[0].metadata.source).toBe('grok-cli');
    expect(retagged[0].text_content).toBe('hi');
  });

  it('returns empty/identity safely for bad input', () => {
    expect(withSource(null, 'grok-cli')).toEqual([]);
    expect(withSource([], 'grok-cli')).toEqual([]);
  });
});

describe('codex session_info_update (thread status heartbeat)', () => {
  // Measured verbatim from a live Codex session, 2026-09-07. It arrived as an
  // "Unknown event" row in the transcript purely because no other ACP agent
  // sends it — it carries thread status, not conversation.
  const heartbeat = (threadStatus) => ({
    sessionId: 's1',
    update: { sessionUpdate: 'session_info_update', _meta: { codex: { threadStatus } } }
  });

  test('the ordinary heartbeat produces NO message', () => {
    // The reported symptom: this was rendering in the conversation.
    expect(normalizeACPEvent(heartbeat({ type: 'active', activeFlags: [] }))).toEqual([]);
  });

  test('an unrecognised status is still not rendered, but IS logged once', () => {
    // Dropping a status channel silently is how you fail to notice the agent
    // telling you something. 'active' with no flags is the only value ever
    // observed, so anything else is worth a line — once per shape, not per
    // heartbeat, or a chatty agent would flood the log.
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});

    expect(normalizeACPEvent(heartbeat({ type: 'error', activeFlags: ['rate_limited'] }))).toEqual([]);
    expect(normalizeACPEvent(heartbeat({ type: 'error', activeFlags: ['rate_limited'] }))).toEqual([]);

    const sightings = log.mock.calls.filter(c => String(c[0]).includes('threadStatus'));
    expect(sightings).toHaveLength(1);
    expect(sightings[0][0]).toContain('rate_limited');

    log.mockRestore();
  });

  test('a malformed heartbeat is ignored rather than throwing', () => {
    // Somebody else's wire format: it must never take a session down.
    expect(normalizeACPEvent({ sessionId: 's1', update: { sessionUpdate: 'session_info_update' } })).toEqual([]);
  });
});

// =============================================
// Sub-agents over ACP (2026-10-03)
// =============================================
/**
 * Reported against Codex: sub-agents never appeared in the UI. Nothing here
 * could have shown one — classification lived only in the Claude path (which
 * keys on the tool being named `Task`/`Agent`), so EVERY ACP tool call became
 * TOOL:tool_call. The UI groups and show/hides on primaryCategory 'SUBAGENT',
 * so the toggle governed nothing and the work rendered as anonymous tool rows.
 *
 * ACP has no sub-agent tool kind of its own. The first attempt keyed on
 * `_meta.jetbrains.air.subagent`, reasoned from codex-acp's source — and
 * driving a REAL Codex session proved that wrong: it ran a sub-agent and sent
 * no `_meta` at all, so nothing was classified. The titles are what actually
 * arrive. Every shape below was measured by scripts/probe-acp-subagents.mjs
 * against a live agent, not invented.
 */
describe('sub-agents over ACP', () => {
  const SUBAGENT_META = { jetbrains: { air: { subagent: true } } };
  const first = (event) => normalizeACPEvent(event)[0];

  test('the spawn tool opens a sub-agent group instead of being a tool row', () => {
    const msg = first({
      sessionId: 's1',
      update: {
        sessionUpdate: 'tool_call', toolCallId: 'call-1',
        title: 'spawnAgent', status: 'pending'
      }
    });

    expect(msg.primary_category).toBe('SUBAGENT');
    // The UI opens a group on this exact value — see messageKinds.isSubagentStart.
    expect(msg.secondary_type).toBe('subagent_start');
    // And keys the group on toolId.
    expect(msg.metadata.tool_id).toBe('call-1');
  });

  // MEASURED, 2026-10-03: a live Codex run emitted exactly these titles and no
  // _meta whatsoever. This is the shape the fix must handle.
  test('a live activity is classified and names the agent from its title', () => {
    const msg = first({
      sessionId: 's1',
      update: { sessionUpdate: 'tool_call', toolCallId: 'call-2', title: 'Start subagent pong' }
    });

    expect(msg.primary_category).toBe('SUBAGENT');
    expect(msg.secondary_type).toBe('subagent_start');
    // The display reads the group label out of toolInput.subagent_type. Without
    // the name the row read "Start subagent pong" — the verb repeated per row.
    expect(msg.metadata.tool_input.subagent_type).toBe('pong');
  });

  test('completion is reported as a finish, not another start', () => {
    const msg = first({
      sessionId: 's1',
      update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'call-2',
        title: 'Complete subagent pong', status: 'completed'
      }
    });

    expect(msg.primary_category).toBe('SUBAGENT');
    expect(msg.secondary_type).toBe('subagent_complete');
  });

  test('an update with NO title inherits from the call that opened it', () => {
    // Measured: every tool_call_update in the live run had title undefined.
    // Without remembering the id, a sub-agent's result fell back to TOOL — so
    // the toggle hid the parent row and left its result on screen.
    first({
      sessionId: 's1',
      update: { sessionUpdate: 'tool_call', toolCallId: 'call-9', title: 'Start subagent reviewer' }
    });

    const result = first({
      sessionId: 's1',
      update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'call-9', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'found three issues' } }]
      }
    });

    expect(result.primary_category).toBe('SUBAGENT');
    expect(result.text_content).toContain('found three issues');
  });

  test('an untitled update for an UNRELATED tool stays a tool', () => {
    const result = first({
      sessionId: 's1',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'never-seen', status: 'completed' }
    });

    expect(result.primary_category).toBe('TOOL');
  });

  test('the _meta flag is still honoured if a bridge ever sends it', () => {
    const msg = first({
      sessionId: 's1',
      update: {
        sessionUpdate: 'tool_call', toolCallId: 'call-4',
        title: 'Something the bridge renamed', _meta: SUBAGENT_META
      }
    });

    expect(msg.primary_category).toBe('SUBAGENT');
  });

  test('an ordinary tool call is untouched — no false positives', () => {
    const msg = first({
      sessionId: 's1',
      update: { sessionUpdate: 'tool_call', toolCallId: 'call-5', title: 'Read', status: 'pending' }
    });

    expect(msg.primary_category).toBe('TOOL');
    expect(msg.secondary_type).toBe('tool_call');
  });

  test('a half-present _meta does not throw or misclassify', () => {
    for (const _meta of [undefined, {}, { jetbrains: {} }, { jetbrains: { air: {} } }, { jetbrains: { air: { subagent: false } } }]) {
      const msg = first({
        sessionId: 's1',
        update: { sessionUpdate: 'tool_call', toolCallId: 'c', title: 'Read', _meta }
      });
      expect(msg.primary_category).toBe('TOOL');
    }
  });
});
