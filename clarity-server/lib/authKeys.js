// clarity-server/lib/authKeys.js
//
// A LOCKED SERVER'S KEYS (TODO 023, section 4), AND ITS SET (identity step 2).
//
//   - EVERY CALLER NEEDS A KEY THIS SERVER ACCEPTS (lib/auth.js), except the
//     app's own files, the public routes and a server's SIGNED request on the
//     set's routes. Where a caller comes from never grants anything.
//   - A DEVICE'S KEY is known here only as a one-way HASH, in a pair record
//     signed by the server it was paired on, which owns it. No device key is in
//     the access file (lib/keyStore.js). There are no rights fields: every key
//     has full control (D2).
//   - A KEY IS MADE ONLY BY PAIRING (D15): a link with a one-time code (10
//     minutes, D12), made by a key holder or by the clarity-pair command;
//     "Ask to pair" approved by a paired device (lib/pairRequests.js); "Use
//     this browser" on the server's own computer; or the browser that asks a
//     join. Every one goes through pairDevice, the one function that signs the
//     pair record and asks for a sync.
//   - THE SET IS ONE NODE (lib/serverSet.js): which servers are members, which
//     need to rejoin, which devices work, and every rule that keeps the members
//     the same. This file holds the node, gives it this server's identity, its
//     access file as its store, and the way out to other servers (lib/fleet.js
//     sendToPeer), and turns what the node tells into what pages hear.
//   - In memory only: link codes, and pairing requests. A restart cancels them.
//   - Locked with NO keys (a fresh install, or an access file missing or damaged
//     behind the marker - fail closed, 4.0): nothing works but clarity-pair.
//   - MOVING FROM STEP 1 DATA (the design): no set is carried over. At first
//     start this build keeps the server's identity, its counter and the devices
//     that are its own; members and every other server's devices go. It refuses
//     to start if that would leave no device of its own, unless forced on the
//     machine itself (CLARITY_UPGRADE_FORCE=1).

import crypto from 'crypto';
import fs from 'fs';
import { AuthKeyError, hashKey, randomKey, newKeyId, cleanName, writeAccessFile } from './keyStore.js';
import { makeIdentity, seenRequests } from './serverKeys.js';
import { makeSetNode, SetError } from './serverSet.js';
import { tokensMatch, normalizeDevice, cleanAddress, recordUse as useKey, noteKeyAdded, usage, allSockets, extractToken } from './keyUsage.js';
import { recordControl } from './controlLog.js';
import { withdrawRequestsOf } from './pairRequests.js';
import { SET_WORDS } from '../../shared/config/setWords.js';

const LINK_TTL_MS = 10 * 60 * 1000;
const MAX_LINKS = 50;

const emptyAccess = () => ({ set: null, counter: 0, session_control: false, listen: 'this-computer', upgraded: false });

const state = {
    access: emptyAccess(),
    identity: null,          // { public_key, private_key }: kept apart from `access`, which pages read parts of
    file: null,              // access-<port>.json, or null (a test or temporary run: held in memory)
    damaged: false,          // the file there is damaged: moved aside before the first save
    server_id: null,
    server_name: null,
    run: 0,                  // this start's run: the saved counter, raised at start (requestCount)
    sent: 0,                 // the signed requests this server has made in this run
    seen: seenRequests(),    // the requests taken from each server in this run (freshRequest)
    io: null,
    broadcast: () => {},
    node: null,              // this server's set (lib/serverSet.js)
    send: async () => null,  // the way out to another server (lib/fleet.js sendToPeer)
    addresses: () => [],     // where this server listens, for the set's bodies
    removal: null            // { finish } while a Remove waits for the others
};

const links = new Map();   // code -> { expires, issued_by, label, by_command }

// Told when this server's set changes who is listed (lib/server.js: the server list).
let setChanged = () => {};
/** What to do when the members, or whether this server is in a set, change (lib/server.js). */
export function onSetChange(fn) {
    setChanged = typeof fn === 'function' ? fn : () => {};
}

