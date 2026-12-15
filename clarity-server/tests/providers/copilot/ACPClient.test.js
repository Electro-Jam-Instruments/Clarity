/**
 * ACPClient Tests
 *
 * Tests the JSON-RPC 2.0 client for GitHub Copilot CLI via ACP protocol.
 * Uses a mock subprocess to verify protocol handling without requiring gh CLI.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { setLogLevel } from '../../../src/logLevel.js';

// Mock the launcher (lib/platform.js) before importing ACPClient
let mockSpawn;
let MockChildProcess;

jest.unstable_mockModule('../../../lib/platform.js', () => ({
  spawnCli: (...args) => mockSpawn(...args),
  // The real killTree uses taskkill /T on Windows (009 H1); here the signal goes
  // straight to the mock child, whose killed/exit behaviour the tests drive.
  killTree: (proc, signal) => proc.kill(signal),
  runCli: jest.fn()
}));

// Dynamic import after mock setup
const { default: ACPClient, formatRpcError } = await import('../../../src/providers/copilot/ACPClient.js');

describe('formatRpcError — surface the real cause, not "Internal error"', () => {
  it('extracts the agent detail from error.data.message (e.g. Grok 402 balance exhausted)', () => {
    const grok402 = {
      code: -32603,
      message: 'Internal error',
      data: {
        message: 'API error (status 402 Payment Required): Grok Build usage balance exhausted\n\nRequest URL: https://cli-chat-proxy.grok.com/v1/responses',
        http_status: 402
      }
    };
    const out = formatRpcError(grok402);
    expect(out).toBe('API error (status 402 Payment Required): Grok Build usage balance exhausted');
    expect(out).not.toContain('Internal error');   // generic text gone
    expect(out).not.toContain('Request URL');       // URL noise trimmed
  });

  it('handles a string data field', () => {
    expect(formatRpcError({ code: -32000, message: 'x', data: 'the real reason' })).toBe('the real reason');
  });

  it('falls back to "RPC error CODE: message" when there is no data detail', () => {
    expect(formatRpcError({ code: -32601, message: 'Method not found' })).toBe('RPC error -32601: Method not found');
  });

  it('is safe on a nullish/non-object error (sensible fallback)', () => {
    expect(formatRpcError(undefined)).toBe('RPC error');
    expect(formatRpcError('boom')).toBe('boom');
  });
});

/**
 * Helper: create a mock child process with piped stdio
 */
function createMockProcess() {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = jest.fn(() => { proc.killed = true; });
  // Capture what's written to stdin for assertions
  proc.stdinData = [];
  proc.stdin.on('data', (chunk) => proc.stdinData.push(JSON.parse(chunk.toString().trim())));
  return proc;
}

/**
 * Helper: send a JSON-RPC response from the mock process stdout
 */
