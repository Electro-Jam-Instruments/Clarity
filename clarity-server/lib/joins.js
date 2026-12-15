// clarity-server/lib/joins.js
//
// JOINING SERVERS (TODO 023, 5.3, 6(c), 7.6; D10, D13). One way only: a new
// server (D) joins an EXISTING set (A).
//
//   On D, from its own page ("Join a server"): D finds A by name or address
//   (or a join link made on A), and asks it. A MAKES THE CODE (6 digits, pairs
//   10 to 99) and every paired page of A opens the approve dialog ("Join
//   request 1 of 1, for HOME-SERVER" - "A server named LAPTOP, from 192.168.1.21, wants
//   to join. ..."). D's page shows the same code.
//   Approved (or a join link): A SIGNS A JOIN RECORD in its set (identity step 2,
//   lib/serverSet.js) naming D, its key, the device that approved it, and the
//   pair record of the browser that asked - signed by D, which owns it - and D
//   COLLECTS THE WHOLE SET. D takes the set's state in place of its own (wording
//   34); a D that was in a set before leaves it first and carries its own
//   unpairs, and its own pairs too when it was in a set (a Join that puts two
//   sets together). The browser that asked gets a key that works on every
//   member. No role check: dev and production may join (D10).
//   REFUSED IN WORDS: D already in the set, or waiting to rejoin it (33); A
//   waiting to rejoin its own (26); a Remove under way on A; a key removed as
//   lost or stolen; an id in the set under another key; a full set (36). A
//   server on another port is never contacted at all (onOwnPort): to it there is
//   nothing there, so nothing names it (Brett, 2026-11-26).
//
// IDENTITIES, AND NOTHING USABLE IN THE ANSWER (lib/serverKeys.js):
//   - D sends its public key; A's join record carries it, signed. A's answer
//     carries the whole set, so D holds every member's key as the set does.
//   - A's answer is SIGNED by A, for D, over a random value D sent with its
//     collect: an answer unsigned or signed by another key is no answer.
//   - A JOIN LINK CARRIES THE FINGERPRINT OF A's KEY. D refuses an answer from
//     any other key, in words on its page. A join by request pins the key A
//     gave when it took the request; a spoken code tied to the keys is a later
//     step, so a join by code gives no protection against someone in the middle.
//   - THE LINK'S CODE NEVER TRAVELS (review H1). The link carries a public id
//     and the secret code; D sends the id and a proof that it holds the code
//     (lib/serverKeys.js joinLinkProof), over its own word on itself and A's
//     fingerprint. Someone in the middle can only pass D's request on
//     unchanged, which joins D - so joining by link is safe on a network you
//     do not trust.
//   - THE BROWSER'S KEY IS MADE ON D. Only its hash goes to A, whose record of
//     it says it came with D (came_with). No key travels between the servers.
//
// The joining server waits for the decision on one request to A's collect
// route, which answers when the request is decided - its 5-minute deadline
// included (lib/pairRequests.js). No timer here.
//
// In memory only: a join waiting on D, its result held for the page that asked,
// and A's join links (10 minutes, once).
//
// THE ASKING PAGE COLLECTS ITS RESULT (review M4, 2026-11-21). The decision -
// and, approved, the key from the set - is held on D until the page that asked
// collects it with the one-time secret POST /api/fleet/join gave it
// (POST /api/fleet/join/result). The page collects on join-decided, when
// Settings > Servers opens, and when it loads: a reload or a dropped socket at
// the moment of approval no longer locks that browser out of its own server,
// whose records the join replaced. join-decided itself carries no key.