/** The way out to another server, signed, for the set's messages (lib/fleet.js sendToPeer). */
export function setPeerSend(fn, { addresses } = {}) {
    state.send = typeof fn === 'function' ? fn : async () => null;
    if (typeof addresses === 'function') state.addresses = addresses;
}

/** Thrown at start when moving from step 1 data would leave no device of this server's own (wording 29). */
export class UpgradeRefused extends Error {}

/**
 * THIS SERVER'S OWN DEVICES IN A STEP 1 ACCESS FILE: paired on it, or the
 * browser that joined with it. A record from before those fields were kept
 * counts as its own only when the server was never in a set.
 */
function ownStepOne(access, server_id) {
    const wasInSet = (access.members || []).length > 0 || !!access.membership;
    const own = (r) => r.paired_on === server_id || r.came_with === server_id || (!wasInSet && r.paired_on == null && r.came_with == null);
    const keys = access.keys || [];
    return { wasInSet, active: keys.filter(r => !r.removed_at), own: keys.filter(r => !r.removed_at && own(r)), unpaired: keys.filter(r => r.removed_at && own(r)) };
}

/**
 * (Re)initialise (lib/access.js; tests).
 * @param {object} o
 * @param {object|null} o.access   the access file (lib/keyStore.js readAccessFile), or null: no keys
 * @param {string|null} o.file     where it is saved
 * @param {boolean}     [o.damaged] the file at `file` could not be read
 * @param {string}      o.server_id
 * @param {function}    [o.broadcast] (event, payload) => void, to every paired page
 */
export function initLocked({ access = null, file = null, damaged = false, server_id = null, server_name = null, broadcast } = {}) {
    const { identity = null } = access || {};
    state.access = { ...emptyAccess(), counter: access?.counter || 0, session_control: access?.session_control === true, listen: access?.listen === 'network' ? 'network' : 'this-computer',
        set: access?.set || null, upgraded: access?.upgraded === true };
    state.file = file;
    state.damaged = !!damaged;
    state.server_id = server_id;
    state.server_name = server_name || server_id;
    if (typeof broadcast === 'function') state.broadcast = broadcast;
    links.clear();
    state.removal = null;
    // THIS SERVER'S IDENTITY, made the first time it starts locked.
    state.identity = identity;
    if (!state.identity) {
        state.identity = makeIdentity();
        // Said only where it is kept: a run with no file (a temporary run, a test) keeps it in memory.
        if (file) console.log('[AUTH] This server made its identity (a key pair kept in its access file)');
    }
    // EACH START IS A NEW RUN (review M1).
    state.run = state.access.counter = (state.access.counter || 0) + 1;
    state.sent = 0;
    state.seen = seenRequests();
    state.node = makeSetNode({
        identity: { server_id, server_name: state.server_name, ...state.identity, addresses: () => state.addresses(), role: null },
        store: { load: () => state.access.set, save: (s) => { state.access.set = s; save(); } },
        send: (peer, msg, opts) => state.send(peer, msg, opts),
        emit: onSetEvent
    });
    if (access && !access.set && Array.isArray(access.keys)) upgradeFromStepOne(access);
    if (state.file && !state.damaged) save();
}

/** Step 1 data, moved (the design, "Moving from step 1 data"): own devices as pair records signed by this server; nothing else. */
function upgradeFromStepOne(access) {
    const { wasInSet, active, own, unpaired } = ownStepOne(access, state.server_id);
    if (active.length && !own.length && process.env.CLARITY_UPGRADE_FORCE !== '1') {
        throw new UpgradeRefused(SET_WORDS.upgradeRefused(state.server_name));
    }
    state.node.adoptOwn(own.map(r => ({ key_id: r.key_id, key_name: r.key_name, key_hash: r.key_hash, key_kind: r.key_kind, paired_how: r.paired_how, paired_by: r.paired_by ?? null, created_at: r.created_at })));
    for (const r of unpaired) state.node.ownUnpair(r.key_hash);
    state.access.upgraded = wasInSet;
    console.log(`[AUTH] Moved this server's access to identity step 2: ${own.length} device(s) of its own kept${active.length - own.length ? `, ${active.length - own.length} of other servers dropped` : ''}${wasInSet ? '; it was in a set and works alone now - join the servers again' : ''}`);
}

