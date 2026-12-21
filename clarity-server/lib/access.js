// clarity-server/lib/access.js
//
// WHICH OF THE TWO STATES THIS SERVER IS IN, decided once at start
// (lib/config.js resolveAccessState):
//
//   LOCKED     every caller needs a key of its own, given by pairing
//              (lib/authKeys.js). What the installer sets up.
//   UNLOCKED   open: no keys and no pairing. Anyone who can reach the server
//              can use it, so it listens on this computer only unless
//              CLARITY_ALLOW_INSECURE_BIND=1 (lib/config.js checkNetworkExposure).
//
// Locked with the access file missing, damaged or unreadable: locked WITH NO
// KEYS, and the log says how to recover. Never unlocked.

import { initLocked, lockedAccess, saveListen, setPagesBroadcast } from './authKeys.js';
import { AuthKeyError } from './keyStore.js';

const state = { locked: false, ctx: null };

/** Is this server locked? Otherwise it is unlocked. */
export function isLocked() {
    return state.locked;
}

/**
 * Start in the state decided for this start (lib/config.js resolveAccessState).
 * @param {object} ctx
 * @param {{ locked: boolean, access: object|null, problem: string|null }} ctx.start
 * @param {string|null} ctx.accessFile     access-<port>.json (null: a run that writes nothing)
 * @param {number}   [ctx.temporaryPort]  set on a temporary run (lib/config.js isTemporaryRun): its port
 * @param {string}   ctx.server_id
 * @param {string}   ctx.server_name
 * @param {function} [ctx.broadcast]      (event, payload) => void, to every page
 * @param {function} [ctx.relisten]       (listen) => Promise - listen there instead, in place (lib/listen.js)
 * @param {function} [ctx.listenNow]      () => 'this-computer' | 'network', where it listens now
 * @param {function} [ctx.listenByLauncher] () => true when BIND_HOST is set by the way this server is started
 */
export function initAccess(ctx) {
    state.ctx = { broadcast: () => {}, ...ctx };
    const { start } = ctx;
    state.locked = !!start.locked;
    setPagesBroadcast({ server_id: ctx.server_id, broadcast: state.ctx.broadcast });
    if (!state.locked) return;
    initLocked({ access: start.access, file: ctx.accessFile, damaged: !start.access && !!start.problem && start.problem !== 'missing', server_id: ctx.server_id, server_name: ctx.server_name, broadcast: state.ctx.broadcast });
    if (ctx.temporaryPort) {
        console.log(`[AUTH] A temporary run on port ${ctx.temporaryPort} (the updater's trial start): locked with no keys, in memory only. It reads and writes no access file.`);
    } else if (!start.access) {
        const n = ctx.server_name;
        console.warn(`[AUTH] ${n}'s access file is missing or damaged. ${n} is locked with no keys. On ${n}, run clarity-pair to pair a device.${start.problem && start.problem !== 'missing' ? ` (${start.problem})` : ''}`);
    }
}

/**
 * LET OTHER DEVICES REACH THIS SERVER, OR ONLY THIS COMPUTER (4.8, 7.7): it
 * listens there at once, without a restart, and the choice is saved as
 * `listen`. Every caller still needs a key either way. Refused on an
 * unlocked server (it listens where BIND_HOST says) and when the launcher
 * sets BIND_HOST.
 * @param {'network'|'this-computer'} listen
 */
export async function setListen(listen) {
    if (!state.locked) throw new AuthKeyError(409, 'This server is not locked; it listens where its BIND_HOST says');
    if (listen !== 'network' && listen !== 'this-computer') throw new AuthKeyError(400, 'listen must be "network" or "this-computer"');
    if (state.ctx.listenByLauncher?.()) throw new AuthKeyError(409, 'Set by the way this server is started.');
    if (!state.ctx.relisten) throw new AuthKeyError(409, 'This server cannot change where it listens');
    const before = state.ctx.listenNow();
    if (before !== listen) await state.ctx.relisten(listen);
    saveListen(listen);
    console.log(`[AUTH] ${state.ctx.server_name} now listens ${listen === 'network' ? 'for other devices too (0.0.0.0)' : 'on this computer only (127.0.0.1)'}`);
    try { state.ctx.broadcast('listen-changed', { server_id: state.ctx.server_id, listen }); } catch { /* telling pages must not fail it */ }
    return { listen, changed: before !== listen };
}

/** Where this server listens now, and whether the launcher decides it (GET /api/security). */
export function listenState() {
    return { listen: state.ctx.listenNow ? state.ctx.listenNow() : lockedAccess().listen, listen_by_launcher: !!state.ctx.listenByLauncher?.() };
}

/** What is in force while locked (for the security routes). */
export function lockedState() {
    return state.locked ? lockedAccess() : null;
}