import { isLocked, listenState } from './access.js';
import { activeMembers, retagSockets, tellPages, originOf, ownIdentity, linkMakerPaired, setNode, inSet } from './authKeys.js';
import { AuthKeyError, cleanName, randomKey, hashKey, newKeyId } from './keyStore.js';
import { SetError, pairShape } from './serverSet.js';
import { SET_WORDS } from '../../shared/config/setWords.js';
import { isPublicKey, fingerprint, signJoinAnswer, openJoinAnswer, newNonce, joinLinkProof, sameProof } from './serverKeys.js';
import { allSockets, normalizeDevice } from './keyUsage.js';
import { listFleet, mergeFleet, selfAddresses } from './fleet.js';
import { peerFetch } from './peerTransport.js';
import { requestDiscovery } from './tailnetDiscovery.js';
import { askToJoin, collectJoin, cancelJoin, handleJoinApprovals } from './pairRequests.js';
import crypto from 'crypto';
import { serverIdentity } from './serverIdentity.js';
import { getServerRole } from '../src/serverRole.js';

const LINK_TTL_MS = 10 * 60 * 1000;
const LINK_PREFIX = 'clarity-join:';
const state = { io: null, port: null, httpsPort: null, waiting: null, pickup: null };   // pickup: { hash, result }
const links = new Map();   // link_id -> { code, expires, issued_by }

/**
 * @param {object} o
 * @param {object} o.io          the Socket.IO server: this server's pages
 * @param {number} o.port        this server's HTTP port
 * @param {number} [o.httpsPort] this server's HTTPS port (default: HTTP + 400)
 */
export function initJoins({ io = null, port = null, httpsPort = null } = {}) {
    state.io = io;
    state.port = port;
    state.httpsPort = httpsPort || (port ? port + 400 : null);
    state.waiting = null;
    state.pickup = null;
    links.clear();
    handleJoinApprovals(approveJoin);
}

const now = () => new Date().toISOString();

/** Every address this server has: those it publishes in the server list, and those it listens on (lib/fleet.js). */
function ownAddresses() {
    const listed = listFleet().find(e => e.self)?.addresses || [];
    return [...new Set([...listed, ...selfAddresses()])];
}

/** This server as the joining one shows it: its id, key, name, role and addresses as they are now. */
function selfEntry() {
    const me = serverIdentity();
    return { server_id: me.server_id, server_name: me.server_name, public_key: ownIdentity().public_key, role: getServerRole(), addresses: ownAddresses() };
}

const KEY_HASH_RE = /^sha256:[A-Za-z0-9_-]{43}$/;

/** A joining server's word on itself, checked: what a join request or a join link's collect carries. */
function checkServer(server) {
    const s = server && typeof server === 'object' ? server : {};
    if (typeof s.server_id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(s.server_id)) throw new AuthKeyError(400, 'server_id is missing or not valid');
    if (s.server_id === serverIdentity().server_id) throw new AuthKeyError(409, 'A server cannot join itself');
    if (!isPublicKey(s.public_key)) throw new AuthKeyError(400, 'The joining server sent no identity');
    if (typeof s.browser?.key_hash !== 'string' || !KEY_HASH_RE.test(s.browser.key_hash)) throw new AuthKeyError(400, 'The joining server sent no key for its browser');
    const record = pairShape(s.browser.record);
    if (!record || record.key_hash !== s.browser.key_hash || record.owner !== s.server_id) throw new AuthKeyError(400, 'The joining server sent no record of its browser');
    return {
        server_id: s.server_id,
        public_key: s.public_key,
        server_name: cleanName(s.server_name, s.server_id.slice(0, 32)),
        role: typeof s.role === 'string' ? s.role.slice(0, 16) : null,
        addresses: (Array.isArray(s.addresses) ? s.addresses : []).map(originOf).filter(Boolean).slice(0, 40),
        boot_id: typeof s.boot_id === 'string' ? s.boot_id.slice(0, 64) : null,
        browser: { ...normalizeDevice(s.browser), key_hash: s.browser.key_hash, record },
        waiting: s.waiting === true
    };
}

// --- on A, the server joined ---------------------------------------------------------

/** A refusal of a join, in words (shared/config/setWords.js), with its reason word for the page. */
function joinRefusal(status, reason, words) {
    const e = new AuthKeyError(status, words);
    e.reason = reason;
    return e;
}

