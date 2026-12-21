// clarity-server/lib/pairRequests.js
//
// "ASK TO PAIR" (TODO 023, 4.11, 5.5, 5.6, 7.5): an unpaired device asks; a
// paired device approves or denies. Only an already-paired device approves -
// never the requester, which holds no key, and never a device approving a
// request it made itself (3b).
//
//   - THE CODE: 6 digits read as three pairs, each from 10 to 99 ("48 17 93"),
//     so a screen reader says "forty-eight, seventeen, ninety-three". The
//     approver checks the new device shows the same code.
//   - THE REQUESTER holds a request_secret, and hears the answer on the
//     /pair-request socket namespace - that namespace and nothing else: it
//     never joins global-broadcast. Approved, it is given its new key there, once.
//   - EVERY PAIRED PAGE hears `pair-request` (it opens the approve dialog) and
//     `pair-request-decided` (approved, denied, expired, cancelled by the
//     requester, or "paired": the device paired another way, so its request
//     is withdrawn). A page connecting while requests wait is told of each.
//     Each names the requester's device_id: a page never shows its own.
//   - EXPIRY: 5 minutes (D12). One real deadline per request - a timer cleared
//     when it is decided. There are no other timers.
//   - RATE LIMITS (4.11): at most 3 waiting, one per address; after a deny that
//     address waits 10 minutes, after 3 denies in a day 24 hours; at most 20
//     requests an hour. A refusal is 429 { reason: 'rate-limited', retry_after },
//     logged and never announced (D8).
//   - In memory only (4.6): a restart cancels every request.
//
// JOIN REQUESTS (7.6, stage 5) are the same requests with kind "server": another
// server asks to join this one's set (lib/joins.js). The same limits, counted
// separately; the same approve dialog decides them. The requester is a server,
// not a page: it waits for its answer on POST .../collect, which answers when
// the request is decided - the decision is the signal, not a timer.
//
// LINK REQUESTS (issue #64) are the same requests with kind "link": an UNLOCKED
// server asks another unlocked server to link, so the two keep each other's
// addresses up to date (lib/fleet.js). Asked like a join, decided in the same
// dialog on the asked server's pages, collected the same way; approved, the
// two are linked (lib/fleet.js linkApproved). An unlocked server has no keys,
// so any page of it may decide.

import crypto from 'crypto';
import { isLocked } from './access.js';
import { pairDevice, tellPages } from './authKeys.js';
import { AuthKeyError, cleanName, hashKey, randomKey } from './keyStore.js';
import { cleanAddress, normalizeDevice, tokensMatch } from './keyUsage.js';
import { recordControl } from './controlLog.js';
import { checkRequestSource } from './requestGuard.js';

export const REQUEST_TTL_MS = 5 * 60 * 1000;
const MAX_WAITING = 3;
const HOUR_MS = 60 * 60 * 1000;
const MAX_PER_HOUR = 20;
const DENY_WAIT_MS = 10 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DENIES_FOR_A_DAY = 3;
const NAMESPACE = '/pair-request';

const requests = new Map();   // request_id -> { request_id, secret_hash, kind, name, device_id, address, code_spoken, asked_at, expires, timer, decided, server, replaces_key, waiters }
const denies = new Map();     // "<kind> <address>" -> [time of each deny, last 24 hours]
const made = new Map();       // kind -> [time of each request, last hour]
let ns = null;
let onJoinApproved = null;    // lib/joins.js: (server, how) => what the joining server collects
let onLinkApproved = null;    // lib/fleet.js: (server) => what the linking server collects

/** The server's own record of a step nobody called a route for (an expiry). */
const SERVER = { key_name: null, device_id: null, device_name: null, address: null, origin: null, app: false };

/** Three pairs, each from 10 to 99 - and not a code another waiting request shows. */
function newCode() {
    const taken = new Set([...requests.values()].map(r => r.code_spoken));
    let code;
    do code = [0, 0, 0].map(() => crypto.randomInt(10, 100)).join(' ');
    while (taken.has(code));
    return code;
}

const isWaiting = (r) => !r.decided;
const WHAT = { device: 'Pairing', server: 'Join', link: 'Link' };
const FROM_A_SERVER = new Set(['server', 'link']);   // asked by a server, which collects its answer

/** Decided requests whose answer the requester never collected go once their time is up (no timer). */
function prune(now = Date.now()) {
    for (const [id, r] of requests) if (r.decided && r.expires <= now) requests.delete(id);
    for (const [kind, times] of made) made.set(kind, times.filter(t => now - t < HOUR_MS));
    for (const [addr, times] of denies) {
        const kept = times.filter(t => now - t < DAY_MS);
        if (kept.length) denies.set(addr, kept); else denies.delete(addr);
    }
}

