// HOSTILE INPUT, AS THE CODE REVIEW RAN IT (identity-step2-code-review.md).
// Every signature is checked when it is received, over exactly the bytes it
// covers, and nothing unchecked is stored; nothing moves a server but its own
// signature on a body it checked; only checked bodies from members take space;
// no message, however malformed, throws out of the node. Each test is one of
// the reviewer's runs (B1-B4, H1-H5, M1), plus junk floods and malformed input
// from known and unknown servers. L3: a removed server's rival bodies are said once.
// a removed server stays out on a server that takes the set later, by Join or Approve.

import crypto from 'crypto';
import { setOf, removeOn } from './helpers.js';
import { signAs, TAG, newSetId } from '../../lib/serverSet.js';
import { makeIdentity, valueHash } from '../../lib/serverKeys.js';
import { hashKey } from '../../lib/keyStore.js';

const FOUR = ['home', 'laptop', 'office-server', 'studio'];
const C = (net, id = 'home') => net.v(id).set_id;
const deliver = async (net, from, tos, msg) => { const ps = tos.map(to => net.sendAs(from, to, msg)); await net.run(); return Promise.all(ps); };
const junkSig = (body, by) => ({ kind: 'sig', set_id: body.set_id, body_hash: valueHash(body), by, from_body: null, sig: 'A'.repeat(86) });
const joinFor = (net, signer, set_id, who) => signAs(net.nodes.get(signer).identity, TAG.join, { kind: 'join', set_id, server_id: who, public_key: net.nodes.get(who).identity.public_key,
    server_name: who.toUpperCase(), addresses: [], role: null, by: signer, approved_by: null, rejoin: false, browser: null, at: '2026-11-27T00:00:00.000Z' });

describe('B1: a forged welcome moves nobody', () => {
    test('laptop writes "laptop removes home" with a join for office-server and sends office-server a welcome: office-server stays, and later follows the honest removal', async () => {
        const { net } = await setOf(FOUR);
        const C0 = C(net);
        const L = net.forge('laptop', { parent: C0, removed: ['home'], invited: ['laptop'], made_at: 0 });
        const state = { body: L.body, sigs: L.sigs, joins: [joinFor(net, 'laptop', L.body.set_id, 'office-server')], pairs: [], unpairs: [], forgets: [] };
        const [ans] = await deliver(net, 'laptop', ['office-server'], { type: 'welcome', joined: true, state });
        expect(ans.ok).toBeUndefined();
        expect(C(net, 'office-server')).toBe(C0);
        await removeOn(net, 'home', 'laptop', { how: 'lost' });
        for (const id of ['home', 'office-server', 'studio']) expect(net.members(id)).toEqual(['home', 'office-server', 'studio']);
    });
});

describe('B2: a junk signature stored first never blocks the real one', () => {
    test('laptop sends studio the honest body with garbage under home and office-server, then asks it to sign its own: studio follows the honest body', async () => {
        const { net } = await setOf(FOUR);
        const C0 = C(net);
        net.down('studio');
        await removeOn(net, 'home', 'laptop', { how: 'lost' });
        const H = net.v('home').held.get(net.node('home').state().cur.hash);
        // Studio comes back, reaching nobody honest yet; laptop gets in first with the honest body and squatted signatures.
        for (const id of ['home', 'office-server']) net.down(id);
        net.silence('laptop', ['exchange']);
        net.restart('studio');
        await net.run();
        await deliver(net, 'laptop', ['studio'], { type: 'tell', chain: [{ body: H.body, sigs: [junkSig(H.body, 'home'), junkSig(H.body, 'office-server')] }] });
        expect(Object.values(net.node('studio').state().learned).some(l => Object.keys(l.sigs).length)).toBe(false);   // nothing unchecked stored
        for (const id of ['home', 'office-server']) net.up(id);
        net.restart('studio');
        await net.run();
        const RL = net.forge('laptop', { parent: C0, removed: ['home'], invited: ['studio'], made_at: 0 });
        await deliver(net, 'laptop', ['studio'], { type: 'sign', body: RL.body, sigs: RL.sigs });
        expect(C(net, 'studio')).not.toBe(RL.body.set_id);
        expect(net.v('studio').dropped.has('laptop')).toBe(true);
        let out; net.node('home').approve('studio').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
    });
});