/**
 * A SERVER JOINS THIS ONE'S SET: approved on a paired device, or by a join
 * link. The join record is signed here, after the joining server has asked
 * (lib/serverSet.js approveJoin): its key, the device that approved it, and its
 * browser's pair record, signed by the joining server. Every page hears it
 * (server-joined). The answer carries the whole set - nothing in it opens anything.
 * @returns {{ answer: object, joined: object }}
 */
/** The set's checks of a join, in words: run when a join is asked, and again when it is approved. */
function checkJoin(server, fn) {
    try {
        return fn();
    } catch (e) {
        if (!(e instanceof SetError)) throw e;
        const me = serverIdentity().server_name;
        const words = { 'already-member': SET_WORDS.alreadyInSet(server.server_name), 'waiting-to-rejoin': SET_WORDS.waitingToRejoin(server.server_name, me),
            waiting: SET_WORDS.waitingCannotApprove(me), removing: SET_WORDS.removingNow(me), full: SET_WORDS.setFull(32), 'lost-key': `${server.server_name} was removed from this set as lost or stolen. It cannot join again with the same identity.` }[e.reason] || e.message;
        throw joinRefusal(e.status, e.reason || 'refused', words);
    }
}

function approveJoin(server, { approved_by, address = null, how }) {
    const made = checkJoin(server, () => setNode().approveJoin({ ...server, browser: server.browser.record }, { approved_by }));
    mergeFleet([{ server_id: server.server_id, name: server.server_name, addresses: server.addresses, role: server.role }]);
    console.log(`[AUTH] ${server.server_name} (${server.server_id}) joined this server's set ${how === 'join-link' ? 'by a join link' : `approved by ${approved_by}`}; its browser is ${server.browser.record.key_id}`);
    const browser = server.browser.record;
    // key_id and paired_by: the page that made a join link copies the new browser's record to the other members (7.8).
    tellPages('server-joined', { joined_server_id: server.server_id, joined_server_name: server.server_name, how, key_id: browser.key_id, paired_by: approved_by });
    const self = selfEntry();
    return {
        answer: {
            decision: 'approved',
            server: self,
            set: made,
            members: [self, ...activeMembers().filter(m => m.server_id !== server.server_id)],
            browser_key: { key_id: browser.key_id, key_name: browser.key_name }
        },
        browser_record: { key_id: browser.key_id, key_name: browser.key_name, key_kind: 'browser', paired_how: 'join', paired_by: approved_by, came_with: server.server_id },
        joined: server
    };
}

/** POST /api/fleet/join-requests: another server asks to join (public, request guard, rate limits). */
export function askedToJoin(body, address) {
    if (!isLocked()) throw new AuthKeyError(409, 'This server takes no join requests');
    const server = checkServer(body);
    const { replaces_key } = checkJoin(server, () => setNode().joinCheck(server));   // refused in words before any dialog opens
    const me = serverIdentity();
    return { ...askToJoin(server, address, replaces_key), server_id: me.server_id, server_name: me.server_name, public_key: ownIdentity().public_key };
}

/** POST /api/fleet/join-link: a one-time join link (any device key; 10 minutes). */
export function issueJoinLink({ issued_by, address }) {
    if (!isLocked()) throw new AuthKeyError(409, 'This server is not locked');
    pruneLinks();
    const code = randomKey();
    const link_id = `l-${randomKey().slice(0, 22)}`;
    const expires = Date.now() + LINK_TTL_MS;
    links.set(link_id, { code, expires, issued_by });
    const addresses = [...new Set([originOf(address), ...ownAddresses()].filter(Boolean))];
    // The link carries this server's identity, as its key's fingerprint: the
    // joining server refuses an answer from any other key. The code is
    // for the person carrying the link; only its link_id and a proof travel.
    const payload = Buffer.from(JSON.stringify({ addresses, server_id: serverIdentity().server_id, fingerprint: fingerprint(ownIdentity().public_key), link_id, code }), 'utf8').toString('base64url');
    console.log(`[AUTH] Join link made by key ${issued_by}; it works once, for 10 minutes`);
    return { join_link: `${LINK_PREFIX}${payload}`, expires_at: new Date(expires).toISOString() };
}

