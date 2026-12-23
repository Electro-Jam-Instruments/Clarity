// clarity-server/lib/controlLog.js
//
// EVERY CONTROL ACTION IS RECORDED, AND ONE THE APP DID NOT MAKE IS SAID.
//
// A program on this machine (an agent session, say) can read this server's key
// from disk, open a socket like the app does, and stop, start and restart
// sessions. This module blocks nothing - it makes sure nothing is silent:
//
//   - every control action (start, stop, restart, interrupt, typing into a
//     session, cancel, permission answers, update, key, mode and pairing
//     changes) is written to the server log and to a private file, one JSON
//     line each: what, which project or session, when, and who - key name,
//     device, address, origin;
//   - when the caller is not the app, every connected page is told, so the
//     app can say it out loud.
//
// WHO "THE APP" IS. A browser always sends an Origin on a socket handshake and
// a Sec-Fetch-Site on a fetch, and the app sends its device id with both. A
// program - an agent's script - sends neither unless it sets them on purpose.
// That makes this a CLAIM, not a proof: a determined program can copy all of
// it. It catches the path actually used (2026-10-29); identities that cannot
// be copied are the access-control design's job, not this module's.
//
// What is never written: the text typed into a session. Only its length.

import fs from 'fs';
import path from 'path';
import { noteAction } from './sessionPass.js';

/** Socket events that act on a session. Everything else (joins, reads) is not control. */
export const CONTROL_EVENTS = new Set([
    'unified:start-session', 'unified:send-message', 'unified:set-effort', 'unified:set-model',
    'unified:cancel', 'unified:stop-session'
]);

const MAX_FILE_BYTES = 2 * 1024 * 1024;     // then one older file is kept
const NOTICE_EVENT = 'control-by-unknown';
// A session acting with its pass (TODO 023, 4.5): every page hears what one
// connection did, by the session's name, once it closes (batchPassAction).
const SESSION_NOTICE_EVENT = 'control-by-session';
// Actions every page already hears in their own words (TODO 023, 7.12): one
// notice per event, so these send no second, general one.
// A pairing request's signal is the approve dialog on every paired page (5.6).
// A join's signals are the approve dialog on the server joined, and join-decided on the one joining (7.6).
const OWN_NOTICE = new Set(['listen-change', 'pair-request-made', 'pair-request-approved', 'pair-request-denied', 'pair-request-expired', 'pair-request-cancelled', 'session-control-change',
    'join-asked', 'join-request-made', 'join-collected', 'join-link-issued', 'key-merged', 'pair-this-browser', 'member-merged', 'member-removed',
    // The group's own traffic between members (identity step 2): each has its own notice, and is never a keyless control (rc15 item 3).
    'set-changed', 'set-waiting', 'set-rejoined', 'set-split', 'set-progress']);

const state = {
    file: null,
    server_id: null,
    broadcast: () => {},
    sessionLookups: [],      // (session_id) => project_id | null
    project_name: () => null  // (project_id) => display name | null
};

/**
 * @param {object} o
 * @param {string|null} o.file           where the lines go; null writes no file (tests, read-only modes)
 * @param {function} [o.broadcast]       (event, payload) => void, to every connected page
 * @param {function} [o.projectName]     (project_id) => display name, or null
 */
export function initControlLog({ file = null, server_id = null, broadcast, project_name: projectName } = {}) {
    state.file = file;
    state.server_id = server_id;
    if (typeof broadcast === 'function') state.broadcast = broadcast;
    if (typeof projectName === 'function') state.project_name = projectName;
}

/** A session family says which project one of its session ids belongs to. */
export function addSessionLookup(fn) {
    if (typeof fn === 'function') state.sessionLookups.push(fn);
}

function cleanAddress(address) {
    if (typeof address !== 'string' || !address) return null;
    return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function header(headers, name) {
    const v = headers?.[name];
    return typeof v === 'string' && v ? v : null;
}

// A program may say its own name, so pages can say who acted (#117). It is a
// label only, never trusted for anything: letters, digits, spaces, . _ - only.
function clientName(v) {
    if (typeof v !== 'string') return null;
    const name = v.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40);
    return name || null;
}

/** Who is on the other end of a socket. */
export function callerFromSocket(socket) {
    const h = socket?.handshake || {};
    const origin = header(h.headers, 'origin');
    const device_id = socket?.data?.device_id || null;
    const pass = socket?.data?.pass || null;
    return {
        key_name: socket?.data?.auth_key_name || null,
        device_id,
        device_name: socket?.data?.device_name || null,
        address: cleanAddress(h.address),
        origin,
        client_name: clientName(header(h.headers, 'x-clarity-client') || h.auth?.client_name),
        app: !pass && !!(origin && device_id),
        ...(pass ? { session_pass: { session_name: pass.session_name, server_id: pass.server_id, server_name: pass.server_name } } : {})
    };
}

// What a session did, in the words Settings > Security and the pages use.
const PASS_ACTION_WORDS = {
    'start-session': 'started', 'unified:start-session': 'started',
    'stop-session': 'stopped', 'unified:stop-session': 'stopped',
    'restart-session': 'restarted',
    'interrupt-session': 'interrupted', 'unified:cancel': 'interrupted',
    'send-input': 'sent a message to', 'unified:send-message': 'sent a message to'
};

/** Who sent an HTTP request (after the key middleware set req.auth_key_name). */
export function callerFromRequest(req) {
    const headers = req?.headers || {};
    const origin = header(headers, 'origin');
    const device_id = header(headers, 'x-clarity-device');
    const browser = !!(origin || header(headers, 'sec-fetch-site'));
    return {
        key_name: req?.auth_key_name || null,
        device_id,
        device_name: null,
        address: cleanAddress(req?.ip),
        origin,
        client_name: clientName(header(headers, 'x-clarity-client')),
        app: !!(browser && device_id)
    };
}

