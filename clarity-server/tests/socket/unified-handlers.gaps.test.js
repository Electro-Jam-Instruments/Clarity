/**
 * Unified (/unified namespace) handler characterization — GAP coverage only.
 *
 * tests/providers/copilot/unified-handlers.test.js already covers the provider
 * event broadcasts and the start/send/join/cancel/stop/permission happy paths;
 * tests/providers/copilot/routing.test.js covers selectAcpTypeForStart /
 * providerForSession as pure functions. This suite pins ONLY what neither does
 * (docs/research/005 H4):
 *
 *   - unified:check-resumable ack contract
 *   - unified:send-message unknown-session → error ack only
 *   - unified:cancel guards (unknown session; dead-client throw shielded by safeOn)
 *   - unified:stop-session missing-sessionId guard
 *   - grok routing exercised THROUGH the socket handlers (not just the pure fns)
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';

const { attachUnifiedHandlers } = await import('../../lib/socket/unified-handlers.js');
const { historyPage } = await import('../../lib/historyCap.js');
const { projectStore } = await import('../../lib/routes/projects.js');
const { serverIdentity } = await import('../../lib/serverIdentity.js');
// The app's key for a project on this namespace: "<server_id>:<project_id>".
const keyOf = (raw) => `${serverIdentity().server_id}:${raw}`;
const P1 = keyOf('p1');
const P_EMPTY = keyOf('p-empty');
const P_GROK = keyOf('p-grok');
const P_CODEX = keyOf('p-codex');
const P_CLAUDE = keyOf('p-claude');
const P_UNKNOWN = keyOf('not-a-project');
const P_NOPE = keyOf('nope');

// The projects these tests start: the folder and agent come from here, by id.
const setProject = (project_id, session_type) => { projectStore[project_id] = { project_id, working_dir: 'C:/w', session_type }; };

function createFakeIo() {
  const emitted = [];
  const handlers = {};
  const namespace = {
    emitted,
    handlers,
    on: (event, handler) => { handlers[event] = handler; },
    to: (room) => ({
      emit: (event, data) => emitted.push({ room, event, data })
    }),
    connect() {
      const socket = createFakeSocket();
      handlers.connection(socket);
      return socket;
    }
  };
  return {
    of: jest.fn(() => namespace),
    namespace
  };
}

function createFakeSocket() {
  const emitted = [];
  const rooms = [];
  const handlers = {};
  return {
    id: 'unified-sock-1',
    emitted,
    rooms,
    handlers,
    on: (event, handler) => { handlers[event] = handler; },
    emit: (event, data) => emitted.push({ event, data }),
    join: (room) => rooms.push(room),
    trigger: (event, ...args) => handlers[event](...args)
  };
}

function createFakeProvider(name) {
  const provider = new EventEmitter();
  provider.providerName = name;
  provider.startSession = jest.fn(async () => ({ session_id: 's1' }));
  provider.sendPrompt = jest.fn(async () => ({ stop_reason: 'end_turn' }));
  provider.cancelPrompt = jest.fn();
  provider.stopSession = jest.fn();
  provider.hasSession = jest.fn(() => false);
  provider.getEventBuffer = jest.fn(() => []);
  // A page is read from the same buffer, by the real page reader.
  provider.getHistoryPage = jest.fn((id, before, limit) => historyPage(provider.getEventBuffer(id) || [], { before, limit }));
  provider.findByProject = jest.fn(() => null);
  provider.sessions = new Map();
  return provider;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('unified-handlers gap coverage', () => {
  let io, ns, copilot, grok;

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    io = createFakeIo();
    copilot = createFakeProvider('copilot');
    grok = createFakeProvider('grok');
    setProject('p1', 'copilot');
    setProject('p-empty', 'copilot');
  });

  afterEach(() => {
    for (const id of ['p1', 'p-empty', 'p-grok', 'p-codex', 'p-claude']) delete projectStore[id];
  });

  describe('unified:send-message provider routing', () => {
    it('routes send-message to whichever provider owns the session', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      grok.hasSession.mockImplementation((id) => id === 'grok-abc');
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:send-message', { session_id: 'grok-abc', prompt: 'hi' }, ack);
      await flush();

      expect(grok.sendPrompt).toHaveBeenCalledWith('grok-abc', 'hi', { client_message_id: null });
      expect(copilot.sendPrompt).not.toHaveBeenCalled();
    });
  });

  describe('unified:check-resumable', () => {
    beforeEach(() => {
      attachUnifiedHandlers(io, { copilot, grok });
    });

    it("acks {resumable:true} when the project's agent has a resumable session in the project's folder", () => {
      copilot.hasResumableSession = jest.fn(() => true);
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:check-resumable', { project_id: P1 }, ack);

      expect(copilot.hasResumableSession).toHaveBeenCalledWith('C:/w');
      expect(ack).toHaveBeenCalledWith({ resumable: true });
    });

    it('acks {resumable:false} for an unknown project, and asks no agent', () => {
      copilot.hasResumableSession = jest.fn(() => true);
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:check-resumable', { project_id: P_NOPE, working_dir: 'C:/elsewhere' }, ack);

      expect(copilot.hasResumableSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith({ resumable: false });
    });

    it('acks {resumable:false} when the provider has no hasResumableSession method', () => {
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:check-resumable', { project_id: P1 }, ack);

      expect(ack).toHaveBeenCalledWith({ resumable: false });
    });

    it("asks the PROJECT's agent, not the default one", () => {
      // THE BUG THIS CLOSES (2026-09-07): this is asked BEFORE the first session
      // exists. Routing on the session id meant every first start fell through
      // to Copilot - a Grok project with a real prior conversation was asked of
      // COPILOT, got "no", and started EMPTY in silence.
      setProject('p-grok', 'grok');
      grok.hasResumableSession = jest.fn(() => true);
      copilot.hasResumableSession = jest.fn(() => false);
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:check-resumable', { project_id: P_GROK }, ack);

      expect(grok.hasResumableSession).toHaveBeenCalledWith('C:/w');
      expect(copilot.hasResumableSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith({ resumable: true });
    });

    it("acks {resumable:false} when the project's agent is not registered - it never asks another", () => {
      setProject('p-codex', 'codex'); // 'codex' has no provider in this fixture
      copilot.hasResumableSession = jest.fn(() => true);
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:check-resumable', { project_id: P_CODEX }, ack);

      expect(copilot.hasResumableSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith({ resumable: false });
    });
  });

  describe('unified:send-message unknown session', () => {
    // CHANGED in WP4: told once, in the ack (the client says it from there);
    // it used to be emitted as unified:error as well, and said twice.
    it('acks the error envelope and emits nothing else', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:send-message', { session_id: 'nope', prompt: 'hi' }, ack);
      await flush();

      const expected = { session_id: 'nope', error: 'Session nope not found', type: 'prompt' };
      expect(ack).toHaveBeenCalledWith(expected);
      expect(socket.emitted.some((e) => e.event === 'unified:error')).toBe(false);
      expect(copilot.sendPrompt).not.toHaveBeenCalled();
    });
  });

  describe('unified:join-project across an agent change', () => {
    // THE STALL (measured 2026-09-07). Switching a project Codex -> Grok stops
    // the old session and remounts the view. The fresh view immediately asks
    // "what is running for this project?" — and the Codex session is still
    // dying. Answering "yes, this one" handed back a session of the WRONG
    // AGENT: the client attached, believed it was Grok, and nothing ever
    // arrived. It only bites between two ACP agents, because those share a
    // component; crossing the Claude boundary swaps components entirely.
    it('reports NOT running when the live session belongs to another agent', () => {
      attachUnifiedHandlers(io, { copilot, grok });
      copilot.findByProject.mockImplementation((pid) => (pid === P1 ? { id: 'copilot-dying', project_id: P1 } : null));
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:join-project', { project_id: P1, session_type: 'grok' }, ack);

      expect(ack).toHaveBeenCalledWith({ ok: true, running: false, session_id: null, buffered_events: [] });
      // And it must NOT have joined that session's room, or the client would
      // still receive the old agent's events.
      expect(socket.rooms).not.toContain('unified-copilot-dying');
    });

    it('still attaches when the running session IS this project\'s agent', () => {
      attachUnifiedHandlers(io, { copilot, grok });
      grok.findByProject.mockImplementation((pid) => (pid === P1 ? { id: 'grok-live', project_id: P1 } : null));
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:join-project', { project_id: P1, session_type: 'grok' }, ack);

      expect(ack).toHaveBeenCalledWith(expect.objectContaining({
        running: true, session_id: 'grok-live', session_type: 'grok'
      }));
    });

    it('attaches when the client states no type — an older client must still work', () => {
      // Back-compat is not the point; the point is that an absent type is not
      // evidence of a mismatch, so it must not be treated as one.
      attachUnifiedHandlers(io, { copilot, grok });
      copilot.findByProject.mockImplementation((pid) => (pid === P1 ? { id: 'copilot-live', project_id: P1 } : null));
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:join-project', { project_id: P1 }, ack);

      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ running: true, session_id: 'copilot-live' }));
    });
  });

  describe('unified:set-effort', () => {
    // Codex accepts an effort change on a RUNNING session (measured 2026-09-07),
    // so restarting for it would destroy a conversation for nothing. Grok takes
    // effort as a spawn flag and Copilot Free has no effort option, so for them
    // it cannot apply. The ack has to distinguish the two, because the client
    // SPEAKS the difference — telling someone their session survived when it was
    // replaced (or the reverse) is the failure that matters here.
    it('acks {applied:true} when the agent takes it live', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      copilot.hasSession.mockReturnValue(true);
      copilot.setEffort = jest.fn(async () => true);
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:set-effort', { session_id: 'copilot-1', effort: 'high' }, ack);
      await flush();

      expect(copilot.setEffort).toHaveBeenCalledWith('copilot-1', 'high');
      expect(ack).toHaveBeenCalledWith({ applied: true });
    });

    it('acks {applied:false} when the agent refuses — the caller restarts', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      grok.hasSession.mockImplementation((id) => id === 'grok-1');
      grok.setEffort = jest.fn(async () => false);
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:set-effort', { session_id: 'grok-1', effort: 'high' }, ack);
      await flush();

      expect(ack).toHaveBeenCalledWith({ applied: false });
    });

    it('acks {applied:false} for an unknown session rather than inventing one', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      copilot.setEffort = jest.fn(async () => true);
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:set-effort', { session_id: 'ghost', effort: 'high' }, ack);
      await flush();

      expect(copilot.setEffort).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith({ applied: false });
    });
  });

  describe('unified:cancel guards', () => {
    beforeEach(() => {
      attachUnifiedHandlers(io, { copilot, grok });
    });

    it('does not call cancelPrompt when the session is unknown', () => {
      const socket = io.namespace.connect();
      socket.trigger('unified:cancel', { session_id: 'nope' });
      expect(copilot.cancelPrompt).not.toHaveBeenCalled();
      expect(grok.cancelPrompt).not.toHaveBeenCalled();
    });

    it('does not call cancelPrompt when sessionId is missing', () => {
      const socket = io.namespace.connect();
      socket.trigger('unified:cancel', {});
      expect(copilot.cancelPrompt).not.toHaveBeenCalled();
    });

    it('a cancelPrompt throw (dead ACP client) is shielded by safeOn — never propagates', () => {
      copilot.hasSession.mockReturnValue(true);
      copilot.cancelPrompt.mockImplementation(() => {
        throw new Error('client not ready (state=closed)');
      });
      const socket = io.namespace.connect();

      expect(() => socket.trigger('unified:cancel', { session_id: 'copilot-1' })).not.toThrow();
      expect(copilot.cancelPrompt).toHaveBeenCalledWith('copilot-1');
    });
  });

  describe('unified:stop-session guard', () => {
    it('does nothing when sessionId is missing', () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();

      socket.trigger('unified:stop-session', {});

      expect(copilot.stopSession).not.toHaveBeenCalled();
      expect(grok.stopSession).not.toHaveBeenCalled();
    });

    it('stops via the owning provider even when hasSession is false (provider decides)', () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();

      socket.trigger('unified:stop-session', { session_id: 'copilot-1' });

      // Contract pin: stop-session is NOT gated on hasSession — the provider
      // receives the stop and handles unknown ids itself.
      expect(copilot.stopSession).toHaveBeenCalledWith('copilot-1');
    });

    // FENCE UPDATED DELIBERATELY (2026-07-15): stop-session was pinned as
    // fire-and-forget (no ack). It now acks honestly — additive, so clients
    // that pass no ack are unaffected — because a silently lost stop was the
    // root of the persistent "Session already exists" on stop → restart.
    it('acks {ok:true, stopped:true} when the provider owned the session', () => {
      attachUnifiedHandlers(io, { copilot, grok });
      copilot.hasSession.mockImplementation((id) => id === 'copilot-1');
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:stop-session', { session_id: 'copilot-1' }, ack);

      expect(copilot.stopSession).toHaveBeenCalledWith('copilot-1');
      expect(ack).toHaveBeenCalledWith({ ok: true, stopped: true });
    });

    it('acks {ok:true, stopped:false} for an unknown session (honest no-op)', () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:stop-session', { session_id: 'ghost' }, ack);

      expect(ack).toHaveBeenCalledWith({ ok: true, stopped: false });
    });

    it('still works fire-and-forget when no ack is passed', () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();

      expect(() => socket.trigger('unified:stop-session', { session_id: 'copilot-1' })).not.toThrow();
      expect(copilot.stopSession).toHaveBeenCalledWith('copilot-1');
    });
  });

  describe('unified:start-session replace-by-PROJECT (2026-08-02)', () => {
    // Root fix for "stop agent → restart → persistent 'Session already exists'":
    // a New for a project that still has a running session means the client
    // wants it replaced — the handler stops the old one instead of letting the
    // provider guard error forever.
    //
    // FENCE UPDATED DELIBERATELY (2026-08-02): these used to send a sessionId the
    // CLIENT computed. The client no longer names sessions, so "what is already
    // running here?" is a question about the PROJECT. The behaviour being pinned
    // — stop the running one, before starting, via its ACTUAL owner — is unchanged.
    it('stops the running session for the project before starting fresh', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      copilot.findByProject.mockImplementation((pid) => (pid === P1 ? { id: 'copilot-old', project_id: P1 } : null));
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P1 }, ack);
      await flush();

      expect(copilot.stopSession).toHaveBeenCalledWith('copilot-old');
      // The replacement is a NEW name, never the one just stopped.
      const startedWith = copilot.startSession.mock.calls[0][0];
      expect(startedWith).not.toBe('copilot-old');
      expect(startedWith).toMatch(/^copilot-[0-9a-f-]{36}$/);
      // stop happened BEFORE start
      expect(copilot.stopSession.mock.invocationCallOrder[0])
        .toBeLessThan(copilot.startSession.mock.invocationCallOrder[0]);
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true, session_id: startedWith }));
    });

    it('replaces via the ACTUAL owner even when the new session routes elsewhere', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      // Grok owns what is running for p1, but the project now runs Copilot.
      grok.findByProject.mockImplementation((pid) => (pid === P1 ? { id: 'grok-old', project_id: P1 } : null));
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P1 }, ack);
      await flush();

      expect(grok.stopSession).toHaveBeenCalledWith('grok-old');
      expect(copilot.stopSession).not.toHaveBeenCalled();
      expect(copilot.startSession).toHaveBeenCalledWith(
        expect.stringMatching(/^copilot-/), 'C:/w', expect.any(Object)
      );
    });

    it('REFUSES to attach a running session that belongs to a DIFFERENT agent', async () => {
      // THE BUG THIS CLOSES (2026-09-07): a project's session_type can change
      // while a session runs — the brain menu writes it — and the client's stop
      // is skipped entirely when its socket happens to be down. So a live
      // Copilot session stays registered for a project that now says Grok.
      // Resume then ATTACHED to it and handed it back, and every label —
      // toolbar, "Ask Grok", the spoken status — said Grok while every reply
      // came from Copilot. Nothing on screen disagreed.
      setProject('p1', 'grok'); // the brain menu has switched the project to Grok
      attachUnifiedHandlers(io, { copilot, grok });
      copilot.findByProject.mockImplementation((pid) => (pid === P1 ? { id: 'copilot-old', project_id: P1 } : null));
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P1, resume: true }, ack);
      await flush();

      // Replaced, not attached — it is not resumable as Grok in any case.
      expect(copilot.stopSession).toHaveBeenCalledWith('copilot-old');
      expect(grok.startSession).toHaveBeenCalledWith(
        expect.stringMatching(/^grok-/), 'C:/w', expect.any(Object)
      );
      expect(ack).not.toHaveBeenCalledWith(expect.objectContaining({ attached: true }));
    });

    it("still attaches when the running session IS the project's agent", async () => {
      // The other half: same-agent Resume must remain non-destructive, which is
      // the behaviour that stopped Resume killing a conversation another machine
      // was using. The ack now also states which agent it attached to.
      setProject('p1', 'grok'); // the brain menu has switched the project to Grok
      attachUnifiedHandlers(io, { copilot, grok });
      grok.findByProject.mockImplementation((pid) => (pid === P1 ? { id: 'grok-live', project_id: P1 } : null));
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P1, resume: true }, ack);
      await flush();

      expect(grok.stopSession).not.toHaveBeenCalled();
      expect(grok.startSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({
        attached: true, session_id: 'grok-live', session_type: 'grok'
      }));
    });

    it("ignores a folder the client names: the agent starts in the PROJECT's folder", async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P1, session_type: 'grok', working_dir: 'C:/Windows/System32' }, ack);
      await flush();

      expect(grok.startSession).not.toHaveBeenCalled();
      expect(copilot.startSession).toHaveBeenCalledWith(expect.stringMatching(/^copilot-/), 'C:/w', expect.any(Object));
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    });

    it('refuses an unknown project, and starts nothing', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P_UNKNOWN, working_dir: 'C:/w' }, ack);
      await flush();

      expect(copilot.startSession).not.toHaveBeenCalled();
      expect(grok.startSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith({ error: `Unknown project: ${P_UNKNOWN}` });
      expect(socket.emitted).toContainEqual({ event: 'unified:error', data: { error: `Unknown project: ${P_UNKNOWN}` } });
    });

    it('refuses a Claude Code project rather than starting it as another agent', async () => {
      setProject('p-claude', 'claude');
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P_CLAUDE }, ack);
      await flush();

      expect(copilot.startSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/runs claude/) }));
    });

    it('does not stop anything when nothing is running for the project', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();
      const ack = jest.fn();

      socket.trigger('unified:start-session', { project_id: P_EMPTY }, ack);
      await flush();

      expect(copilot.stopSession).not.toHaveBeenCalled();
      expect(grok.stopSession).not.toHaveBeenCalled();
      expect(copilot.startSession).toHaveBeenCalled();
    });
  });

  describe('safeOn shield on the unified namespace', () => {
    it('a null payload on unified:start-session is a clean error, not a crash', async () => {
      attachUnifiedHandlers(io, { copilot, grok });
      const socket = io.namespace.connect();
      const ack = jest.fn();

      // Handlers destructure `data || {}` — null payloads fall into the
      // missing-params branch rather than throwing.
      expect(() => socket.trigger('unified:start-session', null, ack)).not.toThrow();
      await flush();

      expect(ack).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining('Unknown project') })
      );
    });
  });
});