/** When this address may ask again (pairing and joining are counted apart), or null: it may ask now. */
function retryAfter(kind, address, now) {
    const waiting = [...requests.values()].filter(r => isWaiting(r) && r.kind === kind);
    const mine = waiting.find(r => r.address === address);
    if (mine) return mine.expires;
    const d = denies.get(`${kind} ${address}`) || [];
    if (d.length) {
        const until = d[d.length - 1] + (d.length >= DENIES_FOR_A_DAY ? DAY_MS : DENY_WAIT_MS);
        if (until > now) return until;
    }
    if (waiting.length >= MAX_WAITING) return Math.min(...waiting.map(r => r.expires));
    const times = made.get(kind) || [];
    if (times.length >= MAX_PER_HOUR) return times[0] + HOUR_MS;
    return null;
}

/** What a paired page is told of a waiting request (7.12). */
function shown(r) {
    return {
        request_id: r.request_id, kind: r.kind, name: r.name, device_id: r.device_id, address: r.address,
        code_spoken: r.code_spoken, asked_at: new Date(r.asked_at).toISOString(), expires_at: new Date(r.expires).toISOString(),
        ...joiner(r), ...(r.kind === 'server' ? { replaces_key: r.replaces_key } : {})
    };
}

/** Every request still waiting (GET /api/auth/pair-requests, and a page that connects). */
export function waitingRequests() {
    prune();
    return [...requests.values()].filter(isWaiting).map(shown);
}

/** A request is made: rate-limited, given its code and its one deadline, and shown on every paired page. */
function makeRequest(kind, { name, device_id, address, server = null, replaces_key = false }) {
    const now = Date.now();
    prune(now);
    const addr = cleanAddress(address) || 'unknown';
    const what = WHAT[kind];
    const retry = retryAfter(kind, addr, now);
    if (retry) {
        const retry_after = new Date(retry).toISOString();
        console.warn(`[AUTH] ${what} request from ${addr} "${name}" refused by the rate limit until ${retry_after}`);
        const e = new AuthKeyError(429, `This server isn't taking requests from this ${FROM_A_SERVER.has(kind) ? 'server' : 'device'} until ${retry_after}`);
        e.reason = 'rate-limited';
        e.retry_after = retry_after;
        throw e;
    }
    const secret = randomKey();
    const r = {
        request_id: ({ device: 'pr-', server: 'jr-', link: 'lr-' })[kind] + crypto.randomBytes(8).toString('base64url'),
        secret_hash: hashKey(secret),
        kind, name, device_id, address: addr, server, replaces_key,
        code_spoken: newCode(),
        asked_at: now,
        expires: now + REQUEST_TTL_MS,
        decided: null,
        waiters: []
    };
    // THE ONE REAL DEADLINE (4.11): cleared when the request is decided.
    r.timer = setTimeout(() => expire(r.request_id), REQUEST_TTL_MS);
    r.timer.unref?.();
    requests.set(r.request_id, r);
    made.set(kind, [...(made.get(kind) || []), now]);
    console.log(`[AUTH] ${what} request ${r.request_id} from "${r.name}" at ${addr}, code ${r.code_spoken}; it lasts 5 minutes`);
    tellPages('pair-request', { ...shown(r), waiting: waitingRequests().length });
    return { request_id: r.request_id, request_secret: secret, code_spoken: r.code_spoken, expires_at: new Date(r.expires).toISOString() };
}

/**
 * An unpaired device asks (POST /api/auth/pair-requests).
 * @returns {{ request_id, request_secret, code_spoken, expires_at }}
 */
export function askToPair(device = {}, address = null) {
    const dev = normalizeDevice(device);
    return makeRequest('device', { name: cleanName(dev.device_name, 'Unnamed device'), device_id: dev.device_id, address });
}

/**
 * Another server asks to join this one's set (POST /api/fleet/join-requests, 7.6).
 * @param {object} server  { server_id, server_name, public_key, role, addresses, boot_id, browser: { device_id, device_name, key_hash, record } }
 *        as lib/joins.js checked it: the key hash is the one its own server made for the browser, and
 *        `record` the browser's pair record that server signed (identity step 2)
 * @param {boolean} replaces_key  its id is away from this set under another key (a reinstall): the dialog says so (L1)
 */
export function askToJoin(server, address = null, replaces_key = false) {
    const browser = { ...normalizeDevice(server.browser || {}), key_hash: server.browser?.key_hash, record: server.browser?.record };
    return makeRequest('server', { name: cleanName(server.server_name, 'A server'), device_id: browser.device_id, address, server: { ...server, browser }, replaces_key });
}

