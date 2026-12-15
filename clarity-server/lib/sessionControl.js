// clarity-server/lib/sessionControl.js
//
// "CLARITY TO CLARITY CONTROL" (TODO 023, 4.5; D4, D5): the switch, and what
// turning it on or off does. Only on a LOCKED server; off by default, and
// never turned on by an upgrade or a conversion (lib/access.js writes false).
//
//   ON   every session started from now on gets a pass (lib/sessionPass.js),
//        and each session running now is RESTARTED WITH RESUME TO GET ONE -
//        BETWEEN TURNS: one that is working is restarted when the turn-end
//        signal the app already uses ('session-working', working: false)
//        arrives. No timer. Nothing is cut off mid-reply.
//   OFF  every pass is cancelled at once, every connection using a pass - this
//        server's or a joined server's - is closed, and passes are refused.
//
// A PASS FROM A JOINED SERVER (D4) is checked with the server that made it:
// POST /api/fleet/check-pass, a member's signed request carrying THE PASS'S
// HASH, never the pass, answered signed, only "valid for <session>" or
// "not valid". The answer is kept for that one
// connection only. Both servers' switches must be on.
//
// What a pass may do is decided where it is used: lib/auth.js (HTTP: reading
// the project and server lists only) and lib/socket/safeOn.js (sockets:
// watching and controlling sessions, nothing else).

import { isLocked, lockedState } from './access.js';
import { saveSessionControl, memberById } from './authKeys.js';
import { AuthKeyError, hashKey } from './keyStore.js';
import { allSockets } from './keyUsage.js';
import { askMember } from './fleet.js';
import * as passes from './sessionPass.js';

const state = {
    io: null,
    broadcast: () => {},
    sessions: () => [],
    server_id: null,
    server_name: null,
    waiting: new Map(),      // session_id -> session waiting for its turn to end
    done: { restarted: [], failed: [] }   // this switch-on's restarts so far: every notice carries them
};

/** Is the switch on? Only a locked server has one. */
export function switchOn() {
    return isLocked() && lockedState()?.session_control === true;
}

/**
 * @param {object} o
 * @param {object}   [o.io]          the Socket.IO server: connections using a cancelled pass are closed
 * @param {function} [o.broadcast]   (event, payload) => void, to every paired page
 * @param {function} o.sessions      () => [{ session_id, project_id, session_name, working, restart }]
 *                                   every session running here, each with how to restart it with resume
 * @param {string}   o.server_id
 * @param {string}   o.server_name
 * @param {function} o.address       () => this server's loopback address
 * @param {function} [o.nameOf]      (project_id) => the project's name
 */
export function initSessionControl({ io = null, broadcast, sessions, server_id, server_name, address, nameOf } = {}) {
    state.io = io;
    if (typeof broadcast === 'function') state.broadcast = broadcast;
    if (typeof sessions === 'function') state.sessions = sessions;
    state.server_id = server_id;
    state.server_name = server_name || server_id;
    state.waiting.clear();
    state.done = { restarted: [], failed: [] };
    passes.initSessionPasses({ on: switchOn, server_id, server_name, address, nameOf });
    passes.onPassRevoked((hashes) => closePassSockets((p) => hashes.includes(p.pass_hash)));
}

function say(event, payload) {
    try { state.broadcast(event, { server_id: state.server_id, ...payload }); } catch { /* telling pages must not fail the change */ }
}

function closePassSockets(match = () => true) {
    let n = 0;
    for (const socket of allSockets(state.io)) {
        const p = socket.data?.pass;
        if (p && match(p)) { socket.disconnect(true); n++; }
    }
    return n;
}

const waitingNames = () => [...state.waiting.values()].map(s => s.session_name);

/**
 * TURN THE SWITCH ON OR OFF (PUT /api/security/session-control).
 * @returns {{ session_control: boolean, passes_cancelled: number, restarts_waiting: string[] }}
 */