function pruneLinks(t = Date.now()) {
    for (const [id, l] of links) if (l.expires <= t) links.delete(id);
}

/**
 * POST /api/fleet/join-requests/:request_id/collect (public): the joining
 * server's answer. "link": the join link's id, the joining server's word on
 * itself as a string, and its proof that it holds the link's code (review H1):
 * joined at once, no approval. Otherwise the request's secret: answered when
 * it is decided.
 */
export async function collect(request_id, { request_secret, link_id, server, nonce, proof } = {}, address = null) {
    if (request_id !== 'link') return collectJoin(request_id, request_secret);
    pruneLinks();
    const l = typeof link_id === 'string' ? links.get(link_id) : undefined;
    const proved = !!l && typeof server === 'string' && typeof nonce === 'string' && !!nonce
        && sameProof(proof, joinLinkProof({ code: l.code, link_id, fingerprint: fingerprint(ownIdentity().public_key), nonce, server }));
    if (!proved) {
        if (l) console.warn(`[AUTH] A join by link ${String(link_id).slice(0, 24)} did not prove it holds the link's code: refused`);
        const e = new AuthKeyError(410, "That join link didn't work. It may have been used, or be more than 10 minutes old.");
        e.reason = 'link-unknown';
        throw e;
    }
    let said = null;
    try { said = JSON.parse(server); } catch { /* checkServer refuses it */ }
    const checked = checkServer(said);
    links.delete(link_id);
    if (!linkMakerPaired(l.issued_by)) {
        console.warn(`[AUTH] A join by link ${String(link_id).slice(0, 24)} was refused: the device that made it (${l.issued_by}) is no longer paired`);
        const e = new AuthKeyError(410, 'That join link no longer works: the device that made it was removed.');
        e.reason = 'link-maker-removed';
        throw e;
    }
    // Approved by the key that made the link: the join record names it, so "let in by" can be followed (F-2).
    return approveJoin(checked, { approved_by: l.issued_by, address, how: 'join-link' }).answer;
}

/**
 * A collect's answer, SIGNED by this server for the joining server that asked
 * (`asker`), over the random value it sent. Every collect answer is,
 * in the join context: it never opens as a member's answer (review M2).
 */
export function signedCollectAnswer({ asker, nonce } = {}, status, body) {
    const me = ownIdentity();
    return signJoinAnswer({ identity: me, asker: String(asker || '').slice(0, 64), answerer: me.server_id, nonce: String(nonce || '').slice(0, 128), status, body: { ...body, public_key: me.public_key } });
}

/** POST /api/fleet/join-requests/:request_id/cancel (public, the request's secret). */
export function cancelled(request_id, { request_secret } = {}) {
    return cancelJoin(request_id, request_secret);
}

// --- on D, the server joining ---------------------------------------------------------

/**
 * One request to another server, through the one way out (lib/peerTransport.js);
 * status 0 when it could not be reached. `wait` (a collect): no time limit on
 * the answer - a person is deciding - and still one of that server's sockets.
 */
async function post(url, body, { wait = false } = {}) {
    try {
        const res = await peerFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), wait });
        let data = null;
        try { data = await res.json(); } catch { /* not JSON */ }
        return { status: res.status, data };
    } catch {
        return { status: 0, data: null };
    }
}

/** Who answers at an address: a LOCKED Clarity server, by its public /health (D1: its name only). */
async function lockedAt(base) {
    let r = null;
    try { r = await (await peerFetch(`${base}/health`)).json(); } catch { /* no Clarity server answers there */ }
    return r?.service === 'clarity-server' && r.locked === true ? { base, server_name: r.server_name || new URL(base).hostname } : null;
}

async function firstLockedAt(addresses) {
    for (const a of addresses) {
        const found = await lockedAt(a);
        if (found) return found;
    }
    return null;
}

