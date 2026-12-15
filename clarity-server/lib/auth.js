// clarity-server/lib/auth.js
//
// THE KEY CHECK FOR EVERY REQUEST AND SOCKET, in whichever of the two states
// this server is in (lib/access.js decides it at start):
//   - UNLOCKED: no key. Every request and socket gets in - from its own page,
//     a page the owner named in CORS_ORIGINS, or no browser at all (a script,
//     clarity-control), under one of this machine's names. A page of any other
//     website, and a DNS-rebinding name, are refused (lib/requestGuard.js, H4).
//   - LOCKED, below: every request and socket needs a key this server accepts
//     (lib/authKeys.js), except the public paths and a member's SIGNED
//     request on the member requests (lib/serverKeys.js). Where a caller
//     comes from - even this machine - never grants anything (4.1).
//
// A key is read from the Authorization: Bearer header, the x-clarity-token
// header, or the Socket.IO handshake's auth object - never a URL query.
//
// A SESSION PASS (4.5, lib/sessionControl.js) is accepted only on a locked
// server whose "Clarity to Clarity control" is on: over HTTP for the project
// and server lists only, and on a socket for what lib/socket/safeOn.js allows.

import express from 'express';
import { isLocked } from './access.js';
import { identify, recordUse, memberById, ownIdentity, inSet, freshRequest, setNode } from './authKeys.js';
import { checkRequestSource } from './requestGuard.js';
import { isListedLocalhostPage } from './localhostPeers.js';
import { extractToken, headerDevice, normalizeDevice, cleanAddress, sayOncePerMinute } from './keyUsage.js';
import { isSignedRequest, checkRequest, signAnswer, bodyHash } from './serverKeys.js';
import { JOIN_HEADER } from './fleet.js';
import { looksLikePass } from './sessionPass.js';
import { resolvePass } from './sessionControl.js';

export { extractToken };

// A LOCKED SERVER'S PUBLIC PATHS (4.3), each with its own gate:
//   /health, /api/health    the server's name and public fields only, to a
//                           caller without a key (lib/routes/health.js)
//   /api/auth/pair/redeem   swaps a link's code for a key, once - behind the
//                           request guard (lib/requestGuard.js)
//   /api/auth/pair-requests "Ask to pair" (POST): a code to approve - behind the
//                           request guard, rate-limited (lib/pairRequests.js); GET
//                           lists them, and needs a key (the route checks it)
//   /api/auth/pair/local    the clarity-pair command: a direct local script only (lib/localTrust.js)
//   /api/auth/pair/this-browser  "Use this browser": a page at localhost on this computer only -
//                           behind the request guard, then lib/localTrust.js isThisComputerPage
//   /api/update/progress    the updater on THIS machine: a direct local script only
//   /api/security/listen    a key, or clarity-access open-network / close-network:
//                           a direct local script only (lib/routes/security.js)
//   /api/fleet/join-requests                another server asking to join (7.6), and its
//   /api/fleet/join-requests/<id>/collect   collect and cancel (the request's secret) - behind
//   /api/fleet/join-requests/<id>/cancel    the request guard, rate-limited (lib/joins.js)
//   /api/fleet/join/result     the page that asked to join collects its result,
//                              by its one-time secret - behind the request guard
const PUBLIC_PATHS = new Set(['/health', '/api/health', '/api/auth/pair/redeem', '/api/auth/pair-requests', '/api/auth/pair/local', '/api/auth/pair/this-browser', '/api/update/progress', '/api/security/listen', '/api/fleet/join-requests', '/api/fleet/join/result']);
const GUARDED_PUBLIC_PATHS = new Set(['/api/auth/pair/redeem', '/api/auth/pair/this-browser', '/api/auth/pair-requests', '/api/fleet/join-requests', '/api/fleet/join/result']);
const JOIN_ANSWER_PATH = /^\/api\/fleet\/join-requests\/[A-Za-z0-9_-]{1,64}\/(collect|cancel)$/;
const isPublic = (p) => PUBLIC_PATHS.has(p) || JOIN_ANSWER_PATH.test(p);
const isGuarded = (p) => GUARDED_PUBLIC_PATHS.has(p) || JOIN_ANSWER_PATH.test(p);