/** This signed request's place among this server's: "<run>.<number>" (lib/serverKeys.js signRequest). */
export function requestCount() {
    state.sent += 1;
    return `${state.run}.${state.sent}`;
}

/** Is this server's signed request new here - not taken before, nor older than those taken (review M1)? */
export function freshRequest(public_key, count) {
    return state.seen(public_key, count);
}

/** This server's identity - its public key, and the private key that signs as it. Never sent, never logged (lib/serverKeys.js). */
export function ownIdentity() {
    return state.identity ? { server_id: state.server_id, ...state.identity } : null;
}

/** This server's set (lib/serverSet.js): the routes, the joins and the transport use it. */
export function setNode() {
    return state.node;
}

/** THIS SERVER'S COUNTER, raised and saved: each statement it makes about itself carries it (lib/fleet.js). */
export function nextCounter() {
    state.access.counter = (state.access.counter || 0) + 1;
    save();
    return state.access.counter;
}

/** The live connections a key change applies to at once. */
export function watchLockedSockets(io) {
    state.io = io;
}

/** What is in force (lib/access.js): listen and session control; the set lives in the node. */
export function lockedAccess() {
    return state.access;
}

function save() {
    if (!state.file) return;
    try {
        if (state.damaged && fs.existsSync(state.file)) {
            const aside = state.file.replace(/\.json$/, `.damaged-${Date.now()}.json`);
            fs.renameSync(state.file, aside);
            console.warn(`[AUTH] The damaged access file was moved aside to ${aside}`);
        }
        state.damaged = false;
        writeAccessFile(state.file, { ...state.access, identity: state.identity, server_id: state.server_id });
    } catch (e) {
        throw new AuthKeyError(500, `Could not save the access file ${state.file}: ${e.message}`);
    }
}

// --- devices -------------------------------------------------------------------------

/** A pair record as pages and the key check know a device: its owner is the server it was paired on (or joined with). */
const recordOf = (d) => ({
    key_id: d.key_id, key_name: d.key_name, key_hash: d.key_hash, key_kind: d.key_kind, paired_how: d.paired_how, paired_by: d.paired_by,
    paired_on: d.owner, came_with: d.paired_how === 'join' ? d.owner : null, state: 'active', expires_at: null, created_at: d.created_at, removed_at: null
});

/** The devices that work on this server now (lib/serverSet.js: one record per key, none dropped or unpaired). */
export function activeRecords() {
    return state.node ? state.node.view().devices.map(recordOf) : [];
}

/** Does any device or program hold a key? */
export function hasDeviceKey() {
    return activeRecords().length > 0;
}

/**
 * Which record this key is, or null. The presented key is hashed and compared
 * with every active record's hash, so timing reveals nothing.
 */
export function identify(presented) {
    if (typeof presented !== 'string' || !presented) return null;
    const h = hashKey(presented);
    let found = null;
    for (const r of activeRecords()) {
        if (tokensMatch(h, r.key_hash) && found === null) found = r;
    }
    return found;
}

/** A request or connection used this record. */
export function recordUse(record, device, address) {
    useKey(record.key_id, device, address);
}

/** What THIS caller is using (GET /api/auth/whoami, 7.10). */
export function whoami(key_id) {
    const r = activeRecords().find(k => k.key_id === key_id);
    if (!r) throw new AuthKeyError(401, 'This server needs pairing');
    return { key_id: r.key_id, key_name: r.key_name, key_kind: r.key_kind, server_id: state.server_id };
}