/**
 * A SERVER JOINS ONLY SERVERS ON ITS OWN PORT (Brett, 2026-11-26). Production,
 * dev and test run side by side on one machine on different ports, and each
 * port is its own set: a test server on 3009 that found a machine's dev server
 * on 3008 by name joined the whole dev set. So every way of joining - by name,
 * by address, by link - reaches only this server's own HTTP port or its HTTPS
 * partner. An address on another port is never contacted: to this server there
 * is nothing there, and it says so as it would for any address where nothing
 * answers (Brett: "either there is a host there or not").
 */
const portOf = (base) => { const u = new URL(base); return Number(u.port || (u.protocol === 'https:' ? 443 : 80)); };
const onOwnPort = (base) => {
    try { return portOf(base) === (new URL(base).protocol === 'https:' ? state.httpsPort : state.port); } catch { return false; }
};

/**
 * FIND A SERVER BY NAME (5.3): this server's list, then servers found on
 * Tailscale (which land in the list), then <name>.local, then the bare name -
 * only ever on this server's own port (onOwnPort).
 */
async function findByName(name) {
    const wanted = String(name || '').trim().toLowerCase();
    if (!wanted) return null;
    // A listed server is asked at its names before its numbers: the address that
    // answers is the one the member is recorded and shown by (finish).
    const listed = () => listFleet().filter(e => !e.self && String(e.name || '').toLowerCase() === wanted).flatMap(e => e.addresses).filter(onOwnPort).sort(namesFirst);
    let found = await firstLockedAt(listed());
    if (found) return found;
    await requestDiscovery({ fresh: true });
    found = await firstLockedAt(listed());
    if (found) return found;
    const host = wanted.replace(/[^a-z0-9.-]/g, '');
    if (!host) return null;
    const guesses = [`${host}.local`, host].flatMap(h => [`http://${h}:${state.port}`, `https://${h}:${state.httpsPort}`]);
    return firstLockedAt(guesses);
}

/** 0 a name, 1 an IPv4 address, 2 an IPv6 address - names first, the order kept within each. */
const addressRank = (a) => (/\/\/\[/.test(a) ? 2 : /\/\/\d+\.\d+\.\d+\.\d+(:|\/|$)/.test(a) ? 1 : 0);
const namesFirst = (a, b) => addressRank(a) - addressRank(b);

const isLoopbackUrl = (base) => {
    try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname); } catch { return false; }
};

/** What a join link carries, or null. */
function readJoinLink(text) {
    const t = String(text || '').trim();
    if (!t.startsWith(LINK_PREFIX)) return null;
    try {
        const v = JSON.parse(Buffer.from(t.slice(LINK_PREFIX.length), 'base64url').toString('utf8'));
        const addresses = (Array.isArray(v?.addresses) ? v.addresses : []).map(originOf).filter(Boolean);
        return addresses.length && typeof v.code === 'string' && typeof v.link_id === 'string' && typeof v.server_id === 'string' && typeof v.fingerprint === 'string'
            ? { addresses, server_id: v.server_id, fingerprint: v.fingerprint, link_id: v.link_id, code: v.code } : null;
    } catch { return null; }
}

/**
 * THIS server's word on itself, for the server it joins: its identity, where
 * that server reaches it - this machine's loopback too when they share a
 * machine - and the HASH of the key it made for the browser that asked.
 */
function selfForJoin(target, asker, browser_key, record) {
    const me = serverIdentity();
    // By name first (names before numbers): the other server's pages show and use the first address.
    const loopback = isLoopbackUrl(target.base) ? [`http://localhost:${state.port}`, `http://127.0.0.1:${state.port}`] : [];
    return { server_id: me.server_id, server_name: me.server_name, public_key: ownIdentity().public_key, role: getServerRole(), addresses: [...loopback, ...ownAddresses()], boot_id: me.boot_id,
        browser: { device_id: asker.device_id, device_name: asker.device_name, key_hash: hashKey(browser_key), record },
        waiting: setNode().view().mode === 'waiting' };
}