/**
 * An unlocked server asks this unlocked one to link (POST /api/fleet/link-requests, issue #64).
 * @param {object} server  { server_id, server_name, addresses } as lib/fleet.js checked it
 */
export function askToLink(server, address = null) {
    return makeRequest('link', { name: cleanName(server.server_name, 'A server'), device_id: null, address, server });
}

/** lib/fleet.js says what an approved link hands the asking server. */
export function handleLinkApprovals(fn) {
    onLinkApproved = fn;
}

/** lib/joins.js says what an approved join hands the joining server. */
export function handleJoinApprovals(fn) {
    onJoinApproved = fn;
}

/** A server's request (a join or a link), by its secret - or the 410 an unknown one, or a wrong secret, gets. */
function serverRequest(request_id, request_secret, kind) {
    prune();
    const r = typeof request_id === 'string' ? requests.get(request_id) : undefined;
    if (!r || r.kind !== kind || typeof request_secret !== 'string' || !tokensMatch(hashKey(request_secret), r.secret_hash)) {
        const e = new AuthKeyError(410, 'This request is no longer waiting. It was decided, or it expired.');
        e.reason = 'request-unknown';
        throw e;
    }
    return r;
}

/**
 * THE JOINING SERVER COLLECTS ITS ANSWER (POST /api/fleet/join-requests/:id/collect).
 * Answers when the request is decided - at once if it already is: approved
 * (with what it joins with, once), denied, expired or cancelled.
 */
export function collectJoin(request_id, request_secret, kind = 'server') {
    const r = serverRequest(request_id, request_secret, kind);
    if (r.decided) {
        requests.delete(r.request_id);
        return Promise.resolve(r.decided);
    }
    return new Promise((resolve) => r.waiters.push(resolve));
}

/** The joining (or linking) server withdraws its request (Escape on its page). */
export function cancelJoin(request_id, request_secret, kind = 'server') {
    const r = serverRequest(request_id, request_secret, kind);
    if (!r.decided) cancel(r.request_id);
    return {};
}

function waitingOne(request_id) {
    prune();
    const r = typeof request_id === 'string' ? requests.get(request_id) : undefined;
    if (r && isWaiting(r)) return r;
    const e = new AuthKeyError(410, 'This request is no longer waiting. It was decided, or it expired.');
    e.reason = 'request-unknown';
    throw e;
}

/**
 * The request is decided: the requester is told on its own socket (or when it
 * next connects, until the request's time is up), and every paired page hears it.
 */
/** A join request names the server asking: a page says its joining once, whichever member tells it (rc16 item 4). */
const joiner = (r) => (FROM_A_SERVER.has(r.kind) ? { server_id: r.server?.server_id || null } : {});

function decide(r, forRequester, by = null, decision = forRequester?.decision || 'cancelled') {
    clearTimeout(r.timer);
    r.decided = forRequester;
    const room = `request:${r.request_id}`;
    if (FROM_A_SERVER.has(r.kind)) {
        // The joining (or linking) server's collect, waiting now - or collecting later, until the request's time is up.
        const waiters = r.waiters.splice(0);
        if (waiters.length || !forRequester) requests.delete(r.request_id);
        for (const w of waiters) w(forRequester || { decision: 'cancelled' });
    } else if (forRequester && ns?.adapter.rooms.get(room)?.size) {
        ns.to(room).emit('pair-request-decided', forRequester);
        requests.delete(r.request_id);
    } else if (!forRequester) {
        requests.delete(r.request_id);
    }
    tellPages('pair-request-decided', {
        request_id: r.request_id, kind: r.kind, decision, name: r.name, ...joiner(r),
        by: by ? { key_id: by.key_id, key_name: by.key_name } : null
    });
}

/**
 * A paired device approves: the requester gets a key of its own (7.5).
 * @param {object} approver  { key_id, key_name, device_id }
 */
