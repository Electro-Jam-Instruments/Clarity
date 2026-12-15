// clarity-server/lib/sessionPass.js
//
// SESSION PASSES (TODO 023, 4.5 and 7.3): what lets a session Clarity started
// control other sessions, when "Clarity to Clarity control" is on.
//
//   - ONE PASS PER SESSION, made when the session's process starts: 32 random
//     bytes. Only its hash is kept, in memory; a restart of the server cancels
//     every pass, and the session's own end cancels its pass.
//   - BY AN INHERITED PIPE ONLY. The pass is written once into an extra pipe
//     (stdio 3) that only the session's process holds. No environment
//     variable, no file, no command-line argument. The agent's tools inherit
//     the handle; clarity-control finds it and PEEKS it, so it is never used up.
//   - Measured on Windows (stage 6 spike, 2026-11-20): the handle reaches the
//     agent's own tool processes only when a cmd.exe starts the agent - an
//     agent binary that knows the handle as its stdio 3 makes it
//     non-inheritable (claude.exe and every Node program do). An npm .cmd shim
//     is started through cmd.exe already; claude.exe is given one (LAUNCH).
//   - Windows only for now: the pass is read by peeking a pipe handle. On other
//     systems no pass is made, and Settings says the feature is not available.
//
// The pass is "cp1.<server_id>.<random>", so a joined server it is shown to
// knows which member to ask whether it is valid (POST /api/fleet/check-pass).

import crypto from 'crypto';
import { hashKey, cleanName } from './keyStore.js';
import { tokensMatch } from './keyUsage.js';

/** What clarity-control looks for at the start of the pipe's contents. */
export const PASS_LINE_PREFIX = 'CLARITY-PASS1 ';

/** How a session is started when it gets a pass: through cmd.exe, so the agent leaves the handle inheritable. */
export const LAUNCH = Object.freeze({ forceShell: true });

const state = {
    on: () => false,         // is the switch on, on a locked server? (lib/sessionControl.js)
    server_id: null,
    server_name: null,
    address: () => null,     // this server's loopback address, for clarity-control
    nameOf: (project_id) => project_id
};

const passes = new Map();    // pass_hash -> record (7.3)

/**
 * @param {object} o
 * @param {function} o.on          () => boolean
 * @param {string}   o.server_id
 * @param {string}   o.server_name
 * @param {function} o.address     () => 'http://127.0.0.1:3001'
 * @param {function} [o.nameOf]    (project_id) => the project's name
 */
export function initSessionPasses({ on, server_id, server_name, address, nameOf } = {}) {
    if (typeof on === 'function') state.on = on;
    state.server_id = server_id || null;
    state.server_name = server_name || server_id || null;
    if (typeof address === 'function') state.address = address;
    if (typeof nameOf === 'function') state.nameOf = nameOf;
    passes.clear();
}

/** Can a session on this system read a pass at all? */
export function passesSupported() {
    return process.platform === 'win32';
}

/** Are passes being made now? */
export function passesOn() {
    return passesSupported() && !!state.on();
}

/** "workstation" from "cp1.workstation.<random>", or null: which server made a pass. */
export function issuerOf(token) {
    if (typeof token !== 'string' || !token.startsWith('cp1.')) return null;
    const last = token.lastIndexOf('.');
    return last > 4 ? token.slice(4, last) : null;
}

export function looksLikePass(token) {
    return issuerOf(token) !== null;
}

/**
 * A NEW PASS for a session that is starting, or null when the switch is off.
 * A session that had one loses it: a restart makes a new one.
 * @param {object} o
 * @param {string} o.session_id   the session's id here (Claude's, or the ACP run's name)
 * @param {string} o.project_id   the project ("gardenapp", or an ACP "server:gardenapp")
 * @returns {{ token: string, record: object, line: string }|null}
 */
export function issuePass({ session_id, project_id }) {
    if (!passesOn() || !session_id) return null;
    revokeForSession(session_id);
    const token = `cp1.${state.server_id}.${crypto.randomBytes(32).toString('base64url')}`;
    const plain = String(project_id || '').includes(':') ? String(project_id).split(':').slice(1).join(':') : project_id;
    const record = {
        pass_hash: hashKey(token),
        session_id,
        session_name: cleanName(state.nameOf(plain) || plain, 'A session'),
        project_id: plain,
        server_id: state.server_id,
        process_id: null,
        issued_at: new Date().toISOString(),
        last_action: null
    };
    passes.set(record.pass_hash, record);
    console.log(`[PASS] ${record.session_name} has a pass (session ${session_id})`);
    return { token, record, line: passLine(token) };
}