/** The address a key was last used from: the device seen with it most recently (the usage file). */
function lastAddress(key_id, devices) {
    let best = null;
    for (const d of Object.values(devices)) {
        if (d.key_name === key_id && d.address && (!best || String(d.last_seen_at) > String(best.last_seen_at))) best = d;
    }
    return best?.address || null;
}

/** The paired devices and programs (GET /api/auth/keys). Never a key, never a hash. */
export function listRecords() {
    const u = usage();
    return {
        keys: activeRecords().map(r => ({
            key_id: r.key_id, key_name: r.key_name, key_kind: r.key_kind, paired_how: r.paired_how,
            paired_by: r.paired_by, created_at: r.created_at, last_used_at: u.keys[r.key_id]?.last_used_at || null,
            last_address: lastAddress(r.key_id, u.devices)
        }))
    };
}

/**
 * Bring every live connection in line with the records as they are NOW: each
 * is named by the key its handshake presented, and one whose key is not an
 * active record is disconnected. Returns how many were.
 */
export function retagSockets() {
    let disconnected = 0;
    for (const socket of allSockets(state.io)) {
        const h = socket.handshake || {};
        const record = identify(socket.data?.presented_key || extractToken({ headers: h.headers, auth: h.auth }));
        socket.data.auth_key_name = record?.key_name || null;
        socket.data.auth_key_id = record?.key_id || null;
        if (!record) {
            socket.disconnect(true);
            disconnected++;
        }
    }
    return disconnected;
}

/** Clarity to Clarity control on or off, saved in the access file (lib/sessionControl.js). */
export function saveSessionControl(on) {
    state.access.session_control = on === true;
    save();
}

/** Remove a device's key: an unpair naming its hash, so every record of that key stops, here and on every member (7.10). */
export function removeKey(key_id) {
    const r = activeRecords().find(k => k.key_id === key_id);
    if (!r) throw new AuthKeyError(404, `No paired device with the id ${String(key_id).slice(0, 20)}`);
    if (activeRecords().length === 1) {
        throw new AuthKeyError(409, "Can't remove the last paired device. Pair another first, or use clarity-pair on the server.");
    }
    state.node.unpair(r.key_hash);
    const disconnected = retagSockets();
    console.log(`[AUTH] Key ${r.key_id} ("${r.key_name}") removed; ${disconnected} connection(s) disconnected`);
    tellPages('key-removed', { key_id: r.key_id, key_name: r.key_name });
    return { key_id: r.key_id, key_name: r.key_name, disconnected };
}

/** Where this server listens, saved for the next start (4.8): 'this-computer' or 'network'. */
export function saveListen(listen) {
    state.access.listen = listen;
    save();
}

// --- the set ----------------------------------------------------------------------------

const memberShape = (m) => ({ server_id: m.server_id, server_name: m.server_name, public_key: m.public_key, addresses: m.addresses || [], role: m.role || null,
    approved_by: m.let_in?.approved_by || null, joined_at: m.join?.at || null });

/** The other members of this server's set, each with the public key the set holds for it. */
export function activeMembers() {
    if (!state.node) return [];
    return [...state.node.view().members.values()].filter(m => m.server_id !== state.server_id).map(memberShape);
}

/** The member with this server_id, or null. */
export function memberById(server_id) {
    return activeMembers().find(m => m.server_id === server_id) || null;
}

/** The servers that need to rejoin (the "needs to rejoin" rows). */
export function awayServers() {
    if (!state.node) return [];
    return [...state.node.view().away.values()].map(e => ({ server_id: e.server_id, server_name: e.server_name, public_key: e.public_key, addresses: e.addresses || [], last_set: e.last_set }));
}

