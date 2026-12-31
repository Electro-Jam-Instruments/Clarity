/**
 * Unified Socket Handlers Tests
 *
 * Tests the socket.io handler layer that bridges the frontend
 * to CopilotProvider via the /unified namespace.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { __resetControlLogForTests, initControlLog } from '../../../lib/controlLog.js';
import { waitForSign } from '../../fixtures/waitForSign.js';

const { attachUnifiedHandlers } = await import('../../../lib/socket/unified-handlers.js');
const { historyPage } = await import('../../../lib/historyCap.js');
const { wordsOnce } = await import('../../../lib/socket/wordsOnce.js');
const { readFileSync } = await import('fs');
// 400 entries of a real Codex history (SongSketch, 2026-11-18), words replaced.
const LONG = JSON.parse(readFileSync(new URL('../../fixtures/codex-long-history.json', import.meta.url), 'utf8')).events;
const { projectStore } = await import('../../../lib/routes/projects.js');

// The project these tests start: its folder and agent come from here, by id.
const setProject = (session_type) => { projectStore.p1 = { project_id: 'p1', working_dir: '/project', session_type }; };
const { serverIdentity } = await import('../../../lib/serverIdentity.js');
// The app's key for that project on this namespace: "<server_id>:<project_id>".
const P1 = `${serverIdentity().server_id}:p1`;

/**
 * Create a mock Socket.io server
 */
function createMockIO() {
  const rooms = new Map(); // room name → Set of sockets
  const namespaceHandlers = {};
  const namespace = {
    on: jest.fn((event, handler) => {
      namespaceHandlers[event] = handler;
    }),
    to: jest.fn((room) => ({
      emit: jest.fn((event, data) => {
        // Track emitted events for assertions
        if (!namespace._emitted) namespace._emitted = [];
        namespace._emitted.push({ room, event, data });
      }),
      socketsLeave: jest.fn((leaving) => {
        if (!namespace._left) namespace._left = [];
        namespace._left.push(leaving);
      })
    })),
    _emitted: [],
    _handlers: namespaceHandlers,
    // Simulate a connection
    simulateConnection: () => {
      const socket = createMockSocket(rooms);
      if (namespaceHandlers.connection) {
        namespaceHandlers.connection(socket);
      }
      return socket;
    }
  };

  const io = {
    of: jest.fn((path) => namespace),
    _namespace: namespace
  };

  return io;
}

/**
 * Create a mock socket client
 */
function createMockSocket(rooms = new Map()) {
  const handlers = {};
  const socket = {
    id: 'socket-test-1',
    on: jest.fn((event, handler) => {
      handlers[event] = handler;
    }),
    emit: jest.fn(),
    rooms: new Set(),   // the rooms this socket is in, as socket.io keeps them
    join: jest.fn((room) => {
      if (!rooms.has(room)) rooms.set(room, new Set());
      rooms.get(room).add(socket);
      socket.rooms.add(room);
    }),
    leave: jest.fn(),
    _handlers: handlers,
    // Helper to trigger a socket event
    trigger: (event, data, ack) => {
      if (handlers[event]) {
        handlers[event](data, ack);
      }
    }
  };
  return socket;
}

/**
 * Create a mock CopilotProvider
 */
function createMockProvider() {
  const provider = new EventEmitter();
  provider.startSession = jest.fn().mockResolvedValue({
    session_id: 's1',
    acp_session_id: 'acp-1',
    available_commands: []
  });
  provider.sendPrompt = jest.fn().mockResolvedValue({ stop_reason: 'end_turn' });
  provider.cancelPrompt = jest.fn();
  provider.stopSession = jest.fn();
  provider.hasSession = jest.fn().mockReturnValue(true);
  provider.getEventBuffer = jest.fn().mockReturnValue([]);
  // A page is read from the same buffer, by the real page reader.
  provider.getHistoryPage = jest.fn((id, before, limit) => historyPage(provider.getEventBuffer(id) || [], { before, limit }));
  provider.sessions = new Map();
  return provider;
}

/** The server has answered the page; a second is plenty, and a dead connection fails at once. */
const answered = (ack) => waitForSign(() => ack.mock.calls.length, 'the answer to the page', 1000);
const ask = async (socket, event, data) => { const ack = jest.fn(); await socket.trigger(event, data, ack); await answered(ack); };

