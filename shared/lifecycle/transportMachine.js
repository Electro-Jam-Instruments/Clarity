/**
 * transportMachine — THE client transport lifecycle table
 * (docs/research/011 §3.4, migration round 3, 2026-07-15).
 *
 * One machine per server connection:
 *  - useClaudeCodeSession's socket pool — one per pool entry (server URL),
 *    the single home for what was the scattered `entry.status = ...` writes
 *  - useUnifiedSession — one for its /unified socket
 *
 * States: the report's four (disconnected | connecting | connected |
 * reconnecting) PLUS `error` and `stopped`, which are part of the pool's
 * pinned external vocabulary (the left rail renders 'stopped' with the
 * offline icon and 'error' with the error badge) and therefore must remain
 * distinct states.
 *
 * The table is deliberately permissive: the underlying socket.io client owns
 * the real transport lifecycle and its events can arrive in nearly any order
 * (connect_error fires per reconnection attempt, manager 'reconnect' precedes
 * socket 'connect', etc.). The value here is ONE named home for the state,
 * mirrored exactly where the old assignments were — plus the TRANSPORT_LOST
 * broadcast hook: when a transport drops, the owning hook fans a
 * TRANSPORT_LOST event into every session-view machine on that server
 * (replacing the inline per-project reset loop).
 */

import { createMachine } from './machine.js';

const TABLE = {
  disconnected: {
    CONNECT: 'connecting',
    CONNECTED: 'connected',
    CONNECT_ERROR: 'error',
    RECONNECT_ATTEMPT: 'reconnecting',
    DISCONNECT: 'disconnected'
  },
  connecting: {
    CONNECT: 'connecting',
    CONNECTED: 'connected',
    CONNECT_ERROR: 'error',
    RECONNECT_ATTEMPT: 'reconnecting',
    RECONNECT_FAILED: 'stopped',
    DISCONNECT: 'disconnected'
  },
  connected: {
    CONNECT: 'connected', // reconnect click while live — no-op
    CONNECTED: 'connected',
    CONNECT_ERROR: 'error',
    RECONNECT_ATTEMPT: 'reconnecting',
    DISCONNECT: 'disconnected'
  },
  reconnecting: {
    CONNECT: 'connecting',
    CONNECTED: 'connected',
    CONNECT_ERROR: 'error', // each failed attempt reports its error
    RECONNECT_ATTEMPT: 'reconnecting',
    RECONNECT_FAILED: 'stopped',
    DISCONNECT: 'disconnected'
  },
  error: {
    CONNECT: 'connecting',
    CONNECTED: 'connected',
    CONNECT_ERROR: 'error',
    RECONNECT_ATTEMPT: 'reconnecting',
    RECONNECT_FAILED: 'stopped',
    DISCONNECT: 'disconnected'
  },
  stopped: {
    // Reconnection budget exhausted — awaiting the user (Connect / Remove).
    CONNECT: 'connecting',
    CONNECTED: 'connected',
    CONNECT_ERROR: 'error',
    RECONNECT_ATTEMPT: 'reconnecting',
    DISCONNECT: 'disconnected'
  }
};

export const TRANSPORT_STATES = Object.freeze(Object.keys(TABLE));

/**
 * @param {Object} [options]
 * @param {string} [options.name] - machine name for illegal-event logs
 * @param {Function} [options.onIllegal] - (name, state, event) => void
 */
export function createTransportMachine({ name = 'transport', onIllegal } = {}) {
  return createMachine({ name, initial: 'disconnected', states: TABLE, onIllegal });
}

export default createTransportMachine;
