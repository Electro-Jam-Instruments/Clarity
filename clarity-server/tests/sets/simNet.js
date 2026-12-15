// clarity-server/tests/sets/simNet.js
//
// A SIMULATED NETWORK FOR SEVERAL SERVERS IN ONE TEST PROCESS (identity step 2,
// the design's "Test plan"). Each server is a lib/serverSet.js node with its own
// id and Ed25519 key, and a store held in memory as JSON (so what a node keeps is
// what it saved). No socket, no real timer: calls wait in a list and are
// delivered in an order drawn from a seeded random number generator.
//
// The transport is what lib/auth.js does: a call is checked from its "headers"
// (node.keyFor, with a join record when introducing itself) against the key the
// receiver holds for the caller. A stranger gets an unsigned refusal. A node can
// only send as itself - the simulated signature - so a hostile node may sign
// anything with its own key, to anyone it can reach, but never as another.

import crypto from 'crypto';
import { makeSetNode, signAs, TAG, newSetId } from '../../lib/serverSet.js';
import { makeIdentity, valueHash } from '../../lib/serverKeys.js';
import { hashKey, newKeyId } from '../../lib/keyStore.js';

/** mulberry32: a small seeded generator, so a failing order can be run again from its seed. */
export function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const tick = () => new Promise(r => setImmediate(r));

