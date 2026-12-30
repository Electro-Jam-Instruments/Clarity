/**
 * useUnifiedSession Tests
 *
 * Tests the React hook that connects to the /unified socket namespace
 * and manages Copilot session state.
 */

import { renderHook, act } from '@testing-library/react';

// Mock socket instance
const mockSocket = {
  on: jest.fn(),
  // Removes a listener (utils/socketAck.js lets go of 'disconnect' once answered).
  off: jest.fn((event, handler) => {
    mockSocket._all[event] = (mockSocket._all[event] || []).filter(h => h !== handler);
  }),
  emit: jest.fn(),
  // Every listener per event; _handlers keeps the last one, as before.
  _all: {},
  disconnect: jest.fn(),
  connected: true,
  _handlers: {},
  // The shared socket.io Manager. Present so subscribeToManager (which is NOT
  // mocked — services/socketConnection.js runs for real here) takes its live path
  // instead of the "no manager, return a no-op" escape at socketConnection.js:106.
  // Without it, subscription balance is untestable because nothing is subscribed.
  io: { on: jest.fn(), off: jest.fn() }
};

// Track event handlers for simulation
mockSocket.on.mockImplementation((event, handler) => {
  mockSocket._handlers[event] = handler;
  (mockSocket._all[event] = mockSocket._all[event] || []).push(handler);
});

// Mock socket.io-client using jest.mock (Babel transform compatible)
jest.mock('socket.io-client', () => ({
  io: jest.fn(() => mockSocket)
}));

// One view at a time here, so each ask runs at once; the order of many is
// tests/services/loadQueue.test.js.
jest.mock('../../src/services/loadQueue.js', () => ({
  loadQueue: { request: (key, opts, run) => run(), finish: () => {}, abort: () => {}, isRunning: () => false, stateOf: () => null }
}));

import { useUnifiedSession, __resetUnifiedSocketRegistry } from '../../src/hooks/useUnifiedSession.js';
import { io } from 'socket.io-client';

function resetMockSocket() {
  mockSocket.on.mockClear();
  mockSocket.emit.mockClear();
  mockSocket.disconnect.mockClear();
  mockSocket._handlers = {};
  mockSocket._all = {};
  mockSocket.connected = true;
  // A FRESH manager object per test. socketConnection.js keys its subscriber
  // registry on the manager identity, so reusing one object would carry
  // subscriptions from earlier tests (which do not all unmount) into the next and
  // make the balance assertion below depend on test order.
  mockSocket.io = { on: jest.fn(), off: jest.fn() };
  delete mockSocket.__unsubscribeManager;

  // Re-wire on to track handlers
  mockSocket.on.mockImplementation((event, handler) => {
    mockSocket._handlers[event] = handler;
    (mockSocket._all[event] = mockSocket._all[event] || []).push(handler);
  });
}

