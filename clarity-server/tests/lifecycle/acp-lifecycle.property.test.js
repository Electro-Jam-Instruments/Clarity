/**
 * P1/P2 — fast-check model-based properties for the ACP session lifecycle
 * (docs/research/011 §5, round 2).
 *
 * The "real" is AcpProviderBase driven through a minimal test subclass
 * (subclasses own startSession by contract, so the subclass IS the client
 * seam) with a fake ACPClient whose turns/close/error the properties fire in
 * random interleavings: stop-during-turn, crash-during-turn, dead-client
 * turn failure, double-stop, same-id restart, failing destroy.
 *
 * Invariants asserted (011 §3.5):
 *  P1  inv1: ended ⇒ deregistered — after EVERY command, no registered
 *      session is in a terminal state, even when client.destroy() throws.
 *      inv3: start on an owned id (the unified-handlers replace model:
 *      stop-then-start) ALWAYS succeeds — "already exists" unreachable.
 *      emit-once: exactly one session-ended per started-then-terminated
 *      generation; zero for failed starts; never two for one generation.
 *      single-flight: the fake client never sees two in-flight prompts.
 *  P2  inv2 (server side): every streamed message (pendingDelta) is closed
 *      exactly once, by the server - one is_final emission per run of
 *      same-kind deltas, sent as the run ends (a change of kind, a whole
 *      event, the end of the turn) - and the reconnect buffer never contains
 *      an unfinalized delta.
 */

import { jest } from '@jest/globals';
import fc from 'fast-check';
import { EventEmitter } from 'events';
import AcpProviderBase from '../../src/providers/AcpProviderBase.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

class FakeClient extends EventEmitter {
  constructor({ destroyThrows = false } = {}) {
    super();
    this.state = 'ready';
    this.destroyThrows = destroyThrows;
    this.inFlight = 0;
    this.maxInFlight = 0;
    this._pending = null;
  }

  sendPrompt() {
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    return new Promise((resolve, reject) => {
      this._pending = { resolve, reject };
    });
  }

  resolveTurn(result = { stopReason: 'end_turn' }) {
    const p = this._pending;
    this._pending = null;
    if (p) { this.inFlight -= 1; p.resolve(result); }
  }

  rejectTurn(err = new Error('turn failed')) {
    const p = this._pending;
    this._pending = null;
    if (p) { this.inFlight -= 1; p.reject(err); }
  }

  cancel() {}

  destroy() {
    // Mirror the real ACPClient: destroy() → kill() → _rejectAll rejects any
    // in-flight request (otherwise a stop-during-turn leaves the turn promise
    // pending forever).
    this.state = 'closed';
    this.rejectTurn(new Error('Client killed'));
    if (this.destroyThrows) throw new Error('EPERM: kill failed');
  }
}

/** Minimal subclass exercising the exact base-class contract the real
 *  providers use: register via _createSessionState, SPAWN_OK/SPAWN_FAIL. */
class TestProvider extends AcpProviderBase {
  constructor(options = {}) {
    super({ source: 'copilot-cli', logPrefix: 'P-TEST', ...options });
  }

  async startSession(sessionId, workingDir, options = {}) {
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }
    const client = new FakeClient(options);
    const session = this._createSessionState(sessionId, workingDir, client);
    this.sessions.set(sessionId, session);
    if (options.failStart) {
      session.machine.send('SPAWN_FAIL', { emitEnded: false });
      this.emit('session-error', { session_id: sessionId, error: 'spawn failed', type: 'startup' });
      throw new Error('spawn failed');
    }
    session.acp_session_id = `acp-${sessionId}`;
    session.machine.send('SPAWN_OK');
    this._attachClientHandlers(session);
    this.emit('session-started', { session_id: sessionId, working_dir: workingDir, acp_session_id: session.acp_session_id, available_commands: [] });
    return { session_id: sessionId, acp_session_id: session.acp_session_id, available_commands: [] };
  }
}

