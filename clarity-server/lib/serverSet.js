// clarity-server/lib/serverSet.js
//
// A SET OF SERVERS, AND REMOVING ONE STARTS A FRESH SET (identity step 2;
// clarity-rehearsal/reviews/identity-step2-fresh-group-design.md).
//
// NO MODULE STATE. makeSetNode() makes one server's node from its identity, a
// store and a send function. The real server holds one (lib/authKeys.js); a
// test holds many on a simulated network (tests/sets/).
//
// In plain words:
//   - A set is ONE SIGNED BODY (id, parent, maker, time, removed, invited,
//     away, devices, dropped) plus the small signed records added inside it:
//     joins, pairs, unpairs, forgets, and the members' signatures on the body.
//     Inside one set nothing is ever taken away: take() only adds, so every
//     member can add what it hears in any order and all end the same.
//   - Removing a server, or a server leaving, does not change that set. The
//     server the person is on writes a FRESH BODY closing it. A member that is
//     on reads the whole body and signs it, and SIGNING IS MOVING: once per
//     closed set (Rule A, Rule B). A member that was off is not moved: it
//     trusts less, works alone with its own devices, and waits for one press
//     of Approve (Rule C, Rule D).
//   - Two bodies that FIGHT (one removes the other's maker): signatures decide,
//     never ids or times (Rule E). Two that do not fight: both removals hold,
//     and everyone ends in the one with the earlier signed time, then the lower
//     maker id (Rule F, Brett's rule in its safe form).
//   - Membership shrinks in one place only: signing a body, or going to
//     waiting. Every valid removal is honoured everywhere as trust less.
//
// No timer, no polling, no retry. The only waits are the network's own
// (lib/peerTransport.js), and a person's "Finish without the others".

import crypto from 'crypto';
import { signValue, checkValue, valueHash, isPublicKey } from './serverKeys.js';

// `devices` refuses only a new pairing (pair): a group that already holds more keeps every one, so what is read is bounded by `records`.
export const LIMITS = Object.freeze({ servers: 32, devices: 50, history: 8, learned_per_maker: 4, learned_total: 128, records: 2000 });

const TAG = {
    sig: 'clarity-set-sig-1',
    pair: 'clarity-set-pair-1',
    unpair: 'clarity-set-unpair-1',
    join: 'clarity-set-join-1',
    forget: 'clarity-set-forget-1',
    leave: 'clarity-set-leave-1'
};
const HOW = ['removed', 'lost', 'left'];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SET_ID_RE = /^s-[A-Za-z0-9_-]{22}$/;
const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
const KEY_HASH_RE = /^sha256:[A-Za-z0-9_-]{43}$/;
const KEY_ID_RE = /^k-[a-z0-9]{10}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

export const newSetId = () => `s-${crypto.randomBytes(16).toString('base64url')}`;
const omitSig = ({ sig, ...rest }) => rest;
const str = (v, n = 80) => (typeof v === 'string' ? v.slice(0, n) : null);
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

// --- the shapes, checked on the way in -----------------------------------------

/** A server as a body names it: id, public key, name, addresses; how it was let in (F-2). */
function entryOf(e, extra = {}) {
    if (!e || !ID_RE.test(String(e.server_id)) || !isPublicKey(e.public_key)) return null;
    return {
        server_id: e.server_id, public_key: e.public_key, server_name: str(e.server_name, 32) || e.server_id.slice(0, 32),
        addresses: list(e.addresses, 40).filter(a => typeof a === 'string' && a.length < 300), role: str(e.role, 16),
        let_in: e.let_in && ID_RE.test(String(e.let_in.by)) ? { by: e.let_in.by, approved_by: str(e.let_in.approved_by, 32) } : null,
        ...extra
    };
}

/** A pair record as signed by its owner: the device's key hash and the server it belongs to. Null when malformed. */
export function pairShape(r) {
    if (!r || r.kind !== 'pair' || !KEY_ID_RE.test(String(r.key_id)) || !KEY_HASH_RE.test(String(r.key_hash)) || !ID_RE.test(String(r.owner)) || !SIG_RE.test(String(r.sig))) return null;
    if (r.set_id !== null && !SET_ID_RE.test(String(r.set_id))) return null;
    return {
        kind: 'pair', set_id: r.set_id, key_id: r.key_id, key_name: str(r.key_name, 32) || 'Device', key_hash: r.key_hash,
        key_kind: ['browser', 'program', 'shared-old'].includes(r.key_kind) ? r.key_kind : 'browser',
        paired_how: ['link', 'request', 'command', 'join', 'conversion', 'this-computer', 'remover'].includes(r.paired_how) ? r.paired_how : 'link',
        paired_by: str(r.paired_by, 32), owner: r.owner, created_at: str(r.created_at, 40), sig: r.sig
    };
}

function bodyShape(b) {
    if (!b || !SET_ID_RE.test(String(b.set_id)) || (b.parent !== null && !SET_ID_RE.test(String(b.parent))) || !ID_RE.test(String(b.made_by))) return null;
    if (!Number.isSafeInteger(b.made_at) || b.made_at < 0) return null;
    const removed = list(b.removed, LIMITS.servers).map(r => entryOf(r, { how: HOW.includes(r?.how) ? r.how : 'removed' })).filter(Boolean);
    const invited = list(b.invited, LIMITS.servers).map(e => entryOf(e)).filter(Boolean);
    const away = list(b.away, LIMITS.servers).map(e => (SET_ID_RE.test(String(e?.last_set)) ? entryOf(e, { last_set: e.last_set }) : null)).filter(Boolean);
    const devices = list(b.devices, LIMITS.records).map(pairShape).filter(Boolean);
    const dropped = list(b.dropped, LIMITS.records).filter(h => KEY_HASH_RE.test(String(h)));
    if (invited[0]?.server_id !== b.made_by) return null;
    return { v: 1, set_id: b.set_id, parent: b.parent, made_by: b.made_by, made_at: b.made_at, removed, invited, away, devices, dropped };
}

function recShape(r) {
    if (!r || !SIG_RE.test(String(r.sig))) return null;
    switch (r.kind) {
        case 'sig': return SET_ID_RE.test(String(r.set_id)) && HASH_RE.test(String(r.body_hash)) && ID_RE.test(String(r.by)) && (r.from_body === null || HASH_RE.test(String(r.from_body)))
            ? { kind: 'sig', set_id: r.set_id, body_hash: r.body_hash, by: r.by, from_body: r.from_body, sig: r.sig } : null;
        case 'pair': return pairShape(r);
        case 'unpair': return SET_ID_RE.test(String(r.set_id)) && KEY_HASH_RE.test(String(r.key_hash)) && ID_RE.test(String(r.by))
            ? { kind: 'unpair', set_id: r.set_id, key_hash: r.key_hash, by: r.by, at: str(r.at, 40), sig: r.sig } : null;
        case 'forget': return SET_ID_RE.test(String(r.set_id)) && ID_RE.test(String(r.server_id)) && isPublicKey(r.public_key) && ID_RE.test(String(r.by))
            ? { kind: 'forget', set_id: r.set_id, server_id: r.server_id, public_key: r.public_key, by: r.by, at: str(r.at, 40), sig: r.sig } : null;
        case 'join': {
            const e = entryOf(r);
            if (!e || !SET_ID_RE.test(String(r.set_id)) || !ID_RE.test(String(r.by))) return null;
            const browser = r.browser ? pairShape(r.browser) : null;
            return { kind: 'join', set_id: r.set_id, server_id: e.server_id, public_key: e.public_key, server_name: e.server_name, addresses: e.addresses, role: e.role,
                by: r.by, approved_by: str(r.approved_by, 32), rejoin: r.rejoin === true, browser, at: str(r.at, 40), sig: r.sig };
        }
        default: return null;
    }
}

const fights = (x, y) => x.removed.some(r => r.server_id === y.made_by) || y.removed.some(r => r.server_id === x.made_by);
const earlier = (x, y) => (x.made_at !== y.made_at ? x.made_at < y.made_at : x.made_by < y.made_by);

/** An empty set state: a body, its signatures and the records added inside it. */
const stateOf = (body) => ({ body, hash: valueHash(body), sigs: {}, pairs: {}, unpairs: {}, joins: {}, forgets: {} });
/** A set state as it travels: lists, not maps. */
const wire = (ss) => ss && ({ body: ss.body, sigs: Object.values(ss.sigs), pairs: Object.values(ss.pairs), unpairs: Object.values(ss.unpairs), joins: Object.values(ss.joins), forgets: Object.values(ss.forgets) });

/**
 * ONE SERVER'S NODE.
 * @param {object} o
 * @param {{ server_id, server_name, public_key, private_key }} o.identity
 * @param {{ load: () => object|null, save: (state) => void }} o.store
 * @param {(peer: { server_id, public_key, addresses }, msg: object, opts?: { intro?: object, wait?: boolean }) => Promise<object|null>} o.send
 *        one signed call; resolves to the signed answer, { stranger: true } for an unsigned refusal, or null (no answer)
 * @param {() => number} [o.now]   milliseconds, for made_at only (Rule F)
 * @param {(event, payload) => void} [o.emit]  what this server's pages are told
 */