export function setSwitch(on) {
    if (!isLocked()) throw new AuthKeyError(409, 'This server is not locked; Clarity to Clarity control is only for locked servers');
    if (typeof on !== 'boolean') throw new AuthKeyError(400, 'Send { "session_control": true } or false');
    if (on === switchOn()) return { session_control: on, passes_cancelled: 0, restarts_waiting: waitingNames() };
    saveSessionControl(on);
    if (!on) {
        state.waiting.clear();
        const cancelled = passes.revokeAll();
        const closed = closePassSockets();
        console.log(`[PASS] Clarity to Clarity control is OFF on ${state.server_name}: ${cancelled} pass(es) cancelled, ${closed} connection(s) closed`);
        say('session-control-changed', { session_control: false, passes_cancelled: cancelled, restarts_waiting: [] });
        return { session_control: false, passes_cancelled: cancelled, restarts_waiting: [] };
    }
    const running = passes.passesSupported() ? state.sessions() : [];
    state.done = { restarted: [], failed: [] };
    for (const s of running) state.waiting.set(s.session_id, s);
    const names = waitingNames();
    console.log(`[PASS] Clarity to Clarity control is ON on ${state.server_name}: ${names.length} running session(s) restart between turns to get a pass`);
    say('session-control-changed', { session_control: true, passes_cancelled: 0, restarts_waiting: names });
    for (const s of running) if (!s.working) restartForPass(s);
    return { session_control: true, passes_cancelled: 0, restarts_waiting: names };
}

/** A turn started or ended ('session-working'), from Claude and each ACP agent. */
export function noteWorking({ session_id, working } = {}) {
    if (working) return;
    const s = state.waiting.get(session_id);
    if (s) restartForPass(s);
}

/**
 * One restart finished, or a session it waited for ended. Every notice carries
 * the restarts so far: the last one (restarts_waiting 0) is the whole batch,
 * said by every page as one sentence (5.4).
 */
function sayRestarted(session_name, ok) {
    say('session-restarted-for-pass', { session_name, ok, restarts_waiting: state.waiting.size, restarted: [...state.done.restarted], failed: [...state.done.failed] });
}

/** A session ended on its own: it no longer waits for a restart. */
export function noteEnded({ session_id } = {}) {
    if (state.waiting.delete(session_id)) sayRestarted(null, null);
}

async function restartForPass(s) {
    state.waiting.delete(s.session_id);
    if (!switchOn()) return;
    let ok = true;
    try {
        await s.restart();
        console.log(`[PASS] Restarted ${s.session_name} with resume, to give it a pass`);
    } catch (e) {
        ok = false;
        console.warn(`[PASS] Could not restart ${s.session_name} to give it a pass: ${e.message}`);
    }
    (ok ? state.done.restarted : state.done.failed).push(s.session_name);
    sayRestarted(s.session_name, ok);
}

/** What Settings > Security shows (GET /api/security/session-control). */
export function sessionControlState() {
    return {
        server_id: state.server_id,
        server_name: state.server_name,
        available: passes.passesSupported(),
        session_control: switchOn(),
        passes: switchOn() ? passes.listPasses() : [],
        restarts_waiting: waitingNames()
    };
}

/**
 * WHOSE PASS IS THIS? A pass made here is looked up; a joined server's is
 * checked with that server. Never valid while this server's switch is off.
 * @returns {Promise<{ ok: true, pass: { session_name, server_id, server_name, pass_hash } } | { ok: false, reason: string, server_name: string }>}
 */
export async function resolvePass(token) {
    const refused = (reason) => ({ ok: false, reason, server_name: state.server_name });
    if (!switchOn()) return refused('session-control-off');
    const issuer = passes.issuerOf(token);
    if (issuer === state.server_id) {
        const r = passes.checkLocalPass(token);
        return r
            ? { ok: true, pass: { session_name: r.session_name, server_id: state.server_id, server_name: state.server_name, pass_hash: r.pass_hash } }
            : refused('pass-not-valid');
    }
    const member = memberById(issuer);
    if (!member) return refused('pass-not-valid');
    const answer = await askMember(member, '/api/fleet/check-pass', { pass_hash: hashKey(token) });
    console.log(`[PASS] Asked ${member.server_name || issuer} about a pass: ${answer?.valid ? `valid for ${answer.session_name}` : 'not valid'}`);
    return answer?.valid === true
        ? { ok: true, pass: { session_name: String(answer.session_name || 'A session').slice(0, 32), server_id: issuer, server_name: member.server_name || issuer, pass_hash: null } }
        : refused('pass-not-valid');
}

/** A joined server asks (POST /api/fleet/check-pass) by the pass's hash: only valid, for which session, or not valid. */
export function checkPassForMember(pass_hash) {
    const r = passes.checkPassHash(pass_hash);
    return r ? { valid: true, session_name: r.session_name, server_id: state.server_id } : { valid: false };
}

/** Tests only. */
export function __waitingForTests() { return state.waiting; }
