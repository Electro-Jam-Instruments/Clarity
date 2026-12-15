/**
 * sessionViewMachine — THE client session-view lifecycle table
 * (docs/research/011 §3.4, migration round 3, 2026-07-15).
 *
 * ONE definition for BOTH session families:
 *  - ACP (Copilot/Grok) via useUnifiedSession — one machine per ACP session
 *  - Claude via useClaudeCodeSession — one machine per project slot
 *
 * States: idle | starting | active | turn | stopping | restarting | error |
 *         disconnected
 *
 * `disconnected` (2026-07-16) is a FIRST-CLASS state, not a side flag: a user
 * "Disconnect" from a live session leaves the room / tears the ACP socket down
 * while the CLI keeps running server-side, and the session drops to the rail's
 * server list. The concept is now DERIVED from the machine (state ===
 * 'disconnected') — the standalone `isDisconnected` flag writer is retired so
 * there is ONE source of disconnect truth. DISCONNECT is legal from the live
 * states (active/turn); RECONNECT / SESSION_STARTED resume it; STOP terminates
 * the still-running CLI from the server list; a socket drop (TRANSPORT_LOST)
 * does NOT undo an intentional disconnect.
 *
 * The machine is the SINGLE writer of client session-lifecycle state; the
 * hooks project its state into their pinned external vocabularies
 * (useUnifiedSession's sessionState strings, the sidebar's sessionStatus
 * strings). Projections are pure lookups, never independent writers — this
 * closes 011 BUG-D2 (two producers writing sessionStatus with two different
 * vocabularies).
 *
 * Epoch (011 inv4): the wrapper carries the current sessionId; server events
 * that carry a DIFFERENT sessionId are from a previous session generation and
 * must be dropped by the caller BEFORE send — `matchesEpoch()` is the one
 * helper for that check.
 *
 * Documented deviations from the 011 §3.4 normative table (all dated
 * 2026-07-15; the round-3 migration is behavior-preserving — what the pinned
 * fences observe must not change):
 *  - SESSION_STARTED is legal from EVERY state → active. session-started is a
 *    room broadcast (multi-client starts, join-project replay announcing a
 *    live session) and today's handlers set 'active' unconditionally.
 *  - stopping × START → starting. The ACP stop is fire-and-forget with a
 *    synchronous local reset; blocking START until a stop ack that may never
 *    arrive would wedge the slot (the server replaces stale same-id sessions
 *    on start). The Claude family's stricter busy policy — no start during
 *    stopping — lives in its wiring, ABOVE this shared table.
 *  - error × TRANSPORT_LOST → error (report table says idle). A visible error
 *    state survives a socket drop: the Claude disconnect reset loop never
 *    touched error/idle projects, and a disconnect must not silently clear a
 *    user-visible error.
 *  - error × START_OK / STOP_OK — late-ack recovery. createAckTimeout resolves
 *    the op as failed (state → error) but the socket callback still processes
 *    a late server ack (pinned contract), so the machine accepts the late
 *    outcome instead of wedging in error.
 *  - turn × START → starting. The client start op is unconditional (server
 *    replaces); mirrors today's unconditional 'starting' write.
 *  - starting × START_ABORT → idle. A join-session auto-reconnect that times
 *    out or finds the session expired lands in idle (pinned "ready for a new
 *    session" behavior), not error.
 *
 * RACE-C3 (011): SESSION_ERROR is deliberately ILLEGAL in `stopping` — errors
 * during an intentional stop are suppressed BY STATE, not (only) by a
 * wall-clock window.
 */

import { createMachine } from './machine.js';