export function makeSetNode({ identity, store, send, now = Date.now, emit = () => {} }) {
    const me = identity.server_id;
    let S = load();
    const verified = new Set();      // signatures this node checked, so a busy set does not check them again
    const asks = new Map();          // closed set id -> the one ask in flight (Rule A, M4)
    const signing = new Map();       // closed set id -> the sign attempt in flight
    let started = null;
    let running = null, again = false;
    let met = new Set();             // members met once this run (once ever per member: S.met)
    let version = 0, cached = null, cachedAt = -1;   // the view, worked out again only after a change
    const toldRivals = new Set();    // rival makers already said to change nothing (wording 23), per closed set, this run
    let removing = false;            // this node's own Remove is under way: no join meanwhile (H3)

    function blank() {
        return { v: 2, cur: null, waiting: null, sets: {}, path: [], learned: {}, signed: {}, moved: {}, path_dropped: {},
            own: { pairs: {}, unpairs: {} }, leave: null, met: {}, marks: {}, offered: null, before: {} };
    }
    function load() {
        const s = store.load?.();
        return s && s.v === 2 ? { ...blank(), ...s } : blank();
    }
    function save() { version++; try { store.save?.(S); } catch (e) { console.warn(`[SET] Could not save the set: ${e.message}`); } }

    const sign = (tag, value) => ({ ...value, sig: signValue({ identity, tag, value }) });
    function ok(tag, rec, public_key) {
        if (!rec || !public_key) return false;
        const id = `${tag}|${public_key}|${rec.sig}|${valueHash(omitSig(rec))}`;
        if (verified.has(id)) return true;
        const good = checkValue({ public_key, tag, value: omitSig(rec), signature: rec.sig });
        if (good) verified.add(id);
        return good;
    }

    // --- where bodies are held -----------------------------------------------------

    /** Every body this node holds, by hash: its path's sets, its current set, and the ones it learned. */
    function heldBodies() {
        const out = new Map();
        // Everything stored was checked as it came in (learn, take), so any held signature is a good one.
        const put = (body, sigs, h, forgets, joins) => {
            const held = out.get(h) || { body, hash: h, sigs: {}, forgets: {}, joins: {} };
            for (const s of Object.values(sigs || {})) if (!held.sigs[s.by]) held.sigs[s.by] = s;
            Object.assign(held.forgets, forgets || {});
            Object.assign(held.joins, joins || {});
            out.set(h, held);
        };
        for (const [h, l] of Object.entries(S.learned)) put(l.body, l.sigs, h, l.forgets, l.joins);
        for (const ss of Object.values(S.sets)) put(ss.body, ss.sigs, ss.hash, ss.forgets, ss.joins);
        if (S.cur) put(S.cur.body, S.cur.sigs, S.cur.hash, S.cur.forgets, S.cur.joins);
        return out;
    }

    /** A set this node holds - on its path, or a learned body with the joins it came with - as a state its members can be read from. */
    function stateFor(id, held = heldBodies()) {
        const ss = setState(id);
        if (ss) return ss;
        const h = [...held.values()].find(x => x.body.set_id === id);
        return h ? { body: h.body, hash: h.hash, sigs: h.sigs, joins: h.joins || {}, forgets: h.forgets || {}, pairs: {}, unpairs: {} } : null;
    }

    /** A signature that holds on this body: a plain one by a server it invites, or a Rule F move. Checked over exactly the body it names. */
    function goodSig(body, hash, rec, held) {
        if (!rec || rec.kind !== 'sig' || rec.body_hash !== hash || rec.set_id !== body.set_id) return false;
        return plainSig(body, hash, rec, body.invited.find(i => i.server_id === rec.by)) || !!moveKey(body, hash, rec, held);
    }
    const setState = (id) => (S.cur?.body.set_id === id ? S.cur : S.sets[id] || null);
    const closedId = () => (S.cur ? S.cur.body.parent : S.waiting?.closed || null);

    // --- who is in a set -------------------------------------------------------------

    /** A plain signature on the body, by a server the body invites, under the key the body gives it. */
    function plainSig(b, hash, rec, inv) {
        return !!rec && !rec.from_body && rec.body_hash === hash && rec.set_id === b.set_id && !!inv && ok(TAG.sig, rec, inv.public_key);
    }

    /** A Rule F move: a signature on this body naming a losing sibling that does not fight it, by a server that body invited. */
    function moveKey(b, hash, rec, held) {
        if (!rec?.from_body || rec.body_hash !== hash || rec.set_id !== b.set_id) return null;
        const loser = held.get(rec.from_body);
        if (!loser || loser.body.parent !== b.parent || fights(loser.body, b)) return null;
        const inv = loser.body.invited.find(i => i.server_id === rec.by);
        return inv && ok(TAG.sig, rec, inv.public_key) ? inv : null;
    }

    /**
     * THE MEMBERS OF A SET, as this node holds it (the design, "Who is a member"):
     * the maker, an invited server whose signature is held, a server that moved in
     * under Rule F, or a server with a join signed by a member - checked until no
     * more can be added, so arrival order does not matter. A server in `D`
     * (removed on the path, or by a body this node honours) is not a member and
     * vouches for nobody, in whatever order things came, unless a join IN
     * THIS SET let it back in and it was not lost or stolen.
     */
    function membership(ss, D = new Map(), held = heldBodies()) {
        const b = ss.body;
        const out = new Map();
        const inv = new Map(b.invited.map(i => [i.server_id, i]));
        const gone = (id, key) => D.get(id)?.public_key === key;
        for (const i of b.invited) {
            if (plainSig(b, ss.hash, ss.sigs[i.server_id], i)) out.set(i.server_id, { ...i, via: i.server_id === b.made_by ? 'maker' : 'signed' });
        }
        if (!out.has(b.made_by)) return new Map();   // a body its maker did not sign is nothing
        for (const rec of Object.values(ss.sigs)) {
            if (out.has(rec.by) || !rec.from_body) continue;
            const k = moveKey(b, ss.hash, rec, held);
            if (k) out.set(rec.by, { ...k, via: 'moved' });
        }
        for (const [id, m] of [...out]) if (gone(id, m.public_key)) out.delete(id);
        for (let more = true; more;) {
            more = false;
            for (const j of Object.values(ss.joins)) {
                if (out.has(j.server_id) || j.set_id !== b.set_id) continue;
                const by = out.get(j.by);
                if (!by || !ok(TAG.join, j, by.public_key)) continue;
                if (inv.has(j.server_id) && inv.get(j.server_id).public_key !== j.public_key) continue;   // an id bound to another key
                // Let back in by a person, unless lost or stolen. "Lost" from a giver's unsigned list (takeGiven) stops
                // that key's Join here only; a member's signed join outweighs it, so a lie cannot keep a server out.
                if (gone(j.server_id, j.public_key) && D.get(j.server_id).lost && !D.get(j.server_id).given) continue;
                out.set(j.server_id, { server_id: j.server_id, public_key: j.public_key, server_name: j.server_name, addresses: j.addresses, role: j.role,
                    let_in: { by: j.by, approved_by: j.approved_by }, via: 'join', join: j });
                more = true;
            }
        }
        return out;
    }

    // --- the eight checks, Rules E and F -----------------------------------------------

    /** Checks 1 to 5: is this body a valid closing of `ssC`, as this node holds that set? (The design, "What a member checks".) */
    function validClosing(X, ssC, D, held, Dsign = D) {
        const b = X.body;
        if (b.parent !== ssC.body.set_id) return false;
        const members = membership(ssC, D, held);
        // The closed set's away list includes what its honoured siblings listed (F-3): servers named by a signed body for the same closed set.
        const sibs = [...held.values()].filter(h => ssC.body.parent && h.body.parent === ssC.body.parent && h.hash !== ssC.hash && plainSig(h.body, h.hash, h.sigs[h.body.made_by], h.body.invited[0]));
        const away = awayOf(ssC, members, D, held, sibs);
        const maker = members.get(b.made_by);
        // 1. the maker signed it, and is a member of the closed set with the key the body gives it
        if (!maker || maker.public_key !== b.invited[0].public_key || !plainSig(b, X.hash, X.sigs[b.made_by], b.invited[0])) return false;
        // 2. the maker removes nothing of itself: a leave is made by a member, never by the leaver
        if (b.removed.some(r => r.server_id === b.made_by)) return false;
        // 3. a fresh set never adds a server
        // ...and carries each server as the closed set held it, how it was let in included (M4, F-2).
        const letIn = (x) => JSON.stringify(x?.let_in ? { by: x.let_in.by, approved_by: x.let_in.approved_by ?? null } : null);
        const known = (e) => { const k = members.get(e.server_id) || away.get(e.server_id); return !!k && k.public_key === e.public_key && letIn(k) === letIn(e); };
        if (!b.invited.every(known) || !b.away.every(known)) return false;
        // 4. it removes at least one server, each a member of the closed set
        if (!b.removed.length || !b.removed.every(r => members.get(r.server_id)?.public_key === r.public_key)) return false;
        // 5. every carried device is the closed set's own, or paired in it by a member; none of a removed server's
        const carried = new Set(ssC.body.devices.map(r => valueHash(r)));
        for (const m of members.values()) if (m.join?.browser && m.join.browser.owner === m.server_id && ok(TAG.pair, m.join.browser, m.public_key)) carried.add(valueHash(m.join.browser));
        // ...and no record signed by a server this body removes, or removed before the set closed. A record of a server
        // removed since (on this node's path, or by a body it honours) is stopped where it is used: a device works only
        // while its owner is a member or away (devicesOf; F-1). Judging the body by it instead would let two nodes that
        // signed different siblings disagree on whether a sibling is valid, and Rule F could leave two sets.
        // A server removed before and let back in by a person's join in the closed set owns its devices again (H2).
        const gone = new Set([...b.removed.map(r => r.server_id), ...[...D.keys(), ...Dsign.keys()].filter(id => !members.has(id))]);
        for (const r of b.devices) {
            if (gone.has(r.owner) || b.dropped.includes(r.key_hash)) return false;
            if (carried.has(valueHash(r))) continue;
            const owner = members.get(r.owner);
            if (!(r.set_id === ssC.body.set_id && owner && ok(TAG.pair, r, owner.public_key))) return false;
        }
        return true;
    }

    /** The servers whose signatures count on this body: plain signers and Rule F movers. */
    function signersOf(X, held) {
        const out = new Set();
        const inv = new Map(X.body.invited.map(i => [i.server_id, i]));
        for (const rec of Object.values(X.sigs)) {
            if (plainSig(X.body, X.hash, rec, inv.get(rec.by)) || moveKey(X.body, X.hash, rec, held)) out.add(rec.by);
        }
        return out;
    }

    /**
     * Servers removed by bodies this node holds that descend from X: "removed anywhere on either body's path" (N2).
     * A descendant counts only as a real closing of the set before it, as held: made by a member of that set, and
     * removing only its members. A forget counts only when a member of that set signed it, naming one of that set's
     * away servers (B3) - so a made-up server, or a rival's own forgets, strike nobody out of a count.
     */
    function downstream(X, held) {
        const out = new Set();
        const forgot = (st, members) => {
            for (const f of Object.values(st.forgets || {})) {
                const by = members.get(f.by);
                if (by && ok(TAG.forget, f, by.public_key) && st.body.away.some(e => e.server_id === f.server_id && e.public_key === f.public_key)) out.add(f.server_id);
            }
        };
        const first = { ...X, joins: X.joins || {}, forgets: X.forgets || {} };
        forgot(first, membership(first, new Map(), held));
        let front = [first];
        for (let depth = 0; front.length && depth < LIMITS.history; depth++) {
            const next = [];
            for (const parent of front) {
                const pm = membership(parent, new Map(), held);
                for (const h of held.values()) {
                    if (h.body.parent !== parent.body.set_id) continue;
                    const maker = pm.get(h.body.made_by);
                    if (!maker || maker.public_key !== h.body.invited[0].public_key || !plainSig(h.body, h.hash, h.sigs[h.body.made_by], h.body.invited[0])) continue;
                    if (!h.body.removed.every(r => pm.get(r.server_id)?.public_key === r.public_key)) continue;
                    for (const r of h.body.removed) out.add(r.server_id);
                    const st = { ...h, joins: h.joins || {}, forgets: h.forgets || {} };
                    forgot(st, membership(st, new Map(), held));
                    next.push(st);
                }
            }
            front = next;
        }
        return out;
    }

    /**
     * EVERY BODY THIS NODE HOLDS FOR ONE CLOSED SET, SETTLED (Rules E and F, point 7):
     * the valid ones whose maker is not removed on this node's path; every fight
     * settled by the count first - a body that loses or ties is out; the rest
     * are honoured, and the earliest signed time, then the lower maker id, wins.
     * Depends only on what is held, never on the order it came in.
     */
    function resolve(closed, D, held = heldBodies(), Dcheck = beforeOf(closed, D)) {
        const ssC = setState(closed);
        const empty = { cands: [], R: [], out: [], winner: null, ties: [] };
        if (!ssC) return empty;
        // Valid as the closed set stood (checks 1-5, with what was dropped before it closed), and no maker removed on this node's path (Rule B).
        const cands = [...held.values()].filter(X => X.body.parent === closed && !D.has(X.body.made_by) && validClosing(X, ssC, Dcheck, held));
        const out = new Set(), ties = [];
        for (let i = 0; i < cands.length; i++) {
            for (let j = i + 1; j < cands.length; j++) {
                const [X, Y] = [cands[i], cands[j]];
                if (!fights(X.body, Y.body)) continue;
                const sx = signersOf(X, held), sy = signersOf(Y, held);
                const excl = new Set([...X.body.removed.map(r => r.server_id), ...Y.body.removed.map(r => r.server_id), ...D.keys(),
                    ...downstream(X, held), ...downstream(Y, held), ...[...sx].filter(s => sy.has(s))]);
                const cx = [...sx].filter(s => !excl.has(s)).length, cy = [...sy].filter(s => !excl.has(s)).length;
                if (cx > cy) out.add(Y.hash); else if (cy > cx) out.add(X.hash); else { out.add(X.hash); out.add(Y.hash); ties.push([X, Y]); }
            }
        }
        const R = cands.filter(X => !out.has(X.hash));
        const winner = R.reduce((w, X) => (!w || earlier(X.body, w.body) ? X : w), null);
        return { cands, R, out: cands.filter(X => out.has(X.hash)), winner, ties };
    }

    // --- what this node trusts now ---------------------------------------------------------

    /** What this node had dropped when `closed` was its set: two honest removals of one server both stay valid (M4). */
    function beforeOf(closed, D) {
        const b = S.before[closed];
        return b ? new Map(Object.entries(b)) : D;
    }

    /** The sets on this node's path that are closed and still held: each may have bodies to honour. */
    const closedOnPath = () => S.path.filter(id => S.sets[id] && id !== S.cur?.body.set_id);

    /**
     * WHAT THIS NODE TRUSTS NOW: D, every server removed on its path or by a body
     * it honours (Rule B, Rule F point 1) - trust only ever less - and, per closed
     * set, how its bodies settled.
     */
    function trust(held = heldBodies()) {
        const D = pathDropped(held);
        const Dpath = new Map(D);
        const settled = new Map();
        const added = new Map();   // dropped here by an honoured body, in path order: a later set's join lets it back in
        for (const id of closedOnPath()) {
            const r = resolve(id, Dpath, held);
            settled.set(id, r);
            // Who set `id` let in, read as it stood: what this node had dropped then, or else what the bodies before it dropped.
            letBackIn(added, D, S.sets[id], S.before[id] ? new Map(Object.entries(S.before[id])) : new Map(added), held);
            // A signed body outweighs a giver's unsigned entry for the same server.
            for (const X of r.R) for (const rem of X.body.removed) if (!D.has(rem.server_id) || D.get(rem.server_id).given) { D.set(rem.server_id, { public_key: rem.public_key, lost: rem.how === 'lost' }); added.set(rem.server_id, D.get(rem.server_id)); }
        }
        letBackIn(added, D, S.cur, Dpath, held);
        return { D, settled, held };
    }

    /** Dropped on this node's path - every entry from before the set it is in or waiting on - less who a join there let back in. */
    function pathDropped(held = heldBodies()) {
        const D = new Map(Object.entries(S.path_dropped));
        letBackIn(D, D, S.cur || (S.waiting && S.sets[S.waiting.closed]), new Map(D), held);
        return D;
    }

    /**
     * A server removed on the path and let back in by a person's join in `ss` is not dropped from then on: not in
     * `ss`, nor in the fresh sets after it that carry it (rc26). Who `ss` let in is read with what was dropped while
     * it was the set (`Dss`), so a server removed later still vouches for the joins it signed there. A lost or
     * stolen key stays out (membership). Only the entries in `from` are lifted from `D`.
     */
    function letBackIn(from, D, ss, Dss, held = heldBodies()) {
        if (!ss) return;
        for (const m of membership(ss, Dss, held).values()) if (m.via === 'join' && from.has(m.server_id) && D.get(m.server_id)?.public_key === m.public_key) { D.delete(m.server_id); from.delete(m.server_id); }
    }

    /** Away from a set: the body's away list, invited servers that have not signed, and every honoured sibling's (F-3) - less forgets, members and removed. */
    function awayOf(ss, members, D, held, siblings = []) {
        const b = ss.body;
        const out = new Map();
        const add = (e, last_set) => { if (!members.has(e.server_id) && !D.has(e.server_id) && !out.has(e.server_id)) out.set(e.server_id, { ...e, last_set }); };
        for (const e of b.away) add(e, e.last_set);
        for (const i of b.invited) if (b.parent) add(i, b.parent);
        for (const X of siblings) {
            for (const e of X.body.away) add(e, e.last_set);
            const sx = signersOf(X, held);
            for (const i of X.body.invited) if (!sx.has(i.server_id)) add(i, X.body.parent);
        }
        for (const f of Object.values(ss.forgets)) {
            const by = members.get(f.by);
            if (f.set_id === b.set_id && by && out.get(f.server_id)?.public_key === f.public_key && ok(TAG.forget, f, by.public_key)) out.delete(f.server_id);
        }
        return out;
    }

    /** The devices that work in a set (the design, "which devices work"): one record per key, none dropped or unpaired, each owned by a member or an away server. */
    function devicesOf(ss, members, away, D, siblings = []) {
        const b = ss.body;
        const dropped = new Set([...b.dropped, ...siblings.flatMap(X => X.body.dropped)]);
        for (const u of Object.values(ss.unpairs)) {
            const by = members.get(u.by);
            if (u.set_id === b.set_id && by && ok(TAG.unpair, u, by.public_key)) dropped.add(u.key_hash);
        }
        const records = [...b.devices];
        for (const p of Object.values(ss.pairs)) { const o = members.get(p.owner); if (p.set_id === b.set_id && o && ok(TAG.pair, p, o.public_key)) records.push(p); }
        for (const m of members.values()) if (m.join?.browser && m.join.browser.owner === m.server_id && ok(TAG.pair, m.join.browser, m.public_key)) records.push(m.join.browser);
        const out = new Map();
        for (const r of records) {
            // An owner removed on the path and let back in by a person's join owns its devices again (H2).
            if (dropped.has(r.key_hash) || (D.has(r.owner) && !members.has(r.owner)) || !(members.has(r.owner) || away.has(r.owner))) continue;
            const held = out.get(r.key_hash);
            if (!held || r.key_id < held.key_id) out.set(r.key_hash, r);
        }
        return { devices: [...out.values()], records, dropped };
    }

    /** This node's own devices, for when it is in no set: those it signed, less its own unpairs and those it holds from its last set. */
    function ownDevices(D, extraDropped = new Set()) {
        const gone = new Set([...extraDropped, ...Object.values(S.own.unpairs).map(u => u.key_hash)]);
        const last = S.sets[closedId()] || S.sets[S.path[S.path.length - 1]];
        if (last) for (const u of Object.values(last.unpairs)) gone.add(u.key_hash);
        const out = new Map();
        for (const p of Object.values(S.own.pairs)) if (!gone.has(p.key_hash) && !(out.has(p.key_hash) && out.get(p.key_hash).key_id < p.key_id)) out.set(p.key_hash, p);
        return [...out.values()];
    }

    /**
     * THE WHOLE VIEW, computed from what is held: mode, members, away, devices,
     * who is dropped. Pages, the key check and the transport read this.
     */
    function view() {
        if (cached && cachedAt === version) return cached;
        cached = computeView();
        cachedAt = version;
        return cached;
    }
    function computeView() {
        const { D, settled, held } = trust();
        if (S.cur) {
            const sib = (settled.get(S.cur.body.parent)?.R || []).filter(X => X.hash !== S.cur.hash);
            const members = membership(S.cur, D, held);
            const away = awayOf(S.cur, members, D, held, sib);
            const dv = devicesOf(S.cur, members, away, D, sib);
            return { mode: 'member', set_id: S.cur.body.set_id, members, away, devices: dv.devices, records: dv.records, dropped: D, settled, held, siblings: sib };
        }
        if (S.waiting) {
            const C = S.waiting.closed;
            const r = resolve(C, pathDropped(held), held);
            const Dw = new Map(D);
            for (const X of r.R) for (const rem of X.body.removed) if (!Dw.has(rem.server_id)) Dw.set(rem.server_id, { public_key: rem.public_key, lost: rem.how === 'lost' });
            settled.set(C, r);
            const removed = [...r.R, ...[...settled.values()].flatMap(x => x.R)].find(X => X.body.removed.some(x => x.server_id === me)) || null;
            const extra = new Set(r.R.flatMap(X => X.body.dropped));
            return { mode: 'waiting', set_id: null, closed: C, members: new Map(), away: new Map(), devices: ownDevices(Dw, extra), records: [], dropped: Dw, settled, held, resolution: r, removed_by: removed };
        }
        return { mode: 'alone', set_id: null, members: new Map(), away: new Map(), devices: ownDevices(D), records: [], dropped: D, settled, held };
    }

    // --- learning bodies and taking records ------------------------------------------------

    /**
     * LEARN BODIES AND SIGNATURES, from anyone (Rule C: what counts is the
     * signatures, not who delivered them). NOTHING UNCHECKED IS STORED: a
     * signature is checked over exactly the body it names before it is kept; a
     * new body is kept only when its maker signed it and is a member of the set
     * it closes, as this node holds that set (or of a held body before it, in a
     * chain); joins and forgets that travel with it only when a member of it
     * signed them. Bounded: 4 per maker, 128 in all. Then the rules are applied
     * again - which depends only on what is held. `tell: false` (taking a given set): nothing is told or called.
     */
    function learn(items = [], { quiet = false, from = null, tell = true } = {}) {
        let changed = false;
        const before = S.cur && tell ? view() : null;
        let pending = list(items, LIMITS.learned_total).map((it) => {
            const body = it && typeof it === 'object' ? bodyShape(it.body) : null;
            return body && { it, body, hash: valueHash(body) };
        }).filter(Boolean);
        const all = pending;
        // A chain may arrive in any order: a body whose set before it is not held yet waits for the next pass.
        for (let more = true; more && pending.length;) {
            more = false;
            const held = heldBodies();
            const rest = [];
            for (const p of pending) {
                const r = admit(p, held);
                if (r === 'later') rest.push(p);
                else if (r) changed = more = true;
            }
            pending = rest;
        }
        // A Rule F move signature names a losing body: one stored by this very call is held now, so look once more (B2).
        if (changed) { const held = heldBodies(); for (const p of all) if (admit(p, held) === true) changed = true; }
        if (changed) {
            save();
            // A signature on this node's own body can add a member, whichever way it came: meet it once.
            if (before && S.cur?.body.set_id === before.set_id) {
                const d = diff(before, view());
                // Told by the caller itself (a server that joined introducing itself): named, so its pages hear who joined (rc16 item 7).
                if (d.members_added.length) { emitChanged(d, from ? { from, from_name: view().members.get(from)?.server_name || from } : {}); meetNew(d.members_added); }
            }
            if (!quiet) reconsider();
        }
        return changed;
    }

    /** The store is full: a learned body that no longer follows anything held here goes first (NB2). */
    function evictOne() {
        const held = new Set([...Object.values(S.sets).map(x => x.body.set_id), S.cur?.body.set_id, ...Object.values(S.learned).map(l => l.body.set_id)].filter(Boolean));
        const orphan = Object.entries(S.learned).find(([, l]) => !held.has(l.body.parent));
        if (orphan) delete S.learned[orphan[0]];
    }

    /** One body and what came with it, checked: true when something was stored, false when nothing was, 'later' when its set before is not held yet. */
    function admit({ it, body, hash }, held) {
        const target = (S.cur?.hash === hash && S.cur) || Object.values(S.sets).find(ss => ss.hash === hash) || S.learned[hash] || null;
        const into = target || { body, sigs: {}, joins: {}, forgets: {} };
        let added = false;
        const sigs = list(it.sigs, LIMITS.servers * 2).map(recShape);
        for (const rec of sigs) {
            if (rec?.kind !== 'sig' || into.sigs[rec.by] || !goodSig(body, hash, rec, held)) continue;
            into.sigs[rec.by] = rec;
            added = true;
        }
        if (!target) {
            const makerSig = into.sigs[body.made_by];
            if (!makerSig || makerSig.from_body) return false;   // a body its maker did not sign is nothing
            if (!body.parent) return false;
            const own = setState(body.parent);
            if (own) {
                // A body closing a set this node itself is in, or was: stored only if it is a valid closing of it (NB2).
                if (!validClosing({ body, hash, sigs: into.sigs }, own, beforeOf(body.parent, pathDropped(held)), held)) return false;
            } else {
                // A body after one this node stored (a path it may be shown): made and removing only by the stored body's
                // own signers - never by a member a learned body's joins would create (NB2).
                const P = [...held.values()].find(x => x.body.set_id === body.parent && S.learned[x.hash]);
                if (!P) return 'later';
                const signers = signersOf(P, held);
                const keyOf = (id) => P.body.invited.find(i => i.server_id === id)?.public_key;
                if (!signers.has(body.made_by) || keyOf(body.made_by) !== body.invited[0].public_key) return false;
                if (!body.removed.every(r => signers.has(r.server_id) && keyOf(r.server_id) === r.public_key)) return false;
            }
            if (Object.values(S.learned).filter(l => l.body.made_by === body.made_by).length >= LIMITS.learned_per_maker) return false;
            if (Object.keys(S.learned).length >= LIMITS.learned_total) evictOne();
            if (Object.keys(S.learned).length >= LIMITS.learned_total) return false;
        }
        // Forgets that travel with a body this node does not hold as a set of its own: only what one of its signers signed.
        // No join is kept on a learned body: its members, for this node, are its signers (NB2).
        if (!target || target === S.learned[hash]) {
            const members = membership({ body, hash, sigs: into.sigs, joins: {} }, new Map(), held);
            into.joins = {};
            into.forgets = into.forgets || {};
            for (const f of list(it.forgets, LIMITS.servers).map(recShape)) {
                if (f?.kind !== 'forget' || f.set_id !== body.set_id || into.forgets[valueHash(f)]) continue;
                const by = members.get(f.by);
                if (by && ok(TAG.forget, f, by.public_key) && body.away.some(e => e.server_id === f.server_id && e.public_key === f.public_key)) { into.forgets[valueHash(f)] = f; added = true; }
            }
        }
        if (!target) { S.learned[hash] = into; return true; }
        return added;
    }

    /**
     * TAKE WHAT ANOTHER MEMBER SENT, for this node's current set. The only code
     * that takes another member's records: for each record not held, check its
     * signature and add it. It never replaces a list and never deletes.
     */
    function take(state) {
        if (!S.cur || !state || typeof state !== 'object' || state.body?.set_id !== S.cur.body.set_id) return { members_added: [], members_gone: [], devices_added: [], devices_removed: [] };
        const before = view();
        const add = (bucket, recs, kind) => {
            for (const raw of list(recs, LIMITS.records)) {
                const r = recShape(raw);
                if (!r || r.kind !== kind) continue;
                const key = kind === 'sig' ? r.by : valueHash(r);
                if (kind === 'sig' ? (S.cur.sigs[key] || !goodSig(S.cur.body, S.cur.hash, r, heldBodies())) : S.cur[bucket][key]) continue;
                if (Object.keys(S.cur[bucket]).length >= LIMITS.records) break;
                S.cur[bucket][key] = r;
            }
        };
        add('sigs', state.sigs, 'sig');
        add('joins', state.joins, 'join');
        add('pairs', state.pairs, 'pair');
        add('unpairs', state.unpairs, 'unpair');
        add('forgets', state.forgets, 'forget');
        prune(S.cur);
        save();
        return diff(before, view());
    }

    /** Records a member could not check are not kept: whatever no member signed goes, so junk cannot fill the set. */
    function prune(ss) {
        const members = membership(ss);
        const inv = new Map(ss.body.invited.map(i => [i.server_id, i]));
        const held = heldBodies();
        for (const [k, s] of Object.entries(ss.sigs)) if (!plainSig(ss.body, ss.hash, s, inv.get(s.by)) && !(s.from_body && (held.has(s.from_body) ? moveKey(ss.body, ss.hash, s, held) : true))) delete ss.sigs[k];
        for (const bucket of ['joins', 'pairs', 'unpairs', 'forgets']) {
            for (const [k, r] of Object.entries(ss[bucket])) {
                const signer = bucket === 'pairs' ? r.owner : r.by;
                // Kept only when a member of this set signed it: junk from anyone else takes no space (H4). A record of
                // a server that becomes a member later arrives again with the next exchange, which carries the whole set.
                if (r.set_id !== ss.body.set_id || !members.has(signer) || !ok(TAG[bucket.slice(0, -1)], r, members.get(signer).public_key)) delete ss[bucket][k];
            }
        }
    }

    function diff(a, b) {
        const out = { members_added: [], members_gone: [], devices_added: [], devices_removed: [] };
        for (const [id, m] of b.members) if (!a.members.has(id)) out.members_added.push(m);
        for (const [id, m] of a.members) if (!b.members.has(id)) out.members_gone.push(m);
        const ah = new Set(a.devices.map(d => d.key_hash)), bh = new Set(b.devices.map(d => d.key_hash));
        for (const d of b.devices) if (!ah.has(d.key_hash)) out.devices_added.push(d);
        for (const d of a.devices) if (!bh.has(d.key_hash)) out.devices_removed.push(d);
        return out;
    }

    function tellChanged(a, b, why = {}) {
        const d = diff(a, b);
        if (d.members_added.length || d.members_gone.length || d.devices_added.length || d.devices_removed.length || a.mode !== b.mode) emit('changed', { ...d, ...why, mode: b.mode });
        return d;
    }

    /** What changed inside this node's set, told: always with the node's mode, so nothing reads a member as alone (rc15 item 4). */
    function emitChanged(d, extra = {}) {
        if (d.members_added.length || d.devices_added.length || d.devices_removed.length || d.members_gone.length) emit('changed', { ...d, ...extra, mode: view().mode });
    }

    // --- the rules, applied to what is held ------------------------------------------------

    /**
     * APPLY THE RULES AGAIN (after anything new is held). A member that learns a
     * valid body closing its set signs it if it is invited and Rule A passes,
     * else it waits (Rule C). A member on a body that lost Rule F moves once to
     * the winner (Rule F point 3). Nothing here signs or deletes on hearing alone.
     */
    function reconsider() {
        const v = view();
        if (S.cur) {
            const r = resolve(S.cur.body.set_id, v.dropped, v.held);
            if (r.cands.length) {
                const mine = r.R.filter(X => X.body.made_by !== me && X.body.invited.some(i => i.server_id === me));
                if (mine.length) trySign(mine.reduce((w, X) => (earlier(X.body, w.body) ? X : w)), {}).catch(() => {});
                else goWaiting(v, r);
                return;
            }
            const P = S.cur.body.parent;
            const W = P ? v.settled.get(P)?.winner : null;
            if (W && W.hash !== S.cur.hash) {
                const rp = v.settled.get(P);
                if (!S.moved[P] && S.signed[P] === S.cur.hash) {
                    if (rp.R.some(X => X.hash === S.cur.hash) && !rp.R.some(X => X.body.removed.some(x => x.server_id === me))) moveTo(W, v);
                } else if (S.signed[P] !== S.cur.hash && S.moved[P] !== S.cur.hash) {
                    // Taken by Join or Approve, never signed: it cannot move (Rule F point 3 is a signature on the body it
                    // signed), so it trusts less and waits, as a server left behind does (Rule C).
                    goWaiting(v, null);
                    return;
                }
            }
            // A rival body for the same closed set that lost its fight changes nothing here: said once
            // per maker (wording 23) - a removed server may have up to 4 bodies kept (L3).
            const outs = new Set((v.settled.get(P)?.out || []).map(X => X.hash));
            const rivals = P ? [...v.held.values()].filter(X => X.body.parent === P && X.hash !== S.cur.hash
                && (outs.has(X.hash) || (v.dropped.has(X.body.made_by) && plainSig(X.body, X.hash, X.sigs[X.body.made_by], X.body.invited[0])))) : [];
            for (const X of rivals) {
                const told = `${P}
${X.body.made_by}`;
                if (toldRivals.has(told)) continue;
                toldRivals.add(told);
                emit('set-split', { why: 'rival', rival: X.body.made_by, rival_name: nameOf(X.body.made_by, v) });
            }
            if (v.members.size && !v.members.has(me)) goWaiting(v, null);   // an honoured body removed this server
            return;
        }
        if (S.waiting && !S.signed[S.waiting.closed]) {
            const r = v.resolution;
            const mine = r.R.filter(X => X.body.invited.some(i => i.server_id === me) && X.body.made_by !== me);
            if (mine.length && !v.removed_by) trySign(mine.reduce((w, X) => (earlier(X.body, w.body) ? X : w)), { late: true }).catch(() => {});
        }
    }

    /** Rule C: this node did not sign. It trusts less: drops the removed servers, works alone with its own devices, and waits. */
    function goWaiting(before, r) {
        if (!S.cur) return;
        const C = S.cur.body.set_id;
        S.sets[C] = S.cur;
        S.cur = null;
        S.waiting = { closed: C };
        save();
        const after = view();
        const by = r?.R.find(X => X.body.removed.some(x => x.server_id === me)) || r?.R[0] || null;
        const tie = r && !r.R.length && r.ties.length ? r.ties[0] : null;
        emit('set-waiting', waitingWords(after, by, tie));
        tellChanged(before, after, { why: 'waiting' });
    }

    function waitingWords(v, by, tie) {
        const name = (id) => nameOf(id, v);
        if (tie) return { why: 'tie', a: name(tie[0].body.made_by), b: name(tie[1].body.made_by) };
        if (v.removed_by) return { why: 'removed', removed_by: v.removed_by.body.made_by, removed_by_name: name(v.removed_by.body.made_by) };
        return by ? { why: 'changed', made_by: by.body.made_by, made_by_name: name(by.body.made_by), removed: by.body.removed.map(x => x.server_name),
            approvers: by.body.invited.map(i => i.server_name) } : { why: 'changed' };
    }

    function nameOf(id, v = null) {
        if (id === me) return identity.server_name || me;
        for (const h of (v?.held || heldBodies()).values()) {
            const e = [...h.body.invited, ...h.body.away, ...h.body.removed].find(x => x.server_id === id);
            if (e) return e.server_name;
        }
        for (const ss of [S.cur, ...Object.values(S.sets)].filter(Boolean)) for (const j of Object.values(ss.joins)) if (j.server_id === id) return j.server_name;
        return id;
    }

    /** What this node signed in the closed set that the body does not reflect: signed again for the fresh set (H6, L-N2). */
    function resign(ssC, body, { all = false } = {}) {
        if (!ssC) return [];
        const set_id = body.set_id, at = new Date(now()).toISOString();
        const carried = new Set(body.devices.map(r => r.key_hash));
        const out = [];
        for (const p of Object.values(ssC.pairs)) if (p.owner === me && !carried.has(p.key_hash) && !body.dropped.includes(p.key_hash)) out.push(sign(TAG.pair, { ...omitSig(p), set_id }));
        for (const u of Object.values(ssC.unpairs)) if ((all || u.by === me) && carried.has(u.key_hash)) out.push(sign(TAG.unpair, { kind: 'unpair', set_id, key_hash: u.key_hash, by: me, at }));
        const named = new Set([...body.invited, ...body.away, ...body.removed].map(e => e.server_id));
        for (const f of Object.values(ssC.forgets)) if ((all || f.by === me) && named.has(f.server_id)) out.push(sign(TAG.forget, { ...omitSig(f), set_id, by: me, at }));
        return out;
    }

    function addRecs(ss, recs) {
        for (const r of recs) {
            const s = recShape(r);
            if (!s) continue;
            const bucket = { pair: 'pairs', unpair: 'unpairs', join: 'joins', forget: 'forgets' }[s.kind];
            if (bucket) ss[bucket][valueHash(s)] = s;
            if (s.kind === 'pair' && s.owner === me) S.own.pairs[s.key_hash + s.key_id] = s;
            if (s.kind === 'unpair' && s.by === me) S.own.unpairs[s.key_hash] = s;
        }
    }

    /** Signing is moving (Rule A): the moment this node signs, it is in the fresh set, and its old set is closed for it. */
    function enter(X, sigRec, recs, how) {
        const before = view();
        const C = X.body.parent;
        const prev = S.cur?.body.set_id === C ? S.cur : S.sets[C];
        if (prev) S.sets[C] = prev;
        S.cur = { ...stateOf(X.body), sigs: { ...X.sigs, ...(sigRec ? { [sigRec.by]: sigRec } : {}) } };
        addRecs(S.cur, recs);
        S.waiting = null;
        if (how === 'moved') S.moved[C] = X.hash; else S.signed[C] = X.hash;
        if (!S.before[C]) { S.before[C] = { ...S.path_dropped }; letBackInAfter([prev]); }   // leaving C the first time
        for (const rem of X.body.removed) S.path_dropped[rem.server_id] = { public_key: rem.public_key, lost: rem.how === 'lost' };
        S.path = [...S.path.filter(id => id !== X.body.set_id), X.body.set_id];
        delete S.learned[X.hash];
        trimHistory();
        save();
        const after = view();
        const d = tellChanged(before, after, { why: how });
        if (how === 'signed') {
            emit('set-changed', { set_id: X.body.set_id, here: X.body.made_by === me, removed_by: X.body.made_by, removed_by_name: nameOf(X.body.made_by, after),
                removed: X.body.removed.map(e => ({ server_id: e.server_id, server_name: e.server_name, how: e.how })),
                devices: d.devices_removed.map(r => r.key_name), away: [...after.away.values()].map(e => e.server_name) });
        }
        return after;
    }

    /** Leaving `sets` (in path order) for a set after them: who a join in one let back in is dropped no more. Every entry in path_dropped is from before them. */
    function letBackInAfter(sets) {
        const D = new Map(Object.entries(S.path_dropped));
        for (const ss of sets) letBackIn(D, D, ss, new Map(D));
        S.path_dropped = Object.fromEntries(D);
    }

    /** Keep the last 8 sets, and every set that is the last of a server still away (H2). */
    function trimHistory() {
        const keep = new Set(S.path.slice(-LIMITS.history));
        if (S.waiting) keep.add(S.waiting.closed);
        if (S.cur) for (const e of S.cur.body.away) keep.add(e.last_set);
        for (const id of Object.keys(S.sets)) if (!keep.has(id)) delete S.sets[id];
        for (const id of Object.keys(S.before)) if (!keep.has(id)) delete S.before[id];
        for (const k of Object.keys(S.met)) if (!keep.has(k.split('|')[0])) delete S.met[k];
        const first = S.path.findIndex(id => keep.has(id));
        if (first > 0) S.path = S.path.slice(first);
        for (const [h, l] of Object.entries(S.learned)) if (l.body.parent && !keep.has(l.body.parent) && !keep.has(l.body.set_id)) delete S.learned[h];
    }

    /** The one ask per closed set (Rule A, M4): one ordinary exchange with each member but the maker; a second body shares it. */
    function ask(C, maker) {
        if (asks.has(C)) return asks.get(C);
        const ssC = setState(C);
        const p = (async () => {
            if (!ssC) return;
            const v = view();
            const others = [...membership(ssC, v.dropped, v.held).values()].filter(m => m.server_id !== me && m.server_id !== maker);
            await Promise.all(others.map(m => exchangeWith(m, { as: C, quiet: true })));
        })();
        asks.set(C, p);
        return p;
    }

    /**
     * SIGN A BODY, if all eight checks pass (Rule A). Its own start sync first,
     * then the one ask. It signs once per closed set and never again; a second
     * request names the one it signed (check 7).
     */
    function trySign(X, { late = false } = {}) {
        const C = X.body.parent;
        if (signing.has(C)) return signing.get(C).then(() => answerSigned(X));
        const p = (async () => {
            if (S.signed[C]) return answerSigned(X);
            const ssC = setState(C);
            const inC = S.cur?.body.set_id === C || (late && S.waiting?.closed === C);
            const v0 = view();
            if (!ssC || !inC) return { refused: 'not-in-that-set' };
            if (!validClosing(X, ssC, pathDropped(v0.held), v0.held)) return { refused: 'not-valid' };   // checks 1-5
            if (!X.body.invited.some(i => i.server_id === me && i.public_key === identity.public_key)) return { refused: 'not-invited' };   // 6
            if (started) await started;
            await ask(C, X.body.made_by);   // 8: ask the others first
            if (S.signed[C]) return answerSigned(X);   // 7
            const v = view();
            const r = resolve(C, pathDropped(v.held), v.held);
            const now_ = v.held.get(X.hash) || X;
            if (!r.R.some(Y => Y.hash === X.hash)) {
                if (S.cur?.body.set_id === C) goWaiting(v, r);
                return { refused: 'beaten', bodies: r.R.map(Y => ({ body: Y.body, sigs: Object.values(Y.sigs) })) };
            }
            const rec = sign(TAG.sig, { kind: 'sig', set_id: X.body.set_id, body_hash: X.hash, by: me, from_body: null });
            const recs = resign(ssC, X.body, { all: true });   // every unpair and forget it holds for what the body carries (M1)
            const v1 = enter(now_, rec, recs, 'signed');
            reconsider();
            // Once, after signing: one exchange with each other invited server, so the signers of one body find each
            // other even when its maker shares nothing (n-2 calls, once per closed set).
            void v1;
            if (S.cur?.hash === X.hash) for (const i of X.body.invited) if (i.server_id !== me && i.server_id !== X.body.made_by) exchangeWith(i).catch(() => {});
            return { sig: rec, records: recs };
        })().finally(() => signing.delete(C));
        signing.set(C, p);
        return p;
    }

    /** Check 7's answer: this node signed one body for that closed set; the signature again if it is this one, else that one. */
    function answerSigned(X) {
        const C = X.body.parent;
        const h = S.signed[C];
        const ss = S.cur?.hash === h ? S.cur : Object.values(S.sets).find(s => s.hash === h);
        if (h === X.hash && ss?.sigs[me]) return { sig: ss.sigs[me], records: [] };
        return { refused: 'signed-other', signed: ss ? { body: ss.body, sigs: Object.values(ss.sigs) } : null };
    }

    /** Rule F point 3: from the losing body straight to the winner of the same closed set, once, carrying what only reduces trust and its own acts. */
    function moveTo(W, v) {
        const L = S.cur;
        const C = W.body.parent;
        S.learned[L.hash] = { body: L.body, sigs: { ...L.sigs } };
        const rec = sign(TAG.sig, { kind: 'sig', set_id: W.body.set_id, body_hash: W.hash, by: me, from_body: L.hash });
        const recs = resign(L, W.body, { all: true });
        S.cur = null;
        S.sets[L.body.set_id] = L;
        save();
        enter(v.held.get(W.hash) || W, rec, recs, 'moved');
        emit('set-changed', { set_id: W.body.set_id, here: false, removed_by: W.body.made_by, removed_by_name: nameOf(W.body.made_by),
            removed: [...W.body.removed, ...L.body.removed].map(e => ({ server_id: e.server_id, server_name: e.server_name, how: e.how })), devices: [], away: [], moved: true });
        emit('set-split', { why: 'kept-both', winner: W.body.made_by, winner_name: nameOf(W.body.made_by), loser: L.body.made_by, loser_name: nameOf(L.body.made_by),
            removed: [...new Set([...W.body.removed, ...L.body.removed].map(x => x.server_name))] });
        requestSync('moved to the set made first');
    }

    // --- talking to other servers ------------------------------------------------------------

    /** A held body or closed set as it travels to another server: the body, its signatures, joins and forgets. */
    const pack = (h) => ({ body: h.body, sigs: Object.values(h.sigs), joins: Object.values(setState(h.body.set_id)?.joins || {}), forgets: Object.values(h.forgets || {}) });

    /** The bodies a server behind this one needs: from its set to this node's, with the siblings honoured at each step (H2, F-5). */
    function chainFor(theirSet) {
        const held = heldBodies();
        const all = [...held.values()];
        const out = new Map();
        const put = (h) => { if (h && !out.has(h.hash)) out.set(h.hash, pack(h)); };
        const theirs = all.find(h => h.body.set_id === theirSet);
        let i = S.path.indexOf(theirSet);
        if (i < 0 && theirs) i = S.path.indexOf(theirs.body.parent);
        // The path from their set to this node's, each step with its siblings.
        for (const id of S.path.slice(i < 0 ? Math.max(0, S.path.length - 1) : i + 1)) {
            const h = all.find(x => x.body.set_id === id);
            if (!h) continue;
            for (const sib of all) if (sib.body.parent === h.body.parent) put(sib);
            put(h);
        }
        // Every body closing their set, and every sibling of it (F-5): a server on the losing body hears the winner.
        for (const h of all) if (h.body.parent === theirSet || (theirs?.body.parent && h.body.parent === theirs.body.parent)) put(h);
        // A waiting node: what it holds for its own closed set, and that set's siblings.
        if (S.waiting) {
            const mine = all.find(h => h.body.set_id === S.waiting.closed);
            for (const h of all) if (h.body.parent === S.waiting.closed || (mine?.body.parent && h.body.parent === mine.body.parent)) put(h);
        }
        return [...out.values()].slice(-LIMITS.learned_total);
    }

    /** The other bodies this node holds for every closed set `ss` follows from: Rule F's siblings, at every level, travel with every exchange. */
    function siblingsOf(ss) {
        const line = new Set(), parents = new Set();
        for (let x = ss, n = 0; x?.body.parent && n <= LIMITS.history; x = setState(x.body.parent), n++) { line.add(x.hash); parents.add(x.body.parent); }
        return [...heldBodies().values()].filter(h => parents.has(h.body.parent) && !line.has(h.hash)).map(h => ({ body: h.body, sigs: Object.values(h.sigs) }));
    }

    const contact = (e) => ({ server_id: e.server_id, public_key: e.public_key, server_name: e.server_name, addresses: e.addresses || [] });
    const myJoin = () => Object.values(S.cur?.joins || {}).find(j => j.server_id === me && j.public_key === identity.public_key) || null;

    /** One ordinary exchange with a member: the whole set both ways. "Introduce yourself" once when refused as a stranger. */
    async function exchangeWith(m, { as = null, quiet = false, intro = null } = {}) {
        const ss = as ? setState(as) : S.cur;
        if (!ss) return null;
        const msg = { type: 'exchange', set_id: ss.body.set_id, state: wire(ss), siblings: siblingsOf(ss) };
        let ans = await send(contact(m), msg, intro ? { intro } : {});
        if (ans?.stranger && !intro && myJoin()) return exchangeWith(m, { as, quiet, intro: myJoin() });
        await takeAnswer(m, ans, ss.body.set_id, { quiet });
        return ans;
    }

    async function takeAnswer(m, ans, asSet, { quiet = false } = {}) {
        if (!ans || ans.stranger) return;
        if (ans.left) { await memberLeft(m, ans.left); return; }
        if (ans.ok && ans.state && S.cur?.body.set_id === asSet) {
            learn(list(ans.siblings, LIMITS.learned_total), { quiet: true });
            const d = take(ans.state);
            emitChanged(d, { from: m.server_id, from_name: m.server_name });
            meetNew(d.members_added);
            if (!quiet) reconsider();
            return;
        }
        // The answerer's record of this node's own set first: what this node missed there (a join made while it was
        // off), checked record by record, so the body that closed it can be checked too (rc15 item 2).
        if (ans.closed && typeof ans.closed === 'object' && S.cur && ans.closed.body?.set_id === S.cur.body.set_id) take(ans.closed);
        learn([...list(ans.chain, LIMITS.learned_total), ...list(ans.bodies, LIMITS.learned_total), ...(ans.signed && typeof ans.signed === 'object' ? [ans.signed] : [])], { quiet });
        if (quiet) return;
        // A server behind this one hears the path once (H2).
        if (ans.refused === 'other-set' && S.cur && S.path.includes(ans.set_id) && ans.set_id !== S.cur.body.set_id) {
            await send(contact(m), { type: 'tell', chain: chainFor(ans.set_id) });
        }
        reconsider();
        // A member of this node's set says, signed, that it is in a set this node cannot check: this node trusts less and
        // waits (the design, "Rule C": never left where it was), and one Approve brings it back.
        if (ans.refused === 'other-set' && S.cur && typeof ans.set_id === 'string' && ans.set_id !== S.cur.body.set_id && !S.path.includes(ans.set_id)
            && ![...heldBodies().values()].some(h => h.body.set_id === ans.set_id) && view().members.has(m.server_id)) {
            goWaiting(view(), null);
        }
    }

    /** "Meet the new member once": one exchange with a member first heard of from another - once per member in each set, so a set made fresh still settles. */
    function meetNew(added) {
        const set = S.cur?.body.set_id;
        for (const m of added) {
            const k = `${set}|${m.server_id}`;
            if (!set || m.server_id === me || S.met[k] || met.has(k)) continue;
            met.add(k);
            S.met[k] = true;
            save();
            exchangeWith(m).catch(() => {});
        }
    }

    /**
     * The servers this node exchanges with: its set's members and away servers (or, waiting, its closed set's
     * members, at its start sync only). An exchange moves nobody; an away server that signed a body which lost
     * Rule F hears the winner, and two removers cut apart meet once mended.
     */
    function contacts() {
        const v = view();
        if (v.mode === 'member') return [...v.members.values(), ...v.away.values()].filter(m => m.server_id !== me).map(contact);
        if (v.mode === 'waiting') {
            const ss = S.sets[S.waiting.closed];
            return ss ? [...membership(ss, v.dropped, v.held).values()].filter(m => m.server_id !== me).map(contact) : [];
        }
        return [];
    }

    /** One sync: an exchange with every member. Requests while one runs fold into one more. No timer. */
    function requestSync(why = '') {
        if (running) { again = true; return running; }
        running = (async () => {
            do {
                again = false;
                if (!S.cur) break;
                const members = contacts();
                await Promise.all(members.map(m => exchangeWith(m).catch(() => null)));
            } while (again);
        })().finally(() => { running = null; });
        return running;
    }

    /** This server starting: its start sync. A waiting server calls only here, and in answer to an offer. */
    function start() {
        started = (async () => {
            if (S.cur) { await requestSync('this server started'); return; }
            if (S.waiting) {
                const C = S.waiting.closed;
                await Promise.all(contacts().map(m => exchangeWith(m, { as: C }).catch(() => null)));
            }
        })();
        return started;
    }

    /**
     * WHICH KEY A CALLER'S SIGNED REQUEST IS CHECKED AGAINST, from its headers
     * alone (lib/auth.js): a member of this set; a server of a closed set on
     * the path, or away (so it can be answered with the path); a removed server
     * (so it is told, signed). A stranger gets null: an unsigned refusal. A join
     * record in a header ("introduce yourself") is checked against a member
     * held here before any body is read.
     */
    function keyFor(server_id, intro = null) {
        if (server_id === me) return null;
        if (intro && S.cur) {
            const j = recShape(intro);
            if (j?.kind === 'join' && j.server_id === server_id && j.set_id === S.cur.body.set_id) {
                const members = membership(S.cur);
                const by = members.get(j.by);
                if (by && ok(TAG.join, j, by.public_key) && !S.cur.joins[valueHash(j)]) { S.cur.joins[valueHash(j)] = j; save(); }
            }
        }
        const v = view();
        const k = v.members.get(server_id) || v.away.get(server_id) || v.dropped.get(server_id);
        if (k) return k.public_key;
        for (const id of [...closedOnPath(), S.waiting?.closed].filter(Boolean).reverse()) {
            const ss = S.sets[id];
            if (!ss) continue;
            const m = membership(ss).get(server_id);
            if (m) return m.public_key;
        }
        return null;
    }

    /** Is this server removed here (Rule B: refused from the headers, answered with the path, nothing taken)? */
    const isDropped = (server_id, v = view()) => v.dropped.has(server_id) && !v.members.has(server_id);

    /**
     * EVERY CALL ANOTHER SERVER MAKES TO THIS ONE'S SET. `from` is the caller
     * the transport checked. Returns the answer, which the transport signs.
     */
    async function handle(from, msg = {}) {
        // A message that cannot be read is answered as such, with one log line: nothing a peer sends throws out (H1).
        try {
            return await handleNow(from, msg && typeof msg === 'object' && !Array.isArray(msg) ? msg : {});
        } catch (e) {
            console.warn(`[SET] A message from ${String(from).slice(0, 64)} could not be read: ${e.message}`);
            return { refused: 'bad-request' };
        }
    }
    async function handleNow(from, msg) {
        const v = view();
        if (isDropped(from, v)) return { refused: 'removed', chain: chainFor(msg?.set_id) };
        switch (msg?.type) {
            case 'exchange': return onExchange(from, msg, v);
            case 'sign': {
                learn([{ body: msg.body, sigs: msg.sigs }], { quiet: true });
                const body = bodyShape(msg.body);
                if (!body) return { refused: 'not-valid' };
                const held = heldBodies();
                const hash = valueHash(body);
                // Held if it could be stored; else from the message itself, with only the signatures that check (B4).
                const X = held.get(hash) || { body, hash, sigs: Object.fromEntries(list(msg.sigs, LIMITS.servers * 2).map(recShape).filter(r => goodSig(body, hash, r, held)).map(r => [r.by, r])) };
                return trySign(X);
            }
            case 'tell': learn(list(msg.chain, LIMITS.learned_total)); return { ok: true };
            case 'offer': return onOffer(from, msg);
            case 'welcome': return onWelcome(from, msg);
            case 'leave': return onLeave(from, msg);
            default: return { refused: 'unknown' };
        }
    }

    function onExchange(from, msg, v) {  // eslint-disable-line no-param-reassign
        if (S.leave && (msg.set_id === S.leave.set_id || S.path.includes(msg.set_id))) return { left: S.leave };
        if (!S.cur) {
            learn(msg.state ? [msg.state, ...list(msg.siblings, LIMITS.learned_total)] : []);
            return S.waiting ? { refused: 'waiting', closed: S.waiting.closed, bodies: chainFor(S.waiting.closed) } : { refused: 'alone' };
        }
        // Signatures on this very body come first: a caller that moved here (Rule F) or signed late is a member by them.
        if (msg.set_id === S.cur.body.set_id && !v.members.has(from) && msg.state) { learn([msg.state], { quiet: true, from }); v = view(); }
        if (msg.set_id === S.cur.body.set_id && v.members.has(from)) {
            learn(list(msg.siblings, LIMITS.learned_total), { quiet: true });
            const d = take(msg.state);
            emitChanged(d, { from, from_name: v.members.get(from)?.server_name });
            meetNew(d.members_added);
            reconsider();
            return { ok: true, state: wire(S.cur), siblings: siblingsOf(S.cur) };
        }
        learn(msg.state ? [msg.state, ...list(msg.siblings, LIMITS.learned_total)] : []);
        const v2 = view();
        if (S.cur && S.marks[from] && v2.away.has(from)) { const mark = S.marks[from]; delete S.marks[from]; save(); approve(from, mark).catch(() => {}); }
        // A server let back in whose welcome was lost: it is a member by its join, so it gets the set again.
        else if (S.cur && v2.members.get(from)?.via === 'join' && v2.members.get(from).join?.rejoin) send(contact(v2.members.get(from)), { type: 'welcome', ...giveSet() }).catch(() => {});
        // With this node's record of the caller's own set, if it holds it: a server that was off may have missed a
        // join there, and without it cannot check the body that closed it (rc15 item 2). Every record is checked as taken.
        const theirs = setState(msg.set_id);
        return { refused: 'other-set', set_id: S.cur?.body.set_id || null, made_by: S.cur?.body.made_by || null, chain: chainFor(msg.set_id), ...(theirs ? { closed: wire(theirs) } : {}) };
    }

    // --- what people press -------------------------------------------------------------------

    /** A device paired here, by any way of pairing: one record signed by this server, which owns it; a sync is asked for. */
    function pair({ key_id, key_name, key_hash, key_kind = 'browser', paired_how, paired_by = null, owner = me }) {
        const v = view();
        if (v.devices.length >= LIMITS.devices) throw new SetError(409, `This group has ${LIMITS.devices} devices, the most it can have.`);
        const rec = sign(TAG.pair, { kind: 'pair', set_id: S.cur?.body.set_id || null, key_id, key_name, key_hash, key_kind, paired_how, paired_by, owner, created_at: new Date(now()).toISOString() });
        S.own.pairs[key_hash + key_id] = rec;
        if (S.cur) S.cur.pairs[valueHash(rec)] = rec;
        save();
        requestSync('a device was paired');
        return rec;
    }

    /** A device removed here: an unpair naming its key's hash, so every record of that key stops. */
    function unpair(key_hash) {
        const at = new Date(now()).toISOString();
        const own = sign(TAG.unpair, { kind: 'unpair', set_id: S.cur?.body.set_id || S.path[S.path.length - 1] || newSetId(), key_hash, by: me, at });
        S.own.unpairs[key_hash] = own;
        if (S.cur) S.cur.unpairs[valueHash(own)] = own;
        save();
        requestSync('a device was removed');
        return own;
    }

    /** The first set: made when a locked server first approves a join - no parent, one member, its own devices. */
    function firstSet() {
        const body = bodyShape({ set_id: newSetId(), parent: null, made_by: me, made_at: now(), removed: [], away: [], dropped: [],
            invited: [selfEntry()], devices: ownDevices(new Map()) });
        const ss = stateOf(body);
        ss.sigs[me] = sign(TAG.sig, { kind: 'sig', set_id: body.set_id, body_hash: ss.hash, by: me, from_body: null });
        S.cur = ss;
        S.waiting = null;
        S.path = [...S.path, body.set_id];
        save();
    }
    const selfEntry = () => ({ server_id: me, public_key: identity.public_key, server_name: identity.server_name || me, addresses: identity.addresses?.() || [], role: identity.role || null });

    /**
     * A SERVER JOINS THIS ONE'S SET (approved by a person, or a join link): the
     * join record, signed after the joining server has answered, naming the
     * device that approved it, with the joining browser's own pair record. The
     * answer carries the whole set. Refused, in words, as the design lists.
     */
    /** Would a join of this server be refused here, and why (the same checks a join makes, before any dialog opens)? Its entry, and whether it replaces an away row's key. */
    function joinCheck(joiner) {
        if (S.waiting) throw new SetError(409, 'waiting', { reason: 'waiting' });
        // A Remove under way here, or a fresh set being signed: a join now would be in neither the old set nor the
        // fresh one, and no welcome ever carries a server across (H3, NB1).
        if (removing || signing.size) throw new SetError(409, 'removing', { reason: 'removing' });
        const v = view();
        const entry = entryOf(joiner);
        if (!entry) throw new SetError(400, 'The joining server sent no valid identity');
        const held = v.members.get(entry.server_id);
        if (held && held.public_key !== entry.public_key) throw new SetError(409, `A server named ${entry.server_id} is already a member, with another identity`, { reason: 'id-taken' });
        if (held) throw new SetError(409, 'already', { reason: 'already-member' });
        // Waiting to rejoin: Approve is the way (wording 33). In another set, or alone, a person's Join lets it back in.
        if (v.away.has(entry.server_id) && joiner.waiting) throw new SetError(409, 'away', { reason: 'waiting-to-rejoin' });
        if ([...v.dropped.values()].some(d => d.lost && d.public_key === entry.public_key)) throw new SetError(409, 'lost', { reason: 'lost-key' });
        if (v.members.size >= LIMITS.servers) throw new SetError(409, 'full', { reason: 'full' });
        // Away under another key (a reinstall, L1): the join replaces its old row, and the Join dialog says so.
        const was = v.away.get(entry.server_id);
        return { ...entry, replaces_key: !!was && was.public_key !== entry.public_key };
    }

    function approveJoin(joiner, { approved_by = null } = {}) {
        const entry = joinCheck(joiner);
        const browser = joiner.browser ? pairShape(joiner.browser) : null;
        if (!S.cur) firstSet();
        if (browser && !(browser.owner === entry.server_id && browser.set_id === null && ok(TAG.pair, browser, entry.public_key))) throw new SetError(400, 'The joining server\'s browser record is not its own');
        const before = view();
        const j = sign(TAG.join, { kind: 'join', set_id: S.cur.body.set_id, server_id: entry.server_id, public_key: entry.public_key, server_name: entry.server_name,
            addresses: entry.addresses, role: entry.role, by: me, approved_by, rejoin: false, browser, at: new Date(now()).toISOString() });
        S.cur.joins[valueHash(j)] = j;
        save();
        tellChanged(before, view(), { why: 'joined', joined: entry.server_id });
        requestSync('a server joined');
        return giveSet();
    }

    /**
     * A SET GIVEN TO A SERVER THAT DID NOT SIGN IT (Join, or Approve's welcome): the set, the bodies to it
     * with their siblings at every level, and this node's history - its closed sets on the path, each with what
     * this node had dropped before it closed, and the removals this node itself stored - so the taker works out
     * who is removed from the same signed bodies, with the same code and the same inputs, as this node.
     */
    function giveSet() {
        const sets = closedOnPath().slice(-LIMITS.history);
        return { state: wire(S.cur), siblings: [...chainFor(S.cur.body.set_id), ...siblingsOf(S.cur)],
            history: { sets: sets.map(id => ({ ...pack(S.sets[id]), before: S.before[id] || {} })), dropped: S.path_dropped } };
    }

    /** Records of these kinds from a set as it travels, shape-checked, into `st`; a signature only when it holds on that body. */
    function fill(st, x, kinds, held) {
        for (const kind of kinds) {
            for (const r of list(x?.[`${kind}s`], kind === 'sig' ? LIMITS.servers * 2 : LIMITS.records).map(recShape)) {
                if (r?.kind !== kind) continue;
                if (kind !== 'sig') st[`${kind}s`][valueHash(r)] = r;
                else if (!st.sigs[r.by] && goodSig(st.body, st.hash, r, held)) st.sigs[r.by] = r;
            }
        }
        return st;
    }

    /**
     * TAKE A SET THIS NODE DID NOT SIGN (Join, or Approve's welcome), the one way:
     *   - the giver's closed sets on the given set's own parent chain go on the path ahead of it (anything off
     *     that chain is not taken). Kept in path order, so a rejoiner's own older sets may sit before them and
     *     trimHistory may drop those first: harmless, chainFor slices from where a set is on the path;
     *   - the sibling bodies are learned against them, and every signature is kept only when it holds on its
     *     body - a Rule F move once its losing body is held - again until nothing more is added;
     *   - the given set's records, pruned to what its members signed; then `accept(members)` says whether this
     *     node's join is there.
     * The giver's removals are unsigned: an entry is taken only for a server the given set does not name, so no
     * member of it is dropped by a list, and is marked `given` (membership(): its "lost" stops only a Join here).
     * On a refusal, or a throw, S is put back as it was, in one place; nothing is told or called meanwhile.
     * @returns {{ ss, members, dropped }|null}
     */
    function takeGiven(given, accept) {
        const body = bodyShape(given?.state?.body);
        if (!body) return null;
        const undo = JSON.stringify(S);
        let out = null;
        try {
            const ss = stateOf(body);
            const named = new Set([...body.invited, ...body.away, ...list(given.state.joins, LIMITS.records)].map(e => e?.server_id));
            const unsigned = (m) => Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).slice(0, LIMITS.servers * LIMITS.history)
                .filter(([id, d]) => id !== me && !named.has(id) && ID_RE.test(id) && isPublicKey(d?.public_key))
                .map(([id, d]) => [id, { public_key: d.public_key, lost: d.lost === true, given: true }]));
            const byId = new Map();
            for (const x of list(given.history?.sets, LIMITS.history)) { const b = bodyShape(x?.body); if (b) byId.set(b.set_id, { b, x }); }
            const chain = [], seen = new Set([body.set_id]);
            for (let id = body.parent; byId.has(id) && !seen.has(id); id = byId.get(id).b.parent) { seen.add(id); chain.unshift(byId.get(id)); }
            const taken = [];
            for (const { b, x } of chain) {
                const own = setState(b.set_id);
                if (own && own.hash !== valueHash(b)) continue;
                const st = fill(own || stateOf(b), x, ['join', 'forget']);
                if (!own) { S.sets[b.set_id] = st; S.before[b.set_id] = unsigned(x.before); }
                S.path = [...S.path.filter(id => id !== b.set_id), b.set_id];
                taken.push([st, x]);
            }
            taken.push([fill(ss, given.state, ['join', 'pair', 'unpair', 'forget']), given.state]);
            const sigCount = () => taken.reduce((n, [st]) => n + Object.keys(st.sigs).length, 0);
            for (let more = true; more;) {
                const n = sigCount(), held = heldBodies();
                for (const [st, x] of taken) fill(st, x, ['sig'], held);
                more = learn(list(given.siblings, LIMITS.learned_total), { quiet: true, tell: false }) || sigCount() > n;
            }
            for (const [st] of taken) prune(st);
            const members = membership(ss);
            if (accept(members)) out = { ss, members, dropped: unsigned(given.history?.dropped) };
            return out;
        } finally {
            if (!out) { S = JSON.parse(undo); save(); }
        }
    }

    /**
     * THIS SERVER JOINED ANOTHER'S SET: it takes the set's state in place of its
     * own (a person pressed Join here, and a member there approved), with the
     * approver's history. Its own unpairs go with it; its own pairs too
     * when it was in a set before (a Join that puts two sets together, like a
     * rejoin). Leaves first.
     */
    function adoptJoin(given, { browser = null, via = null } = {}) {
        if (!bodyShape(given?.state?.body)) throw new SetError(502, 'The other server answered without its set');
        const before = view();
        const taken = takeGiven(given, (members) => members.get(me)?.public_key === identity.public_key);
        if (!taken) throw new SetError(502, 'The other server answered without this server\'s join');
        const { ss, dropped } = taken;
        const body = ss.body;
        const leaving = S.cur ? leaveNote() : null;
        const leftMembers = leaving ? contacts() : [];
        if (S.cur) S.sets[S.cur.body.set_id] = S.cur;
        S.cur = ss;
        S.waiting = null;
        S.leave = null;
        S.path_dropped = dropped;
        S.path = [...S.path.filter(id => id !== body.set_id), body.set_id];
        if (browser) S.own.pairs[browser.key_hash + browser.key_id] = browser;
        const set_id = body.set_id, at = new Date(now()).toISOString();
        const carry = [];
        for (const u of Object.values(S.own.unpairs)) carry.push(sign(TAG.unpair, { kind: 'unpair', set_id, key_hash: u.key_hash, by: me, at }));
        // ITS OWN DEVICES COME INTO THE GROUP WITH IT (Brett, 2026-11-28, option 1): each of its pair records - the
        // browser that asked included - signed again by this server, which owns them, for the set it joined. Every
        // member takes them as a member's pairs; the F-1 rule still stops them if this server is ever removed.
        const unpaired = new Set(Object.values(S.own.unpairs).map(u => u.key_hash));
        for (const p of Object.values(S.own.pairs)) if (!unpaired.has(p.key_hash)) carry.push(sign(TAG.pair, { ...omitSig(p), set_id }));
        addRecs(S.cur, carry);
        trimHistory();
        save();
        tellChanged(before, view(), { why: 'joined-set' });
        requestSync('this server joined a set');
        // STRAIGHT BACK TO THE SERVER THAT LET IT IN, at the address this server reached it by (rc16 item 1): its own
        // devices reach that server, and that server's reach it, even when the group's record lists no address this
        // server can use - the approver's own exchange ran before this server had taken the group.
        const approver = via && view().members.get(via.server_id);
        if (approver && typeof via.address === 'string') exchangeWith({ ...approver, addresses: [via.address, ...(approver.addresses || [])] }).catch(() => {});
        return { leaving, members: leftMembers };
    }

    /**
     * REMOVE SERVERS FROM THIS SET (a person's press, or a member's leave):
     * round 1, an ordinary exchange with each member staying - never one being
     * removed; write and sign the body, and be in the fresh set; round 2, each
     * member that answered reads, asks the others and signs; "Finish without
     * the others" (finish) ends the wait; tell each removed server once, unless
     * lost or stolen; one sync.
     * @param {object} o
     * @param {string[]} o.targets       the server and the servers it let in that were ticked
     * @param {'removed'|'lost'|'left'} [o.how]
     * @param {string[]} [o.drop]        key hashes of the ticked devices
     * @param {string|null} [o.by_key]   the device doing the removing: it stays, as this server's
     * @param {string|null} [o.expect]   the set the dialog was opened on (wording 27)
     * @param {Promise} [o.finish]       resolves when the person presses "Finish without the others"
     * @param {(p) => void} [o.progress]
     */
    async function remove(o) {
        if (removing) throw new SetError(409, 'changed', { reason: 'set-changed' });
        removing = true;
        try { return await removeNow(o); } finally { removing = false; }
    }
    async function removeNow({ targets, how = 'removed', drop = [], by_key = null, expect = null, finish = null, progress = () => {} }) {
        if (!S.cur) throw new SetError(409, 'This server is in no set');
        if (expect && expect !== S.cur.body.set_id) throw new SetError(409, 'changed', { reason: 'set-changed' });
        const C = S.cur.body.set_id;
        const v = view();
        const gone = [...new Set(targets)];
        if (!gone.length || gone.includes(me) || !gone.every(id => v.members.has(id))) throw new SetError(404, 'Not a member of this set');
        const staying = [...v.members.values()].filter(m => m.server_id !== me && !gone.includes(m.server_id));
        progress({ step: 'asking', servers: staying.map(m => m.server_name) });
        // Round 1: who is on. No server being removed is contacted.
        const answered = new Set();
        await Promise.all(staying.map(async (m) => {
            const a = await exchangeWith(m, { quiet: true }).catch(() => null);
            if (a && (a.ok || a.refused === 'other-set')) { answered.add(m.server_id); progress({ step: 'answered', server_id: m.server_id, server_name: m.server_name }); }
        }));
        // Round 1 was heard quietly. A body that already closes this set and does not invite this server: it waits (Rule C)
        // and writes no rival: one written here could fight that body and be left alone in a set of its own.
        const r1 = S.cur?.body.set_id === C ? resolve(C, view().dropped) : null;
        if (r1?.cands.length && !r1.R.some(X => X.body.invited.some(i => i.server_id === me))) reconsider();
        if (!S.cur || S.cur.body.set_id !== C) throw new SetError(409, 'changed', { reason: 'set-changed' });
        const v1 = view();
        const removedEntries = gone.map(id => ({ ...contact(v1.members.get(id)), how }));
        const devices = [];
        let remover = null;
        for (const d of v1.devices) {
            if (gone.includes(d.owner)) {
                if (by_key && d.key_id === by_key) {   // the device doing the removing stays, visibly, as this server's
                    remover = sign(TAG.pair, { ...omitSig(d), set_id: C, owner: me, paired_how: 'remover', created_at: new Date(now()).toISOString() });
                    devices.push(remover);
                }
                continue;
            }
            if (!drop.includes(d.key_hash)) devices.push(d);
        }
        if (remover) { S.cur.pairs[valueHash(remover)] = remover; S.own.pairs[remover.key_hash + remover.key_id] = remover; }
        const entry = (m) => ({ server_id: m.server_id, public_key: m.public_key, server_name: m.server_name, addresses: m.addresses || [], role: m.role || null, let_in: m.let_in || null });
        const invited = [{ ...selfEntry(), let_in: v1.members.get(me)?.let_in || null }, ...staying.filter(m => answered.has(m.server_id)).map(entry)];
        const away = [...staying.filter(m => !answered.has(m.server_id)).map(m => ({ ...entry(m), last_set: C })),
            ...[...v1.away.values()].filter(e => !gone.includes(e.server_id)).map(e => ({ ...entry(e), last_set: e.last_set }))];
        const body = bodyShape({ set_id: newSetId(), parent: C, made_by: me, made_at: now(), removed: removedEntries, invited, away, devices,
            dropped: [...new Set(drop.filter(h => !remover || h !== remover.key_hash))] });
        const X = { body, hash: valueHash(body), sigs: {} };
        const rec = sign(TAG.sig, { kind: 'sig', set_id: body.set_id, body_hash: X.hash, by: me, from_body: null });
        X.sigs[me] = rec;
        // Write: this server is in the fresh set now, and signs nothing more in the old one.
        enter(X, rec, resign(S.sets[C] || S.cur, body), 'signed');
        // Round 2: read and sign.
        const signed = new Set([me]);
        const asked = invited.filter(i => i.server_id !== me).map(async (i) => {
            const a = await send(contact(i), { type: 'sign', body, sigs: Object.values(S.cur?.body.set_id === body.set_id ? S.cur.sigs : X.sigs) }, { wait: true });
            const back = list(a?.records, LIMITS.records).filter(r => r && typeof r === 'object');
            if (a?.sig && S.cur?.body.set_id === body.set_id) {
                take({ body, sigs: [a.sig], pairs: back.filter(r => r.kind === 'pair'), unpairs: back.filter(r => r.kind === 'unpair'),
                    joins: back.filter(r => r.kind === 'join'), forgets: back.filter(r => r.kind === 'forget') });
                signed.add(i.server_id);
                progress({ step: 'moved', server_id: i.server_id, server_name: i.server_name });
            } else if (a) learn([...(a.signed && typeof a.signed === 'object' ? [a.signed] : []), ...list(a.bodies, LIMITS.learned_total)]);
        });
        reconsider();   // round 1 was heard quietly: a sibling body it carried is settled now (Rule F)
        await Promise.race([Promise.all(asked), finish || new Promise(() => {})].filter(Boolean));
        reconsider();
        // Tell: each removed server once, unless lost or stolen (or it left: never contacted).
        if (how === 'removed') {
            for (const e of removedEntries) send(contact(e), { type: 'tell', chain: chainFor(C) }).catch(() => {});
        }
        requestSync('a server was removed');
        const after = view();
        return { set_id: body.set_id, removed: removedEntries.map(e => e.server_name), signed: [...signed], away: [...after.away.values()].map(e => e.server_name), members: [...after.members.values()].map(m => m.server_name) };
    }

    // --- rejoining (Rule D) ------------------------------------------------------------------------

    /**
     * APPROVE A SERVER THAT NEEDS TO REJOIN. Nothing is signed yet: an offer
     * naming the body that made it away goes first; only its signed answer
     * that it is waiting on that path lets the join be signed. While it is off,
     * an unsigned mark on this server only.
     */
    async function approve(server_id, { approved_by = null } = {}) {
        if (!S.cur) throw new SetError(409, 'This server is in no set');
        const e = view().away.get(server_id);
        if (!e) throw new SetError(404, `${String(server_id).slice(0, 64)} does not need to rejoin`);
        const offer = { type: 'offer', set_id: S.cur.body.set_id, away_last: e.last_set, chain: chainFor(e.last_set) };
        const a = await send(contact(e), offer);
        if (!a) { S.marks[server_id] = { approved_by }; save(); return { state: 'marked', server_name: e.server_name }; }
        if (a.in_set) return { state: 'captured', server_name: e.server_name, made_by: a.made_by, made_by_name: nameOf(a.made_by) };
        // It refuses this server outright: it signed a body that removes this server (Rule B) - the same answer, in words (wording 25).
        if (a.refused === 'removed') {
            const by = list(a.chain, LIMITS.learned_total).map(x => bodyShape(x?.body)).find(b => b?.removed.some(r => r.server_id === me));
            return { state: 'captured', server_name: e.server_name, made_by: by?.made_by || null, made_by_name: by ? nameOf(by.made_by) : null };
        }
        if (!a.ok) return { state: 'refused', server_name: e.server_name, reason: a.refused || 'refused' };
        if (!S.cur || !view().away.has(server_id)) return { state: 'refused', server_name: e.server_name, reason: 'set-changed' };
        const before = view();
        const j = sign(TAG.join, { kind: 'join', set_id: S.cur.body.set_id, server_id, public_key: e.public_key, server_name: e.server_name, addresses: e.addresses || [], role: e.role || null,
            by: me, approved_by, rejoin: true, browser: null, at: new Date(now()).toISOString() });
        S.cur.joins[valueHash(j)] = j;
        save();
        const back = await send(contact(e), { type: 'welcome', ...giveSet() });
        const recs = list(back?.records, LIMITS.records).filter(r => r && typeof r === 'object');
        if (S.cur) take({ body: S.cur.body, pairs: recs.filter(r => r.kind === 'pair'), unpairs: recs.filter(r => r.kind === 'unpair') });
        tellChanged(before, view(), { why: 'rejoined', rejoined: server_id });
        requestSync('a server rejoined');
        return { state: 'back', server_name: e.server_name };
    }

    /** Rule D, on the waiting server: an offer is taken only on exactly the path from the body that made it away, after asking the others, and with no member it dropped. */
    async function onOffer(from, msg) {
        if (S.cur) return { in_set: S.cur.body.set_id, made_by: S.cur.body.made_by };
        if (!S.waiting) return { refused: 'not-waiting' };
        const C = S.waiting.closed;
        if (msg.away_last !== C) return { refused: 'not-on-that-path' };
        learn(list(msg.chain, LIMITS.learned_total), { quiet: true });
        await ask(C, null);
        const v = view();
        const chain = list(msg.chain, LIMITS.learned_total).map(x => { const body = bodyShape(x?.body); return body && fill(stateOf(body), x, ['sig', 'join'], v.held); }).filter(Boolean);
        const r = v.resolution;
        const honoured = new Set(r.R.map(X => X.hash));
        // The path: from a body closing C that this node honours, each next body made by a member of the one before, to the offered set.
        const walk = (st, depth) => {
            if (st.body.set_id === msg.set_id) return [st];
            if (depth > LIMITS.history * 2) return null;
            const members = membership(st, new Map(), v.held);
            for (const next of chain.filter(c => c.body.parent === st.body.set_id && members.has(c.body.made_by))) {
                const rest = walk(next, depth + 1);
                if (rest) return [st, ...rest];
            }
            return null;
        };
        let steps = null;
        for (const first of chain.filter(c => c.body.parent === C && honoured.has(c.hash))) { steps = walk(first, 0); if (steps) break; }
        if (!steps) return { refused: r.ties.length && !r.R.length ? 'tie' : 'path-not-valid' };
        const prev = steps[steps.length - 1];
        if (!steps.some(st => st.body.away.some(e => e.server_id === me && e.last_set === C) || (st.body.parent === C && st.body.invited.some(i => i.server_id === me)))) return { refused: 'not-away-there' };
        const offered = membership(prev, new Map(), v.held);
        if ([...offered.keys()].some(id => v.dropped.has(id) && v.dropped.get(id).public_key === offered.get(id).public_key)) return { refused: 'dropped-member' };
        // Every member that offered this very body (Approve pressed on two at once): each one's welcome is taken. Else the
        // first may sign the join and be refused, while the second, having heard that join, sends none (properties seed 928978).
        const same = S.offered?.set_id === msg.set_id && S.offered.hash === prev.hash;
        S.offered = { set_id: msg.set_id, hash: prev.hash, from: [...new Set([...(same ? S.offered.from : []), from])].slice(-LIMITS.servers) };
        save();
        return { ok: true, waiting_on: C };
    }

    /**
     * THE WELCOME, after an Approve only: the set this node was offered, the very
     * body its path was walked to (M5), with a join for it signed by a server
     * that offered it. Nothing else moves a server but its own signature (B1, NB1).
     */
    async function onWelcome(from, msg) {
        const body = bodyShape(msg?.state?.body);
        if (!body) return { refused: 'not-valid' };
        const hash = valueHash(body);
        const rejoin = !!S.waiting && S.offered?.set_id === body.set_id && S.offered.hash === hash && S.offered.from.includes(from);
        const C = S.cur?.body.set_id;
        // Only an Approve's welcome, for the very body walked: nothing else moves a server - its own signature does (NB1).
        if (!rejoin) return { refused: 'not-offered' };
        const taken = takeGiven(msg, (members) => {
            const mine = members.get(me);
            return !!mine && mine.via === 'join' && mine.public_key === identity.public_key && mine.join.by === from;
        });
        if (!taken) return { refused: 'no-join-here' };
        const { ss, members, dropped } = taken;
        const closed = S.waiting?.closed || C;
        const v0 = view();
        // The closed set, then the bodies that closed it, then the sets taken after it up to the one welcomed into.
        letBackInAfter([setState(closed)]);
        for (const X of (v0.resolution?.R || [])) for (const rem of X.body.removed) S.path_dropped[rem.server_id] = { public_key: rem.public_key, lost: rem.how === 'lost' };
        letBackInAfter(S.path.slice(S.path.indexOf(closed) + 1).filter(id => id !== body.set_id).map(id => S.sets[id]));
        for (const [id, d] of Object.entries(dropped)) if (!S.path_dropped[id]) S.path_dropped[id] = d;
        if (S.cur) S.sets[S.cur.body.set_id] = S.cur;
        S.cur = ss;
        S.waiting = null;
        S.offered = null;
        S.signed[closed] = S.signed[closed] || 'rejoin';
        S.path = [...S.path.filter(id => id !== body.set_id), body.set_id];
        const set_id = body.set_id, at = new Date(now()).toISOString();
        const records = [
            ...Object.values(S.own.pairs).map(p => sign(TAG.pair, { ...omitSig(p), set_id })),
            ...Object.values(S.own.unpairs).map(u => sign(TAG.unpair, { kind: 'unpair', set_id, key_hash: u.key_hash, by: me, at }))
        ];
        addRecs(S.cur, records);
        trimHistory();
        save();
        emit('set-rejoined', { set_id, by: from, by_name: members.get(from)?.server_name || from });
        tellChanged(v0, view(), { why: 'rejoined' });
        requestSync('this server rejoined its set');
        return { ok: true, records };
    }

    /** Remove on an away row: a forget record, and unpairs for its ticked devices. No fresh set: it is not a member. */
    function forget(server_id, { drop = [] } = {}) {
        if (!S.cur) throw new SetError(409, 'This server is in no set');
        const e = view().away.get(server_id);
        if (!e) throw new SetError(404, `${String(server_id).slice(0, 64)} does not need to rejoin`);
        const before = view();
        const at = new Date(now()).toISOString();
        const f = sign(TAG.forget, { kind: 'forget', set_id: S.cur.body.set_id, server_id, public_key: e.public_key, by: me, at });
        S.cur.forgets[valueHash(f)] = f;
        for (const h of drop) { const u = sign(TAG.unpair, { kind: 'unpair', set_id: S.cur.body.set_id, key_hash: h, by: me, at }); S.cur.unpairs[valueHash(u)] = u; }
        delete S.marks[server_id];
        save();
        tellChanged(before, view(), { why: 'forgot', forgot: server_id });
        requestSync('an away server was removed');
        return { server_name: e.server_name };
    }

    // --- leaving -------------------------------------------------------------------------------------

    function leaveNote() {
        if (!S.cur) return null;
        return sign(TAG.leave, { kind: 'leave', set_id: S.cur.body.set_id, server_id: me, at: new Date(now()).toISOString() });
    }

    /** LEAVE THIS SET: a signed note, alone at once with its own devices, and one member told (the first that answers). It never makes the fresh set itself. */
    async function leave() {
        if (!S.cur) throw new SetError(409, 'This server is in no set');
        const before = view();
        const others = [...before.members.values()].filter(m => m.server_id !== me);
        const note = leaveNote();
        S.leave = note;
        S.sets[S.cur.body.set_id] = S.cur;
        S.cur = null;
        S.waiting = null;
        save();
        tellChanged(before, view(), { why: 'left' });
        for (const m of others) {
            const a = await send(contact(m), { type: 'leave', note }).catch(() => null);
            if (a?.ok) return { told: m.server_name };
        }
        return { told: null };
    }

    /** Send the leave note of a set this node left to the member that answered (lib/joins.js, joining another set). */
    async function tellLeave(note, members) {
        for (const m of members) {
            const a = await send(contact(m), { type: 'leave', note }).catch(() => null);
            if (a?.ok) return m.server_name;
        }
        return null;
    }

    function onLeave(from, msg) { return memberLeft({ server_id: from }, msg.note); }

    /** A member left: this node starts a fresh set without it, marked "left", never contacting it. No person is asked: its own signature says it. */
    async function memberLeft(m, note) {
        if (!S.cur || !note || note.kind !== 'leave' || note.server_id !== m.server_id || note.set_id !== S.cur.body.set_id) return { refused: 'not-this-set' };
        const leaver = view().members.get(m.server_id);
        if (!leaver || !ok(TAG.leave, note, leaver.public_key)) return { refused: 'not-valid' };
        remove({ targets: [m.server_id], how: 'left', finish: Promise.resolve() }).catch(() => {});
        return { ok: true };
    }

    // --- what the Remove dialog shows ------------------------------------------------------------------

    /**
     * WHAT REMOVING A SERVER WOULD DO (the design, "The dialog"): each device that
     * belongs to it - paired on it, the browser that joined with it, and every
     * device paired from one of those, to the end - with any other server that
     * also holds that key; whether the device asking belongs to it; and every
     * server it let in, to the end of the chain (F-2).
     */
    function removalPreview(server_id, { by_key = null } = {}) {
        const v = view();
        const m = v.members.get(server_id);
        if (!m || server_id === me) throw new SetError(404, `${String(server_id).slice(0, 64)} is not a member of this set`);
        const letIn = new Set();
        const devicesOf_ = (ids) => {
            const out = new Set(v.devices.filter(d => ids.has(d.owner)).map(d => d.key_id));
            for (let more = true; more;) { more = false; for (const d of v.devices) if (!out.has(d.key_id) && out.has(d.paired_by)) { out.add(d.key_id); more = true; } }
            return out;
        };
        let chain = new Set([server_id]);
        for (let more = true; more;) {
            more = false;
            const keys = devicesOf_(chain);
            for (const x of v.members.values()) {
                if (chain.has(x.server_id) || x.server_id === me || !x.let_in) continue;
                if (chain.has(x.let_in.by) || keys.has(x.let_in.approved_by)) { chain.add(x.server_id); letIn.add(x.server_id); more = true; }
            }
        }
        const mine = devicesOf_(new Set([server_id]));
        const devices = v.devices.filter(d => mine.has(d.key_id) && d.key_id !== by_key).map(d => ({
            key_id: d.key_id, key_name: d.key_name, key_hash: d.key_hash,
            how: d.owner === server_id ? (d.paired_how === 'join' ? 'joined-with' : 'paired-on') : 'paired-from',
            from_name: d.owner === server_id ? m.server_name : (v.devices.find(x => x.key_id === d.paired_by)?.key_name || null),
            also_held_by: [...new Set(v.records.filter(r => r.key_hash === d.key_hash && r.owner !== d.owner).map(r => nameOf(r.owner, v)))]
        }));
        const here = by_key && v.devices.find(d => d.key_id === by_key);
        return {
            set_id: v.set_id, server: { server_id, server_name: m.server_name }, here_name: identity.server_name || me,
            devices, this_device: here && mine.has(here.key_id) ? { key_id: here.key_id, key_name: here.key_name } : null,
            let_in: [...letIn].map(id => ({ server_id: id, server_name: v.members.get(id).server_name, devices: [...devicesOf_(new Set([id]))].map(k => v.devices.find(d => d.key_id === k)).filter(Boolean).map(d => ({ key_id: d.key_id, key_name: d.key_name, key_hash: d.key_hash })) }))
        };
    }

    /** What an away row's Remove would take: its devices, chosen in the same device list. */
    function forgetPreview(server_id) {
        const v = view();
        const e = v.away.get(server_id);
        if (!e) throw new SetError(404, `${String(server_id).slice(0, 64)} does not need to rejoin`);
        return { set_id: v.set_id, server: { server_id, server_name: e.server_name }, devices: v.devices.filter(d => d.owner === server_id).map(d => ({ key_id: d.key_id, key_name: d.key_name, key_hash: d.key_hash, how: d.paired_how === 'join' ? 'joined-with' : 'paired-on', from_name: e.server_name, also_held_by: [] })) };
    }

    return {
        me, view, keyFor, handle, contacts, requestSync, start, isDropped: (id) => isDropped(id),
        pair, unpair, joinCheck, approveJoin, adoptJoin, remove, approve, forget, leave, tellLeave, leaveNote,
        removalPreview, forgetPreview, learn, nameOf,
        /** Tests and the upgrade: the raw state. */
        state: () => S,
        /** The upgrade from step 1 (lib/authKeys.js): this server's own devices as pair records, signed by it. */
        adoptOwn(records) {
            for (const r of records) S.own.pairs[r.key_hash + r.key_id] = sign(TAG.pair, { kind: 'pair', set_id: null, ...r, owner: me });
            save();
        },
        ownUnpair(key_hash) { S.own.unpairs[key_hash] = sign(TAG.unpair, { kind: 'unpair', set_id: newSetId(), key_hash, by: me, at: new Date(now()).toISOString() }); save(); },
        /** Sign a pair record for a browser that joins with this server, before it joins: owner this server, for the set it is joining. */
        signOwnPair(fields) { return sign(TAG.pair, { kind: 'pair', set_id: null, ...fields, owner: me, created_at: new Date(now()).toISOString() }); },
        TAG
    };
}

/** A refusal with an HTTP status and, where the pages need it, a reason word. */
export class SetError extends Error {
    constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}

/** Sign anything as a server (tests: a hostile node signs what it likes). */
export function signAs(identity, tag, value) {
    return { ...value, sig: signValue({ identity, tag, value }) };
}
export { TAG, bodyShape, valueHash as hashOf, stateOf, wire };