function sendResponse(proc, id, result) {
  proc.stdout.push(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

/**
 * Helper: send a JSON-RPC error from the mock process stdout
 */
function sendError(proc, id, code, message) {
  proc.stdout.push(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

/**
 * Helper: send a notification from the mock process stdout
 */
function sendNotification(proc, method, params) {
  proc.stdout.push(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

describe('ACPClient', () => {
  let client;
  let mockProc;

  beforeEach(() => {
    mockProc = createMockProcess();
    mockSpawn = jest.fn(() => mockProc);
    client = new ACPClient({ requestTimeout: 2000 });
  });

  afterEach(() => {
    client.destroy();
  });

  // =============================================
  // Spawn and initialization
  // =============================================

  describe('start()', () => {
    it('should spawn gh copilot --acp --stdio', async () => {
      const startPromise = client.start({ cwd: '/test/dir' });

      // Wait for the initialize request to arrive on stdin
      await new Promise(r => setTimeout(r, 10));

      // Respond to initialize
      sendResponse(mockProc, 1, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true }
      });

      const result = await startPromise;

      expect(mockSpawn).toHaveBeenCalledWith(
        'copilot',
        ['--acp', '--stdio', '--allow-all', '--no-ask-user'],
        expect.objectContaining({ cwd: '/test/dir' })
      );
      expect(result.protocolVersion).toBe(1);
      expect(client.state).toBe('ready');
    });

    it('should reject if process exits during startup', async () => {
      const startPromise = client.start();

      // Simulate immediate exit
      await new Promise(r => setTimeout(r, 5));
      mockProc.emit('close', 1, null);

      await expect(startPromise).rejects.toThrow('Process exited');
      // State is 'error' because startup failed
      expect(['closed', 'error']).toContain(client.state);
    });

    it('should reject if already started', async () => {
      const startPromise = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await startPromise;

      await expect(client.start()).rejects.toThrow('Cannot start');
    });

    it('should reject if initialize returns an error', async () => {
      const startPromise = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendError(mockProc, 1, -32001, 'InitializationError');

      await expect(startPromise).rejects.toThrow('RPC error -32001: InitializationError');
      expect(client.state).toBe('error');
    });
  });

  // =============================================
  // Authentication (Grok ACP and similar agents)
  // =============================================

  describe('authenticate()', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, {
        protocolVersion: 1,
        authMethods: [{ id: 'cached_token' }]
      });
      await p;
    });

    it('should send authenticate request with methodId and headless meta', async () => {
      const authPromise = client.authenticate('cached_token');
      await new Promise(r => setTimeout(r, 5));

      const req = mockProc.stdinData.find(m => m.method === 'authenticate');
      expect(req).toBeDefined();
      expect(req.params.methodId).toBe('cached_token');
      expect(req.params._meta).toEqual({ headless: true });

      sendResponse(mockProc, req.id, {});
      await expect(authPromise).resolves.toEqual({});
    });

    it('should reject when methodId is missing', async () => {
      await expect(client.authenticate('')).rejects.toThrow('methodId');
      await expect(client.authenticate(null)).rejects.toThrow('methodId');
    });

    it('should surface RPC errors from authenticate', async () => {
      const authPromise = client.authenticate('cached_token');
      await new Promise(r => setTimeout(r, 5));
      const req = mockProc.stdinData.find(m => m.method === 'authenticate');
      sendError(mockProc, req.id, -32000, 'Not logged in');
      await expect(authPromise).rejects.toThrow('Not logged in');
    });
  });

  // =============================================
  // Session lifecycle
  // =============================================

  describe('createSession()', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should send session/new request and return result', async () => {
      const sessionPromise = client.createSession('/project/dir');
      await new Promise(r => setTimeout(r, 5));

      // Verify the request was sent
      const req = mockProc.stdinData.find(m => m.method === 'session/new');
      expect(req).toBeDefined();
      expect(req.params.cwd).toBe('/project/dir');

      sendResponse(mockProc, req.id, {
        sessionId: 'sess-abc123',
        availableCommands: []
      });

      const result = await sessionPromise;
      expect(result.sessionId).toBe('sess-abc123');
    });
  });

  describe('sendPrompt()', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should send session/prompt and return stopReason', async () => {
      const promptPromise = client.sendPrompt('sess-abc', 'What is 2+2?');
      await new Promise(r => setTimeout(r, 5));

      const req = mockProc.stdinData.find(m => m.method === 'session/prompt');
      expect(req.params.sessionId).toBe('sess-abc');
      expect(req.params.prompt).toEqual([{ type: 'text', text: 'What is 2+2?' }]);

      sendResponse(mockProc, req.id, { stopReason: 'end_turn' });

      const result = await promptPromise;
      expect(result.stopReason).toBe('end_turn');
    });

    it('should reject if client is not ready', async () => {
      client.state = 'idle';
      await expect(client.sendPrompt('sess', 'hi')).rejects.toThrow('Client not ready');
    });
  });

  // =============================================
  // Streaming events (notifications)
  // =============================================

  describe('streaming events', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should emit session-update for session/update notifications', async () => {
      const updates = [];
      client.on('session-update', (params) => updates.push(params));

      sendNotification(mockProc, 'session/update', {
        sessionId: 'sess-abc',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Hello' }]
          }
        }
      });

      await new Promise(r => setTimeout(r, 10));

      expect(updates).toHaveLength(1);
      expect(updates[0].update.sessionUpdate).toBe('agent_message_chunk');
      expect(updates[0].update.content.content[0].text).toBe('Hello');
    });

    // session/update carries everything an agent says, so it is loggable on
    // demand, and silent by default.
    describe('wire logging', () => {
      const logged = [];
      let spy;
      beforeEach(() => {
        logged.length = 0;
        spy = jest.spyOn(console, 'log').mockImplementation((...args) => { logged.push(args.join(' ')); });
      });
      afterEach(() => {
        spy.mockRestore();
        setLogLevel('info');
      });

      const wireLines = () => logged.filter(l => l.includes('[WIRE]'));

      const streamOne = async (update) => {
        sendNotification(mockProc, 'session/update', { sessionId: 'sess-abc', update });
        await new Promise(r => setTimeout(r, 10));
      };

      it('says nothing at the default level', async () => {
        setLogLevel('info');
        await streamOne({ sessionUpdate: 'agent_message_chunk', content: { role: 'assistant', content: [{ type: 'text', text: 'secret' }] } });
        expect(wireLines()).toHaveLength(0);
      });

      it('at debug, names the kind without printing what was said', async () => {
        setLogLevel('debug');
        await streamOne({ sessionUpdate: 'agent_message_chunk', content: { role: 'assistant', content: [{ type: 'text', text: 'secret' }] } });

        const lines = wireLines();
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('agent_message_chunk');
        expect(lines[0]).not.toContain('secret');
      });

      it('at trace, includes the payload — which is the point of trace', async () => {
        setLogLevel('trace');
        await streamOne({ sessionUpdate: 'agent_message_chunk', content: { role: 'assistant', content: [{ type: 'text', text: 'secret' }] } });

        const lines = wireLines();
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('secret');
      });

      it('names a kind this build has no handler for', async () => {
        // The reason it exists: finding out what an agent really sends.
        setLogLevel('debug');
        await streamOne({ sessionUpdate: 'subagent_spawned', subagentId: 'sa-1' });

        expect(wireLines()[0]).toContain('subagent_spawned');
      });
    });

    it('should emit notification for any notification', async () => {
      const notifications = [];
      client.on('notification', (msg) => notifications.push(msg));

      sendNotification(mockProc, 'session/update', {
        sessionId: 'sess-abc',
        update: { sessionUpdate: 'plan', entries: [] }
      });

      await new Promise(r => setTimeout(r, 10));

      expect(notifications).toHaveLength(1);
      expect(notifications[0].method).toBe('session/update');
    });
  });

  // =============================================
  // Permission requests from agent
  // =============================================

  describe('permission handling', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should emit request events for agent-initiated requests', async () => {
      const requests = [];
      client.on('request', (msg) => requests.push(msg));

      // Agent sends a permission request (has id AND method)
      mockProc.stdout.push(JSON.stringify({
        jsonrpc: '2.0',
        id: 100,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess-abc',
          toolCall: { toolCallId: 'call_1', title: 'Write file' },
          options: [{ optionId: '1', name: 'Allow', kind: 'allow_once' }]
        }
      }) + '\n');

      await new Promise(r => setTimeout(r, 10));

      expect(requests).toHaveLength(1);
      expect(requests[0].method).toBe('session/request_permission');
    });

    it('should send permission response via respondToPermission', async () => {
      client.respondToPermission(100, '1');
      await new Promise(r => setTimeout(r, 10));

      const response = mockProc.stdinData.find(m => m.id === 100 && m.result);
      expect(response).toBeDefined();
      expect(response.result.outcome.type).toBe('selected');
      expect(response.result.outcome.optionId).toBe('1');
    });
  });

  // =============================================
  // Cancel
  // =============================================

  describe('cancel()', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should send session/cancel notification (no id)', async () => {
      client.cancel('sess-abc');
      await new Promise(r => setTimeout(r, 10));

      const msg = mockProc.stdinData.find(m => m.method === 'session/cancel');
      expect(msg).toBeDefined();
      expect(msg.params.sessionId).toBe('sess-abc');
      expect(msg.id).toBeUndefined(); // notification, not request
    });
  });

  // =============================================
  // NDJSON parsing edge cases
  // =============================================

  describe('NDJSON parsing', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should handle split chunks (partial lines)', async () => {
      const updates = [];
      client.on('session-update', (params) => updates.push(params));

      const fullLine = JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk' } }
      });

      // Split the line across two data events
      const mid = Math.floor(fullLine.length / 2);
      mockProc.stdout.push(fullLine.slice(0, mid));
      mockProc.stdout.push(fullLine.slice(mid) + '\n');

      await new Promise(r => setTimeout(r, 10));

      expect(updates).toHaveLength(1);
      expect(updates[0].update.sessionUpdate).toBe('agent_message_chunk');
    });

    it('should handle multiple lines in one chunk', async () => {
      const updates = [];
      client.on('session-update', (params) => updates.push(params));

      const line1 = JSON.stringify({
        jsonrpc: '2.0', method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk' } }
      });
      const line2 = JSON.stringify({
        jsonrpc: '2.0', method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_thought_chunk' } }
      });

      mockProc.stdout.push(line1 + '\n' + line2 + '\n');

      await new Promise(r => setTimeout(r, 10));

      expect(updates).toHaveLength(2);
      expect(updates[0].update.sessionUpdate).toBe('agent_message_chunk');
      expect(updates[1].update.sessionUpdate).toBe('agent_thought_chunk');
    });

    it('should skip empty lines', async () => {
      const updates = [];
      client.on('session-update', (params) => updates.push(params));

      const line = JSON.stringify({
        jsonrpc: '2.0', method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'plan' } }
      });

      mockProc.stdout.push('\n\n' + line + '\n\n');

      await new Promise(r => setTimeout(r, 10));

      expect(updates).toHaveLength(1);
    });

    it('should emit parse-error for invalid JSON', async () => {
      const errors = [];
      client.on('parse-error', (info) => errors.push(info));

      mockProc.stdout.push('not valid json\n');

      await new Promise(r => setTimeout(r, 10));

      expect(errors).toHaveLength(1);
      expect(errors[0].line).toBe('not valid json');
    });

    it('an oversized frame is DISCARDED non-fatally (session survives), not a fatal error', async () => {
      // 2026-07-20: an over-limit line (e.g. an agent echoing several base64
      // images) used to emit 'error' → CLIENT_ERROR → the whole session died.
      // It must now be a NON-fatal parse-error; the client stays usable.
      client.destroy();
      mockProc = createMockProcess();
      mockSpawn = jest.fn(() => mockProc);
      client = new ACPClient({ requestTimeout: 2000, maxLineLength: 100 });

      const fatal = [];
      const parseErrors = [];
      client.on('error', (err) => fatal.push(err));       // must NOT fire
      client.on('parse-error', (info) => parseErrors.push(info));

      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;

      // An oversized frame with no newline (200 bytes > 100 limit).
      mockProc.stdout.push('x'.repeat(200));
      await new Promise(r => setTimeout(r, 10));

      expect(fatal).toHaveLength(0); // session NOT torn down
      expect(parseErrors.length).toBeGreaterThan(0);
      expect(parseErrors[0].error.message).toContain('Oversized NDJSON frame');
    });

    it('a VALID frame after an oversized one still parses (discard resumes cleanly)', async () => {
      client.destroy();
      mockProc = createMockProcess();
      mockSpawn = jest.fn(() => mockProc);
      client = new ACPClient({ requestTimeout: 2000, maxLineLength: 100 });

      const notifs = [];
      client.on('notification', (n) => notifs.push(n));

      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;

      // Oversized frame terminated by a newline, then a normal notification.
      mockProc.stdout.push('x'.repeat(200) + '\n');
      sendNotification(mockProc, 'session/update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } });
      await new Promise(r => setTimeout(r, 10));

      // The good frame after the discarded one was parsed and routed.
      expect(notifs.some(n => n.method === 'session/update')).toBe(true);
    });
  });

  // =============================================
  // Timeout handling
  // =============================================

  describe('request timeout', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should reject after timeout if no response', async () => {
      // Client has 2s timeout, but we never respond
      const sessionPromise = client.createSession('/dir');

      await expect(sessionPromise).rejects.toThrow('Request timeout');
    }, 5000);
  });

  // =============================================
  // session/prompt idle timeout + activity reset (2026-07-22): a long agentic
  // task (e.g. a training run) must not time out while the agent is working.
  // =============================================
  describe('prompt idle timeout (activity-reset)', () => {
    async function readyClient(opts) {
      client.destroy();
      mockProc = createMockProcess();
      mockSpawn = jest.fn(() => mockProc);
      client = new ACPClient(opts);
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    }

    it('a prompt with NO activity times out after the idle window (reason names it)', async () => {
      await readyClient({ requestTimeout: 5000, promptTimeoutMs: 150 });
      await expect(client.sendPrompt('s', 'long task')).rejects.toThrow(/no activity/);
    }, 3000);

    it('a streamed session/update RESETS the idle timeout — a long LIVE task stays pending', async () => {
      await readyClient({ requestTimeout: 5000, promptTimeoutMs: 150 });

      const prompt = client.sendPrompt('s', 'training run');
      let settled = false;
      prompt.then(() => { settled = true; }, () => { settled = true; });

      // Stay alive well past 150ms by streaming activity every 100ms (< the window).
      for (let i = 0; i < 4; i++) {
        await new Promise(r => setTimeout(r, 100));
        sendNotification(mockProc, 'session/update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'working…' } });
      }
      expect(settled).toBe(false); // ~400ms elapsed, never idle 150ms → not timed out

      // Go silent → now it fires.
      await expect(prompt).rejects.toThrow(/no activity/);
    }, 3000);

    it('a handshake request keeps the SHORT timeout even when the prompt window is huge', async () => {
      await readyClient({ requestTimeout: 150, promptTimeoutMs: 60000 });
      // createSession (session/new) uses requestTimeout, not the prompt window.
      await expect(client.createSession('/dir')).rejects.toThrow('Request timeout');
    }, 3000);
  });

  // =============================================
  // Process lifecycle
  // =============================================

  describe('kill() and destroy()', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should kill the subprocess', () => {
      client.kill();
      expect(mockProc.kill).toHaveBeenCalledWith('SIGTERM');
      expect(client.state).toBe('closed');
    });

    it('should reject pending requests on kill', async () => {
      const sessionPromise = client.createSession('/dir');
      await new Promise(r => setTimeout(r, 5));

      client.kill();

      await expect(sessionPromise).rejects.toThrow('Client killed');
    });

    it('should reject pending requests on process close', async () => {
      const sessionPromise = client.createSession('/dir');
      await new Promise(r => setTimeout(r, 5));

      mockProc.emit('close', 1, null);

      await expect(sessionPromise).rejects.toThrow('Process exited');
    });

    it('should clean up on destroy', () => {
      client.destroy();
      expect(client.state).toBe('closed');
      expect(client.pendingRequests.size).toBe(0);
    });
  });

  // =============================================
  // stderr handling
  // =============================================

  describe('stderr', () => {
    beforeEach(async () => {
      const p = client.start();
      await new Promise(r => setTimeout(r, 5));
      sendResponse(mockProc, 1, { protocolVersion: 1 });
      await p;
    });

    it('should emit stderr events', async () => {
      const stderrData = [];
      client.on('stderr', (data) => stderrData.push(data));

      mockProc.stderr.push('Warning: something happened\n');

      await new Promise(r => setTimeout(r, 10));

      expect(stderrData).toHaveLength(1);
      expect(stderrData[0]).toContain('Warning');
    });
  });
});
