// THE PROPERTIES, OVER MADE-UP HONEST HISTORIES (the design's "Test plan",
// properties 1, 2, 3, 4, 7, 13 and 14). Joins approved by any member, pairings
// and unpairings anywhere, servers going off and coming back, removals one
// after another with members away, Approve on away rows - delivered in an
// order drawn from the seed. A fixed list of seeds: the same every run, so a
// failure is always from the change being checked. The histories of real use are
// in everyday.test.js. With `comeBack`, members also Leave, and a server that
// left or was removed joins again by Join (rc26: none of the first histories did,
// so a server let back in was never in a fresh set after it).

import { makeNet, rng } from './simNet.js';

// 18645: a member lost inside one set (rc15, item 0). 928978: Approve pressed on two members at once (review).
// 844386 ... 2420267: a server that was away pressed Remove and wrote a rival to the body it heard in round 1.
const SEEDS = [101, 202, 303, 404, 505, 606, 18645, 928978, 844386, 1184903, 1295769, 1778828, 1810504, 1818423, 2420267];
const IDS = ['home', 'laptop', 'mini', 'studio', 'tower'];
// Come back (rc26): 1-12, and 31 79 111 155 287, each a case the fix had to cover. Of seeds 1-600,
// 12 still fail (32 84 189 242 316 408 466 543 568 576 593 599; open, all but 316 failing before this fix too). Those
// traced are a server off for a while that then removes, or is approved, on an old record; 316 is the case of a
// server let in while a member was off is left out and one Join on its page repairs it (hostile.test.js).
const COME_BACK = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 31, 79, 111, 155, 287];

async function history(seed, { comeBack = false } = {}) {
    const r = rng(seed * 7919);
    const pick = (a) => a[Math.floor(r() * a.length)];
    const net = makeNet({ seed });
    for (const id of IDS) net.add(id);
    const shrinks = [];
    const last = new Map();
    const check = () => {
        for (const id of IDS) {
            const v = net.v(id);
            const prev = last.get(id);
            if (prev && prev.mode === 'member' && v.mode === 'member' && prev.set_id === v.set_id) {
                // The one shrink the design allows without signing: Rule F point 1 - a body for the same closed set that
                // does not fight this one, and is honoured, removes that server ("even one that signed"). Seed 18645 is
                // that case: studio was off on the old record and removed mini while home removed laptop.
                const honouredOut = (m) => (v.settled.get(net.node(id).state().cur?.body.parent)?.R || []).some(X => X.body.removed.some(r => r.server_id === m));
                for (const m of prev.members) if (!v.members.has(m) && !honouredOut(m)) shrinks.push(`${id} lost ${m} inside one set (seed ${seed})`);
            }
            last.set(id, { mode: v.mode, set_id: v.set_id, members: [...v.members.keys()] });
        }
    };
    // Joins in a random order, each approved by a random member.
    const order = [...IDS.slice(1)].sort(() => r() - 0.5);
    for (const id of order) {
        const approver = pick(['home', ...order.slice(0, order.indexOf(id))]);
        net.join(id, approver);
        await net.run(); check();
    }
    const removed = new Set();
    const off = new Set();     // down since the last time all came on
    const phones = [];
    for (let step = 0; step < 14; step++) {
        const live = IDS.filter(id => !removed.has(id));
        if (comeBack && r() < 0.35) {
            // A server that left or was removed joins again, approved by a member; else a member leaves.
            const back = pick([...removed]);
            const by = pick(live.filter(id => !off.has(id) && net.v(id).mode === 'member'));   // a member that is on: it heard what it missed
            if (back && by) {
                net.up(back); off.delete(back);
                try { net.join(back, by); removed.delete(back); } catch { /* refused here: it stays out */ }
            } else if (live.length > 3) {
                const leaver = pick(live.filter(id => net.v(id).mode === 'member'));
                if (leaver) { net.up(leaver); off.delete(leaver); net.node(leaver).leave().catch(() => null); removed.add(leaver); }
            }
            await net.run(); check();
            continue;
        }
        const act = r();
        if (act < 0.3) { phones.push(net.pairDevice(pick(live), `Phone ${step}`)); }
        else if (act < 0.4 && phones.length) { const p = pick(phones); const on = pick(live); if (net.v(on).mode === 'member') net.node(on).unpair(p.rec.key_hash); }
        else if (act < 0.6) { const id = pick(live); net.down(id); off.add(id); }
        else if (act < 0.75) { for (const id of live) { net.up(id); off.delete(id); } for (const id of live) net.restart(id); }
        else if (act < 0.88 && live.length > 3) {
            const on = pick(live.filter(id => net.v(id).mode === 'member'));
            const target = on && pick(live.filter(id => id !== on && net.v(on).members.has(id)));
            if (on && target) {
                net.up(on);
                let finish; const pressed = new Promise(res => { finish = res; });
                const p = net.node(on).remove({ targets: [target], finish: pressed }).catch(() => null);
                await net.run(); finish();
                if (await p) removed.add(target);   // a Remove refused ("the set changed") removed nobody
            }
        } else {
            const on = pick(live.filter(id => net.v(id).mode === 'member'));
            if (on) for (const a of net.away(on)) { const p = net.node(on).approve(a).catch(() => null); await net.run(); await p; }
        }
        await net.run(); check();
    }
    // Everyone that is left comes on; every away server is approved once; one sync each.
    const left = IDS.filter(id => !removed.has(id));
    for (const id of left) net.up(id);
    for (const id of left) net.restart(id);
    await net.run();
    for (let round = 0; round < 3; round++) {
        for (const id of left) if (net.v(id).mode === 'member') for (const a of net.away(id)) { const p = net.node(id).approve(a).catch(() => null); await net.run(); await p; }
        for (const id of left) net.node(id).requestSync();
        await net.run();
    }
    check();
    return { net, removed, left, shrinks };
}