// WHAT A MEMBER ASKS ANOTHER (lib/fleet.js), each SIGNED by the member and
// answered signed, on a locked server only: its /health, the one
// exchange of lists and records at each sync, and whether a session pass it
// was shown is valid (4.5). Each is safe to repeat.
export const MEMBER_REQUESTS = new Set(['GET /health', 'POST /api/fleet/sync', 'POST /api/fleet/set', 'POST /api/fleet/check-pass']);
// THE SET'S OWN ROUTES (identity step 2): a server the set knows but that is not a
// member now - one that needs to rejoin, one of a closed set, one removed - is
// answered here, signed, so it can learn where it stands. Nothing else is open to it.
const SET_REQUESTS = new Set(['POST /api/fleet/sync', 'POST /api/fleet/set']);

/** The join record a server sends in a header when it introduces itself, or null. */
function introOf(headers) {
    const raw = headers?.[JOIN_HEADER];
    if (typeof raw !== 'string' || !raw || raw.length > 8192) return null;
    try { return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')); } catch { return null; }
}

// WHAT A SESSION PASS MAY ASK OVER HTTP (4.4): the project list and the server
// list, which clarity-control reads to find a session and a joined server.
// Everything else - links, approvals, removals, joins, switches, settings,
// updates, projects - is refused. Control itself is over the socket (safeOn).
const PASS_REQUESTS = new Set(['GET /api/projects', 'GET /api/fleet']);

// WHICH OF THE TWO (rc24 on real machines): a request that carried no key, or one with a key this server does
// not hold - "no key this locked server accepts" said both, and the two have different causes.
const keyWhy = (token) => (token ? 'a key this locked server does not hold' : 'no key');

/**
 * Refusals are logged, never announced (D8): at most one line per caller per
 * minute - except a refused pairing-code redeem, said every time, so a link
 * that failed is never hidden behind that device's other refusals.
 */
function logRefused(surface, device, address, why = 'no key this locked server accepts') {
    const who = device?.device_id || cleanAddress(address) || 'unknown';
    const line = `[AUTH] Refused ${surface} from ${who}${device?.device_name ? ` "${device.device_name}"` : ''} (${cleanAddress(address) || '?'}): ${why}`;
    if (surface.startsWith('POST /api/auth/pair/redeem')) console.warn(line);
    else sayOncePerMinute(`refused:${who}`, line);
}

/** A pass that is not accepted here, in the words clarity-control prints. */
function passRefusal({ reason, server_name: name }) {
    return reason === 'session-control-off'
        ? { ok: false, reason, error: `Clarity to Clarity control is off on ${name}` }
        : { ok: false, reason, error: `${name} doesn't accept that session pass` };
}

function passMiddleware(req, res, next, token, device) {
    resolvePass(token).then((r) => {
        if (!r.ok) {
            logRefused(`${req.method} ${req.path}`, device, req.ip, `a session pass (${r.reason})`);
            return res.status(403).json(passRefusal(r));
        }
        if (!PASS_REQUESTS.has(`${req.method} ${req.path}`)) {
            logRefused(`${req.method} ${req.path}`, device, req.ip, `${r.pass.session_name}'s session pass can't do that`);
            return res.status(403).json({ ok: false, reason: 'pass-cannot', error: "A session pass can't do that" });
        }
        req.auth_pass = r.pass;
        next();
    }, next);
}

/**
 * A SERVER'S SIGNED REQUEST (lib/serverKeys.js): checked from the headers
 * alone - before any body is read - against the key this server's set holds
 * for the sender (lib/serverSet.js keyFor; a join record in a header lets a
 * new member introduce itself). A request taken before - a copy sent again -
 * or older than those taken is refused (review M1). A member may make every
 * member request; a server the set knows that is not a member now only the
 * set's own routes, where it is answered with where it stands.
 * Accepted: req.auth_member (a member) or req.auth_peer (any known sender), and
 * the hash its body must have (checked as it is read: peerBodyCheck); every
 * answer to it is signed. Refused: 401, unsigned, said in the log once a minute.
 */
function memberMiddleware(req, res, next) {
    const me = ownIdentity();
    const route = `${req.method} ${req.path}`;
    const node = setNode();
    let checked = me && node && MEMBER_REQUESTS.has(route)
        ? checkRequest({ headers: req.headers, method: req.method, path: req.originalUrl, self: me.server_id, publicKeyOf: (id) => node.keyFor(id, introOf(req.headers)) })
        : { ok: false, why: inSet() ? 'a signed request on a route that takes none' : 'this server is in no group' };
    if (checked.ok && !freshRequest(checked.public_key, checked.count)) checked = { ok: false, why: 'it was taken before, or is older than those taken' };
    const member = checked.ok ? memberById(checked.from) : null;
    if (checked.ok && !member && !SET_REQUESTS.has(route)) checked = { ok: false, why: `${checked.from.slice(0, 64)} is not a member of this server's group now` };
    if (!checked.ok) {
        logRefused(route, null, req.ip, `a server's signed request (${checked.why})`);
        return res.status(401).json({ ok: false, error: 'This server does not know the sender as a member' });
    }
    req.auth_member = member;
    req.auth_peer = { server_id: checked.from };
    req.peer_body_hash = checked.body_hash;
    const json = res.json.bind(res);
    res.json = (body) => json(signAnswer({ identity: me, asker: checked.from, answerer: me.server_id, nonce: checked.nonce, status: res.statusCode, body }));
    next();
}

/**
 * A MEMBER'S BODY IS THE ONE IT SIGNED: express.json's verify hook hashes the
 * exact bytes as they arrive (lib/server.js); a request it did not see - no
 * body, or one express.json does not read - must have signed the empty body.
 */
function peerBodyVerify(req, res, buf) {
    if (!req.peer_body_hash) return;
    req.peer_body_checked = true;
    if (bodyHash(buf) !== req.peer_body_hash) {
        const e = new Error('The body is not the one the member signed');
        e.status = 400;
        throw e;
    }
}

/**
 * THE BODY READERS, after the key check (lib/server.js). A SIGNED body - a
 * member's, or a server the group knows that is not a member now (away, or
 * removed: the set's own routes, SET_REQUESTS) - is hashed as it is read,
 * against the hash its signature covers, with a small limit of its own: the
 * records, members and server list, nothing more. rc16 item 7: chosen by
 * "is a member", an away server's body was never hashed, so every exchange it
 * sent was a 400 - and it never heard it had to rejoin.
 */
export function bodyReaders() {
    const signedJson = express.json({ limit: '1mb', verify: peerBodyVerify });
    const json = express.json({ limit: '10mb' });
    return [(req, res, next) => (req.peer_body_hash ? signedJson : json)(req, res, next), express.text(), peerBodyCheck];
}

/** After the body parsers: a signed request whose body was not hashed as it was read had none. */
function peerBodyCheck(req, res, next) {
    if (!req.peer_body_hash || req.peer_body_checked) return next();
    const empty = req.body === undefined || (typeof req.body === 'object' && req.body !== null && !Object.keys(req.body).length) || req.body === '';
    if (empty && req.peer_body_hash === bodyHash('')) return next();
    res.status(400).json({ ok: false, error: 'The body is not the one the member signed' });
}

function lockedMiddleware(req, res, next) {
    req.auth_member = null;
    req.auth_peer = null;
    if (isSignedRequest(req.headers)) {
        req.auth_key_name = null;
        req.auth_key_id = null;
        return memberMiddleware(req, res, next);
    }
    const token = extractToken(req);
    const record = identify(token);
    req.auth_key_name = record?.key_name || null;
    req.auth_key_id = record?.key_id || null;
    const device = headerDevice(req.headers);
    if (isPublic(req.path)) {
        // A request that PRESENTS a session pass is always held to what a pass
        // may do (4.5), even on a path open to other callers - so a pass can't
        // do there what its session could only do by dropping the pass.
        if (!record && looksLikePass(token)) return passMiddleware(req, res, next, token, device);
        if (!record && isGuarded(req.path)) {
            const source = checkRequestSource({ host: req.headers.host, origin: req.headers.origin });
            if (!source.ok) {
                logRefused(`${req.method} ${req.path} (${source.reason})`, device, req.ip);
                return res.status(403).json({ ok: false, error: `Refused: ${source.reason}` });
            }
        }
        if (record) recordUse(record, device, req.ip);
        return next();
    }
    if (req.method === 'OPTIONS') return next();   // a CORS preflight carries no key
    if (record) {
        recordUse(record, device, req.ip);
        return next();
    }
    if (looksLikePass(token)) return passMiddleware(req, res, next, token, device);
    logRefused(`${req.method} ${req.path}`, device, req.ip, keyWhy(token));
    res.status(401).json({ ok: false, error: 'This server needs pairing' });
}

function lockedSocketGuard(socket, next) {
    const h = socket.handshake || {};
    const device = normalizeDevice(h.auth || {});
    const token = extractToken({ headers: h.headers, auth: h.auth });
    const record = identify(token);
    socket.data = socket.data || {};
    socket.data.device_id = device.device_id;
    socket.data.device_name = device.device_name;
    socket.data.auth_key_name = record?.key_name || null;
    socket.data.auth_key_id = record?.key_id || null;
    socket.data.presented_key = record ? token : null;
    if (!record && looksLikePass(token)) {
        // Checked once, for this connection only (4.5); a pass cancelled later closes it.
        resolvePass(token).then((r) => {
            if (!r.ok) {
                logRefused('a socket connection', device, h.address, `a session pass (${r.reason})`);
                return next(new Error(passRefusal(r).error));
            }
            socket.data.pass = r.pass;
            socket.data.auth_key_name = `${r.pass.session_name} (session pass)`;
            next();
        }, next);
        return;
    }
    if (!record) {
        logRefused('a socket connection', device, h.address, keyWhy(token));
        return next(new Error('Unauthorized: this server needs pairing'));
    }
    recordUse(record, device, h.address);
    next();
}

/**
 * An unlocked server lets every request in with no key - but only from where
 * a person or script of its own would call it (checkRequestSource): its own
 * page, a page a server in its own list served, CORS_ORIGINS. A page of
 * any other website could otherwise run sessions here, and CORS does not stop
 * the request, only the page reading its answer.
 */
function unlockedMiddleware(req, res, next) {
    req.auth_key_name = null;
    req.auth_key_id = null;
    req.auth_member = null;
    const source = checkRequestSource({ host: req.headers.host, origin: req.headers.origin }, { fleetPages: true });
    if (source.ok) return next();
    // A page at localhost on another machine in its list (lib/localhostPeers.js) - only
    // when the Host is one of this server's names, as for every other page.
    if (!source.bad_host) return isListedLocalhostPage({ origin: req.headers.origin, remoteAddress: req.socket?.remoteAddress, headers: req.headers })
        .then(yes => (yes ? next() : refuseUnlocked(req, res, source)), next);
    refuseUnlocked(req, res, source);
}

function refuseUnlocked(req, res, source) {
    logRefused(`${req.method} ${req.path} (${source.reason})`, headerDevice(req.headers), req.ip, "not from this server's own page, a server in its list, or a page named in CORS_ORIGINS");
    res.status(403).json({ ok: false, error: `Refused: ${source.reason}` });
}

/**
 * An unlocked server lets every socket in from the same places (a WebSocket is
 * not held back by CORS at all); it notes only which device it says it is.
 */
function unlockedSocketGuard(socket, next) {
    const h = socket.handshake || {};
    const device = normalizeDevice(h.auth || {});
    const source = checkRequestSource({ host: h.headers?.host, origin: h.headers?.origin }, { fleetPages: true });
    const admit = () => {
        socket.data = socket.data || {};
        socket.data.device_id = device.device_id;
        socket.data.device_name = device.device_name;
        socket.data.auth_key_name = null;
        next();
    };
    const refuse = () => {
        logRefused(`a socket connection (${source.reason})`, device, h.address, "not from this server's own page, a server in its list, or a page named in CORS_ORIGINS");
        next(new Error(`Refused: ${source.reason}`));
    };
    if (source.ok) return admit();
    // The same rule as HTTP: a page at localhost on another machine in its list.
    if (source.bad_host) return refuse();
    isListedLocalhostPage({ origin: h.headers?.origin, remoteAddress: socket.request?.socket?.remoteAddress ?? h.address, headers: h.headers || {} })
        .then(yes => (yes ? admit() : refuse()), next);
}

/** Express middleware, before every router and body parser. */
export function createAuthMiddleware() {
    return (req, res, next) => (isLocked() ? lockedMiddleware(req, res, next) : unlockedMiddleware(req, res, next));
}

/** Socket.IO handshake guard, for io.use and io.of(ns).use. */
export function createSocketAuthGuard() {
    return (socket, next) => (isLocked() ? lockedSocketGuard(socket, next) : unlockedSocketGuard(socket, next));
}

/**
 * THE ONE KEY CHECK FOR ACTIONS THAT ALWAYS NEED A KEY: creating a project,
 * updating, reading activity, changing the server list. Unlocked, there are
 * no keys and every caller may; locked, the middleware has already refused a
 * keyless caller, and a member's signed request is no key here.
 * @param {object} refusal  the route's own 401 body, so each caller keeps its wording
 * @returns {boolean} true when the request may go on; false once 401 is sent
 */
export function requireKey(req, res, refusal) {
    if (!isLocked() || req.auth_key_name) return true;
    res.status(401).json(refusal);
    return false;
}

/** Is this server in a set, and so does it take part in the shared list (lib/fleet.js)? Only locked, with a member. */
export function takesPartInSet() {
    return isLocked() && inSet();
}