describe('B3: nobody is struck out of a count by a made-up maker or a rival\'s forget', () => {
    test('a child of the honest body from an unknown "zz", and a forget on laptop\'s rival body: the count stays 1 to 0, Approve works', async () => {
        const { net } = await setOf(FOUR);
        const C0 = C(net);
        net.add('zz');
        net.down('studio');
        await removeOn(net, 'home', 'laptop', { finish: Promise.resolve() });
        const H = net.v('home').held.get(net.node('home').state().cur.hash);
        const RL = net.forge('laptop', { parent: C0, removed: ['home'], made_at: 0 });
        const Z = net.forge('zz', { parent: H.body.set_id, removed: ['office-server'], made_at: 1 });
        const forget = signAs(net.nodes.get('laptop').identity, TAG.forget, { kind: 'forget', set_id: RL.body.set_id, server_id: 'office-server', public_key: net.nodes.get('office-server').identity.public_key, by: 'laptop', at: 'x' });
        for (const id of ['home', 'laptop', 'office-server']) net.down(id);
        net.restart('studio');
        await net.run();
        net.node('studio').learn([{ body: H.body, sigs: Object.values(H.sigs) }, { body: RL.body, sigs: RL.sigs, forgets: [forget] }, { body: Z.body, sigs: Z.sigs }]);
        const r = net.v('studio').resolution;
        expect([r.R.length, r.ties.length]).toEqual([1, 0]);
        expect(r.R[0].body.made_by).toBe('home');
        for (const id of ['home', 'laptop', 'office-server']) net.up(id);
        let out; net.node('home').approve('studio').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
    });
});

describe('B4: junk bodies cannot fill the store', () => {
    test('64 unsigned bodies from 16 made-up makers before a removal: none is stored, and the removal reaches every member', async () => {
        const { net, phone } = await setOf(FOUR);
        const C0 = C(net);
        const junk = [];
        for (let m = 0; m < 16; m++) {
            const id = `fake${m}`, keys = makeIdentity();
            for (let k = 0; k < 4; k++) {
                junk.push({ body: { v: 1, set_id: newSetId(), parent: C0, made_by: id, made_at: k, removed: [], away: [], devices: [], dropped: [],
                    invited: [{ server_id: id, public_key: keys.public_key, server_name: id, addresses: [], role: null, let_in: null }] }, sigs: [] });
            }
        }
        await deliver(net, 'laptop', ['office-server', 'studio'], { type: 'tell', chain: junk });
        for (const id of ['office-server', 'studio']) expect(Object.keys(net.node(id).state().learned)).toEqual([]);
        await removeOn(net, 'home', 'laptop', { how: 'lost' });
        for (const id of ['home', 'office-server', 'studio']) {
            expect(net.members(id)).toEqual(['home', 'office-server', 'studio']);
            expect(net.works(id, phone.laptop.key)).toBe(false);
        }
    });

    test('bodies signed by made-up makers with their own keys are refused too: the maker must be a member of the set they close', async () => {
        const { net } = await setOf(FOUR);
        net.add('outsider');
        const X = net.forge('outsider', { parent: C(net), removed: ['laptop'], invited: ['home', 'office-server', 'studio'], made_at: 0 });
        await deliver(net, 'laptop', ['office-server'], { type: 'tell', chain: [{ body: X.body, sigs: X.sigs }] });
        expect(Object.keys(net.node('office-server').state().learned)).toEqual([]);
        expect(net.members('office-server')).toEqual(FOUR.slice().sort());
    });
});

describe('H1: no message, however malformed, throws out of the node', () => {
    const BAD = [5, 'x', null, {}, [], [1, 2], { body: 7 }, { body: { set_id: 'x' } }, 'A'.repeat(100000)];
    test('every message type with every field malformed, from a member and from an away server: each answers, and the set still works', async () => {
        const { net, phone } = await setOf(FOUR);
        net.down('studio');
        await removeOn(net, 'home', 'laptop', { finish: Promise.resolve() });
        net.up('studio');
        const types = ['exchange', 'sign', 'tell', 'offer', 'welcome', 'leave', 'nonsense', undefined];
        const fields = ['set_id', 'state', 'siblings', 'chain', 'body', 'sigs', 'note', 'away_last', 'joined'];
        for (const from of ['office-server', 'studio']) {
            for (const type of types) {
                for (const f of fields) {
                    for (const bad of BAD) {
                        const answer = await net.node('home').handle(from, { type, set_id: C(net), [f]: bad });
                        expect(answer).toBeTruthy();
                    }
                }
            }
            for (const bad of BAD) expect(await net.node('home').handle(from, bad)).toBeTruthy();
        }
        // Malformed records inside an otherwise good exchange: shape-checked, nothing stored, nothing thrown.
        const cur = net.node('home').state().cur;
        await net.node('home').handle('office-server', { type: 'exchange', set_id: cur.body.set_id, state: { body: cur.body, sigs: BAD, pairs: BAD, unpairs: [...BAD, { kind: 'unpair' }], joins: 'x', forgets: 9 }, siblings: 3 });
        expect(net.node('home').keyFor('server-8', { kind: 'join', server_id: 'server-8', set_id: 5 })).toBeNull();   // a garbage intro from an unknown server
        expect(net.node('home').keyFor('server-8', 'x')).toBeNull();
        net.node('office-server').unpair(phone.home.rec.key_hash);
        await net.run();
        expect(net.works('home', phone.home.key)).toBe(false);   // still syncing
    });
});

