// clarity-server/lib/socket/safeOn.js
//
// Crash-proof socket.io event registration — THE single wrapper for every
// socket.on() in both namespaces (default/Claude + /unified ACP).
//
// Why: a synchronous throw inside a handler (bad payload, missing project, dead
// child) — or a rejected async handler — used to propagate as an uncaught
// exception / unhandled rejection. Since the process-level guards treat those as
// fatal (stop children + exit), ONE malformed socket event could take down every
// session on the machine. This wrapper converts handler failures into a logged
// error + an honest { success:false, error } ack (when the client passed one),
// so a bad request fails ITS request instead of killing the server.
//
// It is also where every CONTROL action is recorded before it runs
// (lib/controlLog.js): one wrapper means no handler can be added unrecorded.
// Who may act is decided at the handshake (lib/auth.js): a locked server lets
// no socket connect without a key; an unlocked server lets every socket in.

import { noteSocketControl } from '../controlLog.js';
import { testAckDelayMs } from '../config.js';

// WHAT A SESSION PASS MAY DO ON A SOCKET (TODO 023, 4.4): watch sessions, and
// start, stop, restart, interrupt and send to them. Nothing else - not opening
// a folder on this machine, clearing a history or changing a session's effort.
const PASS_EVENTS = new Set([
    'join-project', 'get-history', 'leave-project', 'join-session', 'validate-session', 'get-sessions-by-workdir',
    'start-session', 'stop-session', 'restart-session', 'interrupt-session', 'send-input',
    'unified:join-project', 'unified:get-history', 'unified:check-resumable', 'unified:join-session',
    'unified:start-session', 'unified:send-message', 'unified:cancel', 'unified:stop-session',
    'disconnect'
]);

/**
 * Register `handler` for `event` on `socket`, catching sync throws and async
 * rejections. If the last argument of the event is an ack callback, it receives
 * `{ success: false, error }` on failure (double-ack is swallowed — socket.io
 * ignores a second call).
 *
 * @param {import('socket.io').Socket} socket
 * @param {string} event
 * @param {Function} handler - original handler, sync or async
 */
export function safeOn(socket, event, handler) {
    socket.on(event, (...args) => {
        const maybeAck = args[args.length - 1];
        let ack = typeof maybeAck === 'function' ? maybeAck : null;
        // A test run may answer late on purpose (config.js testAckDelayMs).
        const delay = ack ? testAckDelayMs() : 0;
        if (delay) {
            const answer = ack;
            ack = (...reply) => setTimeout(() => { try { answer(...reply); } catch { /* already answered */ } }, delay);
            args[args.length - 1] = ack;
        }

        const fail = (err) => {
            const message = err?.message || String(err);
            console.error(`[Socket] '${event}' handler failed: ${message}`, err?.stack || '');
            if (ack) {
                try {
                    ack({ success: false, error: message });
                } catch { /* already acked — socket.io throws on double-ack */ }
            }
        };

        if (socket.data?.pass && !PASS_EVENTS.has(event)) {
            console.warn(`[PASS] Refused '${event}' from ${socket.data.pass.session_name}'s session pass: a pass can't do that`);
            if (ack) { try { ack({ success: false, ok: false, error: "A session pass can't do that" }); } catch { /* already answered */ } }
            return;
        }

        try { noteSocketControl(socket, event, args[0]); }
        catch (err) { console.error(`[CONTROL] Could not record '${event}': ${err?.message || err}`); }

        try {
            const out = handler(...args);
            if (out && typeof out.catch === 'function') out.catch(fail);
        } catch (err) {
            fail(err);
        }
    });
}

export default safeOn;
