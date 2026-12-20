// clarity-server/lib/fleet.js
//
// THE FLEET LIST: every Clarity server this one knows, ONE ENTRY PER IDENTITY,
// shared between the servers so every device shows the same list
// (docs/features/017-SERVER_IDENTITY.md, 2026-10-19).
//
// Why it is built this way, after 0.7.31 added the same server two and three
// times:
//   - A server is known by its IDENTITY (server_id), never its address. One
//     server has many addresses (localhost, server-c.local, its Tailscale name, an
//     IP); they are all kept, under the one entry. Adding an address first asks
//     that address who it is - so a duplicate cannot be created at all.
//   - The servers hold the list, not each browser. Add or remove a server once,
//     anywhere, and every server - and so every device - has it.
//   - A removal is KEPT as a marker. Without it, the next sync with a server
//     that has not heard yet would put the deleted server straight back.
//   - NO TIMER (Brett). Servers sync at the moments something may have
//     changed: this server starting, a client connecting, and straight after
//     an add, a remove or a join. Overlapping requests fold into one run plus
//     at most one follow-up. READING the list never syncs, and neither does a
//     client leaving (the flood of 2026-11-21: every page reads every server's
//     list on every change, so a read that synced multiplied itself).
//
// Merge rule, per identity, WITH NO CLOCK (step 2; review M4): each time
// a server is added to the list the add gets an id (a member's is its join
// id, the same on every server); a removal names every add it has seen. Both
// lists only grow, and the server is present while one of its adds is not
// removed. So a removal stays removed whatever a stale copy says, adding it
// again is a new add, and a clock a year out changes nothing. Name, role and
// addresses come from the SERVER ITSELF where it has said them (below);
// otherwise addresses are unioned.
//
// EACH SERVER IS THE WORD ON ITSELF (Brett, 2026-10-25: "keep the server list
// tidy", "I do want old IPs to drop out"). Addresses only ever piled up: a new IP
// was added, the old one stayed for good. Now, at each sync moment, a server
// states the addresses it listens on, and asks every OTHER address listed for
// it - from its own machine - keeping only those that answer as this very
// server (same identity, same boot). Its name, role and those addresses are
// its STATEMENT, carrying its counter (self_count). A newer statement
// replaces what anyone holds for that server - so an address it dropped drops
// out everywhere - while an address someone adds in between is carried to it
// and checked at its next statement. A server that cannot be reached keeps its
// last statement. A STATEMENT CARRIES ITS SERVER'S COUNTER (self_count):
// one whole number the server saves and raises with each statement. A higher
// one replaces what is held; clock times are never compared. A STATEMENT IS
// SIGNED BY ITS SERVER (review M3): another member may pass it on, signature
// and all, but cannot author one - a copy whose statement is not signed by the
// key pinned for that server states nothing, and its counter counts as 0. So
// no member can freeze another's entry with a huge counter.
//
// An exchange that fails is SAID (2026-10-25): Server-B's every exchange was
// refused - the others do not accept its key - and nothing showed it, so it
// never learned of a server the others had. What the last exchange with each
// server came to is logged when it changes and reported with the list.
//
// ONLY A SERVER IN A SET TAKES PART (Brett, 2026-10-25): a server with no
// member - an unlocked one, or a locked one that has joined no other -
// neither sends its list nor accepts one. An unlocked server keeps its
// own list, and the page connects to each server in it; it never joins a
// locked set (a locked server does not name itself to it).
//
// FOUND ON TAILSCALE (lib/tailnetDiscovery.js, 2026-10-25): a server found there
// is filed by identity like any other, but never brings back a server someone
// removed and never adds one that is not locked. Its entry says found:
// 'tailscale' - the app tries your key only on those. Only a server of this
// server's own role is added: a dev server finds dev servers, prod finds prod.
//
// UNLOCKED SERVERS LINK, ASKED AND APPROVED (issue #64, Brett 2026-12-20).
// Before 0.8.22 servers sharing one access key swapped lists; since, only a
// locked set did, and unlocked servers' lists froze. Now: a person adding an
// unlocked server on an unlocked one (Add server) also asks it to link (lib/pairRequests.js, kind
// "link"); approved on its pages, both mark the other `linked` (kept here,
// never exchanged). At the same sync moments as a set, linked servers SHARE
// (POST /api/fleet/share): each says its own addresses and those it holds for
// the servers it lists. Taken:
//   - a linked server's OWN addresses, on its word - an address it stops
//     stating is dropped. (An unlocked server is open to anyone who can reach
//     it, so its word is worth what its open API is; pages still check who
//     answers before they use an address - frontend services/fleet.js.)
//   - addresses it passes on for ANOTHER server: only for one already listed
//     here, and only those that answer HERE as that same server.
// Never a new server, never a removed one, never 169.254.x.x / fe80::, never
// the updater's temporary port. Each address learned or dropped is logged,
// with where it came from. A locked server neither shares nor is linked.
//
// A MEMBER IS A SERVER WHOSE IDENTITY THIS ONE PINNED AT A JOIN (there
// is no shared key). Every call to a member is SIGNED and its answer checked
// against that member's key (callMember, lib/serverKeys.js), at whatever
// address it is tried: a different machine there fails the check and its
// answer is no answer. Nothing secret is in any call. An address someone
// typed, one found on Tailscale, a fleet entry that is not a member: asked
// unsigned, the public questions only.

import crypto from 'crypto';

import fs from 'fs';
import path from 'path';
import { serverStateWord } from '../../shared/config/serverState.js';
import { peerFetch } from './peerTransport.js';
import { signRequest, openAnswer, signStatement, openStatement } from './serverKeys.js';

let state = {
    selfId: null,
    selfName: null,
    selfRole: null,
    filePath: null,
    selfAddressesNow: () => [],
    locked: () => true,       // is this server locked? An unlocked one links and shares (issue #64)
    entries: new Map(),       // server_id -> entry
    inSet: () => false,       // is this server in a set (a locked server with a member)?
    identity: () => null,     // this server's identity, which signs every call to a member (lib/authKeys.js ownIdentity)
    nextCount: () => 0,       // this server's counter, raised and saved: each statement carries it
    requestCount: () => '',   // each signed request's place among this server's (lib/authKeys.js requestCount)
    members: () => [],        // the set's members, each with the public key the set holds for it (lib/authKeys.js)
    away: () => [],           // the servers that need to rejoin the set: listed, with that state
    syncSet: async () => {},  // one exchange of the set with every member (lib/serverSet.js requestSync)
    fetchFn: peerFetch,       // the one way out to another server (lib/peerTransport.js)
    onChange: () => {},
    syncProblems: new Map(),  // server_id -> why the last exchange with it failed
    lastSeen: new Map(),      // server_id -> when it last answered this server (ISO)
    healthWalks: new Map(),   // peer and key presented -> the /health walk in flight (peerHealth)
    taken: new Map(),         // address -> the server that answered there when another's address was asked
    running: null,
    again: false
};

const now = () => new Date().toISOString();