describe('H2: a server removed, then joined back by a person, has working devices', () => {
    test('home removes laptop; laptop joins again; its join browser and a phone paired after work everywhere, laptop included', async () => {
        const { net } = await setOf(FOUR);
        await removeOn(net, 'home', 'laptop');
        const back = net.join('laptop', 'home');
        await net.run();
        const after = net.pairDevice('laptop', 'New phone');
        await net.run();
        for (const id of FOUR) {
            expect([id, net.members(id)]).toEqual([id, FOUR.slice().sort()]);
            expect([id, net.works(id, back.key), net.works(id, after.key)]).toEqual([id, true, true]);
        }
    });
});

describe('H3: no Join while a Remove is under way, so nobody is stranded', () => {
    test.each([1, 2, 3])('a Join approved during round 1 is refused in words; after the removal it joins and works (seed %i)', async (seed) => {
        const { net } = await setOf(FOUR, { seed });
        net.add('server-4');
        const p = net.node('home').remove({ targets: ['laptop'] });
        let said = null;
        try { net.join('server-4', 'home'); } catch (e) { said = e.reason; }
        expect(said).toBe('removing');
        await net.run();
        await p;
        net.join('server-4', 'home');
        await net.run();
        for (const id of ['home', 'office-server', 'studio', 'server-4']) expect([id, net.members(id)]).toEqual([id, ['home', 'office-server', 'server-4', 'studio'].sort()]);
        expect(net.v('server-4').mode).toBe('member');
    });
});

describe('a Join on another member while a Remove is under way', () => {
    const asNewb = (net) => ({ server_id: 'server-4', public_key: net.nodes.get('server-4').identity.public_key, server_name: 'SERVER-4', addresses: [], waiting: false });

    test.each([1, 2, 3])('refused in words while that member signs the fresh set; after the removal it joins and works (seed %i)', async (seed) => {
        const { net } = await setOf(FOUR, { seed });
        net.add('server-4');
        const p = net.node('home').remove({ targets: ['laptop'] });
        // Step until office-server is signing home's fresh set: its join check refuses.
        let refused = null;
        for (let k = 0; k < 400 && !refused; k++) {
            try { net.node('office-server').joinCheck(asNewb(net)); await net.run({ limit: 1 }); } catch (e) { refused = e.reason; }
        }
        expect(refused).toBe('removing');
        let said = null;
        try { net.join('server-4', 'office-server'); } catch (e) { said = e.reason; }
        expect(said).toBe('removing');
        await net.run();
        await p;
        expect(net.v('server-4').mode).toBe('alone');
        net.join('server-4', 'office-server');
        await net.run();
        for (const id of ['home', 'office-server', 'studio', 'server-4']) expect([id, net.members(id)]).toEqual([id, ['home', 'office-server', 'server-4', 'studio']]);
    });

    test.each([1, 2, 3])('approved on a member that has not heard of the removal yet, it is left out; one Join on its page repairs it (seed %i)', async (seed) => {
        const { net } = await setOf(FOUR, { seed });
        net.add('server-4');
        const p = net.node('home').remove({ targets: ['laptop'] });
        net.join('server-4', 'office-server');   // office-server has not heard of the removal: the join is in the set that is closing
        await net.run();
        await p;
        for (const id of ['home', 'office-server', 'studio']) expect([id, net.members(id)]).toEqual([id, ['home', 'office-server', 'studio']]);
        expect(net.members('server-4')).not.toEqual(['home', 'office-server', 'server-4', 'studio']);
        net.join('server-4', 'office-server');
        await net.run();
        for (const id of ['home', 'office-server', 'studio', 'server-4']) expect([id, net.members(id)]).toEqual([id, ['home', 'office-server', 'server-4', 'studio']]);
        expect(net.v('server-4').mode).toBe('member');
    });
});