/** Is this server in a set: another member, or a server that needs to rejoin it? */
export function inSet() {
    const v = state.node?.view();
    return !!v && v.mode === 'member' && (v.members.size > 1 || v.away.size > 0);
}

/** Where this server stands: 'member', 'waiting' (it trusts less and works alone) or 'alone'; why it waits; whether it came from step 1 data. */
export function setStanding() {
    const v = state.node?.view();
    if (!v) return { mode: 'alone' };
    const nameOf = (id) => state.node.nameOf(id, v);
    const out = { mode: v.mode, set_id: v.set_id, upgraded: state.access.upgraded && v.mode === 'alone' };
    if (v.mode === 'waiting') {
        const r = v.resolution;
        const by = v.removed_by || r.R[0] || null;
        out.waiting = {
            why: v.removed_by ? 'removed' : !r.R.length && r.ties.length ? 'tie' : 'changed',
            made_by_name: by ? nameOf(by.body.made_by) : null,
            removed: by ? by.body.removed.map(x => x.server_name) : [],
            approvers: by ? by.body.invited.map(i => i.server_name) : [],
            tie: r.ties[0] ? [nameOf(r.ties[0][0].body.made_by), nameOf(r.ties[0][1].body.made_by)] : null
        };
    }
    return out;
}

/** What this server gives a page (GET /api/auth/key-records): the devices, the members (this one first), and who needs to rejoin. */
export function keyRecords() {
    const self = { server_id: state.server_id, server_name: state.server_name, public_key: state.identity?.public_key || null, addresses: state.addresses() };
    return { records: activeRecords(), members: inSet() ? [self, ...activeMembers()] : [], away: awayServers(), standing: setStanding() };
}

/** What the node told: the pages hear it in the events they already know, and the new set events (the design, "What pages are told"). */
function onSetEvent(event, payload = {}) {
    if (event === 'changed') {
        const by = payload.from_name || null;
        for (const d of payload.devices_added || []) {
            noteKeyAdded(d.key_id);
            if (by) {
                try { recordControl('key-merged', fromCaller(by), { key_id: d.key_id, key_name: d.key_name, added_by: by }); } catch { /* the log must not fail it */ }
                tellPages('key-merged', { key_id: d.key_id, key_name: d.key_name, added_by: by, from_server_id: payload.from });
            }
        }
        for (const d of payload.devices_removed || []) tellPages('key-removed', { key_id: d.key_id, key_name: d.key_name, removed_by: by || 'the group' });
        for (const m of payload.members_added || []) {
            // One approved HERE is the approve dialog's to say ("Approved ..."), never a second sentence (rc15 item 3).
            if (m.server_id === state.server_id || !by) continue;
            const said = { member_server_id: m.server_id, member_server_name: m.server_name, introduced_by: m.let_in?.by || null,
                introduced_by_name: m.let_in?.by ? state.node.nameOf(m.let_in.by) : by, added_by: by, from_server_id: payload.from || null };
            try { recordControl('member-merged', fromCaller(by), said); } catch { /* the log must not fail it */ }
            tellPages('member-merged', said);
        }
        for (const m of payload.members_gone || []) if (m.server_id !== state.server_id) tellPages('member-removed', { member_server_id: m.server_id, member_server_name: m.server_name, copy: true });
        // A key gone closes its connections at once - except after this server joins a set: its pages hear the join
        // first (join-decided), and lib/joins.js closes them then.
        if (payload.why !== 'joined-set' && ((payload.devices_removed || []).length || (payload.members_gone || []).length || payload.mode !== 'member')) retagSockets();
        try { setChanged(payload); } catch (e) { console.warn(`[AUTH] The server list could not follow the set: ${e.message}`); }
        return;
    }
    if (['set-changed', 'set-waiting', 'set-rejoined', 'set-split', 'set-progress'].includes(event)) {
        if (event !== 'set-progress') {
            console.log(`[SET] ${event}: ${JSON.stringify(payload).slice(0, 300)}`);
            try { recordControl(event, fromCaller(payload.removed_by_name || payload.by_name || null), payload); } catch { /* the log must not fail it */ }
        }
        tellPages(event, payload);
    }
}
const fromCaller = (member) => ({ member, key_name: null, device_id: null, address: null, origin: null, app: false });