describe('useUnifiedSession', () => {
  // The client no longer names sessions (2026-08-02) — it asks the server what
  // is running for a project and is told. So a test that needs the hook to HAVE
  // a session must let the server answer first.
  const RUNNING_ID = 'copilot-1f0e8c22-0000-4000-8000-000000000001';
  function connectWithRunningSession(sessionId = RUNNING_ID, bufferedEvents = []) {
    mockSocket.emit.mockImplementation((event, data, ack) => {
      if (event === 'unified:join-project' && ack) {
        ack({ ok: true, running: true, session_id: sessionId, buffered_events: bufferedEvents });
      }
    });
    act(() => { mockSocket._handlers.connect(); });
    mockSocket.emit.mockClear();
  }
  beforeEach(() => {
    resetMockSocket();
    io.mockClear();
    // The module-level socket registry persists across a file's tests; clear it so a
    // socket registered in one test is never reused by the next.
    __resetUnifiedSocketRegistry();
  });

  // =============================================
  // Every view's newest page loads in the background (Brett, 2026-11-19):
  // every ACP project's view asks what is running, with its newest page, so
  // it is ready before it is visited - and once in, it stays.
  // =============================================

  describe('every view loads its newest page, once', () => {
    const joins = () => mockSocket.emit.mock.calls.filter(c => c[0] === 'unified:join-project').map(c => c[1]);
    const answer = (events) => mockSocket.emit.mockImplementation((event, data, ack) => {
      if (event === 'unified:join-project' && ack) ack({ ok: true, running: true, session_id: RUNNING_ID, buffered_events: data.with_history ? events : [] });
    });
    const history = [{ id: 'h1', type: 'text', role: 'assistant', text_content: 'Earlier reply' }];
    // The answer below must not outlive these tests.
    afterEach(() => mockSocket.emit.mockReset());

    it('a view not on screen asks with the history: its newest page arrives as history, with the status', () => {
      answer(history);
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot' }));
      expect(result.current.status_known).toBe(false);
      act(() => { mockSocket._handlers.connect(); });
      expect(joins()).toEqual([{ project_id: 'p1', session_type: 'copilot', with_history: true }]);
      expect(result.current.status_known).toBe(true);
      expect(result.current.messages.map(m => [m.id, m.is_history])).toEqual([['h1', true]]);
    });

    it('loaded once, it asks for nothing more as it is shown, hidden and shown again; a reconnect asks again, with the history', () => {
      answer(history);
      // shown: what a view on screen used to pass (wants_history), which asked again; nothing does now.
      const { result, rerender } = renderHook(({ shown }) => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot', wants_history: shown }), { initialProps: { shown: false } });
      act(() => { mockSocket._handlers.connect(); });
      rerender({ shown: true });
      rerender({ shown: false });
      rerender({ shown: true });
      expect(joins()).toHaveLength(1);
      expect(result.current.messages.map(m => m.id)).toEqual(['h1']);
      act(() => { mockSocket._handlers.connect(); });
      expect(joins().map(j => j.with_history)).toEqual([true, true]);
    });
  });

  // =============================================
  // Connection
  // =============================================

  describe('connection', () => {
    it('should connect to /unified namespace on mount', () => {
      renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      expect(io).toHaveBeenCalledWith(
        'http://localhost:3001/unified',
        expect.objectContaining({
          transports: ['websocket', 'polling']
        })
      );
    });

    it('should not connect if autoConnect is false', () => {
      renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot',
        autoConnect: false
      }));

      expect(io).not.toHaveBeenCalled();
    });

    it('should set state to connected on socket connect', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers.connect();
      });

      expect(result.current.sessionState).toBe('connected');
      expect(result.current.error).toBeNull();
    });

    it('should set state to disconnected on socket disconnect', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers.connect();
      });
      act(() => {
        mockSocket._handlers.disconnect();
      });

      expect(result.current.sessionState).toBe('disconnected');
    });

    it('should set error on connect_error', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers.connect_error(new Error('refused'));
      });

      expect(result.current.error).toContain('refused');
      expect(result.current.sessionState).toBe('disconnected');
    });

    // Unmount tears the socket down — but DEFERRED one macrotask so a StrictMode
    // remount can reclaim it (see the StrictMode dedup fence below). With no remount,
    // the pending dispose closes the socket.
    it('should disconnect on unmount (after the deferred teardown fires)', () => {
      jest.useFakeTimers();
      try {
        const { unmount } = renderHook(() => useUnifiedSession({
          serverUrl: 'http://localhost:3001',
          session_id: 's1'
        }));

        unmount();
        act(() => { jest.runOnlyPendingTimers(); });

        expect(mockSocket.disconnect).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    // ============================================================================
    // STRICTMODE / HMR SOCKET DEDUP FENCE (module registry)
    // ============================================================================
    // A StrictMode double-mount (mount → unmount → mount) — and Vite HMR — must NOT
    // open a SECOND /unified socket for the same session. Two live sockets in the
    // same room both fan the server's streamed phrases into the announcer, so the
    // screen-reader user hears every phrase twice ("the same thing over and over").
    // connect() must REUSE the socket the first mount parked in the module registry.
    // Without the registry + deferred-teardown hardening this fails: the transient
    // unmount hard-disconnects the first socket and the remount opens a duplicate
    // (io called twice, disconnect called).
    it('a mount → unmount → remount for the same sessionId reuses the ONE socket (no duplicate)', () => {
      const opts = { serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot' };

      const first = renderHook(() => useUnifiedSession(opts));
      expect(io).toHaveBeenCalledTimes(1);

      // StrictMode tears the first mount down, then immediately remounts the SAME
      // hook. The remount runs synchronously — before the deferred teardown fires —
      // so it reclaims the live socket instead of opening a duplicate.
      first.unmount();
      const second = renderHook(() => useUnifiedSession(opts));

      // No duplicate socket was created …
      expect(io).toHaveBeenCalledTimes(1);
      // … and the live socket was never torn down across the blip.
      expect(mockSocket.disconnect).not.toHaveBeenCalled();

      second.unmount();
    });

    // ============================================================================
    // AGENT-SWITCH REMOUNT FENCE (v0.7.6, measured from Brett's server log)
    // ============================================================================
    // Switching a project's agent (Grok → Codex) remounts the session view — that
    // is what projectViewKey buys us. But the socket pool is keyed on
    // serverUrl + projectId, and projectId does NOT change when the agent does,
    // so the remount ADOPTS the still-connected socket and socket.on('connect')
    // never fires again. join-project used to live inside that connect handler,
    // so the new view asked the server nothing and sat there forever: the log
    // showed the old session stopped and the config written, then silence.
    //
    // The reuse path must ask on its own. Note the sessionType in the payload —
    // it must be the NEW agent, or the server would hand back the old one's
    // session and we are right back to the stall.
    it('a remount with a DIFFERENT sessionType re-asks join-project on the reused socket', () => {
      const base = { serverUrl: 'http://localhost:3001', project_id: 'p1' };

      const first = renderHook(() => useUnifiedSession({ ...base, session_type: 'grok' }));
      expect(io).toHaveBeenCalledTimes(1);
      act(() => { mockSocket._handlers.connect(); });
      mockSocket.emit.mockClear();

      // The agent changed → the view unmounts and remounts under a new key.
      first.unmount();
      const second = renderHook(() => useUnifiedSession({ ...base, session_type: 'codex' }));

      // Same socket (no duplicate, no doubled announcements) …
      expect(io).toHaveBeenCalledTimes(1);
      // … and it asked anyway, as the agent it is NOW.
      expect(mockSocket.emit).toHaveBeenCalledWith(
        'unified:join-project',
        { project_id: 'p1', session_type: 'codex', with_history: true },
        expect.any(Function)
      );

      second.unmount();
    });

    // The adopted socket is ALREADY connected, so 'connect' never fires for the new
    // instance — it must reach 'connected' anyway. This one value is what made the
    // agent switch look like a hang: while it says 'disconnected' the Send button is
    // disabled, the resume probe is skipped, and the error-announce path stays muted,
    // so the view cannot even report why it is doing nothing.
    it('a remount onto a live pooled socket reaches connected (Send is not left disabled)', () => {
      const base = { serverUrl: 'http://localhost:3001', project_id: 'p1' };

      const first = renderHook(() => useUnifiedSession({ ...base, session_type: 'grok' }));
      act(() => { mockSocket._handlers.connect(); });

      first.unmount();
      const second = renderHook(() => useUnifiedSession({ ...base, session_type: 'codex' }));

      expect(second.result.current.sessionState).toBe('connected');

      second.unmount();
    });

    // THE OTHER HALF OF THE SAME BUG: the adopted socket kept the handlers the
    // PREVIOUS mount installed, which closed over the unmounted instance's setters.
    // React silently ignores setState on an unmounted component, so every reply for
    // the new agent vanished — no transcript, no speech, no error. A key change is a
    // delete + create (new fiber, new refs, new setters), NOT a StrictMode re-invoke,
    // so the handlers must be re-wired onto the socket we adopt.
    it('server events after the remount land in the NEW instance, not the dead one', () => {
      const base = { serverUrl: 'http://localhost:3001', project_id: 'p1' };

      const first = renderHook(() => useUnifiedSession({ ...base, session_type: 'grok' }));
      act(() => { mockSocket._handlers.connect(); });

      first.unmount();
      const second = renderHook(() => useUnifiedSession({ ...base, session_type: 'codex' }));

      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'codex-1',
          type: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'text',
          text_content: 'Reply from the agent we switched TO',
          metadata: { source: 'copilot-cli' }
        });
      });

      expect(second.result.current.messages).toHaveLength(1);
      expect(second.result.current.messages[0].text_content).toBe('Reply from the agent we switched TO');
      // The dead instance must not have received it either.
      expect(first.result.current.messages).toHaveLength(0);

      second.unmount();
    });

    // Re-wiring an adopted socket means re-subscribing to the shared socket.io
    // Manager — so the PREVIOUS subscription has to be released, or the subscriber
    // count in services/socketConnection.js can never fall back to zero and the real
    // Manager listeners are never removed. One more permanent subscriber per agent
    // switch. Caught in review of the fix itself, so it is fenced here.
    it('switching agents repeatedly does not leak shared-Manager subscriptions', () => {
      jest.useFakeTimers();
      try {
        const base = { serverUrl: 'http://localhost:3001', project_id: 'p1' };

        let view = renderHook(() => useUnifiedSession({ ...base, session_type: 'grok' }));
        act(() => { mockSocket._handlers.connect(); });

        for (const agent of ['codex', 'copilot', 'grok', 'codex']) {
          view.unmount();
          view = renderHook(() => useUnifiedSession({ ...base, session_type: agent }));
        }

        // Final teardown with no remount: the deferred dispose runs for real.
        view.unmount();
        act(() => { jest.runOnlyPendingTimers(); });

        // Balanced. If any switch had subscribed without releasing, the set would
        // still hold the orphans, size would never hit 0, and off() would never run.
        expect(mockSocket.io.off).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    // AWAY OVERNIGHT (Brett, 2026-10-31): Server-C showed a Codex session far behind
    // until a page refresh. History was restored only into an EMPTY view, so on a
    // reconnect everything said while the socket was down never arrived.
    it('a reconnect replaces what is shown with the server copy', () => {
      const { result, unmount } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex'
      }));
      const before = [{ id: 'e1', text_content: 'before the night' }];
      connectWithRunningSession(RUNNING_ID, before);
      expect(result.current.messages.map(m => m.text_content)).toEqual(['before the night']);

      act(() => { mockSocket._handlers.disconnect('transport close'); });
      connectWithRunningSession(RUNNING_ID, [...before, { id: 'e2', text_content: 'said overnight' }]);

      expect(result.current.messages.map(m => m.text_content)).toEqual(['before the night', 'said overnight']);
      expect(result.current.messages.every(m => m.is_history)).toBe(true);
      unmount();
    });

    // The same reuse path must NOT ask over a socket that is down — the emit would
    // be silently buffered by socket.io and the real ask happens on 'connect'.
    it('does NOT ask over a pooled socket that is not connected', () => {
      const base = { serverUrl: 'http://localhost:3001', project_id: 'p1' };

      const first = renderHook(() => useUnifiedSession({ ...base, session_type: 'grok' }));
      mockSocket.emit.mockClear();
      mockSocket.connected = false;

      first.unmount();
      renderHook(() => useUnifiedSession({ ...base, session_type: 'codex' }));

      expect(mockSocket.emit).not.toHaveBeenCalledWith(
        'unified:join-project',
        expect.anything(),
        expect.anything()
      );
    });

    // A user "Disconnect" is a REAL teardown, not a StrictMode blip: it must fully
    // close the socket and NOT be reclaimed by a later mount for the same session.
    it('an intentional disconnect() fully tears the socket down (a later mount opens a fresh one)', () => {
      const opts = { serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot' };

      const { result, unmount } = renderHook(() => useUnifiedSession(opts));
      expect(io).toHaveBeenCalledTimes(1);

      act(() => { result.current.disconnect(); });
      expect(mockSocket.disconnect).toHaveBeenCalled(); // real, immediate teardown (closed, then released for good)
      unmount();

      // A brand-new mount for the same session must NOT adopt the user-disconnected
      // socket — it opens a fresh one.
      renderHook(() => useUnifiedSession(opts));
      expect(io).toHaveBeenCalledTimes(2);
    });

    // TEARDOWN GUARD FENCE (2026-07-15, research 010 F-4/R-6): connect() must
    // never stack a second socket + handler set — two live sockets in the same
    // room process every event twice (doubled transcript AND announcements).
    it('repeat connect() while the socket is live reuses it (no second socket)', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      expect(io).toHaveBeenCalledTimes(1);

      act(() => {
        result.current.connect(); // e.g. a Reconnect click while still connected
      });

      expect(io).toHaveBeenCalledTimes(1);
      expect(mockSocket.disconnect).not.toHaveBeenCalled();
    });

    it('repeat connect() on a dead socket tears the old one down before creating a new one', () => {
      mockSocket.removeAllListeners = jest.fn();
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Old socket lost its connection (auto-reconnect exhausted / server gone)
      mockSocket.connected = false;

      act(() => {
        result.current.connect();
      });

      // Old socket fully torn down, exactly one replacement created
      expect(mockSocket.removeAllListeners).toHaveBeenCalled();
      expect(mockSocket.disconnect).toHaveBeenCalled();
      expect(io).toHaveBeenCalledTimes(2);
    });
  });

  // =============================================
  // Session lifecycle
  // =============================================

  describe('startSession', () => {
    it('should emit start-session and resolve on ok', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Mock emit to call the ack callback. startSession() with no `resume`
      // first probes unified:check-resumable, so that must ack too.
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:check-resumable' && ack) {
          ack({ resumable: false });
        }
        if (event === 'unified:start-session' && ack) {
          ack({ ok: true, acp_session_id: 'acp-1' });
        }
      });

      let response;
      await act(async () => {
        response = await result.current.startSession();
      });

      expect(response.ok).toBe(true);
      expect(result.current.sessionState).toBe('ready');
      // The project is all the client names: the server takes the folder, the
      // agent and the launch settings from the project itself.
      expect(mockSocket.emit).toHaveBeenCalledWith('unified:check-resumable', { project_id: 'p1' }, expect.any(Function));
      expect(mockSocket.emit).toHaveBeenCalledWith('unified:start-session', { project_id: 'p1', resume: false }, expect.any(Function));
    });

    // rc20 (Laptop rc19): another Clarity server on the machine runs the
    // folder. A fact, not an error: back to idle, no error banner, and the
    // rejection carries who runs it, for the view to say and give the text back.
    it('a start refused as in use elsewhere: idle, no error, and the rejection says who', async () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }));
      const who = { project: 'RecipeBook', role: 'test', port: 3009, server_name: null };
      const sentence = 'RecipeBook is already running on Clarity test, port 3009. Stop it there first, or use it there.';
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && ack) ack({ session_id: null, error: sentence, in_use_elsewhere: who });
      });
      let refused;
      await act(async () => { refused = await result.current.startSession({ resume: true }).catch(e => e); });
      expect(refused.message).toBe(sentence);
      expect(refused.in_use_elsewhere).toEqual(who);
      expect(result.current.error).toBeFalsy();
      expect(result.current.sessionState).toBe('connected');   // nothing running: the idle view's projection
    });

    it('should set sessionState to starting before emit completes', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Mock emit to NOT call the start-session ack immediately — capture it.
      // The check-resumable probe must ack synchronously so doStart is reached.
      let ackCallback;
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:check-resumable' && ack) {
          ack({ resumable: false });
        }
        if (event === 'unified:start-session') {
          ackCallback = ack;
        }
      });

      // Start session but don't await — check intermediate state
      let startPromise;
      act(() => {
        startPromise = result.current.startSession();
      });

      // Before ack, state should be 'starting'
      expect(result.current.sessionState).toBe('starting');

      // Now resolve
      await act(async () => {
        ackCallback({ ok: true });
        await startPromise;
      });

      expect(result.current.sessionState).toBe('ready');
    });

    it('should reject if socket not connected', async () => {
      mockSocket.connected = false;

      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      await act(async () => {
        await expect(result.current.startSession()).rejects.toThrow('not connected');
      });
    });

    // BUG FIX FENCE (2026-07-15): a failed start used to leave sessionState
    // stuck on 'starting' forever, wedging every later stop/start decision
    // (part of the "stop → restart → already started" incident).
    it('should reset sessionState to connected when the start ack reports failure', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:check-resumable' && ack) {
          ack({ resumable: false });
        }
        if (event === 'unified:start-session' && ack) {
          ack({ ok: false, error: 'Session s1 already exists' });
        }
      });

      await act(async () => {
        await expect(result.current.startSession()).rejects.toThrow('already exists');
      });

      expect(result.current.sessionState).toBe('connected');
      expect(result.current.error).toContain('already exists');
    });
  });

  // =============================================
  // Sending messages
  // =============================================

  describe('sendMessage', () => {
    // A view that lost the name of its running session (2026-12-18: sent
    // with session_id null, "session_id and prompt are required") asks for it
    // rather than starting - a start would replace the running session.
    it('joinRunning adopts the running session\'s name, and says when nothing runs', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'plugin-agent'
      }));
      mockSocket.emitWithAck = jest.fn(async () => ({ ok: true, running: false, session_id: null }));
      await act(async () => { await expect(result.current.joinRunning()).resolves.toBe(false); });
      expect(result.current.session_id).toBe(null);

      mockSocket.emitWithAck = jest.fn(async () => ({ ok: true, running: true, session_id: 'plugin-agent-1' }));
      await act(async () => { await expect(result.current.joinRunning()).resolves.toBe(true); });
      expect(mockSocket.emitWithAck).toHaveBeenCalledWith('unified:join-project', { project_id: 'p1', session_type: 'plugin-agent' });
      expect(result.current.session_id).toBe('plugin-agent-1');
      delete mockSocket.emitWithAck;
    });
    // CHANGED in WP4: the sender adds nothing itself and starts no turn. The
    // ack only says the server accepted the prompt; the prompt is shown when
    // the server sends it back, and the turn runs on 'unified:working' - the
    // same code every other device runs.
    it('emits send-message and resolves on acceptance, adding nothing and starting no turn', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:send-message' && ack) {
          ack({ ok: true });
        }
      });

      await act(async () => {
        await expect(result.current.sendMessage('Hello')).resolves.toEqual({ ok: true });
      });

      expect(mockSocket.emit).toHaveBeenCalledWith('unified:send-message', { session_id: null, prompt: 'Hello', client_message_id: expect.any(String) }, expect.any(Function));
      expect(result.current.messages).toHaveLength(0);
      expect(result.current.isStreaming).toBe(false);
    });

    it('shows the prompt the server sends back, from this device or another, the same way', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      const prompt = {
        id: 'user-1', type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text',
        message_type: 'USER:user_text', content: 'Hello', text_content: 'Hello', metadata: { source: 'user' }
      };
      act(() => { mockSocket._handlers['unified:message'](prompt); });
      // The same prompt again (a reconnect race) is one line, not two.
      act(() => { mockSocket._handlers['unified:message'](prompt); });
      // The same words sent again later ARE a new prompt.
      act(() => { mockSocket._handlers['unified:message']({ ...prompt, id: 'user-2', metadata: { source: 'user', queued: true } }); });

      expect(result.current.messages.map(m => [m.id, m.text_content, !!m.metadata.queued])).toEqual([
        ['user-1', 'Hello', false],
        ['user-2', 'Hello', true]
      ]);
    });

    // NEW in WP4 (Brett, GATE L1): "sent" when the agent has the prompt - on the
    // device that sent it, once; never on another device.
    describe('"sent"', () => {
      const echo = (clientId, extra = {}) => ({
        id: 'user-1', type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text',
        message_type: 'USER:user_text', content: 'Hello', text_content: 'Hello',
        metadata: { source: 'user', ...(clientId ? { client_message_id: clientId } : {}), ...extra }
      });
      function mount() {
        const onPromptSent = jest.fn();
        const { result } = renderHook(() => useUnifiedSession({
          serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot', onPromptSent
        }));
        mockSocket.emit.mockImplementation((event, data, ack) => { if (event === 'unified:send-message' && ack) ack({ ok: true }); });
        return { result, onPromptSent };
      }
      const sentId = () => mockSocket.emit.mock.calls.find(c => c[0] === 'unified:send-message')[1].client_message_id;

      it('the sender: once, when the server sends its prompt back', async () => {
        const { result, onPromptSent } = mount();
        await act(async () => { await result.current.sendMessage('Hello'); });
        const id = sentId();
        expect(typeof id).toBe('string');
        expect(onPromptSent).not.toHaveBeenCalled();   // accepted is not yet "sent"
        act(() => { mockSocket._handlers['unified:message'](echo(id)); });
        act(() => { mockSocket._handlers['unified:message'](echo(id)); });
        expect(onPromptSent).toHaveBeenCalledTimes(1);
      });

      it('a queued prompt: nothing when it comes back queued, "sent" when its turn starts, one line', async () => {
        const { result, onPromptSent } = mount();
        await act(async () => { await result.current.sendMessage('Hello'); });
        const id = sentId();
        act(() => { mockSocket._handlers['unified:message'](echo(id, { queued: true })); });
        expect(onPromptSent).not.toHaveBeenCalled();
        act(() => { mockSocket._handlers['unified:message'](echo(id)); });
        expect(onPromptSent).toHaveBeenCalledTimes(1);
        expect(result.current.messages).toHaveLength(1);
        expect(result.current.messages[0].metadata.queued).toBeUndefined();
      });

      it('it comes with what arrived before it and is not drawn yet - never what was drawn, or cleared', async () => {
        const { result, onPromptSent } = mount();
        const end = (id) => ({ id, type: 'session_result', primary_category: 'SESSION', secondary_type: 'session_result', content: 'Done.', metadata: {} });
        const given = () => onPromptSent.mock.calls.pop()[0].map(m => m.id);
        const send = async () => {
          mockSocket.emit.mockClear();
          await act(async () => { await result.current.sendMessage('Hello'); });
          return sentId();
        };
        const first = await send();
        act(() => { mockSocket._handlers['unified:message'](end('drawn')); });
        act(() => {
          mockSocket._handlers['unified:message'](end('waiting'));
          mockSocket._handlers['unified:message'](echo(first));
        });
        expect(given()).toEqual(['waiting', 'user-1']);
        const second = await send();
        act(() => {
          mockSocket._handlers['unified:message'](end('cleared'));
          result.current.clearMessages();
          mockSocket._handlers['unified:message']({ ...echo(second), id: 'user-2' });
        });
        expect(given()).toEqual(['user-2']);
      });

      it('another device: shows the prompt and says nothing', () => {
        const { result, onPromptSent } = mount();
        act(() => { mockSocket._handlers['unified:message'](echo('c-someone-else')); });
        act(() => { mockSocket._handlers['unified:message']({ ...echo(null), id: 'user-2' }); });
        expect(result.current.messages).toHaveLength(2);
        expect(onPromptSent).not.toHaveBeenCalled();
      });
    });

    it('a send the server refuses rejects and sets the error (said once, by the banner)', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:send-message' && ack) ack({ session_id: 's', error: 'Session s not found', type: 'prompt' });
      });

      await act(async () => {
        await expect(result.current.sendMessage('Hello')).rejects.toThrow('Session s not found');
      });
      expect(result.current.error).toBe('Session s not found');
    });

    it('should not show the same user message twice when agent echoes user_message_chunk', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:send-message' && ack) {
          // The server's own copy of the accepted prompt (WP4: shown from here).
          mockSocket._handlers['unified:message']?.({
            id: 'user-1', type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text',
            message_type: 'USER:user_text', content: 'Hello', text_content: 'Hello', metadata: { source: 'user' }
          });
          // Agent echo of the same user text (Grok ACP user_message_chunk)
          mockSocket._handlers['unified:message']?.({
            id: 'echo-1',
            type: 'user',
            role: 'user',
            primary_category: 'USER',
            secondary_type: 'user_text',
            message_type: 'USER:user_text',
            content: 'Hello',
            text_content: 'Hello',
            metadata: { source: 'grok-cli' }
          });
          ack({ ok: true, stop_reason: 'end_turn' });
        }
      });

      await act(async () => {
        await result.current.sendMessage('Hello');
      });

      const userMsgs = result.current.messages.filter(
        m => m.secondary_type === 'user_text' || m.message_type === 'USER:user_text'
      );
      expect(userMsgs).toHaveLength(1);
      expect(userMsgs[0].text_content).toBe('Hello');
    });
  });

  // =============================================
  // Streaming events
  // =============================================

  describe('streaming events', () => {
    it('should accumulate delta messages into streamingContent', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'chunk-1',
          content: 'Hello',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.messages).toHaveLength(0); // Not added to messages
      expect(result.current.streamingContent).toBe('Hello');
      expect(result.current.streamingMessageId).toBeTruthy();
    });

    it('should accumulate multiple deltas into one streamingContent', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-text',
          content: 'Hello',
          metadata: { is_delta: true }
        });
      });
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-text',
          content: ' world',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.messages).toHaveLength(0);
      expect(result.current.streamingContent).toBe('Hello world');
    });

    it('should add non-delta messages directly to messages array', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'tool-1',
          type: 'tool_call',
          primary_category: 'TOOL',
          secondary_type: 'tool_call',
          text_content: 'Read file',
          metadata: { source: 'copilot-cli' }
        });
      });

      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0].text_content).toBe('Read file');
    });

    it('should finalize streaming content when non-delta arrives', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Stream some text
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-text',
          content: 'Hello world',
          primary_category: 'ASSISTANT',
          secondary_type: 'assistant_text',
          message_type: 'ASSISTANT:assistant_text',
          type: 'text',
          role: 'assistant',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.streamingContent).toBe('Hello world');

      // CHANGED in WP4: the server closes the stream before a whole event -
      // its last piece (is_final) - and that is what closes it here.
      act(() => {
        mockSocket._handlers['unified:message']({
          content: 'Hello world',
          primary_category: 'ASSISTANT',
          secondary_type: 'assistant_text',
          message_type: 'ASSISTANT:assistant_text',
          type: 'text',
          role: 'assistant',
          metadata: { is_final: true }
        });
      });
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'tool-1',
          type: 'tool_call',
          text_content: 'Read file',
          metadata: { source: 'copilot-cli' }
        });
      });

      // Streaming should be cleared
      expect(result.current.streamingContent).toBe('');
      expect(result.current.streamingMessageId).toBeNull();

      // Messages: finalized text + tool call
      expect(result.current.messages).toHaveLength(2);
      expect(result.current.messages[0].content).toBe('Hello world');
      expect(result.current.messages[0].primary_category).toBe('ASSISTANT');
      expect(result.current.messages[0].secondary_type).toBe('assistant_text');
      expect(result.current.messages[0].message_type).toBe('ASSISTANT:assistant_text');
      expect(result.current.messages[1].text_content).toBe('Read file');
    });

    it('should handle session-ended and reset sessionState to connected', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:session-ended']({
          stop_reason: 'stopped'
        });
      });

      expect(result.current.isStreaming).toBe(false);
      expect(result.current.sessionState).toBe('connected');
    });

    it('should finalize streaming on session-ended', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Stream some text
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-text',
          content: 'Partial response',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.streamingContent).toBe('Partial response');

      // Session ends
      act(() => {
        mockSocket._handlers['unified:session-ended']({
          stop_reason: 'stopped'
        });
      });

      // Streaming finalized into messages
      expect(result.current.streamingContent).toBe('');
      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0].content).toBe('Partial response');
    });

    it('should set error on crash', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:session-ended']({
          stop_reason: 'crashed'
        });
      });

      expect(result.current.error).toContain('crashed');
      expect(result.current.sessionState).toBe('connected');
    });

    it('should finalize thinking stream and start text stream on type transition', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Stream thinking chunks
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-thought',
          content: 'Let me ',
          type: 'thinking',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'thinking',
          message_type: 'ASSISTANT:thinking',
          metadata: { is_delta: true }
        });
      });
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-thought',
          content: 'analyze...',
          type: 'thinking',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'thinking',
          message_type: 'ASSISTANT:thinking',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.streamingContent).toBe('Let me analyze...');

      // CHANGED in WP4: a change of kind is closed by the server, which sends
      // the thought's last piece (whole, is_final) before the first text chunk.
      act(() => {
        mockSocket._handlers['unified:message']({
          content: 'Let me analyze...',
          type: 'thinking',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'thinking',
          message_type: 'ASSISTANT:thinking',
          metadata: { is_final: true }
        });
      });
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-text',
          content: 'The answer is 42.',
          type: 'text',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'assistant_text',
          message_type: 'ASSISTANT:assistant_text',
          metadata: { is_delta: true }
        });
      });

      // Thinking should be finalized as a thinking message
      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0].content).toBe('Let me analyze...');
      expect(result.current.messages[0].primary_category).toBe('ASSISTANT');
      expect(result.current.messages[0].secondary_type).toBe('thinking');
      expect(result.current.messages[0].message_type).toBe('ASSISTANT:thinking');
      expect(result.current.messages[0].type).toBe('thinking');

      // Text is now streaming
      expect(result.current.streamingContent).toBe('The answer is 42.');
    });

    it('should track streamingType for current streaming content', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Stream thinking
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-thought',
          content: 'Thinking...',
          type: 'thinking',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'thinking',
          message_type: 'ASSISTANT:thinking',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.streamingType).toBe('ASSISTANT:thinking');

      // CHANGED in WP4: the server closes the thought (is_final), then text streams.
      act(() => {
        mockSocket._handlers['unified:message']({
          content: 'Thinking...',
          type: 'thinking',
          primary_category: 'ASSISTANT',
          secondary_type: 'thinking',
          message_type: 'ASSISTANT:thinking',
          metadata: { is_final: true }
        });
      });
      expect(result.current.streamingType).toBeNull();
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-text',
          content: 'Result',
          type: 'text',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'assistant_text',
          message_type: 'ASSISTANT:assistant_text',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.streamingType).toBe('ASSISTANT:assistant_text');
    });

    it('should finalize with correct type on session-ended', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // Stream thinking content
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-thought',
          content: 'Partial thought',
          type: 'thinking',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'thinking',
          message_type: 'ASSISTANT:thinking',
          metadata: { is_delta: true }
        });
      });

      // Session ends
      act(() => {
        mockSocket._handlers['unified:session-ended']({ stop_reason: 'stopped' });
      });

      // Should finalize as thinking, not assistant_text
      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0].primary_category).toBe('ASSISTANT');
      expect(result.current.messages[0].secondary_type).toBe('thinking');
      expect(result.current.messages[0].message_type).toBe('ASSISTANT:thinking');
      expect(result.current.messages[0].content).toBe('Partial thought');
    });

    it('should set error on unified:error', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:error']({
          error: 'Something broke'
        });
      });

      expect(result.current.error).toBe('Something broke');
      expect(result.current.turnError).toBeNull();
      expect(result.current.isStreaming).toBe(false);
    });

    // NEW in WP4: the server's machine tells a failed turn ('prompt': back to
    // ready) from a broken session (ended, told by session-ended). A failed
    // turn is said and shown, but leaves a live session's status alone.
    it("a 'prompt' error is a turn error: the session is not in error, and the next message clears it", () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:error']({ session_id: 's', error: 'RPC error -32603: failed', type: 'prompt' });
      });
      expect(result.current.turnError).toBe('RPC error -32603: failed');
      expect(result.current.error).toBeNull();

      act(() => {
        mockSocket._handlers['unified:message']({ id: 'u', primary_category: 'USER', secondary_type: 'user_text', content: 'next', text_content: 'next', metadata: { source: 'user' } });
      });
      expect(result.current.turnError).toBeNull();
    });
  });

  // =============================================
  // THE SERVER CLOSES EVERY STREAM (WP4). It sends the last piece of every
  // streamed message (is_final) as the message ends - on a change of kind, on
  // a whole event, at the end of a turn, and when a turn fails - and a chunk
  // outside a turn arrives whole. This hook closes a stream on that and on
  // nothing else: no watchdog timer, no pulse count, no error, no ack.
  // These replace the 2026-07 "single close on terminal paths" tests, whose
  // closers (error, ack, orphan watchdog, a whole event) are gone.
  // =============================================

  describe('the server closes every stream', () => {
    const text = { type: 'text', role: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'assistant_text', message_type: 'ASSISTANT:assistant_text' };
    function sendDelta(content) {
      act(() => { mockSocket._handlers['unified:message']({ id: 'srv-text', ...text, content, metadata: { is_delta: true } }); });
    }
    function sendFinal(content) {
      act(() => { mockSocket._handlers['unified:message']({ ...text, id: `final-${content.length}`, content, text_content: content, metadata: { is_final: true } }); });
    }
    function setup() {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      const announcer = jest.fn();
      act(() => { result.current.registerStreamingAnnouncer(announcer); });
      return { result, announcer };
    }

    it('a failed turn: its last piece, then working:false, then the error - the reply is one message and the next is its own', () => {
      const { result } = setup();
      connectWithRunningSession();
      act(() => { mockSocket._handlers['unified:working']({ working: true }); });
      sendDelta('Trying that n');
      sendDelta('ow.');
      sendFinal('Trying that now.');
      act(() => { mockSocket._handlers['unified:working']({ working: false }); });
      act(() => { mockSocket._handlers['unified:error']({ error: 'RPC error -32603: failed', type: 'prompt' }); });

      expect(result.current.messages.map(m => m.content)).toEqual(['Trying that now.']);
      expect(result.current.streamingMessageId).toBeNull();
      expect(result.current.isStreaming).toBe(false);
      // The session lives on: Ready, with the failure as a turn error only.
      expect(result.current.sessionState).toBe('ready');
      expect(result.current.error).toBeNull();
      expect(result.current.turnError).toBe('RPC error -32603: failed');

      // The next reply is not glued onto the failed one.
      sendDelta('This reply comes slowly.');
      expect(result.current.streamingContent).toBe('This reply comes slowly.');
    });

    it('an error by itself neither closes a stream nor ends a turn - the server does both', () => {
      const { result } = setup();
      act(() => { mockSocket._handlers['unified:working']({ working: true }); });
      sendDelta('Partial reply');
      act(() => { mockSocket._handlers['unified:error']({ error: 'boom', type: 'prompt' }); });

      expect(result.current.streamingContent).toBe('Partial reply');
      expect(result.current.isStreaming).toBe(true);
    });

    it('a chunk after the turn arrives whole: shown and said at once, nothing left open', () => {
      const { result, announcer } = setup();
      sendFinal('One more thi');
      sendFinal('ng, after the end.');

      expect(result.current.streamingMessageId).toBeNull();
      expect(result.current.messages.map(m => [m.content, m.wasStreamed])).toEqual([
        ['One more thi', true],
        ['ng, after the end.', true]
      ]);
      expect(announcer.mock.calls.map(c => c[0])).toEqual(['One more thi', 'ng, after the end.']);
    });

    // "the grok reload is really screwed, I get words at a time" (Brett, 2026-11-19):
    // the photo-sorter reply Grok sent unasked, as the server now sends it - the
    // real tokens as one stream, closed by its last piece when Grok ends its turn.
    it('a reply the agent sends unasked (photo-sorter) is one row, and each word of it is said once', () => {
      const fs = require('fs');
      const path = require('path');
      const capture = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', 'clarity-server', 'tests', 'fixtures', 'grok-unasked-tokens.json'), 'utf8'));
      const tokens = capture.events.filter(e => e.secondary_type === 'assistant_text').map(e => e.content);
      const reply = tokens.join('');
      const { result, announcer } = setup();

      for (const t of tokens) sendDelta(t);       // no turn is working
      expect(result.current.messages).toHaveLength(0);
      expect(result.current.streamingContent).toBe(reply);
      sendFinal(reply);

      expect(result.current.messages.map(m => m.content)).toEqual([reply]);
      expect(result.current.streamingMessageId).toBeNull();
      const said = announcer.mock.calls.map(c => c[0]);
      expect(said.length).toBeLessThan(5);         // phrases, not words
      const words = (s) => s.replace(/\s+/g, ' ').trim();
      expect(words(said.join(' '))).toBe(words(reply));
    });

    it('no timer closes a stream: one stays open, however long, until its last piece', () => {
      jest.useFakeTimers();
      try {
        const { result } = setup();
        sendDelta('Still writing');
        act(() => { jest.advanceTimersByTime(10 * 60 * 1000); });
        expect(result.current.streamingContent).toBe('Still writing');
        expect(result.current.messages).toHaveLength(0);

        sendFinal('Still writing');
        expect(result.current.streamingMessageId).toBeNull();
        expect(result.current.messages.map(m => m.content)).toEqual(['Still writing']);
      } finally {
        jest.useRealTimers();
      }
    });

    // Brett, 2026-11-19: on a reply as it streamed, the next arrow key after it
    // finished went to the TOP of the list - the row it streamed in was keyed
    // `streaming-<ms>`, its last piece came with the server's id, so the row was
    // swapped for a new one and the list's active row named nothing.
    it('a reply keeps ONE id, the server\'s, from its first piece to the message it ends as', () => {
      const { result } = setup();
      const piece = (content, metadata) => act(() => {
        mockSocket._handlers['unified:message']({ ...text, id: 'srv-7', content, text_content: content, metadata });
      });
      piece('Hello ', { is_delta: true });
      expect(result.current.streamingMessageId).toBe('srv-7');
      piece('there.', { is_delta: true });
      expect(result.current.streamingMessageId).toBe('srv-7');
      piece('Hello there.', { is_final: true });
      expect(result.current.streamingMessageId).toBeNull();
      expect(result.current.messages.map(m => [m.id, m.content])).toEqual([['srv-7', 'Hello there.']]);
    });

    it('joined mid-stream (a reconnect): the reply carries on in its own row, from what came before, unsaid', () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot' }));
      const announcer = jest.fn();
      act(() => { result.current.registerStreamingAnnouncer(announcer); });
      connectWithRunningSession(RUNNING_ID, [{ ...text, id: 'srv-7', content: 'Half of a ', text_content: 'Half of a ' }]);
      act(() => { mockSocket._handlers['unified:message']({ ...text, id: 'srv-7', content: 'reply.', metadata: { is_delta: true } }); });
      expect(result.current.streamingContent).toBe('Half of a reply.');
      act(() => { mockSocket._handlers['unified:message']({ ...text, id: 'srv-7', content: 'Half of a reply.', text_content: 'Half of a reply.', metadata: { is_final: true } }); });
      expect(result.current.messages.map(m => [m.id, m.content])).toEqual([['srv-7', 'Half of a reply.']]);
      expect(announcer.mock.calls.map(c => c[0]).join(' ')).not.toMatch(/Half of/);
    });

    it('the last piece closes even a half-open stream (id set, empty content)', () => {
      const { result } = setup();
      sendDelta('');
      expect(result.current.streamingMessageId).toBeTruthy();
      sendFinal('');
      expect(result.current.streamingMessageId).toBeNull();
    });
  });

  // =============================================
  // Incremental streaming announcer (ref-driven, batching-immune)
  // =============================================

  describe('streaming announcer', () => {
    function setup() {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      const announcer = jest.fn();
      act(() => { result.current.registerStreamingAnnouncer(announcer); });
      return { result, announcer };
    }

    function sendDelta(result, content, type = 'text') {
      const secondaryType = type === 'thinking' ? 'thinking' : 'assistant_text';
      act(() => {
        mockSocket._handlers['unified:message']({
          id: `srv-${secondaryType}`,
          content,
          type,
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: secondaryType,
          message_type: `ASSISTANT:${secondaryType}`,
          metadata: { is_delta: true }
        });
      });
    }

    it('should announce a complete phrase as soon as its boundary streams in', () => {
      const { result, announcer } = setup();
      sendDelta(result, 'Hello world. ');
      expect(announcer).toHaveBeenCalledTimes(1);
      expect(announcer.mock.calls[0][0]).toBe('Hello world.');
      // typeInfo carries the streaming type for voice routing
      expect(announcer.mock.calls[0][1].secondary_type).toBe('assistant_text');
    });

    it('should announce phrases incrementally across deltas (batching-immune)', () => {
      const { result, announcer } = setup();
      sendDelta(result, 'Hello world');           // no boundary yet
      expect(announcer).not.toHaveBeenCalled();
      sendDelta(result, '. More text. ');          // two boundaries now complete
      const spoken = announcer.mock.calls.map(c => c[0]);
      expect(spoken).toContain('Hello world.');
      expect(spoken).toContain('More text.');
    });

    it('should flush the un-spoken tail when the stream ends (short reply, no trailing break)', () => {
      const { result, announcer } = setup();
      // No breakpoint mid-stream, so nothing is announced until the stream ends —
      // this is exactly the short/fast reply that used to be silently dropped.
      sendDelta(result, 'A short reply with no terminal mark');
      expect(announcer).not.toHaveBeenCalled();
      act(() => {
        mockSocket._handlers['unified:session-ended']({ stop_reason: 'stopped' });
      });
      expect(announcer).toHaveBeenCalledTimes(1);
      expect(announcer.mock.calls[0][0]).toBe('A short reply with no terminal mark');
    });

    it('should announce a single-shot isFinal message with no preceding deltas', () => {
      const { result, announcer } = setup();
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'final-1',
          content: 'Done.',
          type: 'text',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'assistant_text',
          message_type: 'ASSISTANT:assistant_text',
          metadata: { is_final: true }
        });
      });
      expect(announcer).toHaveBeenCalledTimes(1);
      expect(announcer.mock.calls[0][0]).toBe('Done.');
    });

    // REMOVED in WP4: the 2026-07-16 re-announce fence ("a late isFinal repeats a
    // stream a terminal already closed"). Its premise is gone: no client event
    // closes a stream the server will still close, and the server sends no last
    // piece for a session that has ended (fakeAcpAgent.test.js pins that).

    it('a streamed message whose last piece arrives is read once: phrases, then only the tail', () => {
      const { result, announcer } = setup();
      sendDelta(result, 'The build is green. All suites passed');
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'final-1',
          content: 'The build is green. All suites passed',
          type: 'text',
          role: 'assistant',
          primary_category: 'ASSISTANT',
          secondary_type: 'assistant_text',
          message_type: 'ASSISTANT:assistant_text',
          metadata: { is_final: true }
        });
      });
      expect(announcer.mock.calls.map(c => c[0])).toEqual(['The build is green.', 'All suites passed']);
      expect(result.current.messages.map(m => m.content)).toEqual(['The build is green. All suites passed']);
    });

    // CHANGED in WP4: the server closes the thought (its last piece, is_final)
    // before the text starts; that close speaks the thought's tail.
    it("should flush the thinking tail on the thought's last piece, before the text", () => {
      const { result, announcer } = setup();
      sendDelta(result, 'Considering the options', 'thinking'); // no boundary
      act(() => {
        mockSocket._handlers['unified:message']({
          content: 'Considering the options', type: 'thinking', role: 'assistant',
          primary_category: 'ASSISTANT', secondary_type: 'thinking', message_type: 'ASSISTANT:thinking',
          metadata: { is_final: true }
        });
      });
      sendDelta(result, 'The answer is here. ', 'text');
      const spoken = announcer.mock.calls.map(c => c[0]);
      expect(spoken).toEqual(['Considering the options', 'The answer is here.']);
    });

    it('should eagerly announce long unpunctuated thinking (thought bubbles)', () => {
      const { result, announcer } = setup();
      // No . ! ? — only spaces; must still get announced via eager word-boundary break
      const thought = 'Considering whether to use the existing handler or build a new one for the terminal path and related cases ';
      sendDelta(result, thought, 'thinking');
      const spoken = announcer.mock.calls.map(c => c[0]).join(' ');
      // At least a substantial prefix of the thought should have been spoken
      expect(spoken.length).toBeGreaterThan(20);
      expect(spoken.toLowerCase()).toContain('considering');
    });

    it('should stop announcing after unregister', () => {
      const { result, announcer } = setup();
      act(() => { result.current.unregisterStreamingAnnouncer(); });
      sendDelta(result, 'Should not be spoken. ');
      expect(announcer).not.toHaveBeenCalled();
    });
  });

  // =============================================
  // Sending never reads OLD content aloud (2026-08-05), and never closes the
  // reply that is streaming (WP4).
  // =============================================
  //
  // REPORTED REPEATEDLY (2026-08-05): "I do a send and it should say 'sent' but
  // what I get is older stuff that was read to me long ago". The send closed any
  // still-open stream, and closing spoke its unspoken remainder. CHANGED in WP4:
  // a send touches no stream at all. A stream ends only on the server's last
  // piece, which comes before its turn's end, so no reply is left open to be
  // read out by the next send - and a send during a reply no longer splits it.

  describe('a send never speaks or closes the reply that is streaming', () => {
    function mountConnected() {
      const h = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      connectWithRunningSession();
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:send-message' && ack) ack({ ok: true });
      });
      return h;
    }

    it('speaks nothing on send', async () => {
      const { result } = mountConnected();
      const spoken = [];
      act(() => { result.current.registerStreamingAnnouncer((phrase) => spoken.push(phrase)); });
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'm1', content: 'A reply still being written',
          metadata: { is_delta: true, source: 'copilot-cli' }
        });
      });
      spoken.length = 0;

      await act(async () => { await result.current.sendMessage('a brand new question'); });

      expect(spoken).toHaveLength(0);
    });

    it('leaves the reply streaming as one message, closed by its own last piece', async () => {
      const { result } = mountConnected();
      act(() => {
        mockSocket._handlers['unified:message']({ id: 'm1', content: 'First half, ', metadata: { is_delta: true } });
      });
      await act(async () => { await result.current.sendMessage('a brand new question'); });
      act(() => {
        mockSocket._handlers['unified:message']({ id: 'm2', content: 'second half.', metadata: { is_delta: true } });
      });
      expect(result.current.streamingContent).toBe('First half, second half.');
      expect(result.current.messages).toHaveLength(0);
    });

    it('a normal stream close DOES still speak its tail', () => {
      const { result } = mountConnected();
      const spoken = [];
      act(() => { result.current.registerStreamingAnnouncer((phrase) => spoken.push(phrase)); });

      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'm1', content: 'A finished thought',
          metadata: { is_delta: true, source: 'copilot-cli' }
        });
      });
      // A real end (not a send) must still flush the tail — otherwise the end
      // of every short reply would be silently dropped.
      act(() => {
        mockSocket._handlers['unified:session-ended']({ session_id: RUNNING_ID, stop_reason: 'completed' });
      });

      expect(spoken.join(' ')).toMatch(/A finished thought/);
    });
  });

  // A turn can run for minutes emitting nothing but token pulses. The
  // server used to swallow them, so the browser had no evidence the agent was
  // alive. Pulses now carry context use for the status bar.
  // CHANGED in WP4: they no longer close a bubble (two in a row used to). That
  // was a guess at "the agent finished writing"; the server says it, with the
  // message's last piece.
  describe('quiet-turn activity pulses', () => {
    const streamDelta = (result, content) => act(() => {
      mockSocket._handlers['unified:message']({
        id: `chunk-${content}`,
        content,
        metadata: { is_delta: true }
      });
    });
    const pulse = (sessionId = RUNNING_ID, used = 1000) => act(() => {
      mockSocket._handlers['unified:activity']({
        session_id: sessionId,
        used,
        size: 475000,
        at: new Date().toISOString()
      });
    });
    const mount = () => renderHook(() => useUnifiedSession({
      serverUrl: 'http://localhost:3001',
      project_id: 'p1',
      session_type: 'copilot'
    }));

    it('pulses, however many, never close an open bubble', () => {
      const { result } = mount();
      connectWithRunningSession();
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      streamDelta(result, 'I am finishing checks.');

      pulse();
      pulse();
      pulse();

      expect(result.current.streamingContent).toBe('I am finishing checks.');
      expect(result.current.streamingMessageId).toBeTruthy();
      expect(result.current.messages).toHaveLength(0);
    });

    it('a pulse for a DIFFERENT session is ignored', () => {
      const { result } = mount();
      connectWithRunningSession();
      streamDelta(result, 'ours');

      pulse('copilot-somebody-elses-run');

      expect(result.current.usage).toBeNull();
    });

    it('keeps the last context use after a turn (the status bar), and drops it when the session ends', () => {
      const { result } = mount();
      connectWithRunningSession();
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });

      pulse(RUNNING_ID, 303201);
      expect(result.current.usage).toMatchObject({ used: 303201, size: 475000 });

      // The turn finishes (the server says so): the context it leaves is still the context in use.
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: false }); });
      expect(result.current.isStreaming).toBe(false);
      expect(result.current.usage).toMatchObject({ used: 303201, size: 475000 });

      // The session ends: no context in use any more.
      act(() => {
        mockSocket._handlers['unified:session-ended']({ session_id: RUNNING_ID, stop_reason: 'end_turn' });
      });
      expect(result.current.usage).toBeNull();
    });
  });

  // NEW in WP4: the turn starts and ends on the server's word, for the device
  // that sent the prompt exactly as for any other.
  describe('a turn is the server\'s to start and end', () => {
    const mount = () => renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot' }));

    it('the send ack does not start or end a turn; working:true and working:false do', async () => {
      const { result } = mount();
      connectWithRunningSession();
      let ack;
      mockSocket.emit.mockImplementation((event, data, cb) => { if (event === 'unified:send-message') ack = cb; });

      act(() => { result.current.sendMessage('go'); });
      expect(result.current.isStreaming).toBe(false);
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      expect(result.current.isStreaming).toBe(true);
      expect(result.current.sessionState).toBe('streaming');
      act(() => { ack({ ok: true }); });
      expect(result.current.isStreaming).toBe(true);
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: false }); });
      expect(result.current.isStreaming).toBe(false);
      expect(result.current.sessionState).toBe('ready');
    });

    it('an error does not end the turn either', () => {
      const { result } = mount();
      connectWithRunningSession();
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      act(() => { mockSocket._handlers['unified:error']({ session_id: RUNNING_ID, error: 'boom', type: 'prompt' }); });
      expect(result.current.isStreaming).toBe(true);
    });

    // Issue 151: it said "Compacting" until the whole turn ended.
    it('is compacting while the server says so, and working again after, in the same turn', () => {
      const { result } = mount();
      connectWithRunningSession();
      const compacting = (on, id = RUNNING_ID) => act(() => { mockSocket._handlers['unified:compacting']({ session_id: id, compacting: on }); });
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      compacting(true, 'another-session');
      expect(result.current.isCompacting).toBe(false);
      compacting(true);
      expect(result.current.isCompacting).toBe(true);
      compacting(false);
      expect(result.current.isCompacting).toBe(false);
      expect(result.current.isStreaming).toBe(true);
    });

    it('a page that joins partway through a compaction says so, and one that joins after it does not', () => {
      const { result } = mount();
      const join = (compacting) => {
        mockSocket.emit.mockImplementation((event, data, ack) => {
          if (event === 'unified:join-project' && ack) ack({ ok: true, running: true, session_id: RUNNING_ID, buffered_events: [], working: true, compacting });
        });
        act(() => { mockSocket._handlers.connect(); });
      };
      join(true);
      expect(result.current.isCompacting).toBe(true);
      join(false);
      expect(result.current.isCompacting).toBe(false);
      expect(result.current.isStreaming).toBe(true);
    });

    it('a reconnect that finds the session gone ends the turn it had seen start', () => {
      const { result } = mount();
      connectWithRunningSession();
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:join-project' && ack) ack({ ok: true, running: false, session_id: null });
      });
      act(() => { mockSocket._handlers.connect(); });
      expect(result.current.isStreaming).toBe(false);
    });
  });

  describe('cancelPrompt', () => {
    // CHANGED in WP4: cancel asks the server, and the TURN ends when the server
    // says so (working:false) - not here. (011 RACE-C1 is now taken.)
    it('emits cancel and leaves the turn to the server', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      connectWithRunningSession();
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:cancel' && ack) ack({ ok: true, returned: [] });
      });

      await act(async () => {
        await expect(result.current.cancelPrompt()).resolves.toEqual([]);
      });

      // Addressed by the name the SERVER gave the run.
      expect(mockSocket.emit).toHaveBeenCalledWith('unified:cancel', {
        session_id: RUNNING_ID
      }, expect.any(Function));
      expect(result.current.isStreaming).toBe(true);
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: false }); });
      expect(result.current.isStreaming).toBe(false);
    });

    // THE CASCADE: this client once believed it was idle after
    // an error and fired every later message into a session still forty minutes
    // deep in a turn, where each was rejected. CHANGED in WP4: every send goes to
    // the server, whose queue holds it behind the running turn whatever this
    // client believes - so there is nothing here to get wrong.
    it('sends a follow-up straight to the server even mid-turn and after an error', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      connectWithRunningSession();
      const sends = () => mockSocket.emit.mock.calls.filter(c => c[0] === 'unified:send-message');

      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      act(() => { result.current.sendMessage('the long one'); });
      act(() => {
        mockSocket._handlers['unified:error']({ session_id: RUNNING_ID, error: 'something failed', type: 'prompt' });
      });
      act(() => { result.current.sendMessage('my follow-up'); });

      expect(sends().map(c => c[1].prompt)).toEqual(['the long one', 'my follow-up']);
      // Nothing shown until the server sends the prompts back.
      expect(result.current.messages).toHaveLength(0);
    });

    // Brett, 2026-11-11: the session is Ready while background sub-agents still run.
    describe('sub-agents still running', () => {
      const mount = () => renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }))

      it('follows what the server says, for this session only', () => {
        const { result } = mount()
        connectWithRunningSession()
        expect(result.current.background_agents).toBe(0)
        act(() => { mockSocket._handlers['unified:tasks']({ session_id: RUNNING_ID, agents: 2, tasks: [] }) })
        expect(result.current.background_agents).toBe(2)
        act(() => { mockSocket._handlers['unified:tasks']({ session_id: 'some-other-session', agents: 5, tasks: [] }) })
        expect(result.current.background_agents).toBe(2)          // another session's count is not ours
        act(() => { mockSocket._handlers['unified:tasks']({ session_id: RUNNING_ID, agents: 0, tasks: [] }) })
        expect(result.current.background_agents).toBe(0)
      })

      it('a client that joins is told the count, and an ended session has none', () => {
        const { result } = mount()
        mockSocket.emit.mockImplementation((event, data, ack) => {
          if (event === 'unified:join-project' && ack) ack({ ok: true, running: true, session_id: RUNNING_ID, buffered_events: [], background_agents: 1 })
        })
        act(() => { mockSocket._handlers.connect() })
        expect(result.current.background_agents).toBe(1)
        act(() => { mockSocket._handlers['unified:session-ended']({ session_id: RUNNING_ID, stop_reason: 'stopped' }) })
        expect(result.current.background_agents).toBe(0)
      })
    })

    // Brett, 2026-11-08 (SongSketch, a Codex session): a message sent while a reply was
    // still drawing never showed in the list, though the agent answered it.
    // CHANGED in WP4: the list shows the prompts the SERVER sends back, so these
    // replay the server's side of each case (the prompt arrives mid-stream).
    describe('a message sent while a reply is drawing', () => {
      const delta = (text) => mockSocket._handlers['unified:message']({
        id: 'chunk', content: text, type: 'text', role: 'assistant',
        primary_category: 'ASSISTANT', secondary_type: 'assistant_text', message_type: 'ASSISTANT:assistant_text',
        metadata: { is_delta: true }
      })
      const final = (text) => mockSocket._handlers['unified:message']({
        id: 'final', content: text, type: 'text', role: 'assistant',
        primary_category: 'ASSISTANT', secondary_type: 'assistant_text', message_type: 'ASSISTANT:assistant_text',
        metadata: { is_final: true }
      })
      const prompt = (text, queued = false) => mockSocket._handlers['unified:message']({
        id: `user-${text}`, type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text',
        message_type: 'USER:user_text', content: text, text_content: text,
        metadata: queued ? { source: 'user', queued: true } : { source: 'user' }
      })
      const working = (w) => mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: w })
      const userTexts = (r) => r.current.messages.filter(m => m.role === 'user').map(m => m.text_content)

      it('stays in the list through the end of the turn', () => {
        const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }))
        connectWithRunningSession()

        act(() => { prompt('the long one'); working(true) })
        act(() => { delta('First part of the reply. ') })
        act(() => { delta('Second part.') })
        act(() => { prompt('my follow-up', true) })
        expect(userTexts(result)).toEqual(['the long one', 'my follow-up'])

        act(() => { final('First part of the reply. Second part.') })
        act(() => { working(false) })

        expect(userTexts(result)).toEqual(['the long one', 'my follow-up'])
        expect(result.current.messages.some(m => m.content === 'First part of the reply. Second part.')).toBe(true)
      })

      it('stays in the list when the turn ends in a single batch of events', () => {
        const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }))
        connectWithRunningSession()

        act(() => { prompt('the long one'); working(true) })
        act(() => { delta('A reply that is still drawing.') })
        act(() => {
          prompt('my follow-up', true)
          final('A reply that is still drawing.')
          working(false)
        })

        expect(userTexts(result)).toEqual(['the long one', 'my follow-up'])
        expect(result.current.messages.some(m => m.content === 'A reply that is still drawing.')).toBe(true)
      })

      // A higher-priority render (the user typing in the prompt box) can run between a
      // message arriving and the turn's end; it renders the list WITHOUT the
      // lower-priority update still pending. The hook re-reads its list from that render.
      it('stays in the list when a typing render lands between the prompt and the turn ending', () => {
        const { flushSync } = require('react-dom')
        const { useState } = require('react')
        const { result } = renderHook(() => {
          const [typed, setTyped] = useState(0)
          return { ...useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }), typed, setTyped }
        })
        connectWithRunningSession()

        act(() => { prompt('the long one'); working(true) })
        act(() => { delta('A reply that is still drawing.') })
        act(() => {
          prompt('my follow-up', true)
          flushSync(() => { result.current.setTyped(t => t + 1) })
          final('A reply that is still drawing.')
          working(false)
        })

        expect(userTexts(result)).toEqual(['the long one', 'my follow-up'])
        expect(result.current.messages.some(m => m.content === 'A reply that is still drawing.')).toBe(true)
      })

      it('stays in the list when it arrives in the same moment a tool event does', () => {
        const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }))
        connectWithRunningSession()

        act(() => { prompt('the long one'); working(true) })
        act(() => { delta('Looking at it. ') })
        act(() => {
          final('Looking at it. ')
          mockSocket._handlers['unified:message']({ id: 'tool-1', type: 'tool', role: 'assistant', primary_category: 'TOOL', secondary_type: 'tool_call', message_type: 'TOOL:tool_call', content: 'ran a tool' })
          prompt('my follow-up', true)
        })
        act(() => { delta('More of the reply.') })

        expect(userTexts(result)).toEqual(['the long one', 'my follow-up'])
      })
    })

    // CHANGED in WP4: the queue is the server's, so the server takes the queued
    // prompts back and returns their text; every device takes their lines away.
    it('hands queued text back and its line leaves the transcript on every device', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      connectWithRunningSession();
      const prompt = (id, text, queued) => mockSocket._handlers['unified:message']({
        id, type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text',
        message_type: 'USER:user_text', content: text, text_content: text,
        metadata: queued ? { source: 'user', queued: true } : { source: 'user' }
      });
      act(() => { prompt('u1', 'the long one', false); prompt('u2', 'my follow-up', true); });
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:cancel' && ack) {
          mockSocket._handlers['unified:prompts-withdrawn']({ session_id: RUNNING_ID, message_ids: ['u2'] });
          ack({ ok: true, returned: ['my follow-up'] });
        }
      });

      // STOP MEANS STOP. The queued message must not be launched by the brake,
      // and must not vanish either - it comes back to the edit box.
      let unsent;
      await act(async () => { unsent = await result.current.cancelPrompt(); });

      expect(unsent).toEqual(['my follow-up']);
      expect(result.current.messages.map(m => m.text_content)).toEqual(['the long one']);
    });

    it('alt text written for a picture goes into the message that has it, and only where it had none (#140)', () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot' }));
      connectWithRunningSession();
      const images = [{ id: 'a', name: 'cake.png' }, { id: 'a', name: 'cake.png', alt: 'The cake' }, { id: 'b', name: 'other.png' }];
      act(() => {
        mockSocket._handlers['unified:message']({ id: 'u1', primary_category: 'USER', secondary_type: 'user_text', content: 'x', text_content: 'x', images, metadata: { source: 'user' } });
      });
      const alts = () => result.current.messages[0].images.map(p => p.alt);
      act(() => { mockSocket._handlers['unified:picture']({ session_id: 'another-run', picture_id: 'a', alt: 'Not ours' }); });
      expect(alts()).toEqual([undefined, 'The cake', undefined]);
      act(() => { mockSocket._handlers['unified:picture']({ session_id: RUNNING_ID, picture_id: 'a', alt: 'A plum cake.' }); });
      expect(alts()).toEqual(['A plum cake.', 'The cake', undefined]);
    });

    it('a withdrawal for another session is not ours', () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'copilot' }));
      connectWithRunningSession();
      act(() => {
        mockSocket._handlers['unified:message']({ id: 'u2', primary_category: 'USER', secondary_type: 'user_text', content: 'x', text_content: 'x', metadata: { source: 'user', queued: true } });
      });
      act(() => { mockSocket._handlers['unified:prompts-withdrawn']({ session_id: 'another-run', message_ids: ['u2'] }); });
      expect(result.current.messages).toHaveLength(1);
    });
  });

  describe('stopSession', () => {
    it('should emit stop event and clear messages', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      connectWithRunningSession();

      // Add a non-delta message first
      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'msg-1',
          text_content: 'test',
          metadata: { source: 'copilot-cli' }
        });
      });

      expect(result.current.messages).toHaveLength(1);

      act(() => {
        result.current.stopSession();
      });

      // FENCE UPDATED DELIBERATELY (2026-07-15): stop-session now passes an ack
      // callback (server acks honestly) — a silently lost stop was the root of
      // the persistent "Session already exists" on stop → restart.
      expect(mockSocket.emit).toHaveBeenCalledWith('unified:stop-session', {
        session_id: RUNNING_ID
      }, expect.any(Function));
      expect(result.current.messages).toHaveLength(0);
    });

    it('local stop reset stays synchronous even if the ack never arrives', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      // emit never invokes the ack — the server may be wedged
      mockSocket.emit.mockImplementation(() => {});

      act(() => {
        result.current.stopSession();
      });

      // Deterministic local reset regardless of server response
      expect(result.current.messages).toHaveLength(0);
      expect(result.current.isStreaming).toBe(false);
      expect(result.current.sessionState).toBe('connected');
    });
  });

  // =============================================
  // Join session (reconnection)
  // =============================================

  describe('joinSession', () => {
    it('should join room and load buffered events as history', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:join-session' && ack) {
          ack({
            ok: true,
            running: true,
            buffered_events: [
              { id: 'old-1', text_content: 'Previous', context: [] }
            ]
          });
        }
      });

      await act(async () => {
        await result.current.joinSession();
      });

      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0].is_history).toBe(true);
      expect(result.current.messages[0].context).toContain('history');
      expect(result.current.sessionState).toBe('ready');
    });
  });

  // =============================================
  // Connect-to-everything-running (2026-08-02). These scenarios previously
  // asserted the OPPOSITE — the 2026-07-20 local-attachment gates, which
  // promoted a session only if THIS tab had started it. That design answer was
  // CHANGED by the product owner, not overridden because a test was in the way:
  // sessions live on the server, every client connects to every running session,
  // and the list shows EVERYTHING RUNNING ANYWHERE. The scenarios are kept
  // verbatim so the behaviour swap stays visible in history.
  // =============================================

  describe('connects to every running session', () => {
    beforeEach(() => {
      sessionStorage.clear();
    });

    function mount() {
      return renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
    }

    it('a session-started from ANOTHER machine promotes this idle tab', () => {
      const { result } = mount();
      act(() => { mockSocket._handlers.connect(); });

      act(() => { mockSocket._handlers['unified:session-started'](); });

      // A session is running for this slot — connect to it and show it, no
      // matter who started it.
      expect(result.current.sessionState).toBe('ready');
    });

    it('our own start promotes, and the echoing broadcast survives the START race', async () => {
      const { result } = mount();
      act(() => { mockSocket._handlers.connect(); });

      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && ack) ack({ ok: true });
      });
      await act(async () => { await result.current.startSession({ resume: false }); });
      expect(result.current.sessionState).toBe('ready');

      // The room broadcast for our own start is idempotent.
      act(() => { mockSocket._handlers['unified:session-started'](); });
      expect(result.current.sessionState).toBe('ready');
    });

    it('connect-rejoin restores the running session buffer without a prior local start', () => {
      const { result } = mount();

      // Fresh tab, nothing started here: it ASKS what is running for this
      // project and is told — name, history and all. This is the "my session was
      // there all along" path (refresh / second machine / next morning).
      connectWithRunningSession(RUNNING_ID, [{ id: 'old-1', text_content: 'Previous', context: [] }]);

      expect(result.current.session_id).toBe(RUNNING_ID); // learned, never computed
      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0].is_history).toBe(true);
      expect(result.current.sessionState).toBe('ready');
    });

    it('a running session that has NOT spoken yet still shows as running', () => {
      // THE MORNING BUG (2026-08-02). The client used to infer liveness from
      // whether the join ack carried any output, so a live-but-quiet session —
      // just started, or sitting waiting for the user — was indistinguishable
      // from no session and rendered idle. Liveness now comes from the server
      // saying so.
      const { result } = mount();
      connectWithRunningSession(RUNNING_ID, []);

      expect(result.current.messages).toHaveLength(0);
      expect(result.current.sessionState).toBe('ready');
    });

    it('does NOT claim a session is running when the server says it is gone', () => {
      const { result } = mount();
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:join-project' && ack) {
          ack({ ok: true, running: false, session_id: null, buffered_events: [] });
        }
      });

      act(() => { mockSocket._handlers.connect(); });

      expect(result.current.session_id).toBeNull();
      expect(result.current.sessionState).toBe('connected'); // idle, honestly
    });

    it('follows a replacement even when the OLD ending arrives AFTER the new start', async () => {
      // THE ORDERING RACE (2026-08-02). ACP session ids are deterministic per
      // slot, so a replace produces an old and a new session sharing one id.
      // The client used to guess which was which from arrival order, and losing
      // that race left it idle while the replacement's output streamed past.
      // The server now stamps the run, so the outcome no longer depends on order.
      const { result } = mount();
      act(() => { mockSocket._handlers.connect(); });
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && ack) ack({ ok: true, session_id: RUNNING_ID });
      });
      await act(async () => { await result.current.startSession({ resume: false }); });
      expect(result.current.sessionState).toBe('ready');

      // Another machine presses New. Its replacement announces FIRST, under a
      // name of its own — the server names each RUN, so it cannot collide.
      const REPLACEMENT_ID = 'copilot-1f0e8c22-0000-4000-8000-000000000002';
      act(() => { mockSocket._handlers['unified:session-started']({ session_id: REPLACEMENT_ID }); });
      expect(result.current.session_id).toBe(REPLACEMENT_ID); // followed it
      expect(result.current.sessionState).toBe('ready');

      // … and the REPLACED run's ending straggles in behind it. It names the OLD
      // run, so it is self-evidently stale and must not knock us off the live one.
      act(() => {
        mockSocket._handlers['unified:session-ended']({ session_id: RUNNING_ID, stop_reason: 'stopped' });
      });
      expect(result.current.sessionState).toBe('ready');
    });

    it('still ends the session when the CURRENT run genuinely ends', async () => {
      const { result } = mount();
      act(() => { mockSocket._handlers.connect(); });
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && ack) ack({ ok: true, session_id: RUNNING_ID });
      });
      await act(async () => { await result.current.startSession({ resume: false }); });

      act(() => {
        mockSocket._handlers['unified:session-ended']({ session_id: RUNNING_ID, stop_reason: 'completed' });
      });
      expect(result.current.sessionState).toBe('connected');
    });

    it('after another machine presses New, this client FOLLOWS to the replacement', async () => {
      const { result } = mount();
      act(() => { mockSocket._handlers.connect(); });
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && ack) ack({ ok: true, session_id: RUNNING_ID });
      });
      await act(async () => { await result.current.startSession({ resume: false }); });

      // The other machine's New replaces the session: OUR run ends...
      act(() => { mockSocket._handlers['unified:session-ended']({ session_id: RUNNING_ID, stop_reason: 'completed' }); });
      expect(result.current.sessionState).toBe('connected');

      // ...and the REPLACEMENT announces under its own name, so this client
      // follows it instead of sitting idle while its output streams in.
      const REPLACEMENT_ID = 'copilot-1f0e8c22-0000-4000-8000-000000000003';
      act(() => { mockSocket._handlers['unified:session-started']({ session_id: REPLACEMENT_ID }); });
      expect(result.current.session_id).toBe(REPLACEMENT_ID);
      expect(result.current.sessionState).toBe('ready');
    });
  });

  // =============================================
  // Deterministic-replace race (bug fix 2026-07-20): the server stops a stale
  // same-id session before starting the new one, broadcasting the OLD
  // generation's session-ended into our room WHILE we're starting. It must not
  // strand the still-running session in the inactive group.
  // =============================================
  describe('session-ended during a local start (server replace)', () => {
    beforeEach(() => { sessionStorage.clear(); });

    it('ignores a same-id session-ended while a start is in flight; the session ends up active', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      act(() => { mockSocket._handlers.connect(); });

      // Hold the start ack so the view stays 'starting' when the old-gen ended lands.
      let startAck = null;
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && ack) startAck = ack;
      });
      let startPromise;
      act(() => { startPromise = result.current.startSession({ resume: false }); });
      expect(result.current.viewState).toBe('starting');

      // The deterministic replace stops the stale same-id session first and
      // broadcasts ITS ended into our room — while we are still 'starting'.
      act(() => { mockSocket._handlers['unified:session-ended']({ session_id: 's1', stop_reason: 'stopped' }); });
      // Old-gen guard: must NOT drop to idle or clear attachment.
      expect(result.current.viewState).toBe('starting');

      // The new session starts (ack resolves) → active, and it stays attached.
      await act(async () => { startAck({ ok: true }); await startPromise; });
      expect(result.current.viewState).toBe('active');

      // And a late session-started broadcast for the new gen is accepted (attached).
      act(() => { mockSocket._handlers['unified:session-started'](); });
      expect(result.current.viewState).toBe('active');
    });

    it('still ends the session normally when NOT starting (genuine end)', async () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));
      act(() => { mockSocket._handlers.connect(); });
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && ack) ack({ ok: true, session_id: RUNNING_ID });
      });
      await act(async () => { await result.current.startSession({ resume: false }); });
      expect(result.current.viewState).toBe('active');

      // A real end of OUR run while active → idle (unchanged behavior).
      act(() => { mockSocket._handlers['unified:session-ended']({ session_id: RUNNING_ID, stop_reason: 'completed' }); });
      expect(result.current.viewState).toBe('idle');
    });
  });

  // =============================================
  // Clear messages
  // =============================================

  describe('clearMessages', () => {
    it('should clear all messages', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'msg-1',
          text_content: 'test',
          metadata: { source: 'copilot-cli' }
        });
      });

      expect(result.current.messages).toHaveLength(1);

      act(() => {
        result.current.clearMessages();
      });

      expect(result.current.messages).toHaveLength(0);
    });

    it('should also clear streaming state', () => {
      const { result } = renderHook(() => useUnifiedSession({
        serverUrl: 'http://localhost:3001',
        project_id: 'p1',
        session_type: 'copilot'
      }));

      act(() => {
        mockSocket._handlers['unified:message']({
          id: 'srv-text',
          content: 'Streaming...',
          metadata: { is_delta: true }
        });
      });

      expect(result.current.streamingContent).toBe('Streaming...');

      act(() => {
        result.current.clearMessages();
      });

      expect(result.current.messages).toHaveLength(0);
      expect(result.current.streamingContent).toBe('');
      expect(result.current.streamingMessageId).toBeNull();
    });
  });

  // WORKING, AS THE SERVER SAYS (2026-10-29): a turn this page did not send -
  // after a reload, or from another device - shows as working, and stops when
  // the server says it ended (SongSketch's Codex showed Ready all through one).
  describe('a turn someone else sent', () => {
    it('joined mid-turn: working; the server ending it: ready', () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }));
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:join-project' && ack) ack({ ok: true, running: true, session_id: RUNNING_ID, buffered_events: [], working: true });
      });
      act(() => { mockSocket._handlers.connect(); });
      expect(result.current.isStreaming).toBe(true);
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: false }); });
      expect(result.current.isStreaming).toBe(false);
      act(() => { mockSocket._handlers['unified:working']({ session_id: RUNNING_ID, working: true }); });
      expect(result.current.isStreaming).toBe(true);
    });

    it('a pulse for another run is not ours', () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: 'http://localhost:3001', project_id: 'p1', session_type: 'codex' }));
      connectWithRunningSession();
      act(() => { mockSocket._handlers['unified:working']({ session_id: 'some-other-run', working: true }); });
      expect(result.current.isStreaming).toBe(false);
    });
  });

  // =============================================
  // The connection lost before the answer (code review, 2026-11-18): socket.io
  // drops a pending ack on disconnect, so start and send must fail then - or
  // the view's text never comes back and later sends wait on a start for ever.
  // =============================================

  describe('the connection lost before the answer', () => {
    const SERVER = 'http://localhost:3001';
    // Every 'disconnect' listener hears it, as on a real socket.
    const dropConnection = (reason) => act(() => {
      mockSocket.connected = false;
      for (const h of [...(mockSocket._all.disconnect || [])]) h(reason);
    });
    const reconnect = () => act(() => { mockSocket.connected = true; mockSocket._handlers.connect(); });

    it('rejects a start whose answer never comes, leaves it not starting, and the next start works', async () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: SERVER, project_id: 'p1', session_type: 'copilot' }));
      let answerStart = false;
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:start-session' && answerStart) ack({ ok: true, session_id: 'copilot-2' });
      });
      let starting;
      act(() => { starting = result.current.startSession({ resume: false }); });
      expect(result.current.sessionState).toBe('starting');
      dropConnection('transport close');
      await act(async () => {
        await expect(starting).rejects.toThrow(`Connection lost to ${SERVER}: transport close`);
      });
      expect(result.current.sessionState).not.toBe('starting');

      reconnect();
      answerStart = true;
      await act(async () => { await expect(result.current.startSession({ resume: false })).resolves.toMatchObject({ ok: true }); });
      expect(result.current.sessionState).toBe('ready');
    });

    it('rejects a start still asking whether it can resume', async () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: SERVER, project_id: 'p1', session_type: 'copilot' }));
      mockSocket.emit.mockImplementation(() => {});
      let starting;
      act(() => { starting = result.current.startSession(); });
      dropConnection('ping timeout');
      await act(async () => {
        await expect(starting).rejects.toThrow(`Connection lost to ${SERVER}: ping timeout`);
      });
    });

    it('rejects a send whose answer never comes, and the next send works', async () => {
      const { result } = renderHook(() => useUnifiedSession({ serverUrl: SERVER, project_id: 'p1', session_type: 'copilot' }));
      connectWithRunningSession();
      let answerSend = false;
      mockSocket.emit.mockImplementation((event, data, ack) => {
        if (event === 'unified:send-message' && answerSend) ack({ ok: true });
      });
      let sending;
      act(() => { sending = result.current.sendMessage('hello'); });
      dropConnection('transport close');
      await act(async () => {
        await expect(sending).rejects.toThrow(`Connection lost to ${SERVER}: transport close`);
      });
      expect(result.current.error).toBe(`Connection lost to ${SERVER}: transport close`);

      reconnect();
      answerSend = true;
      await act(async () => { await expect(result.current.sendMessage('again')).resolves.toEqual({ ok: true }); });
    });
  });
});
