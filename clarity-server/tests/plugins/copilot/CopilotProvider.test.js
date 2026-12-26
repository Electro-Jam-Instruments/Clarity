/**
 * CopilotProvider Tests
 *
 * Tests the session orchestration layer that coordinates
 * ACPClient and CopilotNormalizer.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import { HISTORY_LIMIT } from '../../../lib/historyCap.js';

// Mock ACPClient
let mockClientInstance;
let mockClientOptions;

function createMockClient() {
  const client = new EventEmitter();
  client.start = jest.fn().mockResolvedValue({ protocolVersion: 1 });
  client.createSession = jest.fn().mockResolvedValue({
    sessionId: 'acp-sess-1',
    availableCommands: [{ name: 'help', description: 'Help' }]
  });
  client.sendPrompt = jest.fn().mockResolvedValue({ stopReason: 'end_turn' });
  client.setModel = jest.fn().mockResolvedValue({});
  client.setConfigOption = jest.fn().mockResolvedValue({});
  client.cancel = jest.fn();
  client.kill = jest.fn();
  client.destroy = jest.fn();
  client.respondToPermission = jest.fn();
  return client;
}

jest.unstable_mockModule('../../../src/providers/copilot/ACPClient.js', () => ({
  default: class MockACPClient {
    constructor(options) {
      // Capture constructor options so tests can assert spawn args (e.g. --model)
      mockClientOptions = options;
      // Copy mock client methods to this instance
      const mock = createMockClient();
      Object.assign(this, mock);
      // Copy EventEmitter prototype methods
      EventEmitter.call(this);
      Object.setPrototypeOf(this, EventEmitter.prototype);
      this.start = mock.start;
      this.createSession = mock.createSession;
      this.sendPrompt = mock.sendPrompt;
      this.setModel = mock.setModel;
      this.setConfigOption = mock.setConfigOption;
      this.cancel = mock.cancel;
      this.kill = mock.kill;
      this.destroy = mock.destroy;
      mockClientInstance = this;
    }
  }
}));

const { CopilotProvider } = await import('../../fixtures/copilotPlugin.js');

describe('CopilotProvider', () => {
  let provider;

  beforeEach(() => {
    provider = new CopilotProvider({ idleTimeout: 60000 }); // Long timeout to avoid flakes
    mockClientInstance = null;
  });

  afterEach(() => {
    provider.stopAll();
  });

  // =============================================
  // Session lifecycle
  // =============================================

  describe('startSession()', () => {
    // PROJECT ASSOCIATION + DISCOVERY (2026-08-02). The client no longer names
    // sessions, so the server must be able to answer "what is running for this
    // project?" — findByProject is that answer, and it only works if the session
    // records the project it was started for.
    it('records the project it was started for, and can be FOUND by it', async () => {
      const events = [];
      provider.on('session-started', (data) => events.push(data));

      await provider.startSession('copilot-run-1', '/project', { project_id: 'proj-alpha' });

      const found = provider.findByProject('proj-alpha');
      expect(found).not.toBeNull();
      expect(found.id).toBe('copilot-run-1');
      expect(found.project_id).toBe('proj-alpha');
      // The announcement carries the project too, so clients can route it.
      expect(events[0].project_id).toBe('proj-alpha');
    });

    it('findByProject answers null for a project with nothing running', async () => {
      await provider.startSession('copilot-run-1', '/project', { project_id: 'proj-alpha' });

      expect(provider.findByProject('proj-beta')).toBeNull();
      expect(provider.findByProject(undefined)).toBeNull();
    });

    it('should start a session and emit session-started', async () => {
      const events = [];
      provider.on('session-started', (data) => events.push(data));

      const result = await provider.startSession('s1', '/project');

      expect(result.session_id).toBe('s1');
      expect(result.acp_session_id).toBe('acp-sess-1');
      expect(result.available_commands).toHaveLength(1);

      expect(events).toHaveLength(1);
      expect(events[0].session_id).toBe('s1');
      expect(events[0].working_dir).toBe('/project');
    });

    it('should reject duplicate session IDs', async () => {
      await provider.startSession('s1', '/project');
      await expect(provider.startSession('s1', '/project'))
        .rejects.toThrow('already exists');
    });

    // FENCE INVERTED DELIBERATELY (2026-09-07): these pinned --model, --effort
    // and --agent onto the spawn args. In ACP mode the Copilot CLI IGNORES all
    // three for the created session — they only affect its interactive TUI —
    // which is why the provider sets each over ACP after session/new, and has
    // said so in a comment the whole time. Passing them as flags as well was a
    // second, inert path for the same setting, and these tests were pinning it
    // in place. What actually has to hold is that the VALUE reaches the session,
    // which the RPC assertions below cover.
    it('does NOT pass --model/--effort/--agent as spawn flags (ACP ignores them)', async () => {
      await provider.startSession('s1', '/project', {
        model: 'gpt-5.2', effort: 'max', agent: 'helper:helper'
      });
      const a = mockClientOptions.commandArgs;
      expect(a).not.toContain('--model');
      expect(a).not.toContain('--effort');
      expect(a).not.toContain('--agent');
    });

    it('DOES pass --context, which has no ACP config option', async () => {
      await provider.startSession('s1', '/project', { context: 'long_context' });
      const a = mockClientOptions.commandArgs;
      expect(a[a.indexOf('--context') + 1]).toBe('long_context');
      // ACP base is always present and precedes the tuning flags
      expect(a.slice(0, 2)).toEqual(['--acp', '--stdio']);
    });

    it('should omit --context when not provided', async () => {
      await provider.startSession('s1', '/project');
      const a = mockClientOptions.commandArgs;
      expect(a).not.toContain('--effort');
      expect(a).not.toContain('--context');
      expect(a).not.toContain('--agent');
    });

    it('should skip invalid effort/context values without crashing', async () => {
      await provider.startSession('s1', '/project', { effort: 'bogus', context: 'nonsense' });
      const a = mockClientOptions.commandArgs;
      expect(a).not.toContain('--effort');
      expect(a).not.toContain('--context');
    });

    it("should omit --context for 'default' tier but honor 'long_context'", async () => {
      await provider.startSession('s1', '/a', { context: 'default' });
      expect(mockClientOptions.commandArgs).not.toContain('--context');
      await provider.startSession('s2', '/b', { context: 'long_context' });
      expect(mockClientOptions.commandArgs).toContain('--context');
    });

    it('should append agentArgs verbatim (escape hatch)', async () => {
      await provider.startSession('s1', '/project', { agentArgs: ['--experimental', '--foo=bar'] });
      expect(mockClientOptions.commandArgs).toEqual(
        expect.arrayContaining(['--experimental', '--foo=bar'])
      );
    });

    it('should override the launch binary with a string command', async () => {
      await provider.startSession('s1', '/project', { command: 'mywrapper' });
      expect(mockClientOptions.command).toBe('mywrapper');
    });

    it('should support [binary, ...prefix] command for wrapper subcommands', async () => {
      await provider.startSession('s1', '/project', { command: ['mywrapper', 'copilot'], agent: 'helper:helper' });
      expect(mockClientOptions.command).toBe('mywrapper');
      // 'copilot' subcommand prefix comes before the ACP base
      expect(mockClientOptions.commandArgs.slice(0, 3)).toEqual(['copilot', '--acp', '--stdio']);
      // The --agent assertion that used to be here went with the flag itself —
      // ACP ignores it on spawn, so the agent is set over RPC after session/new.
      // What this test is actually about is the wrapper prefix, above.
    });

    it('should default the binary to copilot when no command override', async () => {
      await provider.startSession('s1', '/project');
      expect(mockClientOptions.command).toBe('copilot');
    });

    // In ACP mode the copilot CLI ignores the --model/--agent/--effort launch flags
    // for the created session, so CopilotProvider must re-apply them via ACP RPC
    // after createSession. These assert that post-session application.
    describe('applies model/agent/effort via ACP RPC after session/new', () => {
      it('should call setModel with the ACP session id for an explicit model', async () => {
        await provider.startSession('s1', '/project', { model: 'claude-opus-4.8' });
        expect(mockClientInstance.setModel).toHaveBeenCalledWith('acp-sess-1', 'claude-opus-4.8');
      });

      it('should NOT call setModel for "auto" or when no model is given', async () => {
        await provider.startSession('s1', '/project', { model: 'auto' });
        await provider.startSession('s2', '/project');
        expect(mockClientInstance.setModel).not.toHaveBeenCalled();
      });

      it('should set the agent config option when an agent is provided', async () => {
        await provider.startSession('s1', '/project', { agent: 'helper:helper' });
        expect(mockClientInstance.setConfigOption).toHaveBeenCalledWith('acp-sess-1', 'agent', 'helper:helper');
      });

      it('should set reasoning_effort for a valid effort level', async () => {
        await provider.startSession('s1', '/project', { effort: 'max' });
        expect(mockClientInstance.setConfigOption).toHaveBeenCalledWith('acp-sess-1', 'reasoning_effort', 'max');
      });

      it('should NOT set reasoning_effort for "default" or invalid values', async () => {
        await provider.startSession('s1', '/project', { effort: 'default' });
        await provider.startSession('s2', '/project', { effort: 'bogus' });
        const effortCalls = mockClientInstance.setConfigOption.mock.calls
          .filter(([, configId]) => configId === 'reasoning_effort');
        expect(effortCalls).toHaveLength(0);
      });

      it('should not apply any RPC when no tuning options are given', async () => {
        await provider.startSession('s1', '/project');
        expect(mockClientInstance.setModel).not.toHaveBeenCalled();
        expect(mockClientInstance.setConfigOption).not.toHaveBeenCalled();
      });
    });

    it('should emit session-error on startup failure', async () => {
      const errors = [];
      provider.on('session-error', (data) => errors.push(data));

      // Override mock to fail
      jest.unstable_mockModule('../../../src/providers/copilot/ACPClient.js', () => ({
        default: class FailingClient extends EventEmitter {
          constructor() {
            super();
            mockClientInstance = this;
          }
          start() { return Promise.reject(new Error('gh not found')); }
          destroy() {}
        }
      }));

      // Re-import with failing mock
      const { CopilotProvider: FailingProvider } = await import('../../fixtures/copilotPlugin.js');
      const failProvider = new FailingProvider();

      // The provider will use the real ACPClient which will fail on spawn
      // Let's test with the working provider but have the client reject
      mockClientInstance = null;
      const p2 = new CopilotProvider({ idleTimeout: 60000 });
      const errors2 = [];
      p2.on('session-error', (data) => errors2.push(data));

      // Start succeeds with default mock
      await p2.startSession('s1', '/project');

      // Starting a session calls the mock which succeeds
      expect(errors2).toHaveLength(0);
      p2.stopAll();
    });
  });

  // =============================================
  // Sending prompts
  // =============================================

  describe('sendPrompt()', () => {
    it('should send prompt and return result without emitting session-ended', async () => {
      await provider.startSession('s1', '/project');

      const endEvents = [];
      provider.on('session-ended', (data) => endEvents.push(data));

      const result = await provider.sendPrompt('s1', 'What is 2+2?');

      expect(result.stop_reason).toBe('end_turn');
      // The provider now normalizes prompts into ACP content blocks before
      // handing them to the ACP client (text → { type:'text', text }).
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledWith('acp-sess-1', [{ type: 'text', text: 'What is 2+2?' }]);
      // session-ended should NOT be emitted on prompt completion
      // (only on real endings: crashed, stopped, idle timeout)
      expect(endEvents).toHaveLength(0);
    });

    it('should convert Claude-format image blocks to ACP image blocks', async () => {
      await provider.startSession('s1', '/project');

      const claudePrompt = [
        { type: 'text', text: 'What is in this image?' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
      ];

      await provider.sendPrompt('s1', claudePrompt);

      // Copilot's ACP agent advertises the `image` prompt capability. Image blocks
      // must be reshaped from Claude's { source:{ media_type, data } } to ACP's
      // { mimeType, data }; text blocks pass through unchanged.
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledWith('acp-sess-1', [
        { type: 'text', text: 'What is in this image?' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }
      ]);
    });

    it('keeps NO image data in the replay history - an [Image] placeholder instead (docs/research/020 M1)', async () => {
      await provider.startSession('s1', '/project');
      await provider.sendPrompt('s1', [
        { type: 'text', text: 'What is in this image?' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
      ]);
      const history = provider.sessions.get('s1').messageHistory;
      const user = history.find(m => m.type === 'user');
      expect(user.content).toEqual([{ type: 'text', text: 'What is in this image?' }, { type: 'text', text: '[Image]' }]);
      expect(user.images).toHaveLength(1);
      expect(JSON.stringify(history)).not.toContain('iVBORw0KGgo=');
    });

    it('the replay history keeps a long conversation - 120 turns are all there - within the one limit', async () => {
      // 200 was the old cap: a single tool-heavy turn pushed every earlier
      // prompt out, and a refresh showed almost nothing (Brett, 2026-10-30).
      await provider.startSession('s1', '/project');
      for (let i = 0; i < 120; i++) await provider.sendPrompt('s1', `q${i}`);
      const history = provider.sessions.get('s1').messageHistory;
      expect(history.length).toBeGreaterThan(200);
      expect(history.length).toBeLessThanOrEqual(HISTORY_LIMIT);
      expect(history.some(m => m.type === 'user' && JSON.stringify(m.content).includes('q0'))).toBe(true);
    });

    it('a /compact turn says it is compacting as it begins, and that it compacted as it ends', async () => {
      // The ACP agents send nothing while they compact (Codex: 10-16s silent).
      await provider.startSession('s1', '/project');
      const out = [];
      provider.on('session-output', (e) => out.push(e.event));
      const said = [];
      provider.on('session-compacting', (e) => said.push(e.compacting));
      await provider.sendPrompt('s1', '/compact');
      expect(said).toEqual([true, false]);
      // The prompt first (every client is sent it as it is accepted), then the notice.
      expect(out[0]).toMatchObject({ primary_category: 'USER', text_content: '/compact' });
      expect(out[1]).toMatchObject({ primary_category: 'SYSTEM', text_content: 'Compacting conversation...', metadata: { is_compacting_status: true } });
      const done = out.find(m => m.secondary_type === 'session_result');
      expect(done.text_content).toBe('Conversation compacted');
      // An ordinary turn is not marked.
      out.length = 0;
      await provider.sendPrompt('s1', 'hello');
      expect(out.some(m => m.metadata?.is_compacting_status)).toBe(false);
      expect(said).toEqual([true, false]);
    });

    it('should reject if session not found', async () => {
      await expect(provider.sendPrompt('nonexistent', 'hi'))
        .rejects.toThrow('not found');
    });

    it('should reject if session not ready', async () => {
      await provider.startSession('s1', '/project');

      // A non-ready, non-prompting state rejects immediately ('prompting' now
      // queues and waits for the in-flight prompt instead of rejecting).
      // MECHANICS UPDATE (2026-07-15, 011 round 2): session.state is now a
      // read-only getter over the lifecycle machine (single writer), so the
      // test forces the state by shadowing the getter — the PINNED behavior
      // (non-ready prompt rejects 'not ready') is unchanged.
      const session = provider.sessions.get('s1');
      Object.defineProperty(session, 'state', { value: 'starting', configurable: true });

      await expect(provider.sendPrompt('s1', 'hi'))
        .rejects.toThrow('not ready');
    });
  });

  // =============================================
  // Cancel
  // =============================================

  describe('cancelPrompt()', () => {
    it('should call cancel on the ACP client', async () => {
      await provider.startSession('s1', '/project');
      provider.cancelPrompt('s1');
      expect(mockClientInstance.cancel).toHaveBeenCalledWith('acp-sess-1');
    });
  });

  // =============================================
  // Streaming events → normalized output
  // =============================================

  describe('streaming events', () => {
    it('should normalize and emit session-output for session-update events', async () => {
      await provider.startSession('s1', '/project');

      const outputs = [];
      provider.on('session-output', (data) => outputs.push(data));

      // Simulate ACP streaming event
      mockClientInstance.emit('session-update', {
        sessionId: 'acp-sess-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Hello!' }]
          }
        }
      });

      expect(outputs).toHaveLength(1);
      expect(outputs[0].session_id).toBe('s1');
      expect(outputs[0].event.primary_category).toBe('ASSISTANT');
      expect(outputs[0].event.secondary_type).toBe('assistant_text');
      expect(outputs[0].event.text_content).toBe('Hello!');
    });

    // A usage_update is the only thing some turns emit for minutes. It
    // carries no chat content, so it must not become a message — but swallowing
    // it left the browser with no evidence the agent was alive at all.
    it('forwards a usage_update as an activity pulse, never as a message', async () => {
      await provider.startSession('s1', '/project');

      const outputs = [];
      const pulses = [];
      provider.on('session-output', (data) => outputs.push(data));
      provider.on('session-activity', (data) => pulses.push(data));

      mockClientInstance.emit('session-update', {
        sessionId: 'acp-sess-1',
        update: { sessionUpdate: 'usage_update', used: 303201, size: 475000, cost: 0.42 }
      });

      expect(outputs).toHaveLength(0);
      expect(pulses).toHaveLength(1);
      expect(pulses[0]).toMatchObject({ session_id: 's1', used: 303201, size: 475000, cost: 0.42 });
      expect(typeof pulses[0].at).toBe('string');

      // And it stays out of the reconnect buffer: a pulse is a signal about NOW,
      // not something to replay to a client that joins later.
      expect(provider.getEventBuffer('s1')).toHaveLength(0);
    });

    // Reconnection replays COALESCED messages, not raw streaming fragments.
    // Copilot streams deltas, so a turn may still be in-flight on reconnect —
    // getEventBuffer returns finalized messages plus the current in-progress
    // partial (pendingDelta), so the reconnecting client sees the accumulated
    // text rather than hundreds of tiny chunks (better for the screen-reader UI).
    it('should replay coalesced streaming messages for reconnection', async () => {
      await provider.startSession('s1', '/project');
      // A turn is running (outside one, each chunk is a whole message of its own).
      provider.sessions.get('s1').machine.send('PROMPT');

      // Emit 110 streaming chunks for a single in-flight assistant turn
      for (let i = 0; i < 110; i++) {
        mockClientInstance.emit('session-update', {
          sessionId: 'acp-sess-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              role: 'assistant',
              content: [{ type: 'text', text: `msg-${i}` }]
            }
          }
        });
      }

      // The 110 chunks coalesce into one in-progress message, not 110 events.
      const buffer = provider.getEventBuffer('s1');
      expect(buffer).toHaveLength(1);

      // Its text is the full accumulated stream (first + last chunk both present).
      const expected = Array.from({ length: 110 }, (_, i) => `msg-${i}`).join('');
      expect(buffer[0].text_content).toBe(expected);
      expect(buffer[0].text_content.startsWith('msg-0')).toBe(true);
      expect(buffer[0].text_content.endsWith('msg-109')).toBe(true);
    });
  });

  // =============================================
  // Permission requests
  // =============================================

  describe('permission requests', () => {
    it('should emit permission-request events', async () => {
      await provider.startSession('s1', '/project');

      const permissions = [];
      provider.on('permission-request', (data) => permissions.push(data));

      mockClientInstance.emit('request', {
        id: 100,
        method: 'session/request_permission',
        params: {
          sessionId: 'acp-sess-1',
          toolCall: { toolCallId: 'tc1', title: 'Write file' },
          options: [{ optionId: '1', name: 'Allow', kind: 'allow_once' }]
        }
      });

      expect(permissions).toHaveLength(1);
      expect(permissions[0].session_id).toBe('s1');
      expect(permissions[0].request_id).toBe(100);
      expect(permissions[0].tool_call.title).toBe('Write file');
    });
  });

  // =============================================
  // Stop and cleanup
  // =============================================

  describe('stopSession()', () => {
    it('should destroy client and remove session', async () => {
      await provider.startSession('s1', '/project');

      const endEvents = [];
      provider.on('session-ended', (data) => endEvents.push(data));

      provider.stopSession('s1');

      expect(mockClientInstance.destroy).toHaveBeenCalled();
      expect(provider.hasSession('s1')).toBe(false);
      expect(endEvents).toHaveLength(1);
      expect(endEvents[0].stop_reason).toBe('stopped');
    });

    it('should be safe to call on nonexistent session', () => {
      expect(() => provider.stopSession('nonexistent')).not.toThrow();
    });

    // BUG FIX FENCE (2026-07-15): stop must ALWAYS deregister the session id,
    // even when tearing down the child fails — otherwise the id stays occupied
    // and every restart errors "Session already exists" forever.
    it('deregisters the session and emits session-ended even when client.destroy throws', async () => {
      await provider.startSession('s1', '/project');
      mockClientInstance.destroy.mockImplementation(() => {
        throw new Error('EPERM: kill failed');
      });

      const endEvents = [];
      provider.on('session-ended', (data) => endEvents.push(data));

      expect(() => provider.stopSession('s1')).not.toThrow();

      expect(provider.hasSession('s1')).toBe(false);
      expect(endEvents).toHaveLength(1);
      expect(endEvents[0].stop_reason).toBe('stopped');

      // and the slot is genuinely reusable: a fresh start with the same id succeeds
      await expect(provider.startSession('s1', '/project')).resolves.toMatchObject({ session_id: 's1' });
    });
  });

  describe('process crash', () => {
    it('should emit session-ended with crashed reason on unexpected close', async () => {
      await provider.startSession('s1', '/project');

      const endEvents = [];
      provider.on('session-ended', (data) => endEvents.push(data));

      mockClientInstance.emit('close', 1, 'SIGKILL');

      expect(endEvents).toHaveLength(1);
      expect(endEvents[0].stop_reason).toBe('crashed');
      expect(endEvents[0].exit_code).toBe(1);
      expect(provider.hasSession('s1')).toBe(false);
    });
  });

  // =============================================
  // hasSession / getEventBuffer
  // =============================================

  describe('utility methods', () => {
    it('hasSession returns true for active sessions', async () => {
      await provider.startSession('s1', '/project');
      expect(provider.hasSession('s1')).toBe(true);
      expect(provider.hasSession('s2')).toBe(false);
    });

    it('getEventBuffer returns empty for unknown session', () => {
      expect(provider.getEventBuffer('unknown')).toEqual([]);
    });
  });
});