/** A SetError as the routes answer it: its status and reason word. */
const asKeyError = (e) => (e instanceof SetError ? Object.assign(new AuthKeyError(e.status, e.message), e.reason ? { reason: e.reason } : {}) : e);

/** What removing a member would do, or Remove on a "needs to rejoin" row (GET /api/fleet/servers/:id/removal). */
export function removalPreview(server_id, { by_key_id = null } = {}) {
    try {
        if (awayServers().some(e => e.server_id === server_id)) return { away: true, ...state.node.forgetPreview(server_id) };
        return { away: false, ...state.node.removalPreview(server_id, { by_key: by_key_id }) };
    } catch (e) { throw asKeyError(e); }
}

/**
 * REMOVE SERVERS, from a person's press (DELETE /api/fleet/servers/:id). Runs
 * the two rounds; every page hears the progress (set-progress), and "Finish
 * without the others" (finishRemoval) ends the wait. Resolves when done.
 * @param {{ server_ids: string[], how?: string, drop_key_ids?: string[], by_key_id?: string|null, expect?: string|null }} o
 */
export async function startRemoval({ server_ids, how = 'removed', drop_key_ids = [], by_key_id = null, expect = null }) {
    if (state.removal) throw new AuthKeyError(409, 'A removal is already waiting for the other servers');
    const ids = new Set(drop_key_ids);
    const drop = activeRecords().filter(r => ids.has(r.key_id)).map(r => r.key_hash);
    let finish;
    const pressed = new Promise(r => { finish = r; });
    state.removal = { finish };
    const names = server_ids.map(id => memberById(id)?.server_name || id);
    tellPages('set-progress', { step: 'started', removing: names });
    try {
        const out = await state.node.remove({ targets: server_ids, how: how === 'lost' ? 'lost' : 'removed', drop, by_key: by_key_id, expect, finish: pressed,
            progress: (p) => tellPages('set-progress', { ...p, removing: names }) });
        retagSockets();
        tellPages('set-progress', { step: 'done', removing: names, ...out });
        return out;
    } catch (e) {
        tellPages('set-progress', { step: 'failed', removing: names, error: e.message, reason: e.reason || null });
        throw asKeyError(e);
    } finally {
        state.removal = null;
    }
}

/** "Finish without the others": the person's press ends the wait (POST /api/fleet/removal/finish). */
export function finishRemoval() {
    if (!state.removal) return { finished: false };
    state.removal.finish();
    return { finished: true };
}

/** Approve on a "needs to rejoin" row (POST /api/fleet/servers/:id/approve). Nothing is signed before the server answers. */
export async function approveServer(server_id, { by_key_id = null } = {}) {
    try { return await state.node.approve(server_id, { approved_by: by_key_id }); } catch (e) { throw asKeyError(e); }
}

/** Remove on a "needs to rejoin" row: a forget record, and unpairs for its ticked devices. */
export function forgetServer(server_id, { drop_key_ids = [] } = {}) {
    const ids = new Set(drop_key_ids);
    const drop = state.node.forgetPreview(server_id).devices.filter(d => ids.has(d.key_id)).map(d => d.key_hash);
    try { const out = state.node.forget(server_id, { drop }); retagSockets(); return out; } catch (e) { throw asKeyError(e); }
}

/** Leave this set (POST /api/fleet/leave): a signed note, alone at once, one member told. */
export async function leaveSet() {
    try { return await state.node.leave(); } catch (e) { throw asKeyError(e); }
}

// --- pairing links (7.4) -----------------------------------------------------------