// Silence the provider's console logging during property runs (hundreds of
// interleavings would otherwise flood the jest output past the buffer limits).
let logSpy;
beforeAll(() => {
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => logSpy.mockRestore());

const SID = 's1';

const p1Command = fc.oneof(
  fc.record({ type: fc.constant('start'), destroyThrows: fc.boolean() }),
  fc.constant({ type: 'startFail' }),
  fc.constant({ type: 'prompt' }),
  fc.constant({ type: 'resolveTurn' }),
  fc.constant({ type: 'rejectTurnClientAlive' }),
  fc.constant({ type: 'rejectTurnClientDead' }),
  fc.constant({ type: 'stop' }),
  fc.constant({ type: 'doubleStop' }),
  fc.constant({ type: 'clientClose' }),
  fc.constant({ type: 'clientError' })
);

describe('P1 — ACP session lifecycle properties', () => {
  it('holds inv1/inv3/emit-once/single-flight over random event interleavings', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(p1Command, { maxLength: 15 }), async (commands) => {
        const provider = new TestProvider();
        const endedEvents = [];
        provider.on('session-ended', (e) => endedEvents.push(e));
        provider.on('session-error', () => {});

        const createdSessions = [];
        const clients = [];
        const danglingPrompts = [];
        let startedGenerations = 0;
        let failedGenerations = 0;

        const registerGeneration = () => {
          const session = provider.sessions.get(SID);
          createdSessions.push(session);
          clients.push(session.client);
        };

        for (const cmd of commands) {
          const session = provider.sessions.get(SID);
          const client = session ? session.client : null;
          switch (cmd.type) {
            case 'start': {
              // inv3 model: the unified-handlers replace rule — a start on an
              // owned id stops the old generation first, then starts fresh.
              // This MUST always succeed (never "already exists").
              if (provider.hasSession(SID)) provider.stopSession(SID);
              await provider.startSession(SID, '/w', { destroyThrows: cmd.destroyThrows });
              startedGenerations += 1;
              registerGeneration();
              break;
            }
            case 'startFail': {
              if (provider.hasSession(SID)) provider.stopSession(SID);
              await provider.startSession(SID, '/w', { failStart: true }).catch(() => {});
              failedGenerations += 1;
              expect(provider.hasSession(SID)).toBe(false);
              break;
            }
            case 'prompt': {
              if (provider.hasSession(SID)) {
                danglingPrompts.push(provider.sendPrompt(SID, 'hi').catch(() => {}));
                await flush();
              }
              break;
            }
            case 'resolveTurn':
              if (client) { client.resolveTurn(); await flush(); }
              break;
            case 'rejectTurnClientAlive':
              if (client) { client.rejectTurn(); await flush(); }
              break;
            case 'rejectTurnClientDead':
              if (client) { client.state = 'error'; client.rejectTurn(); await flush(); }
              break;
            case 'stop':
              provider.stopSession(SID); // must never throw, even for unknown ids
              break;
            case 'doubleStop':
              provider.stopSession(SID);
              provider.stopSession(SID);
              break;
            case 'clientClose':
              if (client) { client.emit('close', 1, null); }
              break;
            case 'clientError':
              if (client) { client.emit('error', new Error('proc error')); }
              break;
          }

          // inv1 after EVERY command: a registered session is never terminal.
          const registered = provider.sessions.get(SID);
          if (registered) expect(registered.state).not.toBe('ended');
          // ...and every terminal generation is deregistered.
          for (const s of createdSessions) {
            if (s.state === 'ended') {
              expect(provider.sessions.get(SID)).not.toBe(s);
            }
          }
        }

        // Emit-once: session-ended fires exactly once per generation whose
        // emit flag tripped, never more than one per started generation and
        // never for a failed start.
        const emittedFlags = createdSessions.filter((s) => s._endedEmitted).length;
        expect(endedEvents.length).toBe(emittedFlags);
        expect(endedEvents.length).toBeLessThanOrEqual(startedGenerations);
        expect(failedGenerations).toBeGreaterThanOrEqual(0); // startFail never contributes

        // Single-flight: no fake client ever saw two in-flight prompts.
        for (const c of clients) expect(c.maxInFlight).toBeLessThanOrEqual(1);

        // Cleanup: end everything. Queued waiters settle on the session's ended
        // signal, not on a clock.
        provider.stopAll();
        await Promise.all(danglingPrompts);
        provider.removeAllListeners();
      }),
      { numRuns: 120 }
    );
  }, 120000);
});