/** The asking browser's pair record, signed by this server, which owns it: the set takes it with the join. */
function browserRecord(asker, browser_key) {
    return setNode().signOwnPair({ key_id: newKeyId(), key_name: cleanName(asker.device_name), key_hash: hashKey(browser_key), key_kind: 'browser', paired_how: 'join', paired_by: null });
}

/**
 * THE OTHER SERVER'S ANSWER TO A COLLECT, if it is signed by the identity
 * expected - for this server, over the random value it sent - else null: no
 * answer. `public_key` pinned when the request was taken, or `fingerprint`
 * from a join link: then the key the answer names must have it.
 */
function openCollect(r, { nonce, server_id, public_key = null, fingerprint: wanted = null }) {
    let named = null;
    try { named = JSON.parse(r.data?.signed)?.public_key || null; } catch { /* not an envelope */ }
    const key = public_key || (wanted && isPublicKey(named) && fingerprint(named) === wanted ? named : null);
    if (!key) return null;
    const answer = openJoinAnswer({ envelope: r.data, public_key: key, asker: serverIdentity().server_id, answerer: server_id, nonce, status: r.status });
    if (!answer || (answer.decision === 'approved' && answer.server?.public_key !== key)) return null;
    return answer;
}

/** Is that server one of this server's members already (wording 33)? */
function alreadyMember({ server_id = null, server_name = null }) {
    if (!inSet()) return false;
    return activeMembers().some(m => (server_id && m.server_id === server_id) || (server_name && String(m.server_name).toLowerCase() === String(server_name).toLowerCase()));
}

const refused = (reason, extra = {}) => ({ ok: false, reason, ...extra });

/**
 * JOIN A SERVER (POST /api/fleet/join on THIS server, any device key).
 * @param {{ name?: string, address?: string, join_link?: string }} body
 * @param {{ device_id, device_name }} asker  the browser that asked: it is paired with the set
 * @returns {Promise<object>} { request_id, code_spoken, expires_at, target } while a paired device of the
 *   other server decides; { decision: 'approved', target } for a join link; or { ok: false, reason }
 */