function pruneLinks(now = Date.now()) {
    for (const [code, p] of links) if (p.expires <= now) links.delete(code);
}

/** "http://home-server:3001" from any address a caller gives, or null. */
export function originOf(address) {
    try {
        const u = new URL(String(address));
        return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
    } catch { return null; }
}

/**
 * A ONE-TIME PAIRING LINK: <address>#pair=<base64url of { server, id, code }>.
 * The code is 32 random bytes; it works once, for 10 minutes, on this server.
 * @param {object} o
 * @param {string} o.address        the server address the link opens
 * @param {string|null} o.issued_by the key_id that asked, or null for the command
 * @param {boolean} [o.by_command]  made by clarity-pair on this machine
 * @param {string} [o.label]
 */
export function issueLink({ address, issued_by = null, by_command = false, label = null } = {}) {
    const server = originOf(address);
    if (!server) throw new AuthKeyError(400, 'This link needs the server\'s address, such as http://home-server:3001.');
    pruneLinks();
    if (links.size >= MAX_LINKS) throw new AuthKeyError(429, 'Too many unused pairing links; wait a few minutes');
    const code = crypto.randomBytes(32).toString('base64url');
    const expires = Date.now() + LINK_TTL_MS;
    links.set(code, { expires, issued_by, by_command, label: label ? cleanName(label, '') || null : null });
    const payload = Buffer.from(JSON.stringify({ server, id: state.server_id, code }), 'utf8').toString('base64url');
    console.log(`[AUTH] Pairing link made ${by_command ? 'by the clarity-pair command' : `by key ${issued_by}`} for ${server}; it works once, for 10 minutes`);
    return { link: `${server}#pair=${payload}`, expires_at: new Date(expires).toISOString(), address: server };
}

/**
 * A LINK WORKS ONLY WHILE THE DEVICE THAT MADE IT IS PAIRED (review M4): one made
 * by a device removed since - with its server, or by itself - is refused, so a
 * removed laptop cannot pair a device, or join again, by a link it made before.
 * A link made by the clarity-pair command has no maker key.
 */
export function linkMakerPaired(issued_by) {
    return !issued_by || issued_by === 'command' || activeRecords().some(k => k.key_id === issued_by);
}

/** Exchange a link's code - once - for a new key of the device's own. */
export function redeemLink(code, device = {}, address = null) {
    pruneLinks();
    const dev = normalizeDevice(device);
    const p = typeof code === 'string' ? links.get(code) : undefined;
    if (!p) {
        console.warn(`[AUTH] Pairing refused for "${dev.device_name || dev.device_id || 'unnamed'}" from ${cleanAddress(address) || 'unknown'}: the link is unknown, used or expired`);
        const e = new AuthKeyError(410, "That link didn't work. It may have been used, or be more than 10 minutes old.");
        e.reason = 'link-unknown';
        throw e;
    }
    links.delete(code);
    if (!linkMakerPaired(p.issued_by)) {
        console.warn(`[AUTH] Pairing refused for "${dev.device_name || dev.device_id || 'unnamed'}": the link was made by ${p.issued_by}, which is no longer paired`);
        const e = new AuthKeyError(410, "That link no longer works: the device that made it was removed.");
        e.reason = 'link-maker-removed';
        throw e;
    }
    // A name the link was made with (Settings' typed name, clarity-pair --device)
    // is given on purpose, so it wins; otherwise the device's own name (H5).
    const paired = pairDevice({
        device: dev, name: p.label || dev.device_name, address,
        paired_how: p.by_command ? 'command' : 'link', paired_by: p.by_command ? 'command' : p.issued_by
    });
    console.log(`[AUTH] Paired "${paired.key_name}" (${paired.key_id}) from ${cleanAddress(address) || 'unknown'} by ${p.by_command ? 'a clarity-pair link' : `a link from ${p.issued_by}`}`);
    return paired;
}