function projectFor(target) {
    if (target.project_id) return target.project_id;
    if (!target.session_id) return null;
    for (const lookup of state.sessionLookups) {
        try {
            const p = lookup(target.session_id);
            if (p) return p;
        } catch { /* a family that cannot answer is not the one */ }
    }
    return null;
}

function nameFor(project_id) {
    if (!project_id) return null;
    try {
        // The ACP family keys sessions by the client's "serverId:projectId".
        return state.project_name(project_id)
            || state.project_name(String(project_id).split(':').slice(1).join(':'))
            || null;
    } catch { return null; }
}

/** What a socket event's payload says it acts on - never what was typed. */
function targetOf(event, data) {
    const d = data && typeof data === 'object' ? data : {};
    const target = {
        project_id: typeof d.project_id === 'string' ? d.project_id : null,
        session_id: typeof d.session_id === 'string' ? d.session_id : null
    };
    if (event === 'unified:send-message') {
        const text = d.prompt;
        target.length = typeof text === 'string' ? text.length : Array.isArray(text) ? text.length : 0;
    }
    if (typeof d.mode === 'string') target.mode = d.mode;
    return target;
}

function rotateIfBig(file) {
    try {
        if (fs.statSync(file).size < MAX_FILE_BYTES) return;
        fs.renameSync(file, `${file}.1`);
    } catch { /* no file yet */ }
}

function write(entry) {
    if (!state.file) return;
    try {
        fs.mkdirSync(path.dirname(state.file), { recursive: true });
        rotateIfBig(state.file);
        fs.appendFileSync(state.file, JSON.stringify(entry) + '\n', 'utf8');
    } catch (e) {
        console.warn(`[CONTROL] Could not write the control log to ${state.file}: ${e.message}`);
    }
}

function describeCaller(c) {
    if (c.member) return `the member ${c.member}`;
    if (c.session_pass) return `the session ${c.session_pass.session_name} on ${c.session_pass.server_name}, with its pass, from ${c.address || 'unknown'}`;
    const who = c.app ? (c.device_name || c.device_id || 'the app') : (c.client_name || 'not the app');
    const key = c.key_name ? `key "${c.key_name}"` : 'no key';
    return `${who}, ${key}, from ${c.address || 'unknown'}${c.origin ? ` (${c.origin})` : ''}`;
}

/**
 * Record one control action.
 * @param {string} action   the socket event or a route's name ('update', 'key-add', ...)
 * @param {object} caller   from callerFromSocket / callerFromRequest
 * @param {object} [target] { project_id, session_id, ... }
 * @returns {object} the entry written
 */
export function recordControl(action, caller, target = {}) {
    const project_id = projectFor(target);
    // A project just made or just removed may not be in the list: its name is given.
    const project_name = nameFor(project_id) || target.project_name || null;
    const entry = { at: new Date().toISOString(), action, ...target, project_id, project_name, caller };
    write(entry);
    const what = project_name || project_id || target.session_id || '';
    console.log(`[CONTROL] ${action}${what ? ` ${what}` : ''} by ${describeCaller(caller)}`);
    // A session acting with its pass is told to pages per connection (noteSocketControl).
    if (!caller.session_pass && !caller.app && !OWN_NOTICE.has(action)) {
        try {
            state.broadcast(NOTICE_EVENT, { action, project_id, project_name, client_name: caller.client_name || null, key_name: caller.key_name, address: caller.address, at: entry.at });
        } catch { /* telling the pages must never fail the action */ }
    }
    return entry;
}

/**
 * A SESSION'S ACTIONS ARE TOLD TO PAGES AS ONE BATCH: everything one pass
 * connection did (one clarity-control command - "restart" is a stop and a
 * start), sent once when that connection closes. Every page says it as one
 * sentence (5.9): "GardenApp restarted PhotoSorter on WORKSTATION." No timer: the
 * connection ending is the batch's end. Each action is still its own line in
 * the control log, at once.
 */
function batchPassAction(socket, entry) {
    const pass = socket.data.pass;
    const action = { action: entry.action, words: PASS_ACTION_WORDS[entry.action] || entry.action, project_id: entry.project_id, project_name: entry.project_name, at: entry.at };
    if (socket.data.pass_actions) { socket.data.pass_actions.push(action); return; }
    socket.data.pass_actions = [action];
    socket.once('disconnect', () => {
        try {
            state.broadcast(SESSION_NOTICE_EVENT, { server_id: state.server_id, session_name: pass.session_name, from_server_id: pass.server_id,
                from_server_name: pass.server_name, actions: socket.data.pass_actions });
        } catch { /* telling the pages must never fail the action */ }
    });
}

/** The socket side: safeOn calls this before the handler runs. */
export function noteSocketControl(socket, event, data) {
    if (!CONTROL_EVENTS.has(event)) return null;
    const entry = recordControl(event, callerFromSocket(socket), targetOf(event, data));
    const pass = socket?.data?.pass;
    if (pass) batchPassAction(socket, entry);
    if (pass?.pass_hash) noteAction(pass.pass_hash, `${PASS_ACTION_WORDS[event] || event} ${entry.project_name || entry.project_id || 'a session'}`);
    return entry;
}

/** Tests only. */
export function __resetControlLogForTests() {
    state.file = null;
    state.broadcast = () => {};
    state.sessionLookups = [];
    state.project_name = () => null;
}
