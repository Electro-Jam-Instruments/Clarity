/**
 * WAITING FOR A SERVER'S ANSWER (socket.io acks).
 *
 * A request is never failed for being slow. On a slow link the answer simply
 * comes late, over the same open connection, and socket.io delivers it. What
 * does mean "no answer is coming" is the connection dropping: socket.io drops
 * every pending ack when the socket disconnects, so the disconnect is the
 * failure signal, and the connection code already reports it and reconnects.
 *
 * While waiting, the user is told once, calmly, that the answer has not come
 * yet (SLOW_NOTICE_MS). That delay only decides WHEN to say so: it changes no
 * state and fails nothing, so it is not a timer standing in for a signal.
 *
 * @module socketAck
 */

import { announce } from '../services/liveRegion';
import { fleetServers } from '../services/fleet.js';
import { isSaid } from '../services/accessibilityPrefs.js';

/** How long an answer may take before the user is told it is still coming. */
export const SLOW_NOTICE_MS = 8000;

// THE WORDS, one source.
const nameOf = (serverUrl) => fleetServers().find(s => s.url === serverUrl)?.name || serverUrl;
export const stillWaitingWords = (serverUrl) => `Still waiting for ${nameOf(serverUrl)}`;
export const connectionLostWords = (serverUrl, reason) => `Connection lost to ${serverUrl}${reason ? `: ${reason}` : ''}`;

/**
 * Watch one request until its answer comes. Says "Still waiting for <server>"
 * once if the answer is slow (only when `noticeFor` is given: the server's
 * URL, for requests the user made), and calls onLost(reason) if the socket
 * disconnects first.
 * @param {Socket} socket
 * @param {{ noticeFor?: string|null, onLost: (reason: string) => void }} options
 * @returns {() => void} settle - call when the answer arrives (idempotent).
 */
export function watchAck(socket, { noticeFor = null, onLost }) {
  let settled = false;
  const notice = noticeFor
    ? setTimeout(() => { if (!settled && isSaid('still_waiting')) announce(stillWaitingWords(noticeFor)); }, SLOW_NOTICE_MS)
    : null;
  const lost = (reason) => {
    if (settled) return;
    settle();
    onLost(reason);
  };
  function settle() {
    if (settled) return;
    settled = true;
    if (notice) clearTimeout(notice);
    socket.off('disconnect', lost);
  }
  socket.on('disconnect', lost);
  return settle;
}

/**
 * Emit and wait for the answer, as a promise. Resolves with the server's
 * answer however long it takes; rejects only when the socket is not connected
 * (SOCKET_NOT_CONNECTED) or disconnects before answering (SOCKET_DISCONNECTED).
 * @param {Socket} socket
 * @param {string} event
 * @param {object} data
 * @param {{ noticeFor?: string|null }} [options]
 * @returns {Promise<object>}
 */
export function emitAck(socket, event, data, { noticeFor = null } = {}) {
  return new Promise((resolve, reject) => {
    if (!socket || !socket.connected) {
      const error = new Error(`Cannot emit ${event} - socket not connected`);
      error.code = 'SOCKET_NOT_CONNECTED';
      reject(error);
      return;
    }
    const settle = watchAck(socket, {
      noticeFor,
      onLost: (reason) => {
        const error = new Error(`${event}: connection lost (${reason})`);
        error.code = 'SOCKET_DISCONNECTED';
        reject(error);
      }
    });
    socket.emit(event, data, (response) => {
      settle();
      resolve(response);
    });
  });
}
