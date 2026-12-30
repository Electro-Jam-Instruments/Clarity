/**
 * CopilotProvider — NATIVE resume (2026-10-17).
 *
 * WHAT CHANGED: Copilot used to fake resume. It created a fresh session every
 * time, read the previous session's events.jsonl off disk, and pasted the
 * transcript into the first prompt — written when Copilot could not load
 * sessions (copilot-cli#936). Measured on Copilot CLI 1.0.91: it now advertises
 * `loadSession` and `sessionCapabilities.list`, the same native resume Codex
 * uses. The pasting was not just redundant: the transcript became the new
 * session's first prompt, so Copilot titled the session after it, and the next
 * resume pasted THAT in again.
 *
 * Copilot now resumes through the shared AcpProviderBase._openSession. These
 * pin that it ASKS the agent and never reads files or rewrites the prompt.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';

// =============================================
// ACPClient mock
// =============================================

let mockClientInstance = null;
// Per-test behaviour; reset in beforeEach.
const clientBehavior = {
  startError: null,
  createSessionError: null,
  setModelError: null,
  setConfigError: null,
  // What initialize reports. Real Copilot 1.0.91 shape by default.
  capabilities: { loadSession: true, sessionCapabilities: { list: {} } },
  // What session/list answers. Real shape: { sessions: [{ sessionId, cwd, title, updatedAt }] }
  listResult: { sessions: [] },
  listError: null
};

jest.unstable_mockModule('../../../src/providers/copilot/ACPClient.js', () => ({
  default: class MockACPClient extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.start = jest.fn(() =>
        clientBehavior.startError
          ? Promise.reject(clientBehavior.startError)
          : Promise.resolve({ protocolVersion: 1, agentCapabilities: clientBehavior.capabilities }));
      this.createSession = jest.fn(() =>
        clientBehavior.createSessionError
          ? Promise.reject(clientBehavior.createSessionError)
          : Promise.resolve({ sessionId: 'acp-new', availableCommands: [] }));
      // listResult may be a function of the request, to answer page by page.
      this.listSessions = jest.fn((params) =>
        clientBehavior.listError ? Promise.reject(clientBehavior.listError)
          : Promise.resolve(typeof clientBehavior.listResult === 'function' ? clientBehavior.listResult(params) : clientBehavior.listResult));
      // Like the real ACPClient: 'replaying' is true while session/load runs, and
      // the agent replays the prior conversation as session/update notifications.
      this.loadSession = jest.fn(async (id) => {
        this.replaying = true;
        for (const text of clientBehavior.replay || []) {
          this.emit('session-update', { sessionId: id, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
        }
        this.replaying = false;
        return { sessionId: id, availableCommands: [] };
      });
      this.sendPrompt = jest.fn().mockResolvedValue({ stopReason: 'end_turn' });
      this.setModel = jest.fn(() =>
        clientBehavior.setModelError ? Promise.reject(clientBehavior.setModelError) : Promise.resolve({}));
      this.setConfigOption = jest.fn(() =>
        clientBehavior.setConfigError ? Promise.reject(clientBehavior.setConfigError) : Promise.resolve({}));
      this.cancel = jest.fn();
      this.kill = jest.fn();
      this.destroy = jest.fn();
      this.respondToPermission = jest.fn();
      mockClientInstance = this;
    }
  }
}));

const { CopilotProvider } = await import('../../fixtures/copilotPlugin.js');

// Windows-style with mixed case: folder matching must normalise slashes and case.
const WORKING_DIR = 'C:\\Proj\\Alpha';
let provider;

beforeEach(() => {
  clientBehavior.startError = null;
  clientBehavior.createSessionError = null;
  clientBehavior.setModelError = null;
  clientBehavior.setConfigError = null;
  clientBehavior.capabilities = { loadSession: true, sessionCapabilities: { list: {} } };
  clientBehavior.listResult = { sessions: [] };
  clientBehavior.listError = null;
  clientBehavior.replay = [];
  mockClientInstance = null;
  provider = new CopilotProvider({ idleTimeout: 60000 }); // long timeout: no idle-reap flakes
});

afterEach(() => {
  provider.stopAll();
});

describe('resume asks Copilot, and loads the folder\'s previous session', () => {
  it('loads the most recent session for THIS folder', async () => {
    clientBehavior.listResult = {
      sessions: [
        { sessionId: 'older', cwd: 'c:/proj/alpha', updatedAt: '2026-10-01T00:00:00Z' },
        { sessionId: 'newest', cwd: 'C:\\Proj\\Alpha\\', updatedAt: '2026-10-16T00:00:00Z' },
        { sessionId: 'elsewhere', cwd: 'C:\\Proj\\Beta', updatedAt: '2026-10-17T00:00:00Z' }
      ]
    };

    await provider.startSession('s1', WORKING_DIR, { resume: true });

    expect(mockClientInstance.listSessions).toHaveBeenCalledTimes(1);
    // Newest in THIS folder — not the newer one in another folder.
    expect(mockClientInstance.loadSession).toHaveBeenCalledWith('newest', WORKING_DIR);
    expect(mockClientInstance.createSession).not.toHaveBeenCalled();
  });

  it('asks for this folder\'s sessions only', async () => {
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    expect(mockClientInstance.listSessions).toHaveBeenCalledWith({ cwd: WORKING_DIR });
  });

  it('reads the next page when the first has nothing for this folder', async () => {
    // The agent lists a page at a time, newest first. A folder not used lately
    // is on a later page; stopping at the first started a new conversation.
    clientBehavior.listResult = (params) => (params.cursor === 'page-2'
      ? { sessions: [{ sessionId: 'mine', cwd: WORKING_DIR }], nextCursor: null }
      : { sessions: [{ sessionId: 'x', cwd: 'C:\\Proj\\Beta' }], nextCursor: 'page-2' });
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    expect(mockClientInstance.listSessions).toHaveBeenCalledTimes(2);
    expect(mockClientInstance.listSessions).toHaveBeenLastCalledWith({ cwd: WORKING_DIR, cursor: 'page-2' });
    expect(mockClientInstance.loadSession).toHaveBeenCalledWith('mine', WORKING_DIR);
  });

  it('stops paging when the agent repeats a cursor', async () => {
    clientBehavior.listResult = () => ({ sessions: [], nextCursor: 'same' });
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    expect(mockClientInstance.listSessions).toHaveBeenCalledTimes(2);
    expect(mockClientInstance.createSession).toHaveBeenCalledTimes(1);
  });

  it('starts fresh when no session belongs to this folder', async () => {
    clientBehavior.listResult = { sessions: [{ sessionId: 'x', cwd: 'C:\\Proj\\Beta' }] };
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    expect(mockClientInstance.loadSession).not.toHaveBeenCalled();
    expect(mockClientInstance.createSession).toHaveBeenCalledTimes(1);
  });

  it('starts fresh — not fails — when session/list throws', async () => {
    clientBehavior.listError = new Error('list unavailable');
    await expect(provider.startSession('s1', WORKING_DIR, { resume: true })).resolves.toMatchObject({ session_id: 's1' });
    expect(mockClientInstance.createSession).toHaveBeenCalledTimes(1);
  });

  it('starts fresh when the agent does not advertise load + list (an older Copilot)', async () => {
    clientBehavior.capabilities = {};
    clientBehavior.listResult = { sessions: [{ sessionId: 'would-match', cwd: WORKING_DIR }] };
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    expect(mockClientInstance.listSessions).not.toHaveBeenCalled();
    expect(mockClientInstance.createSession).toHaveBeenCalledTimes(1);
  });

  it('does not resume when resume was not asked for', async () => {
    clientBehavior.listResult = { sessions: [{ sessionId: 'would-match', cwd: WORKING_DIR }] };
    await provider.startSession('s1', WORKING_DIR, { resume: false });
    expect(mockClientInstance.listSessions).not.toHaveBeenCalled();
    expect(mockClientInstance.createSession).toHaveBeenCalledTimes(1);
  });

  it('does not resume when the project says continue: false', async () => {
    clientBehavior.listResult = { sessions: [{ sessionId: 'would-match', cwd: WORKING_DIR }] };
    await provider.startSession('s1', WORKING_DIR, { resume: true, continue: false });
    expect(mockClientInstance.listSessions).not.toHaveBeenCalled();
  });
});

describe('nothing is pasted into the prompt any more', () => {
  it('sends the first prompt exactly as typed after a resume', async () => {
    // The old path prefixed "[CONVERSATION HISTORY FROM PREVIOUS SESSION…]".
    clientBehavior.listResult = { sessions: [{ sessionId: 'prior', cwd: WORKING_DIR }] };
    await provider.startSession('s1', WORKING_DIR, { resume: true });

    await provider.sendPrompt('s1', 'hello again');

    const sent = mockClientInstance.sendPrompt.mock.calls[0];
    const blocks = sent.find(a => Array.isArray(a)) || [];
    const text = blocks.filter(b => b?.type === 'text').map(b => b.text).join('\n');
    expect(text).toBe('hello again');
    expect(text).not.toMatch(/CONVERSATION HISTORY/);
  });

  it('offers Resume and lets the start decide — it no longer scans the disk', () => {
    expect(provider.hasResumableSession(WORKING_DIR)).toBe(true);
  });
});

describe('startup errors', () => {
  it('rejects, emits session-error(type=startup), deregisters, and does NOT emit session-ended when client.start fails', async () => {
    clientBehavior.startError = new Error('copilot binary not found');
    const errors = [];
    const ended = [];
    provider.on('session-error', d => errors.push(d));
    provider.on('session-ended', d => ended.push(d));

    await expect(provider.startSession('s1', WORKING_DIR)).rejects.toThrow('copilot binary not found');

    expect(errors).toEqual([{ session_id: 's1', error: 'copilot binary not found', type: 'startup' }]);
    expect(ended).toHaveLength(0); // never started → no session-ended
    expect(provider.hasSession('s1')).toBe(false);
    // The id is genuinely reusable after the failure.
    clientBehavior.startError = null;
    await expect(provider.startSession('s1', WORKING_DIR)).resolves.toMatchObject({ session_id: 's1' });
  });

  it('handles createSession failure the same way (error ack, no ghost session)', async () => {
    clientBehavior.createSessionError = new Error('session/new rejected');
    const errors = [];
    provider.on('session-error', d => errors.push(d));

    await expect(provider.startSession('s1', WORKING_DIR)).rejects.toThrow('session/new rejected');

    expect(errors).toEqual([{ session_id: 's1', error: 'session/new rejected', type: 'startup' }]);
    expect(provider.hasSession('s1')).toBe(false);
  });

  it('treats post-session model/agent/effort RPC failures as best-effort (startup still succeeds)', async () => {
    clientBehavior.setModelError = new Error('unknown model');
    clientBehavior.setConfigError = new Error('config rejected');
    const errors = [];
    provider.on('session-error', d => errors.push(d));

    const result = await provider.startSession('s1', WORKING_DIR, {
      model: 'gpt-5.2', agent: 'helper', effort: 'max'
    });

    expect(result.session_id).toBe('s1');
    expect(errors).toHaveLength(0);
    expect(provider.hasSession('s1')).toBe(true);
  });
});

describe('a resume replay is history, not news (2026-10-23)', () => {
  it('keeps the replayed conversation as history and sends none of it out as new messages', async () => {
    clientBehavior.listResult = { sessions: [{ sessionId: 'prior', cwd: WORKING_DIR }] };
    clientBehavior.replay = ['old reply one', 'old reply two'];
    const live = [];
    provider.on('session-output', (e) => live.push(e));
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    expect(live).toEqual([]);   // nothing announced as new
    const buffered = provider.getEventBuffer('s1');
    expect(buffered.length).toBeGreaterThan(0);
    expect(buffered.every(e => e.is_history === true)).toBe(true);
    expect(JSON.stringify(buffered)).toContain('old reply one');
  });

  it('is marked as being read back until the conversation is whole, before it is said to have started', async () => {
    clientBehavior.listResult = { sessions: [{ sessionId: 'prior', cwd: WORKING_DIR }] };
    clientBehavior.replay = ['old reply'];
    const seen = [];
    const finish = provider._finishReplay.bind(provider);
    provider._finishReplay = (session) => { seen.push(['read', session.reading_back]); finish(session); };
    provider.on('session-started', () => seen.push(['started', provider.sessions.get('s1').reading_back]));
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    expect(seen).toEqual([['read', true], ['started', false]]);
  });

  it('the first new reply after a replay is its own message, not glued to the old one', async () => {
    clientBehavior.listResult = { sessions: [{ sessionId: 'prior', cwd: WORKING_DIR }] };
    clientBehavior.replay = ['old reply'];
    await provider.startSession('s1', WORKING_DIR, { resume: true });
    mockClientInstance.emit('session-update', { sessionId: 'prior', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new reply' } } });
    const buffered = provider.getEventBuffer('s1');
    const texts = buffered.map(e => ({ h: !!e.is_history, c: String(e.content || '') }));
    expect(texts).toEqual([{ h: true, c: 'old reply' }, { h: false, c: 'new reply' }]);
  });
});

// A LIVE MODEL CHANGE (#84): the agent takes it, the session names it, and
// every page is told (unified:session-model), so no toolbar keeps the old one.
describe('a new model on the running session', () => {
  it('goes to the agent, and every page is told the model now running', async () => {
    const told = [];
    provider.on('session-model', (e) => told.push(e));
    await provider.startSession('s1', WORKING_DIR, { model: 'model-a' });
    await expect(provider.setModel('s1', 'model-b')).resolves.toBe(true);
    expect(mockClientInstance.setModel).toHaveBeenLastCalledWith('acp-new', 'model-b');
    expect(told).toEqual([{ session_id: 's1', model: 'model-b' }]);
  });

  it('refused by the agent: false, so the page restarts, and nothing is told', async () => {
    const told = [];
    provider.on('session-model', (e) => told.push(e));
    await provider.startSession('s1', WORKING_DIR, {});
    clientBehavior.setModelError = new Error('no such model');
    await expect(provider.setModel('s1', 'model-b')).resolves.toBe(false);
    expect(told).toEqual([]);
  });
});

// THE MODEL THE AGENT SAYS IT RAN names the session (#87), through the
// connector's reportedModel - said once, when it differs.
describe('the model the agent says answered', () => {
  it('names the session, once, when it differs from the start model', async () => {
    const told = [];
    provider.on('session-model', (e) => told.push(e));
    provider.connector.reportedModel = (r) => r?._meta?.modelId || null;
    mockClientInstance = null;
    await provider.startSession('s1', WORKING_DIR, { model: 'model-a' });
    provider.sessions.get('s1').running_model = 'model-a';
    mockClientInstance.sendPrompt.mockResolvedValue({ stopReason: 'end_turn', _meta: { modelId: 'model-b' } });
    await provider.sendPrompt('s1', 'one');
    await provider.sendPrompt('s1', 'two');
    expect(told).toEqual([{ session_id: 's1', model: 'model-b' }]);
    delete provider.connector.reportedModel;
  });
});