describe('unified-handlers', () => {
  let io, provider, ns;

  beforeEach(() => {
    io = createMockIO();
    provider = createMockProvider();
    ns = attachUnifiedHandlers(io, { copilot: provider });
    setProject('copilot');
  });

  afterEach(() => { delete projectStore.p1; });

  // =============================================
  // Namespace setup
  // =============================================

  describe('initialization', () => {
    it('should create /unified namespace', () => {
      expect(io.of).toHaveBeenCalledWith('/unified');
    });
  });

  // =============================================
  // Provider event broadcasting
  // =============================================

  describe('provider event broadcasting', () => {
    it('should broadcast session-started to session room', () => {
      provider.emit('session-started', {
        session_id: 's1',
        working_dir: '/project'
      });

      const emitted = ns._emitted.find(e => e.event === 'unified:session-started');
      expect(emitted).toBeDefined();
      expect(emitted.room).toBe('unified-s1');
      expect(emitted.data.session_id).toBe('s1');
    });

    it('should broadcast session-output as unified:message', () => {
      provider.emit('session-output', {
        session_id: 's1',
        event: { id: 'msg-1', primary_category: 'ASSISTANT', text_content: 'Hello' }
      });

      const emitted = ns._emitted.find(e => e.event === 'unified:message');
      expect(emitted).toBeDefined();
      expect(emitted.room).toBe('unified-s1');
      expect(emitted.data.text_content).toBe('Hello');
    });

    it('should broadcast session-activity as unified:activity', () => {
      // The quiet-turn pulse: a signal to the session room, NOT a
      // message. It must never arrive as unified:message, or it would land in
      // the transcript and be announced every ten seconds.
      provider.emit('session-activity', {
        session_id: 's1',
        used: 303201,
        size: 475000,
        at: '2026-10-17T03:17:19.000Z'
      });

      const emitted = ns._emitted.find(e => e.event === 'unified:activity');
      expect(emitted).toBeDefined();
      expect(emitted.room).toBe('unified-s1');
      expect(emitted.data.used).toBe(303201);
      expect(ns._emitted.find(e => e.event === 'unified:message')).toBeUndefined();
    });

    it('should broadcast session-ended', () => {
      provider.emit('session-ended', {
        session_id: 's1',
        stop_reason: 'end_turn'
      });

      const emitted = ns._emitted.find(e => e.event === 'unified:session-ended');
      expect(emitted).toBeDefined();
      expect(emitted.room).toBe('unified-s1');
      expect(emitted.data.stop_reason).toBe('end_turn');
    });

    it('takes every connection out of the room of an ended session (docs/research/020 L5)', () => {
      provider.emit('session-ended', { session_id: 's1', stop_reason: 'stopped' });
      expect(ns._left).toContain('unified-s1');
    });

    it('should broadcast session-error', () => {
      provider.emit('session-error', {
        session_id: 's1',
        error: 'Something failed',
        type: 'process'
      });

      const emitted = ns._emitted.find(e => e.event === 'unified:error');
      expect(emitted).toBeDefined();
      expect(emitted.room).toBe('unified-s1');
      expect(emitted.data.error).toBe('Something failed');
    });
  });

  // =============================================
  // Client events
  // =============================================

  describe('unified:start-session', () => {
    it('THE SERVER names the session and tells the client', async () => {
      // FENCE UPDATED DELIBERATELY (2026-08-02): the client used to send a name
      // it computed itself (`${type}-${projectId}`). It now states the project
      // and the server mints a unique name per RUN, returning it in the ack.
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      await socket.trigger('unified:start-session', { project_id: P1 }, ack);

      await answered(ack);

      const mintedId = provider.startSession.mock.calls[0][0];
      // Unique per run, and NOT derivable from the project.
      expect(mintedId).toMatch(/^copilot-[0-9a-f-]{36}$/);
      expect(mintedId).not.toBe('copilot-p1');

      // The session records its project so it can later be FOUND by project.
      expect(provider.startSession).toHaveBeenCalledWith(
        mintedId, '/project',
        expect.objectContaining({ resume: false, project_id: P1 })
      );
      expect(socket.join).toHaveBeenCalledWith(`unified-${mintedId}`);
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ ok: true, session_id: mintedId }));
    });

    it('mints a DIFFERENT name for each run of the same project', async () => {
      // This is what makes a replaced session distinguishable from its
      // replacement — the whole reason the run-counter workaround is gone.
      const socket = ns.simulateConnection();

      await ask(socket, 'unified:start-session', { project_id: P1 });
      await ask(socket, 'unified:start-session', { project_id: P1 });

      const first = provider.startSession.mock.calls[0][0];
      const second = provider.startSession.mock.calls[1][0];
      expect(second).not.toBe(first);
    });

    it('routes to the Grok provider when the project runs Grok', async () => {
      // Self-contained: the shared fixture attaches copilot only, and this mock
      // provider's hasSession always answers true — wiring a grok fake into the
      // shared setup would hijack routing for every other test in this file.
      const localIo = createMockIO();
      const grok = createMockProvider();
      const localNs = attachUnifiedHandlers(localIo, { copilot: createMockProvider(), grok });
      const socket = localNs.simulateConnection();

      setProject('grok');
      await ask(socket, 'unified:start-session', { project_id: P1 });

      expect(grok.startSession).toHaveBeenCalledWith(
        expect.stringMatching(/^grok-[0-9a-f-]{36}$/), '/project', expect.any(Object)
      );
    });

    it('routes to CODEX when the project runs Codex, and names the run for it', async () => {
      // The third ACP agent (017 C2). Nothing here is Codex-specific — that is
      // the point: routing is a lookup in the providers map, so this passes for
      // the same reason the Grok case above does. It exists because the previous
      // router was a TWO-WAY ternary, where 'codex' silently started
      // a COPILOT session under a `codex-` name and looked fine until the model
      // answered.
      const localIo = createMockIO();
      const codex = createMockProvider();
      const copilot = createMockProvider();
      const localNs = attachUnifiedHandlers(localIo, { copilot, grok: createMockProvider(), codex });
      const socket = localNs.simulateConnection();

      setProject('codex');
      await ask(socket, 'unified:start-session', { project_id: P1 });

      expect(codex.startSession).toHaveBeenCalledWith(
        expect.stringMatching(/^codex-[0-9a-f-]{36}$/), '/project', expect.any(Object)
      );
      expect(copilot.startSession).not.toHaveBeenCalled();
    });

    it('does NOT send Copilot-only launch flags to another agent', async () => {
      // context/agent are `copilot --acp` flags. The old gate was `isGrok ?
      // undefined : ...` — "not Grok", which happened to mean "is Copilot" while
      // there were only two agents and silently became "is Copilot OR ANY FUTURE
      // AGENT" the moment there were three.
      const localIo = createMockIO();
      const codex = createMockProvider();
      const localNs = attachUnifiedHandlers(localIo, { copilot: createMockProvider(), codex });
      const socket = localNs.simulateConnection();

      setProject('codex');
      await ask(socket, 'unified:start-session', { project_id: P1, context: 'long_context' });

      const opts = codex.startSession.mock.calls[0][2];
      expect(opts.context).toBeUndefined();
      expect(opts.agent).toBeUndefined();
    });

    it("sends them to Copilot, whose plugin names them (launchOptions)", async () => {
      const { loadPlugins } = await import('../../../lib/plugins.js');
      jest.spyOn(console, 'log').mockImplementation(() => {});
      await loadPlugins({ paths: [] });
      console.log.mockRestore();
      const localIo = createMockIO();
      const copilot = createMockProvider();
      const localNs = attachUnifiedHandlers(localIo, { copilot });
      const socket = localNs.simulateConnection();

      projectStore.p1 = { project_id: 'p1', working_dir: '/project', session_type: 'copilot', agent: 'helper' };
      await ask(socket, 'unified:start-session', { project_id: P1, context: 'long_context' });

      const opts = copilot.startSession.mock.calls[0][2];
      expect(opts.context).toBe('long_context');
      expect(opts.agent).toBe('helper');
    });

    it("sends always_approve and sandbox to Grok, whose plugin names them, and not to Copilot", async () => {
      const { loadPlugins } = await import('../../../lib/plugins.js');
      jest.spyOn(console, 'log').mockImplementation(() => {});
      await loadPlugins({ paths: [] });
      console.log.mockRestore();
      const localIo = createMockIO();
      const copilot = createMockProvider();
      const grok = createMockProvider();
      const localNs = attachUnifiedHandlers(localIo, { copilot, grok });
      const socket = localNs.simulateConnection();

      projectStore.p1 = { project_id: 'p1', working_dir: '/project', session_type: 'grok', always_approve: false, sandbox: 'strict' };
      await ask(socket, 'unified:start-session', { project_id: P1 });
      const grokOpts = grok.startSession.mock.calls[0][2];
      expect(grokOpts.alwaysApprove).toBe(false);
      expect(grokOpts.sandbox).toBe('strict');

      projectStore.p1 = { project_id: 'p1', working_dir: '/project2', session_type: 'copilot', always_approve: false, sandbox: 'strict' };
      await ask(socket, 'unified:start-session', { project_id: P1 });
      const copilotOpts = copilot.startSession.mock.calls[0][2];
      expect(copilotOpts.alwaysApprove).toBeUndefined();
      expect(copilotOpts.sandbox).toBeUndefined();
    });

    // A RESTRICTED PROJECT STAYS RESTRICTED: a Claude Code project keeps the
    // names it was saved with (skip_permissions, cli_args, chrome).
    it("starts a Claude Code project on its own saved settings: skip_permissions, cli_args and chrome", async () => {
      const { loadPlugins } = await import('../../../lib/plugins.js');
      jest.spyOn(console, 'log').mockImplementation(() => {});
      await loadPlugins({ paths: [] });
      console.log.mockRestore();
      const localIo = createMockIO();
      const claude = createMockProvider();
      const localNs = attachUnifiedHandlers(localIo, { claude });
      const socket = localNs.simulateConnection();

      projectStore.p1 = { project_id: 'p1', working_dir: '/locked', session_type: 'claude', skip_permissions: false, continue: false, cli_args: ['--add-dir', 'docs'], chrome: true };
      await ask(socket, 'unified:start-session', { project_id: P1 });
      const locked = claude.startSession.mock.calls[0][2];
      expect(locked.alwaysApprove).toBe(false);
      expect(locked.continue).toBe(false);
      expect(locked.agentArgs).toEqual(['--add-dir', 'docs']);
      expect(locked.plugin).toEqual({ chrome: true });

      projectStore.p1 = { project_id: 'p1', working_dir: '/open', session_type: 'claude', always_approve: false };
      await ask(socket, 'unified:start-session', { project_id: P1 });
      const open = claude.startSession.mock.calls[1][2];
      expect(open.alwaysApprove).toBe(true);
      expect(open.agentArgs).toBeUndefined();
    });

    it("refuses a project whose agent is not registered, rather than starting another", async () => {
      // It used to fall back to Copilot: a project set up for one agent, its
      // launch settings and all, started as a different one.
      const localIo = createMockIO();
      const copilot = createMockProvider();
      const localNs = attachUnifiedHandlers(localIo, { copilot });
      const socket = localNs.simulateConnection();
      const ack = jest.fn();

      setProject('codex');
      await socket.trigger('unified:start-session', { project_id: P1 }, ack);
      await answered(ack);

      expect(copilot.startSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringMatching(/runs codex/) }));
    });

    it('should error on missing params', async () => {
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      await socket.trigger('unified:start-session', {}, ack);
      await answered(ack);

      expect(ack).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.stringContaining('Unknown project')
      }));
    });

    it('should handle provider startup failure', async () => {
      provider.startSession.mockRejectedValueOnce(new Error('gh not found'));
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      await socket.trigger('unified:start-session', { project_id: P1 }, ack);
      await answered(ack);

      expect(ack).toHaveBeenCalledWith(expect.objectContaining({
        error: 'gh not found'
      }));
    });
  });

  describe('unified:send-message', () => {
    // CHANGED in WP4: the ack says the prompt was accepted, and nothing about
    // the turn - that reaches every client alike (the stream, unified:working).
    it('should send prompt and ack that it was accepted', async () => {
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      await socket.trigger('unified:send-message', {
        session_id: 's1',
        prompt: 'Hello'
      }, ack);
      await answered(ack);

      expect(provider.sendPrompt).toHaveBeenCalledWith('s1', 'Hello', { client_message_id: null });
      expect(ack).toHaveBeenCalledWith({ ok: true });
    });

    // NEW in WP4: the sender's own id for the prompt goes to the provider, which
    // carries it back on the prompt (so that device alone says "sent").
    it('passes on who sent it, and takes a message whose sender it cannot read as one with none (#168)', async () => {
      const socket = ns.simulateConnection();
      const ack = jest.fn();
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', sent_by: { kind: 'agent', name: 'night-runner', subject: 'ready', right: 'all' } }, ack);
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', sent_by: { kind: 'owner', name: 'night-runner' } }, ack);
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(1, 's1', 'Hi', { client_message_id: null, sent_by: { kind: 'agent', name: 'night-runner', subject: 'ready' } });
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(2, 's1', 'Hi', { client_message_id: null });
      expect(ack.mock.calls).toEqual([[{ ok: true }], [{ ok: true }]]);
    });

    it('says who an agent\'s message is to, by the name the program gives, or else by the project\'s (#148, #207)', async () => {
      const socket = ns.simulateConnection();
      const FROM = { kind: 'agent', name: 'night-runner' };
      projectStore.p1 = { project_id: 'p1', name: 'recipe-book', working_dir: '/project', session_type: 'copilot' };
      provider.sessions.set('s1', { id: 's1', project_id: P1 });
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', sent_by: FROM }, jest.fn());
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', sent_by: { ...FROM, kind: 'person' } }, jest.fn());
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', sent_by: { ...FROM, to: 'home-server' } }, jest.fn());
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', sent_by: { ...FROM, to: '???' } }, jest.fn());
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(1, 's1', 'Hi', { client_message_id: null, sent_by: { kind: 'agent', name: 'night-runner', to: 'recipe-book' } });
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(2, 's1', 'Hi', { client_message_id: null, sent_by: { kind: 'person', name: 'night-runner' } });
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(3, 's1', 'Hi', { client_message_id: null, sent_by: { ...FROM, to: 'home-server' } });
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(4, 's1', 'Hi', { client_message_id: null, sent_by: { ...FROM, to: 'recipe-book' } });
    });

    it('a message a person types that begins like the row of an agent\'s is theirs: it goes on with no sender (#148)', async () => {
      const socket = ns.simulateConnection();
      const typed = 'night-runner to recipe-book: the tests are ready';
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: typed }, jest.fn());
      expect(provider.sendPrompt).toHaveBeenCalledWith('s1', typed, { client_message_id: null });
    });

    it('passes the sender\'s client_message_id on, and nothing that is not a short string', async () => {
      const socket = ns.simulateConnection();
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', client_message_id: 'c-1' }, jest.fn());
      await socket.trigger('unified:send-message', { session_id: 's1', prompt: 'Hi', client_message_id: { x: 1 } }, jest.fn());
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(1, 's1', 'Hi', { client_message_id: 'c-1' });
      expect(provider.sendPrompt).toHaveBeenNthCalledWith(2, 's1', 'Hi', { client_message_id: null });
    });

    // A MESSAGE TO A STOPPED SESSION (#108) starts it again with its
    // conversation, then is given to it; the ack names the new session.
    it('a message to a stopped session starts it again with its conversation, then is sent', async () => {
      const { initSessionRecord, recordSessionStarted, recordSessionEnded } = await import('../../../lib/sessionRecord.js');
      initSessionRecord({ file: null });
      recordSessionStarted({ project_id: P1, agent: 'copilot', session_id: 'rested-1' });
      recordSessionEnded({ project_id: P1, session_id: 'rested-1', stop_reason: 'idle' });
      provider.hasSession = jest.fn((id) => id !== 'rested-1' && provider.startSession.mock.calls.length > 0);
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      await socket.trigger('unified:send-message', { session_id: 'rested-1', prompt: 'Back again' }, ack);
      await answered(ack);

      expect(provider.startSession).toHaveBeenCalledWith(expect.any(String), '/project', expect.objectContaining({ resume: true, project_id: P1 }));
      const woken = provider.startSession.mock.calls[0][0];
      expect(provider.sendPrompt).toHaveBeenCalledWith(woken, 'Back again', { client_message_id: null });
      expect(ack).toHaveBeenCalledWith({ ok: true, started: true, session_id: woken });
      initSessionRecord({ file: null });
    });

    // Review 2026-12-23: a page's Resume and a program's message to the stopped
    // session at the same moment started TWO agents on one conversation.
    it('a Resume and a message to the stopped session at once start one agent, and both use it', async () => {
      const { initSessionRecord, recordSessionStarted, recordSessionEnded } = await import('../../../lib/sessionRecord.js');
      initSessionRecord({ file: null });
      recordSessionStarted({ project_id: P1, agent: 'copilot', session_id: 'rested-2' });
      recordSessionEnded({ project_id: P1, session_id: 'rested-2', stop_reason: 'idle' });
      let live = null;
      let finishStart;
      provider.startSession = jest.fn((id) => new Promise((resolve) => {
        finishStart = () => { live = { id, project_id: P1 }; resolve({ acp_session_id: 'acp-2' }); };
      }));
      provider.findByProject = jest.fn((pid) => (live && pid === P1 ? live : null));
      provider.hasSession = jest.fn((id) => !!live && id === live.id);
      const page = ns.simulateConnection();
      const program = ns.simulateConnection();
      const pageAck = jest.fn();
      const programAck = jest.fn();

      page.trigger('unified:start-session', { project_id: P1, resume: true }, pageAck);
      program.trigger('unified:send-message', { session_id: 'rested-2', prompt: 'Back again' }, programAck);
      await waitForSign(() => finishStart, 'the start');
      // A second start would come now; there is no sign for one that does not come.
      await new Promise(r => setTimeout(r, 20));
      finishStart();
      await answered(pageAck);
      await answered(programAck);

      expect(provider.startSession).toHaveBeenCalledTimes(1);
      const one = provider.startSession.mock.calls[0][0];
      expect(pageAck).toHaveBeenCalledWith(expect.objectContaining({ ok: true, session_id: one }));
      expect(programAck).toHaveBeenCalledWith({ ok: true, started: true, session_id: one });
      initSessionRecord({ file: null });
    });

    it('a message to a session this server never ran is still refused', async () => {
      const { initSessionRecord } = await import('../../../lib/sessionRecord.js');
      initSessionRecord({ file: null });
      provider.hasSession = jest.fn().mockReturnValue(false);
      const socket = ns.simulateConnection();
      const ack = jest.fn();
      await socket.trigger('unified:send-message', { session_id: 'gone-1', prompt: 'Hello?' }, ack);
      await answered(ack);
      expect(provider.startSession).not.toHaveBeenCalled();
      expect(ack).toHaveBeenCalledWith(expect.objectContaining({ error: 'Session gone-1 not found' }));
    });

    it('should error on missing params', async () => {
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      await socket.trigger('unified:send-message', { session_id: 's1' }, ack);
      await answered(ack);

      expect(ack).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.stringContaining('required')
      }));
    });
  });

  describe('unified:cancel', () => {
    it('should cancel prompt on active session', () => {
      const socket = ns.simulateConnection();
      provider.cancelPrompt.mockReturnValue(['queued text']);
      const ack = jest.fn();
      socket.trigger('unified:cancel', { session_id: 's1' }, ack);
      expect(provider.cancelPrompt).toHaveBeenCalledWith('s1');
      // NEW in WP4: the queued prompts Stop took back go to whoever pressed it.
      expect(ack).toHaveBeenCalledWith({ ok: true, returned: ['queued text'] });
    });

    it('writes each agent message it took back to the control log, with no words, and tells no page of it (#168)', async () => {
      const file = path.join(os.tmpdir(), `control-${process.pid}-168.jsonl`);
      const broadcast = jest.fn();
      initControlLog({ file, broadcast });
      const socket = ns.simulateConnection();
      const taken = { message_id: 'user-1', sent_by: { kind: 'agent', name: 'night-runner' }, length: 14 };
      provider.waitingUnattended = jest.fn(() => [taken]);
      provider.cancelPrompt.mockReturnValue([]);
      const ack = jest.fn();
      socket.trigger('unified:cancel', { session_id: 's1' }, ack);
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      fs.rmSync(file);
      __resetControlLogForTests();
      expect(ack).toHaveBeenCalledWith({ ok: true, returned: [] });
      const kept = lines.filter(l => l.action === 'message-taken-back');
      expect(kept).toEqual([expect.objectContaining({ session_id: 's1', ...taken })]);
      expect(broadcast.mock.calls.filter(([, d]) => d.action === 'message-taken-back')).toEqual([]);
    });
  });

  describe('unified:stop-session', () => {
    it('should stop session', () => {
      const socket = ns.simulateConnection();
      socket.trigger('unified:stop-session', { session_id: 's1' });
      expect(provider.stopSession).toHaveBeenCalledWith('s1');
    });
  });

  // =============================================
  // unified:join-project — "what is running for this project?" (2026-08-02).
  // This REPLACED the client-computed session name: the browser no longer works
  // out what to join, it asks and is told.
  // =============================================

  // A long session opens with its NEWEST page; older pages come by
  // unified:get-history, newest first.
  describe('history pages', () => {
    const open = () => {
      const session = { id: 'copilot-abc', project_id: 'p1' };
      provider.findByProject = jest.fn((pid) => (pid === 'p1' ? session : null));
      provider.getEventBuffer.mockReturnValue(LONG);
      const socket = ns.simulateConnection();
      const ack = jest.fn();
      socket.trigger('unified:join-project', { project_id: 'p1', with_history: true }, ack);
      return { socket, joined: ack.mock.calls[0][0] };
    };
    const ask = (socket, data) => { const ack = jest.fn(); socket.trigger('unified:get-history', data, ack); return ack.mock.calls[0][0]; };

    it('a long session opens with its newest 50 and the total - not all 400', () => {
      const { joined } = open();
      expect(joined.buffered_events).toHaveLength(50);
      expect(joined.buffered_events[49]).toEqual({ ...wordsOnce(LONG[399]), is_history: true });
      expect(joined).toMatchObject({ start: 350, older: 350, total: 400 });
      expect(Buffer.byteLength(JSON.stringify(joined))).toBeLessThan(100 * 1024);
    });

    it('unified:get-history pages back from each start, every event tagged history, to an empty page', () => {
      const { socket, joined } = open();
      let start = joined.start;
      const got = [];
      for (;;) {
        const page = ask(socket, { project_id: 'p1', before: start });
        expect(page.ok).toBe(true);
        if (page.events.length === 0) { expect(page.older).toBe(0); break; }
        expect(page.events.every(e => e.is_history === true)).toBe(true);
        got.unshift(...page.events);
        start = page.start;
      }
      expect(got).toEqual(LONG.slice(0, 350).map(e => ({ ...wordsOnce(e), is_history: true })));
    });

    it('refuses a socket that has not joined the session, and gives nothing', () => {
      open();
      const stranger = createMockSocket();
      ns._handlers.connection(stranger);
      expect(ask(stranger, { project_id: 'p1', before: 350 })).toEqual({ ok: false, error: 'not joined to this session' });
    });

    // EVERY PATH THAT HANDS OVER A HISTORY sends its newest page the same way.
    const newestPage = (answer) => {
      expect(answer.buffered_events).toHaveLength(50);
      expect(answer.buffered_events[49]).toEqual({ ...wordsOnce(LONG[399]), is_history: true });
      expect(answer).toMatchObject({ start: 350, older: 350, total: 400 });
      expect(Object.values(answer.older_counts).reduce((a, b) => a + b, 0)).toBe(350);
      expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(100 * 1024);
    };

    it('unified:start-session that attaches to a running session: its newest page, not all 400', async () => {
      setProject('copilot');
      provider.findByProject = jest.fn((pid) => (pid === P1 || pid === 'p1' ? { id: 'copilot-abc', project_id: pid } : null));
      provider.getEventBuffer.mockReturnValue(LONG);
      const socket = ns.simulateConnection();
      const ack = jest.fn();
      socket.trigger('unified:start-session', { project_id: P1, resume: true }, ack);
      await new Promise(r => setTimeout(r, 0));
      expect(ack.mock.calls[0][0]).toMatchObject({ ok: true, attached: true, memory: 'attached' });
      newestPage(ack.mock.calls[0][0]);
    });

    it('unified:join-session (a reconnect): its newest page, not all 400', () => {
      provider.getEventBuffer.mockReturnValue(LONG);
      const socket = ns.simulateConnection();
      const ack = jest.fn();
      socket.trigger('unified:join-session', { session_id: 's1' }, ack);
      expect(ack.mock.calls[0][0]).toMatchObject({ ok: true, running: true });
      newestPage(ack.mock.calls[0][0]);
    });

    it('nothing running: an empty page', () => {
      provider.findByProject = jest.fn(() => null);
      const socket = ns.simulateConnection();
      expect(ask(socket, { project_id: 'p1', before: 10 })).toEqual({ ok: true, events: [], start: 0, older: 0, older_counts: {}, total: 0 });
    });
  });

  describe('unified:join-project', () => {
    it('answers with the running session name and, asked for it, its history', () => {
      const session = { id: 'copilot-abc', project_id: 'p1' };
      provider.findByProject = jest.fn((pid) => (pid === 'p1' ? session : null));
      provider.getEventBuffer.mockReturnValueOnce([{ id: 'msg-1', text_content: 'Hello' }]);

      const socket = ns.simulateConnection();
      const ack = jest.fn();

      socket.trigger('unified:join-project', { project_id: 'p1', with_history: true }, ack);

      // Joined the RUNNING session's room — a name the client never computed.
      expect(socket.join).toHaveBeenCalledWith('unified-copilot-abc');
      // FENCE UPDATED DELIBERATELY (2026-09-07): the ack now states WHICH AGENT
      // is running. The project's configured session_type can be changed from
      // the brain menu while a session is live, so "what is running here" and
      // "what is this project set to" can disagree — and a client that assumed
      // they matched would label a Copilot session as Codex.
      expect(ack).toHaveBeenCalledWith({
        ok: true,
        running: true,
        session_id: 'copilot-abc',
        session_type: 'copilot',
        buffered_events: [{ id: 'msg-1', text_content: 'Hello', is_history: true }],
        // where that page sits: it is all there is
        start: 0, older: 0, older_counts: {}, total: 1,
        // the last known context use, for the status bar; none reported yet
        usage: null,
        // the model it is really running; none recorded here
        model: null,
        // not mid-turn (2026-10-29): the server's own record
        working: false, compacting: false,
        // no sub-agents running (2026-11-11): always said, so a joining client keeps no old count
        background_agents: 0
      });
    });

    it('sends no history unless asked: a page joins every project for its status (slow links)', () => {
      provider.findByProject = jest.fn(() => ({ id: 'copilot-abc', project_id: 'p1' }));
      provider.getEventBuffer.mockReturnValue([{ id: 'msg-1', text_content: 'Hello' }]);
      const socket = ns.simulateConnection();
      const ack = jest.fn();
      socket.trigger('unified:join-project', { project_id: 'p1' }, ack);
      expect(ack.mock.calls[0][0]).toMatchObject({ ok: true, running: true, session_id: 'copilot-abc', buffered_events: [] });
      expect(socket.join).toHaveBeenCalledWith('unified-copilot-abc');
    });

    it('says when the running session is mid-turn - so a reload or another device shows Working (2026-10-29)', () => {
      provider.findByProject = jest.fn(() => ({ id: 'copilot-abc', state: 'prompting', lastUsage: null }));
      const socket = ns.simulateConnection();
      const ack = jest.fn();
      socket.trigger('unified:join-project', { project_id: 'p1' }, ack);
      expect(ack.mock.calls[0][0]).toMatchObject({ running: true, working: true });
    });

    it('says plainly when nothing is running for the project', () => {
      provider.findByProject = jest.fn(() => null);

      const socket = ns.simulateConnection();
      const ack = jest.fn();

      socket.trigger('unified:join-project', { project_id: 'p-empty' }, ack);

      expect(ack).toHaveBeenCalledWith({ ok: true, running: false, session_id: null, buffered_events: [] });
    });

    it('errors without a project_id', () => {
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      socket.trigger('unified:join-project', {}, ack);

      expect(ack).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.stringContaining('required')
      }));
    });
  });

  describe('unified:join-session', () => {

    it('should join room and return buffered events', () => {
      provider.getEventBuffer.mockReturnValueOnce([
        { id: 'msg-1', text_content: 'Hello' }
      ]);

      const socket = ns.simulateConnection();
      const ack = jest.fn();

      socket.trigger('unified:join-session', { session_id: 's1' }, ack);

      expect(socket.join).toHaveBeenCalledWith('unified-s1');
      // FENCE UPDATED DELIBERATELY (2026-07-15): the replayed buffer is now
      // isHistory-tagged at the source (005 D12 asymmetry resolved) so rejoin
      // replay can never re-enter the client announce path as realtime.
      expect(ack).toHaveBeenCalledWith({
        ok: true,
        running: true,
        buffered_events: [{ id: 'msg-1', text_content: 'Hello', is_history: true }],
        // its newest page and where it sits: here all there is
        start: 0, older: 0, older_counts: {}, total: 1,
        working: false, compacting: false
      });
    });

    it('reports running:true for a live session with an EMPTY buffer', () => {
      // THE BUG THIS CLOSES (2026-08-02): the ack used to be a bare
      // { ok: true, bufferedEvents }, so the client had to INFER liveness from
      // whether output had arrived. A running-but-quiet session (just started,
      // or waiting on the user) was indistinguishable from no session at all
      // and showed as idle — one New away from destroying a live conversation.
      provider.getEventBuffer.mockReturnValueOnce([]);

      const socket = ns.simulateConnection();
      const ack = jest.fn();

      socket.trigger('unified:join-session', { session_id: 's1' }, ack);

      expect(ack).toHaveBeenCalledWith({ ok: true, running: true, buffered_events: [], start: 0, older: 0, older_counts: {}, total: 0, working: false, compacting: false });
    });

    it('reports running:false when no session exists under that id', () => {
      provider.hasSession.mockReturnValue(false);

      const socket = ns.simulateConnection();
      const ack = jest.fn();

      socket.trigger('unified:join-session', { session_id: 'ghost' }, ack);

      expect(ack).toHaveBeenCalledWith({ ok: true, running: false, buffered_events: [], start: 0, older: 0, older_counts: {}, total: 0, working: false, compacting: false });
    });

    it('should error on missing sessionId', () => {
      const socket = ns.simulateConnection();
      const ack = jest.fn();

      socket.trigger('unified:join-session', {}, ack);

      expect(ack).toHaveBeenCalledWith(expect.objectContaining({
        error: expect.stringContaining('required')
      }));
    });
  });
});