export function makeNet({ seed = 1, clock = 1_000_000 } = {}) {
    const rand = rng(seed);
    const nodes = new Map();
    const down = new Set();
    const cut = new Set();
    const queue = [];          // calls and answers waiting to be delivered
    const silent = new Map();  // node -> the kinds of call it takes and never answers (H5)
    const calls = [];          // every call made: { from, to, type }
    const events = [];         // every event a node told its pages
    let inflight = 0;
    let now = clock;

    const reach = (a, b) => !down.has(a) && !down.has(b) && !cut.has(`${a}|${b}`) && !cut.has(`${b}|${a}`);

    function add(id, { name = id.toUpperCase(), time = null } = {}) {
        const keys = makeIdentity();
        const identity = { server_id: id, server_name: name, ...keys };
        let saved = null;
        const store = { load: () => (saved ? JSON.parse(saved) : null), save: (s) => { saved = JSON.stringify(s); } };
        const entry = { id, identity, store, time, node: null };
        entry.make = () => {
            entry.node = makeSetNode({
                identity, store,
                now: () => (entry.time !== null ? entry.time : (now += 1)),
                emit: (event, payload) => events.push({ at: id, event, payload: clone(payload) }),
                send: (peer, msg, opts = {}) => new Promise((resolve) => {
                    calls.push({ from: id, to: peer.server_id, type: msg?.type });
                    queue.push({ kind: 'call', from: id, to: peer.server_id, msg: clone(msg), intro: clone(opts.intro || null), resolve });
                })
            });
            return entry.node;
        };
        entry.make();
        nodes.set(id, entry);
        return entry;
    }

    async function deliver(item) {
        if (item.kind === 'answer') { item.resolve(item.ans); return; }
        if (!reach(item.from, item.to)) { item.resolve(null); return; }
        const target = nodes.get(item.to);
        const caller = nodes.get(item.from);
        if (!target || !caller) { item.resolve(null); return; }
        // The headers: the key the receiver holds for the caller, with its join record if it brought one.
        const key = target.node.keyFor(item.from, item.intro);
        if (!key || key !== caller.identity.public_key) { queue.push({ kind: 'answer', resolve: item.resolve, ans: { stranger: true } }); return; }
        // Takes the call and never answers. A call with no answer timeout (sign, offer, welcome: lib/peerTransport.js
        // `wait`) then waits for ever; any other call's network timeout ends it as no answer.
        if (silent.get(item.to)?.includes(item.msg?.type)) { if (!['sign', 'offer', 'welcome'].includes(item.msg?.type)) item.resolve(null); return; }
        inflight++;
        try {
            const ans = await target.node.handle(item.from, item.msg);
            if (reach(item.from, item.to)) queue.push({ kind: 'answer', resolve: item.resolve, ans: clone(ans) });
            else item.resolve(null);
        } catch (e) {
            item.resolve(null);
        } finally { inflight--; }
    }

    /** Deliver everything waiting, in a seeded random order, until nothing moves. */
    async function run({ limit = 20000 } = {}) {
        let idle = 0, steps = 0;
        while (idle < 30 && steps < limit) {
            if (queue.length) {
                const i = Math.floor(rand() * queue.length);
                const [item] = queue.splice(i, 1);
                deliver(item);
                steps++;
                idle = 0;
                await tick();
            } else {
                await tick();
                idle = inflight ? 0 : idle + 1;
                if (inflight && ++steps > limit) break;
            }
        }
        return steps;
    }

    /** Start (or restart) a node from what it saved: its start sync runs. */
    function restart(id) {
        const e = nodes.get(id);
        down.delete(id);
        e.make();
        return e.node.start();
    }

    /** A device paired on a node: a new key, its hash in a record the node signs. */
    function pairDevice(id, name = 'Phone', { paired_by = null, how = 'link' } = {}) {
        const key = crypto.randomBytes(32).toString('base64url');
        const rec = nodes.get(id).node.pair({ key_id: newKeyId(), key_name: name, key_hash: hashKey(key), paired_how: how, paired_by });
        return { key, rec };
    }

    /**
     * A person presses Join on `joiner`'s page; a device on `approver` approves.
     * The joining browser's record is signed by the joining server (owner), and
     * the answer carries the whole set - as lib/joins.js does over HTTP. `tamper` edits the answer on the way:
     * what a dishonest approver may send.
     */
    function join(joinerId, approverId, { approved_by = null, tamper = (x) => x } = {}) {
        const j = nodes.get(joinerId), a = nodes.get(approverId);
        const key = crypto.randomBytes(32).toString('base64url');
        const browser = j.node.signOwnPair({ key_id: newKeyId(), key_name: `Browser on ${joinerId}`, key_hash: hashKey(key), key_kind: 'browser', paired_how: 'join', paired_by: approved_by });
        const answer = a.node.approveJoin({ server_id: joinerId, public_key: j.identity.public_key, server_name: j.identity.server_name, addresses: [], browser, waiting: j.node.view().mode === 'waiting' }, { approved_by });
        const left = j.node.adoptJoin(tamper(clone(answer)), { browser });
        if (left?.leaving) j.node.tellLeave(left.leaving, left.members || []).catch(() => {});
        return { key, browser };
    }

    /** A call made AS a node, outside its own logic: what a hostile server may send to anyone it can reach. */
    function sendAs(from, to, msg) {
        return new Promise((resolve) => { calls.push({ from, to, type: msg?.type }); queue.push({ kind: 'call', from, to, msg: clone(msg), intro: null, resolve }); });
    }

    /** A body any server may write and sign with its own key - honest or not. */
    function forge(makerId, { parent, removed = [], how = 'removed', invited = [], away = [], devices = [], dropped = [], made_at = now }) {
        // Each server as the set it closes holds it - how it was let in included, as a real maker carries it (check 3).
        const parentState = [...nodes.values()].map(e => { const st = e.node.state(); return st.cur?.body.set_id === parent ? st.cur : st.sets[parent]; }).find(Boolean);
        const letInOf = (id) => {
            if (!parentState) return null;
            const j = Object.values(parentState.joins || {}).find(x => x.server_id === id);
            if (j) return { by: j.by, approved_by: j.approved_by ?? null };
            const e = [...parentState.body.invited, ...parentState.body.away].find(x => x.server_id === id);
            return e?.let_in || null;
        };
        const entry = (id) => { const i = nodes.get(id).identity; return { server_id: id, public_key: i.public_key, server_name: i.server_name, addresses: [], role: null, let_in: letInOf(id) }; };
        const body = { v: 1, set_id: newSetId(), parent, made_by: makerId, made_at, removed: removed.map(id => ({ ...entry(id), how })),
            invited: [entry(makerId), ...invited.filter(id => id !== makerId).map(entry)], away: away.map(a => ({ ...entry(a.id), last_set: a.last_set })), devices, dropped };
        const hash = valueHash(body);
        return { body, hash, sigs: [signFor(makerId, body)] };
    }
    /** A server's signature on a body (it signs whatever it likes - a hostile one does). */
    function signFor(id, body, from_body = null) {
        return signAs(nodes.get(id).identity, TAG.sig, { kind: 'sig', set_id: body.set_id, body_hash: valueHash(body), by: id, from_body });
    }

    const node = (id) => nodes.get(id).node;
    const v = (id) => node(id).view();
    const members = (id) => [...v(id).members.keys()].sort();
    const devices = (id) => v(id).devices.map(d => d.key_hash).sort();
    const away = (id) => [...v(id).away.keys()].sort();

    return {
        nodes, add, run, restart, pairDevice, join, node, v, members, devices, away, calls, events, queue, sendAs, forge, signFor,
        down: (id) => down.add(id), up: (id) => down.delete(id), cut: (a, b) => cut.add(`${a}|${b}`), mend: (a, b) => cut.delete(`${a}|${b}`),
        silence: (id, types = ['sign']) => silent.set(id, types), rand, setTime: (id, t) => { nodes.get(id).time = t; },
        /** Does `id` accept this device key (the page's key check)? */
        works: (id, key) => devices(id).includes(hashKey(key)),
        hash: valueHash
    };
}