/** What is written into the pipe: the pass, and where this server answers - never shown to anyone. */
function passLine(token) {
    return PASS_LINE_PREFIX + JSON.stringify({ pass: token, server: state.address(), server_id: state.server_id, server_name: state.server_name }) + '\n';
}

/**
 * WRITE THE PASS INTO THE SESSION'S PIPE (stdio 3), once. The pass ends with
 * the process. Returns false (and cancels the pass) if the process has no
 * such pipe.
 */
export function deliverPass(proc, issued) {
    if (!issued) return false;
    const pipe = proc?.stdio?.[3];
    if (!pipe || typeof pipe.write !== 'function') {
        revokeRecord(issued.record, 'it was started without a pipe for it');
        return false;
    }
    pipe.on?.('error', () => { /* the session closed its end: nothing to tell */ });
    pipe.write(issued.line);
    issued.record.process_id = proc.pid ?? null;
    proc.once?.('exit', () => revokeRecord(issued.record, 'the session ended'));
    return true;
}

/**
 * The same pass for another process of the same session: a command an ACP
 * agent asked Clarity to run for it (terminal/create). Null: that session has none.
 */
export function passLineForSession(session_id) {
    // The token itself is not kept; a command of the session gets a pipe that
    // proves the same thing - it is that session's - by carrying a pass of its own.
    const record = [...passes.values()].find(r => r.session_id === session_id);
    if (!record) return null;
    const token = `cp1.${state.server_id}.${crypto.randomBytes(32).toString('base64url')}`;
    passes.set(hashKey(token), { ...record, pass_hash: hashKey(token), alias_of: record.pass_hash });
    return passLine(token);
}

/** Which session a pass made HERE belongs to, or null. Constant-time per record. */
export function checkLocalPass(token) {
    if (!passesOn() || issuerOf(token) !== state.server_id) return null;
    return passOfHash(hashKey(token));
}

function passOfHash(h) {
    let found = null;
    for (const r of passes.values()) if (tokensMatch(h, r.pass_hash) && !found) found = r;
    return found ? (found.alias_of ? passes.get(found.alias_of) || null : found) : null;
}

/**
 * Which session a pass made here belongs to, BY THE PASS'S HASH - what a member
 * that was shown the pass sends: the pass itself never travels between
 * servers. Constant-time per record.
 */
export function checkPassHash(pass_hash) {
    if (!passesOn() || typeof pass_hash !== 'string' || !pass_hash.startsWith('sha256:')) return null;
    return passOfHash(pass_hash);
}

function revokeRecord(record, why) {
    let n = 0;
    for (const [h, r] of passes) {
        if (r === record || r.alias_of === record.pass_hash || h === record.pass_hash) { passes.delete(h); n++; }
    }
    if (n) {
        console.log(`[PASS] ${record.session_name}'s pass is cancelled: ${why}`);
        try { state.onRevoke?.([record.pass_hash]); } catch { /* closing its connections must not fail this */ }
    }
}

/** Cancel the pass of one session (it is restarting or ended). */
export function revokeForSession(session_id) {
    for (const r of [...passes.values()]) if (r.session_id === session_id && !r.alias_of) revokeRecord(r, 'the session is starting again');
}

/** Cancel every pass (the switch was turned off). Returns how many sessions had one. */
export function revokeAll() {
    const n = [...passes.values()].filter(r => !r.alias_of).length;
    passes.clear();
    return n;
}

/** Told which passes were cancelled, so connections using them are closed (lib/sessionControl.js). */
export function onPassRevoked(fn) {
    state.onRevoke = fn;
}

/** A pass did something: Settings > Security shows the last action. */
export function noteAction(pass_hash, words) {
    const r = passes.get(pass_hash);
    const own = r?.alias_of ? passes.get(r.alias_of) : r;
    if (own) own.last_action = { words, at: new Date().toISOString() };
}

/** The sessions with a pass (GET /api/security/session-control). Never a pass, never a hash. */
export function listPasses() {
    return [...passes.values()].filter(r => !r.alias_of).map(r => ({
        session_name: r.session_name, project_id: r.project_id, issued_at: r.issued_at, last_action: r.last_action
    }));
}

/** Tests only. */
export function __passesForTests() { return passes; }