const deltaEvent = (kind, i) => ({
  sessionId: 'acp-s1',
  update: {
    sessionUpdate: 'agent_message_chunk',
    content: { role: 'assistant', content: [{ type: 'text', text: `${kind}-${i}` }] }
  }
});

const thoughtEvent = (i) => ({
  sessionId: 'acp-s1',
  update: {
    sessionUpdate: 'agent_thought_chunk',
    content: { role: 'assistant', content: [{ type: 'text', text: `think-${i}` }] }
  }
});

const toolEvent = (i) => ({
  sessionId: 'acp-s1',
  update: {
    sessionUpdate: 'tool_call',
    toolCallId: `tc-${i}`,
    title: `Tool ${i}`,
    status: 'completed'
  }
});

describe('P2 — ACP streaming-marker properties', () => {
  it('finalizes every open streaming marker exactly once for any delta/non-delta/terminal interleaving', async () => {
    const step = fc.constantFrom('text', 'thought', 'tool');
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { maxLength: 20 }),
        fc.constantFrom('resolve', 'stop'),
        async (steps, terminal) => {
          const provider = new TestProvider();
          provider.on('session-error', () => {});
          const finals = [];
          provider.on('session-output', ({ event }) => {
            if (event?.metadata?.is_final) finals.push(event);
          });

          await provider.startSession(SID, '/w', {});
          const session = provider.sessions.get(SID);
          const client = session.client;

          const turn = provider.sendPrompt(SID, 'go').catch(() => {});
          await flush();

          steps.forEach((kind, i) => {
            if (kind === 'text') client.emit('session-update', deltaEvent('text', i));
            else if (kind === 'thought') client.emit('session-update', thoughtEvent(i));
            else client.emit('session-update', toolEvent(i));
          });

          if (terminal === 'resolve') {
            client.resolveTurn();
            await turn;

            // CHANGED in WP4: the server closes EVERY streamed message, not
            // only the one open at the end of the turn. One final per run of
            // same-kind deltas, with that run's whole text, in order.
            expect(session.pendingDelta).toBeNull();
            const runs = [];
            steps.forEach((kind, i) => {
              if (kind === 'tool') return;
              const text = kind === 'text' ? `text-${i}` : `think-${i}`;
              if (i > 0 && steps[i - 1] === kind) runs[runs.length - 1] += text;
              else runs.push(text);
            });
            expect(finals.map((m) => m.content)).toEqual(runs);

            // The reconnect buffer never hands out an unfinalized delta:
            // every delta-born entry has its authoritative textContent set.
            for (const msg of provider.getEventBuffer(SID)) {
              if (msg?.metadata?.is_delta || msg?.metadata?.is_final) {
                expect(msg.text_content).toBe(msg.content);
              }
            }
            provider.stopSession(SID);
          } else {
            // Stop mid-stream: the terminal path must deregister (inv1) and
            // emit-once regardless of the open marker.
            const ended = [];
            provider.on('session-ended', (e) => ended.push(e));
            provider.stopSession(SID);
            expect(provider.hasSession(SID)).toBe(false);
            expect(ended).toHaveLength(1);
            client.rejectTurn(new Error('stopped'));
            await turn;
          }
          provider.removeAllListeners();
        }
      ),
      { numRuns: 120 }
    );
  }, 120000);
});