/**
 * THIS DEVICE HELD A KEY HERE THAT NO LONGER WORKS: its key was removed (Settings > Devices,
 * or by the set). The server's own memory (the usage file: the key each device last used),
 * so the browser keeps no mark of it. Such a browser does not pair
 * itself again by a reload at localhost - only by pressing "Use this browser".
 */
function wasRemovedHere(device_id) {
    const held = device_id ? usage().devices[device_id]?.key_name : null;
    return !!held && !activeRecords().some(r => r.key_id === held);
}

/**
 * "USE THIS BROWSER" (the https-and-pairing design, Design 1): a browser on
 * this computer, at localhost, gets a key of its own with one press - the
 * power clarity-pair already gives this computer, with the typing removed.
 * The route checks the caller (lib/localTrust.js isThisComputerPage); every
 * page hears it (key-paired, paired_how 'this-computer').
 * `first`: the page's own first-visit pairing, with no press. Refused (409, reason
 * 'removed') for a browser whose key was removed here: the page asks instead.
 */
export function pairThisBrowser(device = {}, address = null, { first = false } = {}) {
    const dev = normalizeDevice(device);
    if (first && wasRemovedHere(dev.device_id)) {
        const e = new AuthKeyError(409, "This browser's key was removed from this server: it pairs again only by Use this browser");
        e.reason = 'removed';
        throw e;
    }
    const paired = pairDevice({ device: dev, name: dev.device_name, address, paired_how: 'this-computer', paired_by: 'this-computer' });
    console.log(`[AUTH] Paired "${paired.key_name}" (${paired.key_id}) from ${cleanAddress(address) || 'unknown'} by Use this browser, on this computer`);
    return paired;
}

/**
 * A NEW KEY OF THE DEVICE'S OWN, by any way of pairing (7.2): its pair record
 * signed by this server, which owns it, and a sync asked for (lib/serverSet.js
 * pair) - so every member has it. Returns what the device is given, once: the
 * key, and the members it may also use it on. Any other request this device
 * has waiting to pair is withdrawn (lib/pairRequests.js): it is paired now,
 * and a page must never be shown its own request to approve.
 * @param {string} [request_id]  the request being approved, which is decided, not withdrawn
 */
export function pairDevice({ device = {}, name = null, address = null, paired_how, paired_by, request_id = null }) {
    const key = randomKey();
    let rec;
    try {
        rec = state.node.pair({ key_id: newKeyId(), key_name: cleanName(name), key_hash: hashKey(key), key_kind: 'browser', paired_how, paired_by });
    } catch (e) { throw asKeyError(e); }
    noteKeyAdded(rec.key_id);
    useKey(rec.key_id, device, address);
    tellPages('key-paired', { key_id: rec.key_id, key_name: rec.key_name, paired_how, paired_by });
    withdrawRequestsOf(device.device_id, request_id);
    return {
        key_id: rec.key_id, key_name: rec.key_name, key, server_id: state.server_id,
        members: activeMembers().map(m => ({ server_id: m.server_id, addresses: m.addresses || [] }))
    };
}

/** Tell every paired page (TODO 023, 7.12). Telling pages never fails what it tells of. */
/**
 * WHO HEARS tellPages, set at every start, locked or not: an unlocked server
 * has no keys, but its pages still decide its link requests (issue #64).
 */
export function setPagesBroadcast({ server_id = null, broadcast } = {}) {
    state.server_id = server_id;
    if (typeof broadcast === 'function') state.broadcast = broadcast;
}

export function tellPages(event, payload) {
    try { state.broadcast(event, { server_id: state.server_id, ...payload }); } catch { /* the step stands */ }
}

/** Every page hears that the clarity-pair command made a link (4.7: loud, assertive on the page). */
export function sayCommandLink(account) {
    tellPages('pair-link-by-command', { account, at: new Date().toISOString() });
}

/** Tests only. */
export function __linksForTests() { return links; }