// a server that takes a set it did not sign (Join or Approve) takes the history its removals are worked
// out from - the giver's closed sets and what it dropped - and every exchange carries the bodies of every
// closed level. Rule F script: home removes laptop and office-server removes studio while the two are cut off; home's
// body, made first, wins; office-server moves into it. studio is removed only by office-server's body, which home's invites.
const KEPT = ['home', 'office-server', 'server-4'];
async function bothRemoved(seed, ids = FOUR, before = () => {}) {
    const { net, phone } = await setOf(ids, { seed });
    await before(net);
    net.setTime('home', 1000);
    net.setTime('office-server', 2000);
    net.cut('home', 'office-server');
    const a = net.node('home').remove({ targets: ['laptop'] });
    const b = net.node('office-server').remove({ targets: ['studio'] });
    await net.run();
    await Promise.all([a, b]);
    return { net, phone };
}
async function mend(net, ids = ['home', 'office-server']) {
    net.mend('home', 'office-server');
    for (const id of ids) net.node(id).requestSync();
    await net.run();
}
/** What is wrong on these servers: a member list other than `want`, or a removed server's phone that works. */
function wrongOn(net, phone, ids, want = KEPT) {
    const out = [];
    for (const id of ids) {
        if (JSON.stringify(net.members(id)) !== JSON.stringify(want)) out.push(`${id} lists ${net.members(id).join(',')}`);
        for (const gone of ['laptop', 'studio']) if (net.works(id, phone[gone].key)) out.push(`${gone}'s phone works on ${id}`);
    }
    return out;
}
/** The M2 script: server-4 is approved on office-server while the two Removes are under way, then home and office-server mend. */
async function m2(seed) {
    const { net, phone } = await bothRemoved(seed, FOUR, (n) => n.add('server-4'));
    try { net.join('server-4', 'office-server'); } catch { /* refused on some orders */ }
    await net.run();
    await mend(net);
    return { net, phone };
}