// The updater's staged test run listens here for a few seconds during an
// update (scripts/update-swap.ps1 -VerifyPort). Before temporary runs stopped
// writing the fleet it added this address to its machine's entry, and the
// union merge spread it to every server. Dropped wherever addresses enter -
// loading, merging, adding - so every server sheds it and none passes it back.
const TEMPORARY_PORTS = new Set(['39001']);

/**
 * An address worth telling another server: never LINK-LOCAL (169.254.x.x, an
 * adapter with no DHCP answer; fe80::) - it means nothing off its own wire.
 * (A server states no loopback address of its own - lib/serverIdentity.js
 * machineAddresses - and one passed on is used only if it answers as that
 * server from the machine that hears it.)
 */
function shareable(address) {
    try {
        const host = new URL(address).hostname.replace(/^\[|\]$/g, '').toLowerCase();
        return !(/^169\.254\./.test(host) || /^fe80:/.test(host));
    } catch { return false; }
}

/** An address, reduced to its origin: "http://workstation.local:3001". Null if not a URL. */
export function normalizeAddress(raw) {
    try {
        const u = new URL(String(raw).trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        if (TEMPORARY_PORTS.has(u.port)) return null;
        return u.origin;
    } catch { return null; }
}

// A MEMBER IS LISTED BY ITS MEMBERSHIP (review M5): while it is active, and not
// once it is removed - signed, logged and said (lib/authKeys.js). The list's
// adds and removals, which are not signed, decide only for servers that are no
// member, so no member can hide another on every page.
function isPresent(e) {
    if (!e) return false;
    if (e.server_id === state.selfId || memberOf(e.server_id) || awayOf(e.server_id)) return true;
    if (state.wasMember(e.server_id)) return false;
    return (e.adds || []).some(a => !(e.removes || []).includes(a));
}

// An add's id: a member's join id, or a random one for a server added by hand or found.
const ADD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const newAddId = () => `a-${crypto.randomBytes(16).toString('base64url')}`;
const idsOf = (list) => (Array.isArray(list) ? list.filter(a => typeof a === 'string' && ADD_ID_RE.test(a)) : []);
const union = (a, b) => [...new Set([...(a || []), ...(b || [])])];

function persist() {
    if (!state.filePath) return;
    try {
        fs.mkdirSync(path.dirname(state.filePath), { recursive: true });
        const tmp = `${state.filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ entries: [...state.entries.values()] }, null, 2), 'utf8');
        fs.renameSync(tmp, state.filePath);
    } catch (e) {
        console.warn(`[FLEET] Could not save the fleet list to ${state.filePath}: ${e.message}`);
    }
}

/**
 * Load the list. Called once by startServer.
 * @param {object} o
 * @param {string} o.selfId, o.selfName   this server's identity
 * @param {string} [o.selfRole]            prod / dev / test, as /health says
 * @param {string[]|function} o.selfAddresses  the addresses this server LISTENS ON, or a
 *        function returning them - asked again at every statement, so an address
 *        it gains (a new IP, its https port) is published without a restart.
 *        They are true by construction and never asked over the network.
 * @param {string} o.filePath              where the list is kept (per instance)
 * @param {function} [o.locked]            () => is this server locked (an unlocked one links and shares, issue #64)
 * @param {function} o.inSet               () => is this server in a set (it takes part only then)
 * @param {function} [o.identity]          () => { server_id, public_key, private_key }: signs its calls
 * @param {function} [o.nextCount]         () => this server's counter, raised and saved
 * @param {function} [o.requestCount]      () => "<run>.<number>" for each signed request (review M1)
 * @param {function} [o.members]           () => the set's members, each { server_id, server_name,
 *        public_key, addresses }: the servers whose word on themselves it takes
 * @param {function} [o.away]              () => the servers that need to rejoin: listed, "needs to rejoin"
 * @param {function} [o.wasMember]         (server_id) => was it removed from the set: then it is not listed
 * @param {function} [o.syncSet]           () => Promise: one exchange of the set with every member (lib/serverSet.js)
 * @param {function} [o.fetchFn]           injectable for tests
 * @param {function} [o.onChange]          (entries) => void - tell connected clients
 */
export function initFleet({ selfId, selfName, selfRole = null, selfAddresses = [], filePath = null, locked, inSet, identity, nextCount, requestCount, members, away, wasMember, syncSet, fetchFn, onChange } = {}) {
    const selfAddressesNow = typeof selfAddresses === 'function' ? selfAddresses : () => selfAddresses;
    state = {
        selfId, selfName, selfRole, filePath, selfAddressesNow,
        locked: locked || (() => true),
        entries: new Map(),
        inSet: inSet || (() => false),
        identity: identity || (() => null),
        nextCount: nextCount || (() => 0),
        requestCount: requestCount || (() => ''),
        members: members || (() => []),
        away: away || (() => []),
        wasMember: wasMember || (() => false),
        syncSet: syncSet || (async () => {}),
        fetchFn: fetchFn || peerFetch,
        onChange: onChange || (() => {}),
        syncProblems: new Map(),
        lastSeen: new Map(),
        healthWalks: new Map(),
        taken: new Map(),
        running: null,
        again: false
    };
    if (filePath) {
        try {
            if (fs.existsSync(filePath)) {
                for (const e of JSON.parse(fs.readFileSync(filePath, 'utf8')).entries || []) {
                    if (e && e.server_id) {
                        state.entries.set(e.server_id, { ...e, adds: idsOf(e.adds), removes: idsOf(e.removes), addresses: (e.addresses || []).map(normalizeAddress).filter(Boolean) });
                    }
                }
            }
        } catch (e) {
            console.warn(`[FLEET] Could not read ${filePath} (${e.message}); starting from this server alone`);
        }
    }
    // This server is always in its own list, present, with what it knows of itself.
    const self = state.entries.get(selfId);
    const addrs = selfAddressesNow().map(normalizeAddress).filter(Boolean);
    state.entries.set(selfId, {
        server_id: selfId,
        name: selfName || selfId,
        addresses: [...new Set([...(self?.addresses || []), ...addrs])],
        adds: self?.adds || [],
        removes: [],
        role: selfRole || self?.role || null,
        self_count: self?.self_count || 0,
        statement: self?.statement || null
    });
    persist();
}

/**
 * The present servers, this one first.
 *
 * AN ADDRESS WHERE ANOTHER SERVER ANSWERS IS NOT LISTED FOR THIS ONE: a
 * laptop's DHCP address handed to another machine while it slept stays in the
 * laptop's last statement, but it is not the laptop's now (state.taken,
 * noteWhoAnswers). Listed again when the server itself states it afresh, or
 * answers there as itself.
 *
 * `stated`: a member's addresses in its OWN statement, signed by it and checked
 * here against the key pinned at its join (statementIn) - so a page holding its
 * key may send the key there (frontend services/fleet.js): a member that moved
 * to a new address is reached at it with no new pairing and no reload.
 */
export function listFleet() {
    const present = [...state.entries.values()].filter(isPresent);
    present.sort((a, b) => (a.server_id === state.selfId ? -1 : b.server_id === state.selfId ? 1 : a.name.localeCompare(b.name)));
    const ours = (e) => (a) => !state.taken.has(a) || state.taken.get(a) === e.server_id;
    return present.map(e => {
        const stated = e.server_id !== state.selfId && e.statement ? statementIn(e)?.addresses?.map(normalizeAddress).filter(Boolean).filter(ours(e)) : null;
        return { server_id: e.server_id, name: e.name, addresses: e.addresses.filter(ours(e)), adds: e.adds || [],
            self_count: e.self_count || 0, role: e.role || null, found: e.found || null, self: e.server_id === state.selfId,
            ...(stated?.length ? { stated } : {}),
            ...(e.linked && e.server_id !== state.selfId ? { linked: true } : {}),
            ...(awayOf(e.server_id) ? { rejoin: true } : {}) };
    });
}

/**
 * WHO ANSWERED AT `address` when `meant` was asked there. Another server:
 * the address is not `meant`'s now, and leaves its listing (listFleet). `meant`
 * itself: it is its again. Pages are told only of a change. Returns true when listed differently.
 */
function noteWhoAnswers(meant, address, answered) {
    if (!answered || !address) return false;
    const before = state.taken.get(address) || null;
    if (answered !== meant) {
        if (before === answered) return false;
        state.taken.set(address, answered);
        console.log(`[FLEET] ${answered} answers at ${address}, which was listed for ${meant}: not listed for ${meant} now`);
    } else {
        if (!before) return false;
        state.taken.delete(address);
        console.log(`[FLEET] ${meant} answers at ${address} again: listed for it again`);
    }
    try { state.onChange(listFleet()); } catch { /* ignore */ }
    return true;
}

/**
 * A PAGE FOUND ANOTHER SERVER AT A MEMBER'S ADDRESS: this server asks
 * that address itself - its own answer decides, never the page's word - and
 * lists the address accordingly (noteWhoAnswers). Only an address listed for
 * that server is asked: this is no open proxy.
 * @returns {Promise<{ answers_as: string|null }>}
 */
export async function checkAddress(server_id, rawAddress) {
    const address = normalizeAddress(rawAddress);
    const e = state.entries.get(String(server_id || ''));
    if (!e || !isPresent(e) || e.server_id === state.selfId) throw new FleetError(404, `${server_id} is not another server in this server's list`);
    if (!address || !e.addresses.includes(address)) throw new FleetError(400, `${rawAddress} is not an address listed for ${server_id}`);
    const answers_as = await whoAnswersAt(address, e.server_id);
    noteWhoAnswers(e.server_id, address, answers_as);
    return { answers_as };
}

/**
 * Who answers at `address`, in its own word: its /health, when it names itself
 * (an unlocked server does to anyone); else, in a set - where a locked server
 * names itself only to a member - each member asked SIGNED, `expected` first:
 * the one whose signed answer checks out is there. Null: no one this server can
 * tell, and nothing is changed for it.
 */
async function whoAnswersAt(address, expected) {
    const { status, data } = await getJson(`${address}/health`);
    if (status === 200 && data?.service === 'clarity-server' && typeof data.server_id === 'string') return data.server_id;
    if (status !== 200 || !state.inSet()) return null;
    const members = (state.members() || []).filter(m => m?.server_id && m.public_key && m.server_id !== state.selfId)
        .sort((a, b) => (b.server_id === expected) - (a.server_id === expected));
    for (const m of members) {
        const r = await callMember(m, address, '/health');
        if (r.signed && r.status === 200 && r.data?.server_id === m.server_id) return m.server_id;
    }
    return null;
}

/** A server that needs to rejoin this server's set (identity step 2): listed, with that state, and asked nothing. */
function awayOf(server_id) {
    return (state.away() || []).find(a => a.server_id === server_id) || null;
}

/** The member with this server_id - a server whose identity this one pinned at a join - or null. */
export function memberOf(server_id) {
    if (!state.inSet()) return null;
    return (state.members() || []).find(m => m.server_id === server_id && m.public_key) || null;
}

/** Does this server take part in the shared list? Only in a set (Brett, 2026-10-25). */
export function takesPart() {
    return !!state.inSet();
}

/** The servers removed from the list, with the adds each removal names - so an app combining lists can tell. */
export function removedFleet() {
    return [...state.entries.values()].filter(e => !isPresent(e)).map(e => ({ server_id: e.server_id, removes: e.removes || [] }));
}

/** Why the last exchange with each server failed: { server_id: words }. */
export function fleetSyncProblems() {
    return Object.fromEntries(state.syncProblems);
}

/** Everything, removal markers included - what servers exchange. */
export function fleetEntries() {
    return [...state.entries.values()];
}

/** The addresses this server listens on, as it publishes them. */
export function selfAddresses() {
    return state.selfAddressesNow().map(normalizeAddress).filter(Boolean);
}

// What an entry SAYS: whether the server is listed, its name, role, where it
// was found and its addresses. The counter and time stamps are not part of it.
const contentOf = (e) => JSON.stringify([isPresent(e), e.name, e.role || null, e.found || null, e.addresses]);
const stampsOf = (e) => JSON.stringify([e.self_count || 0, e.adds || [], e.removes || []]);
const countOf = (e) => (Number.isSafeInteger(e?.self_count) && e.self_count > 0 ? e.self_count : 0);

/**
 * THE STATEMENT A COPY CARRIES, SIGNED BY THE SERVER IT IS ABOUT (review M3):
 * checked against the key pinned for that member at its join - or this
 * server's own key, for its own entry. Null when there is none, or it is not
 * that server's: then the copy states nothing.
 */
function statementIn(raw) {
    const public_key = raw.server_id === state.selfId ? state.identity()?.public_key : memberOf(raw.server_id)?.public_key;
    return (public_key && openStatement({ envelope: raw.statement, public_key, server_id: raw.server_id })) || null;
}

/**
 * Merge entries from a peer (or a test). Never accepts a removal of THIS server.
 *
 * A CHANGE MEANS A REAL CHANGE (the flood of 2026-11-21). Returns true, and
 * tells the pages ('fleet-changed'), only when what an entry SAYS differs. An
 * add or a removal id new here that leaves the server as listed as it was is
 * kept and saved, and told to no one.
 *
 * Every field moves one way only (adds and removals to their union, addresses
 * under one statement to their union), so servers exchanging lists reach a
 * fixed point: after it, a merge changes nothing and says nothing.
 */
export function mergeFleet(incoming = []) {
    let changed = false;
    let stamped = false;
    for (const raw of incoming) {
        if (!raw || typeof raw.server_id !== 'string' || !raw.server_id) continue;
        const addrs = (Array.isArray(raw.addresses) ? raw.addresses : []).map(normalizeAddress).filter(Boolean);
        const st = statementIn(raw);   // its server's own word, signed - or null
        const stated = st ? st.addresses.map(normalizeAddress).filter(Boolean) : [];
        const prev = state.entries.get(raw.server_id);
        if (!prev) {
            if (raw.server_id === state.selfId) continue;
            state.entries.set(raw.server_id, {
                server_id: raw.server_id,
                name: String(st?.name || raw.name || raw.server_id).slice(0, 80),
                addresses: [...new Set([...stated, ...addrs])],
                adds: idsOf(raw.adds),
                removes: idsOf(raw.removes),
                role: st?.role || raw.role || null,
                found: raw.found || null,
                self_count: st ? st.self_count : 0,
                statement: st ? raw.statement : null
            });
            changed = true;
            continue;
        }
        const next = { ...prev };
        const rawAt = st ? st.self_count : 0;   // the author's own counter, never the copier's
        const prevAt = countOf(prev);
        if (raw.server_id !== state.selfId && rawAt > prevAt) {
            // A newer statement from the server itself: its word on itself. The
            // same addresses keep the order held here (the one that answered, first).
            if (stated.length !== prev.addresses.length || !stated.every(a => prev.addresses.includes(a))) next.addresses = [...new Set(stated)];
            // Its own fresh word: an address it states is its own again, whoever answered there before.
            for (const a of stated) if (state.taken.has(a) && state.taken.get(a) !== raw.server_id) { state.taken.delete(a); changed = true; }
            next.name = String(st.name || prev.name).slice(0, 80);
            next.role = st.role || prev.role || null;
            next.self_count = rawAt;
            next.statement = raw.statement;   // passed on as it was signed
        } else if (rawAt === prevAt) {
            // The same statement (or none yet): addresses added since are carried.
            const union = [...new Set([...prev.addresses, ...addrs])];
            if (union.length !== prev.addresses.length) next.addresses = union;
        }
        // Otherwise the copy is older than the statement held: its addresses are out of date.
        if (raw.role && !next.role) next.role = raw.role;
        if (raw.found && !prev.found) next.found = raw.found;
        // Adds and removals only ever grow - and this server is never removed from its own list.
        next.adds = union(prev.adds, idsOf(raw.adds));
        if (raw.server_id !== state.selfId) next.removes = union(prev.removes, idsOf(raw.removes));
        if (contentOf(next) !== contentOf(prev)) changed = true;
        else if (stampsOf(next) !== stampsOf(prev)) stamped = true;
        else continue;
        state.entries.set(raw.server_id, next);
    }
    if (changed || stamped) persist();
    if (changed) {
        try { state.onChange(listFleet()); } catch { /* a notice must never break a merge */ }
    }
    return changed;
}

// One UNSIGNED call to another server, through the one way out
// (lib/peerTransport.js: its socket cap and its network timeouts): the public
// questions, to anyone. Status 0: no answer came. It presents nothing.
async function getJson(url, { method = 'GET', body, headers = {}, wait = false } = {}) {
    try {
        const res = await state.fetchFn(url, {
            method,
            headers: { 'Content-Type': 'application/json', ...headers },
            body: body ? JSON.stringify(body) : undefined,
            ...(wait ? { wait } : {})
        });
        let data = null;
        try { data = await res.json(); } catch { /* not JSON */ }
        return { status: res.status, data };
    } catch {
        return { status: 0, data: null };
    }
}

/**
 * ONE SIGNED CALL TO A MEMBER (lib/serverKeys.js), through the same one
 * way out: the request signed by this server for that member, the answer
 * checked against the key pinned for it at its join, for this call's random
 * value. An answer unsigned, or signed wrongly, is NO ANSWER: data null, and
 * `signed` false. The random value is held only while the call is in flight.
 * @returns {Promise<{ status: number, data: any, signed: boolean }>}
 */
async function callMember(member, address, pathname, { method = 'GET', body, intro = null, wait = false } = {}) {
    const me = state.identity();
    if (!me || !member?.public_key) return { status: 0, data: null, signed: false };
    const text = body === undefined ? undefined : JSON.stringify(body);
    const { headers, nonce } = signRequest({ identity: me, from: state.selfId, to: member.server_id, method, path: pathname, count: state.requestCount(), body: text ?? '' });
    // "Introduce yourself" (identity step 2): this server's join record, read from the headers before any body.
    if (intro) headers[JOIN_HEADER] = Buffer.from(JSON.stringify(intro), 'utf8').toString('base64url');
    try {
        const res = await state.fetchFn(String(address).replace(/\/+$/, '') + pathname, {
            method, headers: { 'Content-Type': 'application/json', ...headers }, body: text, ...(wait ? { wait } : {})
        });
        let envelope = null;
        try { envelope = await res.json(); } catch { /* not JSON: no answer */ }
        const data = openAnswer({ envelope, public_key: member.public_key, asker: state.selfId, answerer: member.server_id, nonce, status: res.status });
        if (data === undefined) return { status: res.status, data: null, signed: false };
        return { status: res.status, data, signed: true };
    } catch {
        return { status: 0, data: null, signed: false };
    }
}

/** The header a server's join record travels in, when it introduces itself (lib/auth.js reads it). */
export const JOIN_HEADER = 'x-clarity-join';

/** Where to try a member: the addresses the server list holds for it (its own statement, the one that answered first), then those recorded at its join. */
function addressesOf(member) {
    const listed = state.entries.get(member.server_id);
    return [...new Set([...(listed ? listed.addresses : []), ...(member.addresses || []).map(normalizeAddress).filter(Boolean)])];
}

/**
 * ASK A MEMBER, signed: each address until one answers 200, signed by it.
 * Null: none did. (A session pass is checked with the server that made it
 * this way, 4.5.)
 */
export async function askMember(member, pathname, body) {
    const m = memberOf(member?.server_id);
    if (!m) return null;
    for (const address of addressesOf(m)) {
        const r = await callMember(m, address, pathname, { method: 'POST', body });
        if (r.status === 200 && r.data) return r.data;
    }
    return null;
}

/** A refusal the API turns into an HTTP status. */
export class FleetError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

/** Who answers at an address: its identity, role and whether it is locked - or a FleetError. */
async function identify(address) {
    // Asked unsigned: /health names a locked server only to a device key or a
    // member's signed request, so a locked server here does not name itself.
    const { status, data } = await getJson(`${address}/health`);
    if (status !== 200 || data?.service !== 'clarity-server') {
        throw new FleetError(404, `No Clarity server answered at ${address}`);
    }
    if (!data.server_id) throw new FleetError(502, `The server at ${address} did not say who it is`);
    return { server_id: data.server_id, name: data.server_name || null, role: data.role || null, locked: data.locked === true };
}

/**
 * Add a server by ANY of its addresses. Its own answer to "who are you?"
 * decides which entry the address belongs to - never the address itself.
 */
export async function addServerByAddress(rawAddress, { link: askLink = false } = {}) {
    const address = normalizeAddress(rawAddress);
    if (!address) throw new FleetError(400, 'That isn\'t a web address. Type it like http://home-server:3001.');
    const { server_id, name, role, locked } = await identify(address);

    const prev = state.entries.get(server_id);
    const already = prev && isPresent(prev);
    state.entries.set(server_id, {
        ...prev,
        server_id,
        name: (name || prev?.name || server_id).slice(0, 80),
        addresses: [...new Set([...(prev?.addresses || []), address])],
        adds: already || server_id === state.selfId ? prev?.adds || [] : [...(prev?.adds || []), newAddId()],   // listed again: a new add
        removes: prev?.removes || [],
        role: role || prev?.role || null
    });
    persist();
    try { state.onChange(listFleet()); } catch { /* ignore */ }
    console.log(`[FLEET] ${address} is "${server_id}"${already ? ' - already listed; address added to it' : ' - added'}`);
    requestSync('a server was added');
    // TWO UNLOCKED SERVERS, ADDED BY A PERSON (Add server: `link`): adding is also asking to
    // link (issue #64), decided on the other server's pages. An add the app makes by itself never asks.
    const listedName = state.entries.get(server_id).name;
    let link = state.entries.get(server_id).linked ? 'linked' : null;
    if (askLink && !link && server_id !== state.selfId && !state.locked() && !locked) {
        link = 'asked';
        askToLink(address, { server_id, name: listedName });
    }
    return { server_id, name: listedName, already_listed: !!already, self: server_id === state.selfId, ...(link ? { link } : {}) };
}

// ----- UNLOCKED SERVERS LINK AND SHARE (issue #64; the rules are at the top of this file) -----

const asking = new Set();   // server_ids this server is asking to link now: one request each

/** The addresses a server may be told: origins, shareable, at most 20. */
function cleanList(list) {
    return [...new Set((Array.isArray(list) ? list : []).map(normalizeAddress).filter(Boolean).filter(shareable))].slice(0, 20);
}

/** What this server says when it shares: its own addresses, and those it holds for every server it lists. */
export function sharePayload() {
    return {
        server_id: state.selfId, server_name: state.selfName || state.selfId, addresses: cleanList(selfAddresses()),
        servers: [...state.entries.values()].filter(e => e.server_id !== state.selfId && isPresent(e))
            .map(e => ({ server_id: e.server_id, addresses: e.addresses.filter(shareable) }))
    };
}

/**
 * A LINKED SERVER'S OWN WORD ON ITS ADDRESSES: an address it states is listed
 * for it; one it stated before and states no longer is dropped. Logged, each.
 * @returns {boolean} whether anything changed (the caller saves and tells)
 */
function takeOwnWord(server_id, stated, from) {
    const e = state.entries.get(server_id);
    const own = cleanList(stated);
    if (!e || !own.length) return false;   // a server that states nothing is no evidence (restateSelf)
    const before = e.own_addresses || [];
    const dropped = before.filter(a => !own.includes(a) && e.addresses.includes(a));
    const added = own.filter(a => !e.addresses.includes(a));
    const sameOwn = before.length === own.length && own.every(a => before.includes(a));
    if (!added.length && !dropped.length && sameOwn) return false;
    state.entries.set(server_id, { ...e, addresses: [...e.addresses.filter(a => !dropped.includes(a)), ...added], own_addresses: own });
    for (const a of added) console.log(`[FLEET] Learned ${a} for ${e.name}, from ${from}`);
    for (const a of dropped) console.log(`[FLEET] Dropped ${a} for ${e.name}: ${e.name} no longer states it`);
    return true;
}

function saveAndTell() {
    persist();
    try { state.onChange(listFleet()); } catch { /* ignore */ }
}

/**
 * ADDRESSES A LINKED SERVER PASSED ON FOR OTHER SERVERS: only for a server
 * listed here, and only an address that answers HERE as that same server.
 */
async function takePassedOn(servers, from) {
    for (const s of (Array.isArray(servers) ? servers : []).slice(0, 200)) {
        if (!s || typeof s.server_id !== 'string' || s.server_id === state.selfId || s.server_id === from.server_id) continue;
        const t = state.entries.get(s.server_id);
        if (!t || !isPresent(t)) continue;   // never a new server, never a removed one
        const fresh = cleanList(s.addresses).filter(a => !t.addresses.includes(a) && (!state.taken.has(a) || state.taken.get(a) === t.server_id));
        for (const a of fresh.slice(0, 10)) {
            const { status, data } = await getJson(`${a}/health`);
            if (status !== 200 || data?.service !== 'clarity-server' || data.server_id !== t.server_id) continue;
            const now = state.entries.get(t.server_id);
            if (!now || !isPresent(now) || now.addresses.includes(a)) continue;
            state.entries.set(t.server_id, { ...now, addresses: [...now.addresses, a] });
            console.log(`[FLEET] Learned ${a} for ${t.name}, passed on by ${from.name}; it answers here as ${t.name}`);
            saveAndTell();
        }
    }
}

/**
 * ASK AN UNLOCKED SERVER TO LINK, and wait for its pages to decide - the
 * decision is the signal (lib/pairRequests.js, its one 5-minute deadline).
 */
async function askToLink(address, who) {
    if (asking.has(who.server_id)) return;
    asking.add(who.server_id);
    try {
        const { status, data } = await getJson(`${address}/api/fleet/link-requests`, { method: 'POST', body: sharePayload() });
        if (status !== 200 || !data?.request_id) {
            console.warn(`[FLEET] ${who.name} at ${address} did not take a request to link (${data?.error || `HTTP ${status}`})`);
            return;
        }
        console.log(`[FLEET] Asked ${who.name} to link; it is approved on ${who.name}'s own pages`);
        const r = await getJson(`${address}/api/fleet/link-requests/${encodeURIComponent(data.request_id)}/collect`,
            { method: 'POST', body: { request_secret: data.request_secret }, wait: true });
        const d = r.data;
        if (r.status !== 200 || d?.decision !== 'approved' || d.server_id !== who.server_id) {
            console.log(`[FLEET] ${who.name} is not linked: ${d?.decision || d?.error || `HTTP ${r.status}`}`);
            return;
        }
        const e = state.entries.get(who.server_id);
        if (!e || !isPresent(e)) return;   // removed here while it was asked
        state.entries.set(who.server_id, { ...e, linked: true });
        takeOwnWord(who.server_id, d.addresses, 'its own word, as it approved the link');
        saveAndTell();
        console.log(`[FLEET] Linked with ${who.name}: the two keep each other's addresses up to date`);
        requestSync('a server was linked');
    } finally {
        asking.delete(who.server_id);
    }
}

/**
 * THIS SERVER'S PAGES APPROVED A LINK (lib/pairRequests.js approveRequest):
 * the asking server is listed - again, if it had been removed: a person said
 * so - and linked. Returns what the asking server collects.
 * @param {{ server_id: string, server_name: string, addresses: string[] }} server  as the route checked it
 */
export function linkApproved(server) {
    const prev = state.entries.get(server.server_id);
    const present = prev && isPresent(prev);
    state.entries.set(server.server_id, {
        ...prev,
        server_id: server.server_id,
        name: String(server.server_name || prev?.name || server.server_id).slice(0, 80),
        addresses: prev?.addresses || [],
        adds: present ? prev.adds : [...(prev?.adds || []), newAddId()],
        removes: prev?.removes || [],
        role: prev?.role || null,
        linked: true
    });
    takeOwnWord(server.server_id, server.addresses, 'its own word, as it asked to link');
    saveAndTell();
    console.log(`[FLEET] Linked with ${server.server_name}: the two keep each other's addresses up to date`);
    requestSync('a server was linked');
    return { decision: 'approved', ...sharePayload() };
}

/** Is `server_id` asking from a server that may ask to link: an unlocked one asking an unlocked one, not this server. */
export function checkLinkAsk(body) {
    if (state.locked()) throw new FleetError(409, 'This server is locked. A locked server joins others with Join a server.');
    const server_id = typeof body?.server_id === 'string' ? body.server_id.slice(0, 120) : '';
    if (!server_id || server_id === state.selfId) throw new FleetError(400, 'A request to link names the server asking');
    return { server_id, server_name: String(body.server_name || server_id).slice(0, 80), addresses: cleanList(body.addresses) };
}

/**
 * A LINKED SERVER SHARES (POST /api/fleet/share): its own word is taken at
 * once, what it passed on is checked after the answer. Answers with this
 * server's own share.
 */
export function takeShare(body) {
    if (state.locked()) throw new FleetError(403, 'This server is locked: it shares its list only with its set');
    const from = state.entries.get(typeof body?.server_id === 'string' ? body.server_id : '');
    if (!from || !isPresent(from) || !from.linked) throw new FleetError(403, 'This server is not linked with that server');
    if (takeOwnWord(from.server_id, body.addresses, 'its own word')) saveAndTell();
    takePassedOn(body.servers, from).catch((e) => console.warn(`[FLEET] Checking addresses ${from.name} passed on failed: ${e.message}`));
    return sharePayload();
}

/** One share with each linked server, each address in turn until one answers as it. */
async function shareWithLinked() {
    const linked = [...state.entries.values()].filter(e => e.server_id !== state.selfId && e.linked && isPresent(e));
    await Promise.all(linked.map(async (e) => {
        const failed = [];
        for (const address of e.addresses) {
            const { status, data } = await getJson(`${address}/api/fleet/share`, { method: 'POST', body: sharePayload() });
            if (status === 200 && data?.server_id === e.server_id) {
                noteSync(e, null);
                const now = state.entries.get(e.server_id);
                if (now && now.addresses[0] !== address && now.addresses.includes(address)) state.entries.set(e.server_id, { ...now, addresses: [address, ...now.addresses.filter(x => x !== address)] });
                if (takeOwnWord(e.server_id, data.addresses, 'its own word')) saveAndTell(); else persist();
                await takePassedOn(data.servers, e);
                return;
            }
            failed.push(status);
        }
        noteSync(e, failed.some(s => s === 401 || s === 403) ? 'is not linked with this server - add it again to ask' : problemFor(failed));
    }));
}

/**
 * A server FOUND ON TAILSCALE, with every address it was found at (its
 * Tailscale name, short name and Tailscale IP - Brett: "store all of the servers
 * and IPs"). Filed by identity, asked at the first address that answers; never
 * brings back a removed server, never adds one that is not locked. A server
 * already listed gains the addresses and is marked as found there. Returns its
 * name when it is new to the list, else null.
 */
export async function addFoundServer(rawAddresses) {
    const all = [...new Set((rawAddresses || []).map(normalizeAddress).filter(Boolean))];
    let who = null;
    for (const a of all) {
        try { who = await identify(a); break; } catch { /* the next address */ }
    }
    if (!who) return null;
    if (who.server_id === state.selfId) return null;
    // ITS OWN KIND ONLY (2026-11-19): a dev server's page listed every production
    // server, and a dev set none of its own. A server that does not say its role
    // counts as prod, the careful answer (src/serverRole.js).
    if ((who.role || 'prod') !== (state.selfRole || 'prod')) return null;
    if (!who.locked) {
        console.log(`[FLEET] Found ${who.name || who.server_id} on Tailscale, but it is not locked - not added`);
        return null;
    }
    const prev = state.entries.get(who.server_id);
    if (prev && !isPresent(prev)) return null;       // removed: it stays removed
    if (prev) {
        const addresses = [...new Set([...prev.addresses, ...all])];
        if (addresses.length === prev.addresses.length && prev.found === 'tailscale' && prev.role) return null;
        state.entries.set(who.server_id, { ...prev, addresses, found: 'tailscale', role: prev.role || who.role });
        persist();
        try { state.onChange(listFleet()); } catch { /* ignore */ }
        return null;
    }
    const name = (who.name || who.server_id).slice(0, 80);
    state.entries.set(who.server_id, {
        server_id: who.server_id, name, addresses: all,
        adds: [newAddId()], removes: [],
        role: who.role, found: 'tailscale'
    });
    persist();
    try { state.onChange(listFleet()); } catch { /* ignore */ }
    console.log(`[FLEET] Found ${name} on Tailscale at ${all.join(', ')} - added`);
    requestSync('a server was found');
    return name;
}

/** Tell every page the list as it is now: a membership began or ended (lib/routes/fleet.js, takeExchange). */
export function listChanged() {
    try { state.onChange(listFleet()); } catch { /* a notice must never break a merge */ }
}

/**
 * Remove a server from the list everywhere: the removal names every add of it
 * held here, and is kept, so a sync cannot undo it. (A MEMBER is removed from
 * the set by lib/authKeys.js removeMember; it is listed by its membership -
 * isPresent.)
 */
export function removeServer(server_id) {
    if (server_id === state.selfId) throw new FleetError(409, 'A server cannot remove itself from the fleet');
    const prev = state.entries.get(server_id);
    if (!prev || !isPresent(prev)) throw new FleetError(404, `No server "${String(server_id).slice(0, 60)}" in the fleet`);
    // Removed is unlinked too: listed again, it is asked again (issue #64).
    state.entries.set(server_id, { ...prev, removes: union(prev.removes, prev.adds), linked: false });
    persist();
    try { state.onChange(listFleet()); } catch { /* ignore */ }
    console.log(`[FLEET] "${server_id}" removed`);
    requestSync('a server was removed');
    return { server_id, removed: true };
}

/**
 * THIS SERVER LEFT ITS SET, OR WAS REMOVED FROM IT (lib/authKeys.js
 * learnRemoved): every other server goes from its list, here only - it shares
 * the list with no one now. Its pages read it again by themselves.
 */
export function standAlone() {
    let changed = false;
    for (const e of state.entries.values()) {
        if (e.server_id === state.selfId || !isPresent(e)) continue;
        state.entries.set(e.server_id, { ...e, removes: union(e.removes, e.adds) });
        changed = true;
    }
    if (!changed) return;
    persist();
    try { state.onChange(listFleet()); } catch { /* ignore */ }
    console.log('[FLEET] This server is in no set now: the other servers are no longer listed here');
}

// Why an exchange failed, from the viewpoint of this machine (Settings shows it
// on the app's own machine). A refused key says more than an address that did
// not answer, so it wins when a server's addresses fail differently.
const NO_KEY = 'has not joined other servers';

// A refusal is unsigned (the member could not check this server), so it is no
// answer - but its status says why, in this machine's log and Settings.
function problemFor(statuses) {
    if (statuses.includes(401)) return 'does not know this server as a member';
    if (statuses.includes(403)) return NO_KEY;     // the other server is in no set: it takes no part
    const http = statuses.find(s => s !== 0);
    return http ? `answers HTTP ${http}` : 'does not answer';
}

function noteSync(peer, problem) {
    const before = state.syncProblems.get(peer.server_id) || null;
    if (problem === before) return;
    if (problem) state.syncProblems.set(peer.server_id, problem); else state.syncProblems.delete(peer.server_id);
    if (problem) {
        console.warn(`[FLEET] Cannot share the server list with ${peer.name}: it ${problem}${problem.startsWith('does not know') ? ' - join it again' : ''}`);
    } else {
        console.log(`[FLEET] Sharing the server list with ${peer.name} again`);
    }
    try { state.onChange(listFleet()); } catch { /* ignore */ }
}

// This server's own part: none outside a set or a link. Said once, when it changes.
function noteOwnKey(key) {
    const before = state.syncProblems.has(state.selfId);
    if (!key === before) return;
    if (key) {
        state.syncProblems.delete(state.selfId);
        console.log(`[FLEET] This server ${state.locked() ? 'has joined' : 'is linked with'} other servers: sharing the server list`);
    } else {
        state.syncProblems.set(state.selfId, NO_KEY);
        console.log('[FLEET] This server has not joined other servers, so it does not share the server list with them. A locked server joins others with Join a server; an unlocked one links with another by adding it.');
    }
    try { state.onChange(listFleet()); } catch { /* ignore */ }
}

/**
 * This server's statement about itself: the addresses it LISTENS ON, which are
 * true by construction and never asked (the flood of 2026-11-21: asked over
 * the network, a real address that was slow under load was dropped, stamped,
 * sent to every server and put back on the next pass - each a change). Any
 * OTHER address listed for it - one someone else added: a Tailscale name, a
 * .local name, an IP it no longer has - is asked, from this machine, and kept
 * only if it answers as this very server. Name and role from its own settings.
 * A new counter (self_count) only when something changed: with nothing changed, a
 * repeat changes nothing and tells no one.
 *
 * IT ADDS, NOT ONLY REMOVES. It used to narrow the list it
 * already held, so a running server could never publish an address it gained -
 * its https port, a new IP - and an address that failed once was gone for good,
 * everywhere, because this statement is what every other server believes.
 *
 * AND IT NEVER PUBLISHES NOTHING. A server that cannot reach itself for a
 * moment is no evidence that others cannot reach it. Server-B was listed with
 * no addresses at all and could not be reached by anyone, with nothing able to
 * put it right: it had stated its own unreachability, and that statement won.
 */
async function restateSelf() {
    const self = state.entries.get(state.selfId);
    if (!self) return;
    const own = selfAddresses();
    const others = self.addresses.filter(a => !own.includes(a));
    // ASKED WITH A SELF-PROBE CHALLENGE, UNSIGNED: this server is no
    // member of its own set, and an address someone else listed for it may be
    // anyone's. A fresh random challenge each time; only this
    // very process can answer it (selfProbeAnswer) - not a copy with the same
    // identity, and not someone who says "true" or sends the challenge back.
    const answers = await Promise.all(others.map(async (a) => {
        const headers = { [SELF_PROBE_HEADER]: crypto.randomBytes(24).toString('base64url') };
        const { status, data } = await getJson(`${a}/health`, { headers });
        const want = Buffer.from(selfProbeAnswer({ headers }));
        const got = Buffer.from(typeof data?.self_probe === 'string' ? data.self_probe : '');
        return status === 200 && got.length === want.length && crypto.timingSafeEqual(got, want);
    }));
    const reaches = new Set([...own, ...others.filter((a, i) => answers[i])]);
    const addresses = [...self.addresses.filter(a => reaches.has(a)), ...own.filter(a => !self.addresses.includes(a))];
    if (!addresses.length) {
        if (self.addresses.length) console.warn('[FLEET] This server could not reach itself at any of its addresses just now; keeping the ones it published.');
        return;
    }
    const name = state.selfName || state.selfId;
    const role = state.selfRole || self.role || null;
    const same = addresses.length === self.addresses.length && addresses.every(a => self.addresses.includes(a));
    const said = same && name === self.name && role === self.role;   // nothing but the counter would move
    if (self.self_count && self.statement && said) return;   // a statement held unsigned is made again, signed
    const dropped = self.addresses.filter(a => !addresses.includes(a));
    const added = addresses.filter(a => !self.addresses.includes(a));
    // Signed by this server, so a member can pass it on and never make one (review M3).
    const self_count = state.nextCount();
    const me = state.identity();
    const statement = me ? signStatement({ identity: me, statement: { server_id: state.selfId, name, role, addresses, self_count } }) : null;
    state.entries.set(state.selfId, { ...self, addresses, name, role, self_count, statement });
    persist();
    if (added.length) console.log(`[FLEET] Now listed for this server: ${added.join(', ')}`);
    if (dropped.length) console.log(`[FLEET] No longer listed for this server (they do not reach it): ${dropped.join(', ')}`);
    if (said) return;   // its first statement, in the words already held: a stamp, and no news
    try { state.onChange(listFleet()); } catch { /* ignore */ }
}

// THIS PROCESS'S SELF-PROBE: a secret made at start, held in memory and
// never sent anywhere. The request carries a challenge; the answer is the
// challenge signed with the secret, which only this process can make. Whoever
// answers at an address can read the challenge, and learns nothing from it.
const SELF_PROBE_HEADER = 'x-clarity-self-probe';
const SELF_PROBE_SECRET = crypto.randomBytes(32);

/** This process's answer to the self-probe challenge a request carries (GET /health gives it as self_probe), or null: it carries none. */
export function selfProbeAnswer(req) {
    const challenge = req?.headers?.[SELF_PROBE_HEADER];
    if (typeof challenge !== 'string' || !challenge) return null;
    return crypto.createHmac('sha256', SELF_PROBE_SECRET).update(challenge).digest('base64url');
}

/**
 * ONE SIGNED CALL OF THE SET TO ANOTHER SERVER (lib/serverSet.js send): the
 * exchange rides POST /api/fleet/sync with the server list both ways - taken
 * only from a server of the same set; every other message of the set goes to
 * POST /api/fleet/set. Each address in turn until one answers, signed by that
 * server's key. Resolves to the set's answer, { stranger: true } when the
 * server refused it unsigned (it does not know this one: "introduce yourself"),
 * or null when none answered.
 */
export async function sendToPeer(peer, msg, { intro = null, wait = false } = {}) {
    const exchange = msg?.type === 'exchange';
    const named = { server_id: peer.server_id, name: state.entries.get(peer.server_id)?.name || peer.server_name || peer.server_id };
    const failed = [];
    for (const address of addressesOf(peer)) {
        const r = await callMember(peer, address, exchange ? '/api/fleet/sync' : '/api/fleet/set', { method: 'POST', body: exchange ? { entries: fleetEntries(), set: msg } : msg, intro, wait });
        if (r.signed && r.data && r.status === 200) {
            if (exchange && r.data.set?.ok && Array.isArray(r.data.entries)) mergeFleet(r.data.entries);
            if (exchange) {
                noteSync(named, null);
                const e = state.entries.get(peer.server_id);
                if (e && e.addresses[0] !== address && e.addresses.includes(address)) { state.entries.set(peer.server_id, { ...e, addresses: [address, ...e.addresses.filter(x => x !== address)] }); persist(); }
            }
            return r.data.set ?? null;
        }
        failed.push(r.status);
    }
    if (exchange) noteSync(named, problemFor(failed));
    // Refused unsigned, and answered signed nowhere: it does not know this server ("introduce yourself").
    return failed.includes(401) ? { stranger: true } : null;
}

/** What a server of this set sent with its exchange: its server list, taken when the set took it as a member's (lib/routes/fleet.js). */
export function takeEntries(entries) {
    mergeFleet(Array.isArray(entries) ? entries.slice(0, 200) : []);
}

/** One pass: this server's statement, then the set's one exchange with every member - or, unlocked, one share with each linked server. */
async function syncOnce() {
    const inSet = state.inSet();
    const linking = !inSet && !state.locked() && [...state.entries.values()].some(e => e.linked && e.server_id !== state.selfId && isPresent(e));
    noteOwnKey(inSet || linking);
    if (linking) return shareWithLinked();
    if (!inSet) return;
    await restateSelf();
    await state.syncSet();
}

/**
 * Sync with the peers. No timer: called at the moments something may have
 * changed. A request while a sync runs folds into ONE follow-up run.
 */
export function requestSync(reason = '') {
    if (state.running) { state.again = true; return state.running; }
    state.running = (async () => {
        do {
            state.again = false;
            try { await syncOnce(); } catch (e) { console.warn(`[FLEET] Sync failed (${reason}): ${e.message}`); }
        } while (state.again);
    })().finally(() => { state.running = null; });
    return state.running;
}

/**
 * A PERSON ARRIVED: the one socket moment the fleet syncs. It publishes an
 * address this server gained (a laptop on a new network) and heals a
 * server that was away when the list changed. A client LEAVING changes nothing
 * about the fleet, so it is no such moment.
 * @param {{ on: function }} io  the Socket.IO server
 */
export function syncOnClientConnect(io) {
    io.on('connection', () => { requestSync('a client connected'); });
}

/**
 * A PEER'S /health - SIGNED TO A MEMBER, unsigned to anyone else: ONE WALK IN
 * FLIGHT PER PEER, SHARED (the flood of 2026-11-21). fleetStatus and probeServer
 * each walked a peer's addresses for every caller, so many callers were many
 * walks. Now a caller that arrives while a walk for that peer is in flight
 * gets that walk's promise; once it settles, the next caller starts a new one.
 * Nothing is kept after it settles, and there is no timer.
 *
 * Only this walk is shared - never a call with a body, and never between a
 * signed and an unsigned one: the walk is filed under whether the peer is a
 * member, so an answer given unsigned is never handed to a caller expecting a
 * member's signed one.
 *
 * Each address in turn until one answers as a Clarity server that is not
 * someone else - and, for a member, signed by it: an unsigned or wrongly
 * signed answer is no answer. `refused`: none answered, and one said 401 or 403.
 * @returns {Promise<{ address: string|null, data: object|null, refused: boolean }>}
 */
function peerHealth(e) {
    const walks = state.healthWalks;
    const member = memberOf(e.server_id);
    const id = `${e.server_id}\n${member ? 'signed' : ''}`;
    let walk = walks.get(id);
    if (!walk) {
        const lastSeen = state.lastSeen;
        walk = (async () => {
            let refused = false;
            for (const address of member ? addressesOf(member) : e.addresses) {
                const { status, data } = member ? await callMember(member, address, '/health') : await getJson(`${address}/health`);
                if (status === 401 || status === 403) refused = true;
                if (status !== 200 || data?.service !== 'clarity-server') continue;
                if (data.server_id && data.server_id !== e.server_id) { noteWhoAnswers(e.server_id, address, data.server_id); continue; }   // someone else answers there now
                noteWhoAnswers(e.server_id, address, data.server_id);
                lastSeen.set(e.server_id, now());
                return { address, data, refused: false };
            }
            return { address: null, data: null, refused };
        })().finally(() => walks.delete(id));
        walks.set(id, walk);
    }
    return walk;
}

/**
 * THE FLEET'S STATE AS THIS SERVER SEES IT (GET /api/fleet/status), so a
 * script or an agent can read what the rail would say without a browser. The
 * words are the rail's own (shared/config/serverState.js).
 *
 * Each peer is asked /health (peerHealth, shared; signed to a member): one
 * that names itself as this peer is connected (or updating); one that answers
 * but does not name itself is needs_key; none answering - for a member, none
 * answering signed by it - is offline. last_seen is when it last answered here - kept in memory, so
 * null for a peer that has not answered since this server started.
 * @param {{ version: string|null, updating: object|null, sessions: { total: number, running: number } }} self
 */
export async function fleetStatus(self) {
    const entry = (e, st, { version = null, sessions = null, address = null } = {}) => ({
        server_id: e.server_id, name: e.name, self: !!e.self, address,
        state: st, state_word: serverStateWord(st),
        version, sessions, last_seen: state.lastSeen.get(e.server_id) || null
    });
    return Promise.all(listFleet().map(async (e) => {
        if (e.self) {
            state.lastSeen.set(e.server_id, now());
            return entry(e, self.updating ? 'updating' : 'connected', { version: self.version, sessions: self.sessions });
        }
        if (e.rejoin) return entry(e, 'needs_rejoin');   // it needs to rejoin the set: a person's Approve, not a connection
        const { address, data } = await peerHealth(e);
        if (!data) return entry(e, 'offline');
        const st = !data.server_id ? 'needs_key' : data.update ? 'updating' : 'connected';
        return entry(e, st, { version: data.version || null, sessions: data.sessions || null, address });
    }));
}

/**
 * ASK A FLEET SERVER'S /health FOR A PAGE THAT CANNOT (GET /api/fleet/probe).
 * A server of an older build sends no CORS header for a newer server's page, so
 * the page's own health check fails as if the server were down - and it never
 * learns that the server is up, on another wire. Only a server in this list may
 * be asked (never an address from the caller: this is no open proxy), through
 * the one shared walk per peer (peerHealth), so many pages asking are one walk.
 * @returns {Promise<{ reachable: boolean, wire_version: number|null, version: string|null, locked: boolean|null }>}
 */
export async function probeServer(server_id) {
    if (!server_id) throw new FleetError(400, 'server_id is required');
    const e = listFleet().find(s => s.server_id === server_id);
    if (!e) throw new FleetError(404, `${server_id} is not in this server's list`);
    const { data } = await peerHealth(e);
    if (!data) return { reachable: false, wire_version: null, version: null, locked: null };
    return { reachable: true, wire_version: data.wire_version ?? null, version: data.version || null, locked: data.locked === true };
}

/** Tests only. */
export function __fleetStateForTests() { return state; }