export async function startJoin(body = {}, asker = {}) {
    if (!isLocked()) throw new AuthKeyError(409, 'This server is not locked; lock it first');
    const link = body.join_link ? readJoinLink(body.join_link) : null;
    if (body.join_link && !link) return refused('not-a-join-link');
    const named = !link && !body.address ? String(body.name || '').trim() : '';
    if (!link && !body.address && !named) throw new AuthKeyError(400, 'Type the other server\'s name, its address, or a join link');
    if (named && alreadyMember({ server_name: named })) return refused('already-member', { target: { server_name: named } });
    const typed = body.address ? originOf(/^https?:\/\//i.test(body.address) ? body.address : `http://${body.address}`) || '' : '';
    const target = link ? await firstLockedAt(link.addresses.filter(onOwnPort))
        : body.address ? (onOwnPort(typed) ? await lockedAt(typed) : null)
            : await findByName(named);
    if (!target) return refused('not-found');
    if (alreadyMember({ server_id: link?.server_id, server_name: target.server_name })) return refused('already-member', { target: { server_name: target.server_name } });
    if (listenState().listen !== 'network' && !isLoopbackUrl(target.base)) return refused('needs-network', { target: { server_name: target.server_name } });
    await cancelWaiting();
    const browser_key = randomKey();   // the asking browser's key, made here: it never travels to the other server
    const record = browserRecord(asker, browser_key);
    const me = selfForJoin(target, asker, browser_key, record);
    const collect_secret = randomKey();
    state.pickup = { hash: hashOf(collect_secret), result: null };

    if (link) {
        // The code stays here: only the link's id and a proof of it go (review H1).
        const nonce = newNonce();
        const server = JSON.stringify(me);
        const proof = joinLinkProof({ code: link.code, link_id: link.link_id, fingerprint: link.fingerprint, nonce, server });
        const r = await post(`${target.base}/api/fleet/join-requests/link/collect`, { link_id: link.link_id, server, proof, asker: me.server_id, nonce });
        const answer = openCollect(r, { nonce, server_id: link.server_id, fingerprint: link.fingerprint });
        if (!answer) {
            console.warn(`[AUTH] The answer at ${target.base} to a join link was not signed by the server that made the link: refused`);
            return refused('wrong-server', { error: WRONG_SERVER, target: { server_name: target.server_name } });
        }
        if (r.status !== 200 || answer.decision !== 'approved') return refused(answer.reason || 'link-unknown', { error: answer.error || null, target: { server_name: target.server_name } });
        finish(target, answer, browser_key, record);
        return { decision: 'approved', collect_secret, target: { server_id: answer.server.server_id, server_name: answer.server.server_name } };
    }

    const r = await post(`${target.base}/api/fleet/join-requests`, me);
    if (r.status === 429) return refused('rate-limited', { retry_after: r.data?.retry_after || null, target: { server_name: target.server_name } });
    if (r.status === 409 && r.data?.reason) return refused(r.data.reason, { error: r.data.error || null, target: { server_name: target.server_name } });
    if (r.status !== 200 || !r.data?.request_id || !isPublicKey(r.data.public_key)) throw new AuthKeyError(502, `${target.server_name} did not take the request: ${r.data?.error || `HTTP ${r.status || 'no answer'}`}`);
    // The identity the request was taken by: its answer must be signed by it.
    const asked = { ...target, server_id: r.data.server_id, server_name: r.data.server_name || target.server_name, public_key: r.data.public_key };
    if (alreadyMember(asked)) {
        await post(`${target.base}/api/fleet/join-requests/${encodeURIComponent(r.data.request_id)}/cancel`, { request_secret: r.data.request_secret });
        return refused('already-member', { target: { server_name: asked.server_name } });
    }
    const waiting = { target: asked, request_id: r.data.request_id, request_secret: r.data.request_secret, browser_key, record };
    state.waiting = waiting;
    console.log(`[AUTH] Asked ${asked.server_name} at ${target.base} to join its set; code ${r.data.code_spoken}`);
    wait(waiting);
    return { request_id: r.data.request_id, collect_secret, code_spoken: r.data.code_spoken, expires_at: r.data.expires_at, target: { server_id: asked.server_id, server_name: asked.server_name } };
}

/** Wait for the other server's decision, then join - or tell this server's pages it was not. */
async function wait(waiting) {
    const nonce = newNonce();
    const r = await post(`${waiting.target.base}/api/fleet/join-requests/${encodeURIComponent(waiting.request_id)}/collect`, { request_secret: waiting.request_secret, asker: serverIdentity().server_id, nonce }, { wait: true });
    if (state.waiting !== waiting) return;   // cancelled here: its page already knows
    state.waiting = null;
    const opened = openCollect(r, { nonce, server_id: waiting.target.server_id, public_key: waiting.target.public_key });
    if (r.data && !opened) console.warn(`[AUTH] The answer from ${waiting.target.server_name} to the join request was not signed by the server that took it: refused`);
    const answer = opened && r.status === 200 ? opened
        : { decision: r.status === 410 && opened ? 'expired' : 'failed', error: opened ? opened.error || null : WRONG_SERVER_REQUEST };
    try {
        finish(waiting.target, answer, waiting.browser_key, waiting.record);
    } catch (e) {
        console.warn(`[AUTH] Joining ${waiting.target.server_name} failed: ${e.message}`);
        tellJoin({ decision: 'failed', error: e.message, target: { server_id: waiting.target.server_id, server_name: waiting.target.server_name } });
    }
}

/** DELETE /api/fleet/join: the page withdrew (Escape). */
export async function cancelWaiting() {
    const w = state.waiting;
    if (!w) return {};
    state.waiting = null;
    state.pickup = null;
    await post(`${w.target.base}/api/fleet/join-requests/${encodeURIComponent(w.request_id)}/cancel`, { request_secret: w.request_secret });
    console.log(`[AUTH] The request to join ${w.target.server_name} was withdrawn`);
    return {};
}

const hashOf = (secret) => crypto.createHash('sha256').update(String(secret)).digest();

// What the joining page says when the answer is not the identity expected.
const WRONG_SERVER = 'the server that answered is not the one that made the join link';
const WRONG_SERVER_REQUEST = 'the answer did not come from the server that took the request';

/** The decision, held for the page that asked (with its browser's key), then join-decided to this server's paired pages - without it. */
function tellJoin(payload, key = null) {
    const me = serverIdentity().server_id;
    if (state.pickup) state.pickup.result = { server_id: me, ...payload, ...(key ? { browser_key: key } : {}) };
    for (const socket of state.io ? state.io.of('/').sockets.values() : []) {
        if (socket.data?.auth_key_id) socket.emit('join-decided', { server_id: me, ...payload });
    }
}

/**
 * POST /api/fleet/join/result {collect_secret} (public: the asking page's key
 * may be one the join replaced). The held result, once; { decision: 'waiting' }
 * while undecided; 404 for any other secret, or none held.
 */
export function collectResult({ collect_secret } = {}) {
    const p = state.pickup;
    const given = typeof collect_secret === 'string' && collect_secret ? hashOf(collect_secret) : null;
    if (!p || !given || !crypto.timingSafeEqual(given, p.hash)) throw new AuthKeyError(404, 'No join result for this browser');
    if (!p.result) return { decision: 'waiting' };
    state.pickup = null;
    return p.result;
}

/**
 * JOINED (or not). Approved: this server takes the set's state in place of its
 * own (lib/serverSet.js adoptJoin) - leaving the set it was in first, with one
 * member of that set told - the set's servers are listed, the browser that
 * asked can collect its key - made here - with its secret (collectResult), and
 * every connection whose key this server no longer has is closed.
 */
function finish(target, answer, browser_key = null, record = null) {
    const who = { server_id: answer?.server?.server_id || target.server_id || null, server_name: answer?.server?.server_name || target.server_name };
    if (answer?.decision !== 'approved') {
        console.log(`[AUTH] The request to join ${who.server_name}: ${answer?.decision || 'no answer'}`);
        tellJoin({ decision: answer?.decision || 'failed', error: answer?.error || null, reason: answer?.reason || null, target: who });
        return;
    }
    const me = serverIdentity();
    const node = setNode();
    // NAMES BEFORE NUMBERS (2026-11-21): the address the join was made by is this member's first address. Listed
    // BEFORE the group is taken, so the first exchanges of the group already know where each member answers.
    const joinedTo = { ...answer.server, addresses: [...new Set([target.base, ...(answer.server.addresses || [])])] };
    mergeFleet([joinedTo, ...(answer.members || []).filter(m => m?.server_id !== me.server_id && m?.server_id !== joinedTo.server_id)]
        .map(m => ({ server_id: m.server_id, name: m.server_name, addresses: m.addresses || [], role: m.role || null })));
    const { leaving, members: left } = node.adoptJoin(answer.set || {}, { browser: record, via: { server_id: joinedTo.server_id, address: target.base } });
    if (leaving) {
        console.log(`[AUTH] This server left its set (${left.map(m => m.server_name).join(', ')}) to join ${who.server_name}'s; telling one of them`);
        node.tellLeave(leaving, left).catch(() => {});
    }
    const listed = activeMembers().map(m => ({ server_id: m.server_id, server_name: m.server_name, addresses: m.server_id === joinedTo.server_id ? joinedTo.addresses : m.addresses }));
    console.log(`[AUTH] Joined ${who.server_name}'s set: ${listed.length} member(s) besides this one`);
    tellJoin({ decision: 'approved', target: who, members: listed, server_name: me.server_name }, answer.browser_key && browser_key ? { key_id: answer.browser_key.key_id, key_name: answer.browser_key.key_name, key: browser_key } : null);
    const closed = retagSockets();
    if (closed) console.log(`[AUTH] ${closed} connection(s) closed: their keys were this server's own, replaced by the set's`);
}