describe('M2: a server joined on the losing side of two Removes at once', () => {
    test.each([12, 13])('it is a member everywhere after the mend, with no second Join, and neither removed phone works on it (seed %i)', async (seed) => {
        const { net, phone } = await m2(seed);
        expect(net.v('server-4').mode).toBe('member');
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test('seeds 1-60, with one Join on server-4\'s page where it is not in home\'s set: no removed server or phone anywhere, and all three agree', async () => {
        const wrong = [];
        let again = 0;
        for (let seed = 1; seed <= 60; seed++) {
            const { net, phone } = await m2(seed);
            if (net.v('server-4').mode !== 'member' || net.v('server-4').set_id !== net.v('home').set_id) {
                again++;
                try { net.join('server-4', 'home'); } catch (e) { wrong.push(`${seed}: Join refused (${e.reason || e.message})`); }
                await net.run();
                await mend(net, KEPT);
            }
            const sets = new Set(KEPT.map(id => net.v(id).set_id));
            if (sets.size !== 1) wrong.push(`${seed}: in ${sets.size} sets`);
            for (const w of wrongOn(net, phone, KEPT)) wrong.push(`${seed}: ${w}`);
        }
        expect(wrong).toEqual([]);
        expect(again).toBeLessThanOrEqual(10);
    }, 120000);
});

/** M2 on a seed where server-4 is left out of home's set, then the Join on server-4's page, approved on home: it must run (review M3). */
async function m2ThenJoin(seed) {
    const { net, phone } = await m2(seed);
    expect(net.v('server-4').set_id).not.toBe(net.v('home').set_id);
    net.join('server-4', 'home');
    expect(net.v('server-4').set_id).toBe(net.v('home').set_id);
    await net.run();
    return { net, phone };
}

describe('a removed server stays out on a server that takes the set later', () => {
    test.each([11, 24, 27])('M2, then a Join via home: studio is not listed and its phone is refused, before and after a sync (seed %i)', async (seed) => {
        const { net, phone } = await m2ThenJoin(seed);
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
        await mend(net, KEPT);
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test.each([14, 33])('M2 where studio did not sign home\'s body (away there): its phone is refused on server-4 (seed %i)', async (seed) => {
        const { net, phone } = await m2ThenJoin(seed);
        expect(net.node('home').state().cur.sigs.studio).toBeUndefined();
        await mend(net, KEPT);
        for (const id of KEPT) expect([id, net.works(id, phone.studio.key)]).toEqual([id, false]);
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('a fresh Join via home after both removals settled: studio out, honest office-server kept, on all three (seed %i)', async (seed) => {
        const { net, phone } = await bothRemoved(seed);
        await mend(net);
        net.add('server-4');
        net.join('server-4', 'home');
        await net.run();
        expect(net.members('server-4')).toContain('office-server');
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])('a fresh Join approved on office-server, which moved under Rule F: it is not refused, and all three agree (seed %i)', async (seed) => {
        const { net, phone } = await bothRemoved(seed);
        await mend(net);
        net.add('server-4');
        net.join('server-4', 'office-server');
        await net.run();
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test.each([1, 2, 3, 4, 5])('a Join via home before home has heard of office-server\'s removal heals on the next syncs, from the signed bodies (seed %i)', async (seed) => {
        const { net, phone } = await bothRemoved(seed);
        net.add('server-4');
        net.join('server-4', 'home');
        await net.run();
        await mend(net, KEPT);
        await mend(net, KEPT);
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test.each([4, 40])('the two removers list each other as away: after the mend they meet, end in one set, and laptop\'s phone is refused on office-server (seed %i)', async (seed) => {
        const { net, phone } = await bothRemoved(seed);
        await mend(net);
        expect(net.v('office-server').set_id).toBe(net.v('home').set_id);
        for (const id of ['home', 'office-server']) expect([id, net.works(id, phone.laptop.key)]).toEqual([id, false]);
        expect(wrongOn(net, phone, ['home', 'office-server'], ['home', 'office-server'])).toEqual([]);
    });

    test.each([1, 2, 3])('a join signed by studio after its removal is settled lets nobody in, though it rides in a member\'s exchange (seed %i)', async (seed) => {
        const { net } = await bothRemoved(seed);
        await mend(net);
        net.add('evil');
        const cur = net.node('home').state().cur;
        const evil = joinFor(net, 'studio', cur.body.set_id, 'evil');
        await net.node('office-server').handle('home', { type: 'exchange', set_id: cur.body.set_id, state: { body: cur.body, sigs: Object.values(cur.sigs), joins: [evil], pairs: [], unpairs: [], forgets: [] } });
        await mend(net);
        for (const id of ['home', 'office-server']) {
            expect([id, net.members(id)]).toEqual([id, ['home', 'office-server']]);
            expect([id, net.node(id).keyFor('evil')]).toEqual([id, null]);
        }
    });

    test.each([1, 2, 3])('a person\'s Join of studio after office-server\'s body removed it lets it back in on every member (seed %i)', async (seed) => {
        const { net } = await bothRemoved(seed);
        await mend(net);
        expect(net.v('studio').members.has('studio')).toBe(false);
        net.join('studio', 'home');
        await net.run();
        await mend(net, ['home', 'office-server', 'studio']);
        for (const id of ['home', 'office-server', 'studio']) expect([id, net.members(id)]).toEqual([id, ['home', 'office-server', 'studio']]);
    });

    test.each([1, 2, 3, 4, 5])('Approve after an older absence: far, off while xx was removed, is let back in after both removals, without studio (seed %i)', async (seed) => {
        const { net, phone } = await bothRemoved(seed, [...FOUR, 'xx', 'far'], async (n) => { n.down('far'); await removeOn(n, 'home', 'xx'); });
        await mend(net);
        net.restart('far');
        await net.run();
        expect(net.v('far').mode).toBe('waiting');
        let out; net.node('home').approve('far').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
        await mend(net, ['home', 'office-server', 'far']);
        for (const id of ['far', 'home', 'office-server']) expect([id, net.members(id)]).toEqual([id, ['far', 'home', 'office-server']]);
        for (const gone of ['laptop', 'studio', 'xx']) expect([gone, net.works('far', phone[gone].key)]).toEqual([gone, false]);
    });

    // Grandparent level: office-server, cut off from everyone, removes studio while home removes xx; then home removes
    // laptop, and that body invites studio. office-server's body is a sibling two levels up from home's set.
    const FIVE = [...FOUR, 'xx'];
    async function grandparent(seed, joinBeforeMend) {
        const { net, phone } = await setOf(FIVE, { seed });
        net.add('server-4');
        net.setTime('home', 1000);
        net.setTime('office-server', 2000);
        for (const id of FIVE) if (id !== 'office-server') net.cut('office-server', id);
        const m = net.node('office-server').remove({ targets: ['studio'] });
        await removeOn(net, 'home', 'xx');
        await m;
        await removeOn(net, 'home', 'laptop');
        if (joinBeforeMend) { net.join('server-4', 'home'); await net.run(); }
        for (const id of FIVE) if (id !== 'office-server') net.mend('office-server', id);
        for (let k = 0; k < 2; k++) { for (const id of [...FIVE, 'server-4']) net.node(id).requestSync(); await net.run(); }
        if (!joinBeforeMend) { net.join('server-4', 'home'); await net.run(); }
        for (const id of ['home', 'server-4']) {
            expect([id, net.v(id).members.has('studio')]).toEqual([id, false]);
            expect([id, net.works(id, phone.studio.key)]).toEqual([id, false]);
        }
        expect(net.members('server-4')).toEqual(net.members('home'));
    }
    test.each([1, 2, 3, 4, 5, 6])('grandparent-level sibling, Join after the mend (seed %i)', (seed) => grandparent(seed, false));
    test.each([1, 2, 3, 4, 5, 6])('grandparent-level sibling, Join before the mend: heard of later, on an ordinary sync (seed %i)', (seed) => grandparent(seed, true));

    // What a giver hands over is checked as it is taken, and a refused set leaves nothing behind.
    const keyOf = (net, id) => net.nodes.get(id).identity.public_key;
    const joiner = (net, id) => ({ server_id: id, public_key: keyOf(net, id), server_name: id.toUpperCase(), addresses: [], browser: null });
    const listing = (extra) => (a) => ({ ...a, history: { ...a.history, dropped: { ...a.history.dropped, ...extra } } });
    const refusedFor = (fn) => { try { fn(); } catch (e) { return e.reason || e.message; } return null; };

    test.each([1, 2, 3])('an approver\'s removed list drops no member of the set it gives, nor the joiner, and junk entries are not kept (seed %i)', async (seed) => {
        const { net, phone } = await bothRemoved(seed);
        await mend(net);
        net.add('server-4');
        net.join('server-4', 'home', { tamper: listing({ 'office-server': { public_key: keyOf(net, 'office-server'), lost: true }, 'server-4': { public_key: keyOf(net, 'server-4'), lost: true },
            'Not An Id': { public_key: keyOf(net, 'home') }, zz: { public_key: 'not-a-key' } }) });
        expect(Object.keys(net.node('server-4').state().path_dropped)).toEqual(['laptop']);
        await net.run();
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
        await mend(net, KEPT);
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test.each([1, 2, 3])('an approver\'s "lost" for a server outside the set stops only a Join on the joiner: let in on home, it is a member there too (seed %i)', async (seed) => {
        const { net } = await bothRemoved(seed);
        await mend(net);
        net.add('server-4');
        net.add('server-5');
        net.join('server-4', 'home', { tamper: listing({ 'server-5': { public_key: keyOf(net, 'server-5'), lost: true } }) });
        await net.run();
        expect(refusedFor(() => net.node('server-4').joinCheck(joiner(net, 'server-5')))).toBe('lost-key');
        net.join('server-5', 'home');
        await net.run();
        await mend(net, [...KEPT, 'server-5']);
        for (const id of [...KEPT, 'server-5']) expect([id, net.members(id)]).toEqual([id, ['home', 'office-server', 'server-4', 'server-5']]);
    });

    test('an approver\'s list cannot unmark a server that a body it gives removed as lost: its Join is still refused on the joiner', async () => {
        const { net } = await setOf(FOUR);
        await removeOn(net, 'home', 'laptop', { how: 'lost' });
        net.add('server-4');
        net.join('server-4', 'home', { tamper: listing({ laptop: { public_key: keyOf(net, 'laptop'), lost: false } }) });
        expect(refusedFor(() => net.node('server-4').joinCheck(joiner(net, 'laptop')))).toBe('lost-key');
    });

    test.each([1, 2, 3])('an approver\'s junk signatures, and a set off the given set\'s chain, are not taken: office-server stays, studio stays out (seed %i)', async (seed) => {
        // xx removed first, so office-server is in the set both Removes close by its own signature, not by a join.
        const { net, phone } = await bothRemoved(seed, [...FOUR, 'xx'], (n) => removeOn(n, 'home', 'xx'));
        await mend(net);
        net.add('server-4');
        const stray = net.forge('home', { parent: newSetId() });
        const junk = (body) => ({ ...junkSig(body, 'office-server'), from_body: 'A'.repeat(43) });
        net.join('server-4', 'home', { tamper: (a) => {
            const P = a.history.sets.find(x => x.body.set_id === a.state.body.parent);
            P.sigs = [junk(P.body), ...P.sigs];                // first in: it used to hold office-server's place
            a.state.sigs = [...a.state.sigs, junk(a.state.body)];   // last in: it used to replace office-server's move
            a.history.sets.push({ body: stray.body, sigs: stray.sigs, joins: [], forgets: [] });
            return a;
        } });
        expect(net.node('server-4').state().sets[stray.body.set_id]).toBeUndefined();
        await net.run();
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
        await mend(net, KEPT);
        expect(wrongOn(net, phone, KEPT)).toEqual([]);
    });

    test('a Join answer without this server\'s join leaves nothing behind: the same state, nothing told, nothing called', async () => {
        const { net } = await bothRemoved(1);
        await mend(net);
        net.add('server-4');
        net.add('other');
        const answer = net.node('home').approveJoin(joiner(net, 'other'));
        await net.run();
        expect(answer.history.sets.length).toBeGreaterThan(0);
        for (const id of ['server-4', 'laptop']) {
            const before = JSON.parse(JSON.stringify(net.node(id).state()));
            const counts = [net.calls.length, net.events.length];
            expect(refusedFor(() => net.node(id).adoptJoin(JSON.parse(JSON.stringify(answer))))).toBe('The other server answered without this server\'s join');
            await net.run();
            expect([id, net.node(id).state()]).toEqual([id, before]);
            expect([id, net.calls.length, net.events.length]).toEqual([id, ...counts]);
        }
    });

    test('an Approve\'s welcome without this server\'s join leaves nothing behind; the same welcome with it lets the server back in', async () => {
        const { net } = await bothRemoved(1, [...FOUR, 'xx', 'far'], async (n) => { n.down('far'); await removeOn(n, 'home', 'xx'); });
        await mend(net);
        net.restart('far');
        await net.run();
        expect(net.v('far').mode).toBe('waiting');
        const far = net.node('far');
        const handle = far.handle;
        let welcome = null;
        far.handle = async (from, msg) => (msg?.type === 'welcome' ? ((welcome = msg), { refused: 'held-by-test' }) : handle(from, msg));
        net.node('home').approve('far').catch(() => {});
        await net.run();
        expect(welcome.history.sets.length).toBeGreaterThan(0);
        const before = JSON.parse(JSON.stringify(far.state()));
        const counts = [net.calls.length, net.events.length];
        const without = { ...welcome, state: { ...welcome.state, joins: welcome.state.joins.filter(j => j.server_id !== 'far') } };
        expect(await handle('home', without)).toEqual({ refused: 'no-join-here' });
        await net.run();
        expect(far.state()).toEqual(before);
        expect([net.calls.length, net.events.length]).toEqual(counts);
        expect((await handle('home', welcome)).ok).toBe(true);
    });
});

describe('H5: an upgraded server keeps its own devices through the Join that follows', () => {
    test('own devices kept at the upgrade still work on it, and on the set, after it joins', async () => {
        const { net } = await setOf(['home', 'laptop']);
        net.add('office-server');
        const key = crypto.randomBytes(32).toString('base64url');
        net.node('office-server').adoptOwn([{ key_id: 'k-minikey001', key_name: 'Brett phone', key_hash: hashKey(key), key_kind: 'browser', paired_how: 'link', paired_by: null, created_at: 'x' }]);
        expect(net.works('office-server', key)).toBe(true);
        net.join('office-server', 'home');
        await net.run();
        for (const id of ['home', 'laptop', 'office-server']) expect([id, net.works(id, key)]).toEqual([id, true]);
    });
});

describe('M1: a member that signs sends again every unpair it holds for what the body carries', () => {
    test('studio, cut off from home, unpairs a phone that reaches office-server after its round 1 answer: the phone stops on home too', async () => {
        const { net, phone } = await setOf(FOUR);
        net.cut('home', 'studio');
        const p = net.node('home').remove({ targets: ['laptop'] });
        // Round 1: deliver home's exchange to office-server by hand, so office-server has answered before the unpair.
        const take = async (type, from, to) => {
            const item = net.queue.find(q => q.kind === 'call' && q.msg?.type === type && q.from === from && q.to === to);
            if (!item) return false;
            net.queue.splice(net.queue.indexOf(item), 1);
            item.resolve(JSON.parse(JSON.stringify(await net.nodes.get(to).node.handle(from, item.msg))));
            return true;
        };
        expect(await take('exchange', 'home', 'office-server')).toBe(true);
        net.node('studio').unpair(phone['office-server'].rec.key_hash);
        while (await take('exchange', 'studio', 'office-server')) { /* studio's sync reaches office-server */ }
        await net.run();
        await p;
        await net.run();
        for (const id of ['home', 'office-server']) expect([id, net.works(id, phone['office-server'].key)]).toEqual([id, false]);
    });
});

describe('junk floods from a member take no space and block nothing', () => {
    test('2000 junk unpairs and 500 junk signatures from made-up signers: none stored; a real unpair still lands', async () => {
        const { net, phone } = await setOf(FOUR);
        const cur = net.node('home').state().cur;
        const fake = makeIdentity();
        const junkUnpairs = Array.from({ length: 2000 }, (_, i) => signAs({ server_id: 'server-7', ...fake }, TAG.unpair, { kind: 'unpair', set_id: cur.body.set_id, key_hash: hashKey(`x${i}`), by: 'server-7', at: 'x' }));
        const junkSigs = Array.from({ length: 500 }, (_, i) => junkSig(cur.body, `g${i}`));
        await net.node('home').handle('office-server', { type: 'exchange', set_id: cur.body.set_id, state: { body: cur.body, sigs: junkSigs, pairs: [], unpairs: junkUnpairs, joins: [], forgets: [] } });
        const st = net.node('home').state().cur;
        expect(Object.keys(st.unpairs).length).toBe(0);
        expect(Object.keys(st.sigs).every(by => FOUR.includes(by))).toBe(true);
        net.node('office-server').unpair(phone.studio.rec.key_hash);
        await net.run();
        expect(net.works('home', phone.studio.key)).toBe(false);
    });
});

describe('NB1 (re-check): a server is moved by its own signature only - never by a welcome', () => {
    test("laptop let xs in, then sends xs 'laptop removes home' with a join and a welcome: xs stays, and follows Brett's removal of laptop as lost (seed 21)", async () => {
        const { net } = await setOf(FOUR, { seed: 21 });
        net.add('xs');
        net.join('xs', 'laptop');
        await net.run();
        const C0 = C(net);
        const L = net.forge('laptop', { parent: C0, removed: ['home'], invited: ['laptop'], made_at: 0 });
        const state = { body: L.body, sigs: L.sigs, joins: [joinFor(net, 'laptop', L.body.set_id, 'xs')], pairs: [], unpairs: [], forgets: [] };
        const [ans] = await deliver(net, 'laptop', ['xs'], { type: 'welcome', joined: true, state });
        expect(ans.ok).toBeUndefined();
        expect(C(net, 'xs')).toBe(C0);
        await removeOn(net, 'home', 'laptop', { how: 'lost' });
        for (const id of ['home', 'office-server', 'studio', 'xs']) {
            expect([id, net.members(id)]).toEqual([id, ['home', 'office-server', 'studio', 'xs']]);
            expect(net.v(id).members.has('laptop')).toBe(false);
        }
    });
});

describe("NB2 (re-check): joins inside a learned body make no members, and no body that closes nothing of this server's is stored", () => {
    test('laptop floods studio with a body carrying 40 fake joins and 4 children from each: nothing stored; off, then back, studio follows the removal of laptop (seed 23)', async () => {
        const { net } = await setOf(FOUR, { seed: 23 });
        const C0 = C(net);
        const A1 = net.forge('laptop', { parent: C0, removed: [], invited: ['laptop'], made_at: 0 });
        const fakes = Array.from({ length: 40 }, (_, i) => ({ server_id: `fk${i}`, ...makeIdentity() }));
        const joins = fakes.map(f => signAs(net.nodes.get('laptop').identity, TAG.join, { kind: 'join', set_id: A1.body.set_id, server_id: f.server_id, public_key: f.public_key,
            server_name: f.server_id, addresses: [], role: null, by: 'laptop', approved_by: null, rejoin: false, browser: null, at: 'x' }));
        const children = fakes.flatMap(f => [0, 1, 2, 3].map(k => {
            const body = { v: 1, set_id: newSetId(), parent: A1.body.set_id, made_by: f.server_id, made_at: k, removed: [], away: [], devices: [], dropped: [],
                invited: [{ server_id: f.server_id, public_key: f.public_key, server_name: f.server_id, addresses: [], role: null, let_in: null }] };
            return { body, sigs: [signAs(f, TAG.sig, { kind: 'sig', set_id: body.set_id, body_hash: valueHash(body), by: f.server_id, from_body: null })] };
        }));
        await deliver(net, 'laptop', ['studio'], { type: 'tell', chain: [{ body: A1.body, sigs: A1.sigs, joins }, ...children] });
        expect(Object.keys(net.node('studio').state().learned)).toEqual([]);
        net.down('studio');
        await removeOn(net, 'home', 'laptop', { how: 'lost', finish: Promise.resolve() });
        net.restart('studio');
        await net.run();
        expect(net.v('studio').mode).toBe('waiting');
        expect(net.v('studio').dropped.has('laptop')).toBe(true);
        let out; net.node('home').approve('studio').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
    });
});

describe("L3: a removed server's rival bodies are said once, not once per body", () => {
    // A removed server's own messages are refused, but its bodies for the set it was
    // removed from still arrive in members' chains (up to 4 per maker are kept). Each
    // changes nothing; pages hear "<server> tried to change the group after it was
    // removed. Nothing changed." once per server, per set it fought over.
    test('four bodies from laptop, removed, relayed by office-server: home says it once', async () => {
        const { net } = await setOf(FOUR);
        const C0 = C(net);
        await removeOn(net, 'home', 'laptop', { how: 'lost' });
        const rivalSaid = () => net.events.filter(e => e.at === 'home' && e.event === 'set-split' && e.payload?.why === 'rival');
        const before = rivalSaid().length;
        for (let i = 1; i <= 4; i++) {
            const R = net.forge('laptop', { parent: C0, removed: ['home'], invited: ['laptop'], made_at: i });
            await deliver(net, 'office-server', ['home'], { type: 'tell', chain: [{ body: R.body, sigs: Object.values(R.sigs) }] });
        }
        net.node('home').requestSync();
        await net.run();
        expect(rivalSaid().slice(before).map(e => e.payload.rival)).toEqual(['laptop']);
        expect(net.members('home')).toEqual(['home', 'office-server', 'studio']);
    });
});