export function approveRequest(request_id, approver) {
    const r = waitingOne(request_id);
    if (approver.device_id && approver.device_id === r.device_id) throw new AuthKeyError(403, "A device can't approve its own request.");
    if (r.kind === 'link') {
        const answer = onLinkApproved(r.server);
        console.log(`[AUTH] Link request ${r.request_id} approved: "${r.name}" is linked`);
        decide(r, answer, approver);
        return { linked: { server_id: r.server.server_id, server_name: r.name } };
    }
    if (r.kind === 'server') {
        let made;
        try {
            made = onJoinApproved(r.server, { approved_by: approver.key_id, address: r.address, how: 'request' });
        } catch (e) {
            // Refused in words (the set changed since it asked): the joining server's page says why too.
            if (e.reason) decide(r, { decision: 'refused', reason: e.reason, error: e.message }, approver);
            throw e;
        }
        const { answer, browser_record, joined } = made;
        console.log(`[AUTH] Join request ${r.request_id} approved by ${approver.key_id}: "${r.name}" joined`);
        decide(r, answer, approver);
        return { record: browser_record, member: { server_id: joined.server_id, server_name: joined.server_name } };
    }
    const paired = pairDevice({ device: { device_id: r.device_id, device_name: r.name }, name: r.name, address: r.address, paired_how: 'request', paired_by: approver.key_id, request_id: r.request_id });
    console.log(`[AUTH] Pairing request ${r.request_id} approved by ${approver.key_id}: "${paired.key_name}" (${paired.key_id}) paired`);
    decide(r, { decision: 'approved', ...paired }, approver);
    return { record: { key_id: paired.key_id, key_name: paired.key_name, key_kind: 'browser', paired_how: 'request', paired_by: approver.key_id } };
}

/** A paired device denies: that address waits before it may ask again (4.11). */
export function denyRequest(request_id, approver) {
    const r = waitingOne(request_id);
    const at = `${r.kind} ${r.address}`;
    denies.set(at, [...(denies.get(at) || []), Date.now()]);
    console.log(`[AUTH] ${WHAT[r.kind]} request ${r.request_id} from "${r.name}" at ${r.address} denied${approver.key_id ? ` by ${approver.key_id}` : ''}`);
    decide(r, { decision: 'denied' }, approver);
    return {};
}

function expire(request_id) {
    const r = requests.get(request_id);
    if (!r || !isWaiting(r)) return;
    recordControl('pair-request-expired', SERVER, { request_id, name: r.name, address: r.address });
    decide(r, { decision: 'expired' });
}

function cancel(request_id) {
    const r = requests.get(request_id);
    if (!r || !isWaiting(r)) return;
    recordControl('pair-request-cancelled', { ...SERVER, device_id: r.device_id, address: r.address }, { request_id, name: r.name });
    decide(r, null);
}

/**
 * THE DEVICE IS PAIRED (lib/authKeys.js pairDevice: by a link, by Use this
 * browser, or by another of its requests approved): every request it still
 * has waiting to pair is withdrawn, and every page hears "paired" - so the
 * approve dialog closes everywhere, and no page is left showing a device its
 * own request. The requester hears "paired" too, on its own socket, as it
 * hears an approval (no key: the browser holds the one it paired with), so a
 * tab still showing its code moves on by itself. A device with no id
 * can't be matched, so nothing goes.
 * @param {string} [keep]  the request being approved, which is decided, not withdrawn
 */
export function withdrawRequestsOf(device_id, keep = null) {
    if (!device_id) return;
    for (const r of [...requests.values()]) {
        if (!isWaiting(r) || r.kind !== 'device' || r.device_id !== device_id || r.request_id === keep) continue;
        console.log(`[AUTH] Pairing request ${r.request_id} from "${r.name}" withdrawn: that device is paired now`);
        decide(r, { decision: 'paired' });
    }
}

/**
 * THE REQUESTER'S SOCKET (7.5): handshake auth { request_id, request_secret },
 * nothing else, behind the request guard. It hears pair-request-decided; it may
 * send pair-request-cancel ("Cancel request").
 */
export function attachPairRequestSockets(io) {
    ns = io.of(NAMESPACE);
    ns.use((socket, next) => {
        const h = socket.handshake || {};
        if (!isLocked()) return next(new Error('This server takes no pairing requests'));
        const source = checkRequestSource({ host: h.headers?.host, origin: h.headers?.origin });
        if (!source.ok) return next(new Error(`Refused: ${source.reason}`));
        const { request_id, request_secret } = h.auth || {};
        const r = typeof request_id === 'string' ? requests.get(request_id) : undefined;
        if (!r || typeof request_secret !== 'string' || !tokensMatch(hashKey(request_secret), r.secret_hash)) return next(new Error('request-unknown'));
        socket.data.request_id = request_id;
        next();
    });
    ns.on('connection', (socket) => {
        const id = socket.data.request_id;
        const r = requests.get(id);
        if (!r) { socket.disconnect(true); return; }
        socket.join(`request:${id}`);
        if (r.decided) {
            socket.emit('pair-request-decided', r.decided);
            requests.delete(id);
            return;
        }
        socket.on('pair-request-cancel', () => cancel(id));
    });
}

/** Tests only: forget every request, every count. */
export function __resetPairRequestsForTests() {
    for (const r of requests.values()) clearTimeout(r.timer);
    requests.clear();
    denies.clear();
    made.clear();
}