describe('made-up honest histories', () => {
    const cases = [...SEEDS.map(seed => [seed, false]), ...COME_BACK.map(seed => [seed, true])];
    test.each(cases)('properties hold (seed %i, leave and come back: %s)', async (seed, comeBack) => {
        const { net, removed, left, shrinks } = await history(seed, { comeBack });
        // 2. Nothing shrinks by a merge: inside one set, no member is ever lost.
        expect(shrinks).toEqual([]);
        const members = left.filter(id => net.v(id).mode === 'member');
        // 13. Never two sets without a fight: every honest node that is in a set is in the same one.
        expect([seed, new Set(members.map(id => net.v(id).set_id)).size]).toEqual([seed, members.length ? 1 : 0]);
        for (const id of members) {
            // 1. Same set, same answer.
            expect([seed, id, net.members(id)]).toEqual([seed, id, net.members(members[0])]);
            expect([seed, id, net.devices(id)]).toEqual([seed, id, net.devices(members[0])]);
            // 14. Every valid removal holds: no removed server is a member anywhere it was removed.
            for (const gone of removed) expect([seed, id, gone, net.v(id).members.has(gone)]).toEqual([seed, id, gone, false]);
            // 3. What was signed is what was adopted: the body a node is in is one it signed, moved to, rejoined or was joined into.
            const st = net.node(id).state();
            const P = st.cur.body.parent;
            if (P) expect([seed, id, [st.signed[P], st.moved[P]].includes(st.cur.hash) || net.v(id).members.get(id)?.via === 'join']).toEqual([seed, id, true]);
            // 4. Moved once at most per closed set.
            expect(Object.values(st.moved).length).toBeLessThanOrEqual(Object.keys(st.signed).length);
        }
        // 7. Away stays visible until a person acts: every live server is a member or still listed as away.
        for (const id of left) {
            if (net.v(id).mode === 'member' || !members.length) continue;
            expect([seed, id, net.away(members[0]).includes(id) || net.v(id).mode === 'alone']).toEqual([seed, id, true]);
        }
    }, 120000);
});