const TABLE = {
  idle: {
    START: 'starting',
    SESSION_STARTED: 'active',
    SESSION_ENDED: 'idle',
    STOP: 'idle', // stop with nothing running is a legal no-op (idempotent)
    TRANSPORT_LOST: 'idle'
  },
  starting: {
    START: 'starting', // coalesce concurrent starts
    START_OK: 'active',
    START_FAIL: 'error',
    START_ABORT: 'idle',
    SESSION_STARTED: 'active',
    SESSION_ENDED: 'idle',
    SESSION_ERROR: 'error',
    STOP: 'stopping',
    TRANSPORT_LOST: 'idle'
  },
  active: {
    START: 'starting', // replace — mirrors the server's same-id replace rule (inv3)
    SEND: 'turn',
    STOP: 'stopping',
    RESTART: 'restarting',
    DISCONNECT: 'disconnected', // user disconnect — CLI keeps running server-side
    SESSION_STARTED: 'active',
    SESSION_ENDED: 'idle',
    SESSION_ERROR: 'error',
    TRANSPORT_LOST: 'idle'
  },
  turn: {
    SEND: 'turn', // queue — the hooks FIFO concurrent sends
    TURN_DONE: 'active',
    START: 'starting',
    STOP: 'stopping',
    RESTART: 'restarting',
    DISCONNECT: 'disconnected', // disconnect mid-turn (ACP may be streaming)
    SESSION_STARTED: 'active',
    SESSION_ENDED: 'idle',
    SESSION_ERROR: 'error',
    TRANSPORT_LOST: 'idle'
  },
  stopping: {
    STOP: 'stopping', // idempotent double-stop
    STOP_OK: 'idle',
    STOP_FAIL: 'error',
    START: 'starting',
    SESSION_STARTED: 'active',
    SESSION_ENDED: 'idle',
    TRANSPORT_LOST: 'idle'
    // SESSION_ERROR illegal here — suppressed by state (RACE-C3)
  },
  restarting: {
    RESTART: 'restarting', // idempotent
    START_OK: 'active',
    START_FAIL: 'error',
    SESSION_STARTED: 'active',
    SESSION_ENDED: 'idle',
    SESSION_ERROR: 'error',
    STOP: 'stopping',
    TRANSPORT_LOST: 'idle'
  },
  error: {
    START: 'starting',
    START_OK: 'active', // late-ack recovery
    START_FAIL: 'error',
    STOP: 'stopping',
    STOP_OK: 'idle', // late-ack recovery
    RESTART: 'restarting',
    SESSION_STARTED: 'active',
    SESSION_ENDED: 'idle',
    SESSION_ERROR: 'error',
    TRANSPORT_LOST: 'error' // keep a visible error across a socket drop
  },
  disconnected: {
    DISCONNECT: 'disconnected', // idempotent double-disconnect (self-loop, no-op)
    RECONNECT: 'starting', // Claude reconnect: rejoin the still-running session
    STOP: 'stopping', // terminate the still-running CLI from the server list
    SESSION_STARTED: 'active', // ACP resume (join restore) + room broadcast (legal everywhere)
    SESSION_ENDED: 'idle', // underlying session ended while away (defensive; epoch-matched)
    TRANSPORT_LOST: 'disconnected' // an intentional disconnect survives a bare socket drop
    // START / RESTART / SEND illegal here: a fresh start/restart on a disconnected
    // slot is a busy-guard reject ABOVE this table (the CLI is still alive; the
    // user must Reconnect or Stop first) — pinned pre-machine behavior.
  }
};

export const SESSION_VIEW_STATES = Object.freeze(Object.keys(TABLE));

/**
 * Create a session-view machine with epoch helpers.
 * @param {Object} [options]
 * @param {string} [options.name] - machine name for illegal-event logs
 * @param {Function} [options.onIllegal] - (name, state, event) => void
 */
export function createSessionViewMachine({ name = 'session-view', onIllegal } = {}) {
  const machine = createMachine({ name, initial: 'idle', states: TABLE, onIllegal });
  let sessionId = null;

  return {
    get state() {
      return machine.state;
    },
    can(event, ctx) {
      return machine.can(event, ctx);
    },
    send(event, ctx) {
      return machine.send(event, ctx);
    },
    /** Current session generation (epoch). Null = no session established. */
    get session_id() {
      return sessionId;
    },
    setEpoch(id) {
      sessionId = id ?? null;
    },
    clearEpoch() {
      sessionId = null;
    },
    /**
     * True when an event's sessionId belongs to the CURRENT generation.
     * Events carrying no id (or before an epoch is established) pass — the
     * pinned pre-machine behavior for id-less events (011 inv4).
     */
    matchesEpoch(id) {
      return id == null || sessionId == null || id === sessionId;
    }
  };
}

/**
 * ONE mapping from machine state → the sidebar's pinned sessionStatus
 * vocabulary for the ACP family (closes BUG-D2: CopilotSessionUI previously
 * recomputed sessionStatus from sessionState+isStreaming with its own
 * vocabulary). The Claude family's sidebar consumes the machine states
 * verbatim (idle|starting|active|stopping|restarting|error), so it needs no
 * mapping.
 */
export function toSidebarStatus(state) {
  switch (state) {
    case 'turn':
      return 'active'; // a turn in flight is an active session
    case 'stopping':
      return 'idle'; // ACP stop resets the slot immediately (pinned)
    case 'restarting':
      return 'starting';
    case 'disconnected':
      return 'disconnected'; // ACP sidebar shows a disconnected session verbatim
      // (paired with the derived isDisconnected flag) — the pinned pre-machine shape
    default:
      return state; // idle | starting | active | error
  }
}

export default createSessionViewMachine;
