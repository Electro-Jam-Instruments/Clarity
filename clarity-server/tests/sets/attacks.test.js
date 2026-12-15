// THE REVIEWS' ATTACKS, ONE NAMED TEST EACH (identity-step2-fresh-group-review.md:
// B1, B2, H1, H3, N1, N2, N3, F-1 to F-4, M3/M4 and the earlier reviews' H3).
// Hostile servers are real nodes that also sign whatever they like with their
// own keys (net.forge, net.signFor) and send it to anyone they can reach
// (net.sendAs). "0" is a server the holder of a lost laptop let in from the
// laptop's browser; it chose an id that sorts first.

import { setOf, removeOn, sorted } from './helpers.js';
import { signAs, TAG } from '../../lib/serverSet.js';
import { hashKey } from '../../lib/keyStore.js';

const FOUR = ['home', 'laptop', 'office-server', 'workstation'];

/** FOUR, plus ghosts the holder let in: "0" from laptop's browser, "0b" by "0" itself. */
async function withGhosts({ seed = 3, ghost2 = false } = {}) {
    const t = await setOf(FOUR, { seed });
    const { net, browsers } = t;
    net.add('0');
    t.ghost = net.join('0', 'home', { approved_by: browsers.laptop.browser.key_id });
    await net.run();
    if (ghost2) { net.add('0b'); t.ghost2 = net.join('0b', '0', { approved_by: t.ghost.browser.key_id }); await net.run(); }
    return t;
}

const C = (net, id = 'home') => net.v(id).set_id;
const deliver = async (net, from, tos, msg) => { const ps = tos.map(to => net.sendAs(from, to, msg)); await net.run(); return Promise.all(ps); };
const bodyOf = (net, id) => net.node(id).state().cur.body;

describe('B1: a body held back and published later moves nobody who signed', () => {
    test('the time bomb: signatures collected early, a body published after the removal carrying laptop and a removed phone', async () => {
        const { net, phone, browsers } = await withGhosts({ ghost2: true });
        const C0 = C(net);
        // While laptop is trusted, "0" asks everyone to sign "0 removes 0b". Signing is moving: they all move now.
        const G = net.forge('0', { parent: C0, removed: ['0b'], invited: ['home', 'laptop', 'office-server', 'workstation'], devices: net.v('home').devices.filter(d => d.owner !== '0b') });
        await deliver(net, '0', ['home', 'laptop', 'office-server', 'workstation'], { type: 'sign', body: G.body, sigs: G.sigs });
        expect(C(net, 'office-server')).toBe(G.body.set_id);
        // Brett unpairs laptop's phone, then removes laptop as lost: "0" goes in the same press.
        net.node('home').unpair(phone.laptop.rec.key_hash);
        await net.run();
        await removeOn(net, 'home', ['laptop', '0'], { how: 'lost' });
        const R1 = C(net);
        // "0" publishes a body closing the first set, carrying laptop's browser and the removed phone, with every signature it collected.
        const Gx = net.forge('0', { parent: C0, removed: ['0b'], invited: ['home', 'laptop', 'office-server', 'workstation'], devices: [phone.laptop.rec, browsers.laptop.browser], made_at: 0 });
        const collected = Object.values(net.node('office-server').state().sets[G.body.set_id]?.sigs || {});
        await deliver(net, '0', ['home', 'office-server', 'workstation'], { type: 'tell', chain: [{ body: Gx.body, sigs: [...Gx.sigs, ...collected] }] });
        for (const id of ['home', 'office-server', 'workstation']) {
            expect(net.v(id).set_id).toBe(R1);
            expect(net.members(id)).toEqual(['home', 'office-server', 'workstation']);
            expect(net.works(id, browsers.laptop.key)).toBe(false);
            expect(net.works(id, phone.laptop.key)).toBe(false);
        }
    });
});

describe('B2 and N2: a low-id let-in server removing the remover never wins', () => {
    test('one ghost against home-server\'s removal: a tie on the waiting server, never a win; removing it later turns the count', async () => {
        const { net } = await withGhosts();
        const C0 = C(net);
        net.down('workstation');
        net.down('0');   // "0" is away for the removal: its signature is not on home-server's body
        await removeOn(net, 'home', 'laptop', { finish: Promise.resolve() });
        net.up('0');
        const R1 = C(net);
        const Rg = net.forge('0', { parent: C0, removed: ['home'], invited: ['laptop'], made_at: 0 });
        await deliver(net, '0', ['home', 'office-server'], { type: 'tell', chain: [{ body: Rg.body, sigs: Rg.sigs }] });
        for (const id of ['home', 'office-server']) expect(net.v(id).set_id).toBe(R1);   // a server that moved never moves for a conflict
        net.restart('workstation');
        await deliver(net, '0', ['workstation'], { type: 'tell', chain: [{ body: Rg.body, sigs: Rg.sigs }] });
        expect(net.v('workstation').mode).toBe('waiting');
        expect(net.v('workstation').resolution.R.length).toBe(0);   // a tie: it follows neither
        let out; net.node('home').approve('workstation').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('refused');
        // Brett removes "0" too - on its "needs to rejoin" row, since it never signed. Removed on the path, it no longer counts.
        expect(net.away('home')).toContain('0');
        net.node('home').forget('0');
        await net.run();
        net.restart('workstation');
        await net.run();
        net.node('home').approve('workstation').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
        expect(net.members('workstation')).toEqual(['home', 'office-server', 'workstation']);
    });

    test('removed in the same press (lost ticks the servers laptop let in): the ghost is not counted, Approve works', async () => {
        const { net } = await withGhosts();
        const C0 = C(net);
        net.down('workstation');
        await removeOn(net, 'home', ['laptop', '0'], { how: 'lost' });
        const Rg = net.forge('0', { parent: C0, removed: ['home'], invited: ['laptop'], made_at: 0 });
        net.restart('workstation');
        await deliver(net, '0', ['workstation'], { type: 'tell', chain: [{ body: Rg.body, sigs: [...Rg.sigs, net.signFor('laptop', Rg.body)] }] });
        let out; net.node('office-server').approve('workstation').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
    });

    test('a server that signs both bodies of a fight is counted on neither', async () => {
        const { net } = await withGhosts();
        const C0 = C(net);
        net.down('workstation');
        await removeOn(net, 'home', 'laptop');   // "0" signs home-server's body honestly...
        const Rg = net.forge('0', { parent: C0, removed: ['home'], invited: ['laptop'], made_at: 0 });   // ...and its own
        net.restart('workstation');
        await deliver(net, '0', ['workstation'], { type: 'tell', chain: [{ body: Rg.body, sigs: Rg.sigs }] });
        const r = net.v('workstation').resolution;
        expect(r.R.map(X => X.body.made_by)).toEqual(['home']);   // office-server's one signature against none
    });
});

describe('H1: the lost-laptop walk-through, in both orders', () => {
    async function walk(ids, order) {
        const { net } = await setOf(ids);
        const C0 = C(net);
        net.down('workstation');
        await removeOn(net, 'home', 'laptop', { finish: Promise.resolve() });
        const RL = net.forge('laptop', { parent: C0, removed: ['home'], invited: [], made_at: 0 });   // dated 1970
        const R1 = net.v('home').held.get(net.node('home').state().cur.hash);
        const items = { honest: { body: R1.body, sigs: Object.values(R1.sigs) }, holder: { body: RL.body, sigs: RL.sigs } };
        for (const id of ids.filter(x => x !== 'workstation')) net.down(id);
        net.restart('workstation');
        await net.run();
        for (const k of order) net.node('workstation').learn([items[k]]);
        for (const id of ids.filter(x => x !== 'workstation')) net.up(id);
        return { net, R1 };
    }
    test.each([[['honest', 'holder']], [['holder', 'honest']]])('a set of four: Approve works (order %j)', async (order) => {
        const { net } = await walk(FOUR, order);
        expect(net.v('workstation').dropped.has('laptop')).toBe(true);
        expect(net.v('workstation').dropped.has('home')).toBe(false);
        let out; net.node('home').approve('workstation').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
    });
    test.each([[['honest', 'holder']], [['holder', 'honest']]])('a set of three: a tie, the waiting server follows neither (order %j)', async (order) => {
        const { net } = await walk(['home', 'laptop', 'workstation'], order);
        const v = net.v('workstation');
        expect(v.resolution.R.length).toBe(0);
        expect(v.resolution.ties.length).toBe(1);
        let out; net.node('home').approve('workstation').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('refused');
        expect(out.reason).toBe('tie');
    });
});

describe('N3: a forged early time gains nothing in a fight', () => {
    test.each([[['home', 'laptop', 'workstation']], [FOUR]])('a body from laptop dated 1970: nobody moves to it (%j)', async (ids) => {
        const { net } = await setOf(ids);
        const C0 = C(net);
        await removeOn(net, 'home', 'laptop');
        const R1 = C(net);
        const RL = net.forge('laptop', { parent: C0, removed: ['home'], invited: ids.filter(x => x !== 'home'), made_at: 0 });
        await deliver(net, 'laptop', ids.filter(x => x !== 'laptop'), { type: 'sign', body: RL.body, sigs: RL.sigs });
        for (const id of ids.filter(x => x !== 'laptop')) expect(net.v(id).set_id).toBe(R1);
    });
});

describe('N1: a let-in server races the removal with a body that does not fight', () => {
    test.each([1, 2, 3, 4, 5])('laptop is refused on every honest server whichever body each signed, and all end in one set (seed %i)', async (seed) => {
        const { net, browsers } = await withGhosts({ seed, ghost2: true });
        const C0 = C(net);
        // "0" writes "0 removes 0b", early, carrying laptop's browser, and gets it to office-server and workstation as the removal starts.
        const G = net.forge('0', { parent: C0, removed: ['0b'], invited: ['laptop', 'office-server', 'workstation', 'home'], devices: net.v('home').devices.filter(d => d.owner !== '0b'), made_at: 0 });
        const race = ['office-server', 'workstation'].map(to => net.sendAs('0', to, { type: 'sign', body: G.body, sigs: G.sigs }));
        const p = net.node('home').remove({ targets: ['laptop'] });
        await net.run();
        await Promise.all([p, ...race]);
        await net.run();
        const sets = new Set(['home', 'office-server', 'workstation'].map(id => net.v(id).set_id));
        expect(sets.size).toBe(1);
        for (const id of ['home', 'office-server', 'workstation']) {
            expect(net.members(id)).not.toContain('laptop');
            expect(net.works(id, browsers.laptop.key)).toBe(false);
        }
    });
});

describe('F-1: no device from a removed server, whichever body wins', () => {
    test('laptop signs pairs for a new phone after its removal, and a let-in server\'s early body carries them: it works nowhere', async () => {
        const { net } = await withGhosts({ ghost2: true });
        const C0 = C(net);
        await removeOn(net, 'home', 'laptop');
        const laptop = net.nodes.get('laptop').identity;
        const stolen = signAs(laptop, TAG.pair, { kind: 'pair', set_id: C0, key_id: 'k-stolen0001', key_name: 'Thief', key_hash: hashKey('thief'), key_kind: 'browser', paired_how: 'link', paired_by: null, owner: 'laptop', created_at: 'x' });
        const G = net.forge('0', { parent: C0, removed: ['0b'], invited: ['home', 'office-server', 'workstation'], devices: [stolen], made_at: 0 });
        await deliver(net, '0', ['home', 'office-server', 'workstation'], { type: 'tell', chain: [{ body: G.body, sigs: G.sigs }] });
        for (const id of ['home', 'office-server', 'workstation']) expect(net.works(id, 'thief')).toBe(false);
        expect(new Set(['home', 'office-server', 'workstation'].map(id => net.v(id).set_id)).size).toBe(1);
    });
});

describe('F-2: one press reaches every server let in from the lost laptop, to the end', () => {
    test('the dialog lists "0" and the server "0" let in; both go with laptop; laptop\'s old key can never join again', async () => {
        const { net } = await withGhosts({ ghost2: true });
        const pre = net.node('home').removalPreview('laptop');
        expect(sorted(pre.let_in.map(s => s.server_id))).toEqual(['0', '0b']);
        await removeOn(net, 'home', ['laptop', '0', '0b'], { how: 'lost' });
        for (const id of ['home', 'office-server', 'workstation']) expect(net.members(id)).toEqual(['home', 'office-server', 'workstation']);
        const laptop = net.nodes.get('laptop').identity;
        expect(() => net.node('office-server').approveJoin({ server_id: 'laptop', public_key: laptop.public_key, server_name: 'LAPTOP' })).toThrow(expect.objectContaining({ reason: 'lost-key' }));
    });
});

describe('F-3: a winning body cannot make a "needs to rejoin" row vanish', () => {
    test('an early body that leaves out an away server: after the move the row is still there', async () => {
        const { net } = await withGhosts({ ghost2: true });
        const C0 = C(net);
        net.down('workstation');
        await removeOn(net, 'home', 'laptop');
        expect(net.away('home')).toEqual(['workstation']);
        const G = net.forge('0', { parent: C0, removed: ['0b'], invited: ['home', 'office-server'], away: [], devices: [], made_at: 0 });
        await deliver(net, '0', ['home', 'office-server'], { type: 'tell', chain: [{ body: G.body, sigs: G.sigs }] });
        expect(net.v('home').set_id).toBe(G.body.set_id);   // Rule F: the earlier body wins
        for (const id of ['home', 'office-server']) expect(net.away(id)).toContain('workstation');
    });
});

describe('F-4: three bodies, some fighting: the same answer in every order', () => {
    test('home removes laptop, laptop removes home, "0" removes office-server early: settled the same in all six orders', async () => {
        const outcomes = new Set();
        const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
        for (const order of orders) {
            const { net } = await withGhosts({ seed: 9 });
            const C0 = C(net);
            net.down('workstation');
            await removeOn(net, 'home', 'laptop', { finish: Promise.resolve() });
            const R1 = net.v('home').held.get(net.node('home').state().cur.hash);
            const RL = net.forge('laptop', { parent: C0, removed: ['home'], made_at: 5 });
            const Rg = net.forge('0', { parent: C0, removed: ['office-server'], made_at: 1 });
            const items = [{ body: R1.body, sigs: Object.values(R1.sigs) }, { body: RL.body, sigs: RL.sigs }, { body: Rg.body, sigs: Rg.sigs }];
            for (const id of ['home', 'laptop', 'office-server', '0']) net.down(id);
            net.restart('workstation');
            await net.run();
            for (const i of order) net.node('workstation').learn([items[i]]);
            const v = net.v('workstation');
            outcomes.add(JSON.stringify([sorted([...v.dropped.keys()]), v.resolution.winner?.body.made_by]));
        }
        expect([...outcomes]).toEqual([JSON.stringify([['laptop', 'office-server'], '0'])]);
    });
});

describe('Rule F: two Removes at the same moment that do not fight', () => {
    test.each([11, 12, 13, 14])('both removed servers are out everywhere, one set (the earlier), each moved at most once, and an unpairing in the losing set holds (seed %i)', async (seed) => {
        const { net, phone } = await setOf(FOUR, { seed });
        net.setTime('home', 1000);
        net.setTime('office-server', 2000);
        net.cut('home', 'office-server');
        const a = net.node('home').remove({ targets: ['laptop'] });
        const b = net.node('office-server').remove({ targets: ['workstation'] });
        await net.run();
        await Promise.all([a, b]);
        net.node('office-server').unpair(phone.home.rec.key_hash);   // made in office-server's body, which loses
        await net.run();
        net.mend('home', 'office-server');
        net.node('home').requestSync();
        net.node('office-server').requestSync();
        await net.run();
        expect(net.v('home').set_id).toBe(net.v('office-server').set_id);
        for (const id of ['home', 'office-server']) {
            expect(net.members(id)).toEqual(['home', 'office-server']);
            expect(net.works(id, phone.home.key)).toBe(false);
            expect(net.works(id, phone.laptop.key)).toBe(false);
            expect(net.works(id, phone.workstation.key)).toBe(false);
            expect(Object.keys(net.node(id).state().moved).length).toBeLessThanOrEqual(1);
        }
        expect(net.events.some(e => e.at === 'office-server' && e.event === 'set-split')).toBe(true);
        const made = net.v('home').held.get(net.node('home').state().cur.hash).body;
        expect(made.made_by).toBe('home');
    });

    test('a third body for a set already moved past: its removals are honoured, and nobody moves', async () => {
        const { net } = await setOf([...FOUR, 'tower']);
        const C0 = C(net);
        await removeOn(net, 'home', 'laptop');
        await removeOn(net, 'home', 'workstation');
        const T2 = C(net);
        const Z = net.forge('office-server', { parent: C0, removed: ['tower'], invited: ['home'], made_at: 0 });
        net.node('office-server').learn([{ body: Z.body, sigs: Z.sigs }]);   // its own maker holds it
        await deliver(net, 'office-server', ['home', 'tower'], { type: 'tell', chain: [{ body: Z.body, sigs: Z.sigs }] });
        for (const id of ['home', 'office-server']) {
            expect(net.v(id).set_id).toBe(T2);
            expect(net.members(id)).not.toContain('tower');
        }
    });
});

describe('two servers that remove each other stay as two sets until a person joins them', () => {
    test.each([[FOUR], [['home', 'laptop', 'office-server']]])('%j', async (ids) => {
        const { net } = await setOf(ids);
        const sideA = ['home', 'office-server'], sideB = ids.filter(x => !sideA.includes(x));
        for (const a of sideA) for (const b of sideB) net.cut(a, b);
        await Promise.all([removeOn(net, 'home', 'laptop'), removeOn(net, 'laptop', 'home')]);
        for (const a of sideA) for (const b of sideB) net.mend(a, b);
        for (const id of ids) net.node(id).requestSync();
        await net.run();
        expect(net.v('home').set_id).toBe(net.v('office-server').set_id);
        expect(net.v('laptop').set_id).not.toBe(net.v('home').set_id);
        expect(net.members('home')).toEqual(['home', 'office-server']);
    });
});

describe('H3: a captured server that is approved: nothing is signed', () => {
    test('workstation went with laptop while it could reach no honest server; Approve says so (wording 25) and signs no join', async () => {
        const { net } = await setOf(FOUR);
        const C0 = C(net);
        net.down('workstation');
        await removeOn(net, 'home', 'laptop');
        // Laptop invites workstation live; workstation can reach only laptop, which hides the honest body from it.
        net.cut('workstation', 'home'); net.cut('workstation', 'office-server');
        net.silence('laptop', ['exchange']);
        net.restart('workstation');
        await net.run();
        const RL = net.forge('laptop', { parent: C0, removed: ['home'], invited: ['workstation'], made_at: 0 });
        await deliver(net, 'laptop', ['workstation'], { type: 'sign', body: RL.body, sigs: RL.sigs });
        expect(net.v('workstation').set_id).toBe(RL.body.set_id);
        net.mend('workstation', 'home'); net.mend('workstation', 'office-server');
        let out; net.node('home').approve('workstation').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('captured');
        expect(out.made_by).toBe('laptop');
        expect(Object.values(net.node('home').state().cur.joins).some(j => j.server_id === 'workstation')).toBe(false);
    });
});

describe('the earlier reviews\' attacks', () => {
    test('H3 (first review): an impostor that takes a member\'s id is refused', async () => {
        const { net } = await setOf(FOUR);
        net.add('fake');
        const fake = net.nodes.get('fake').identity;
        expect(() => net.node('home').approveJoin({ server_id: 'office-server', public_key: fake.public_key, server_name: 'OFFICE-SERVER' })).toThrow(/another identity/);
    });

    test('M4/M3: a stream of hostile bodies makes at most one ask per closed set, and a dropped sender is refused', async () => {
        const { net } = await setOf(FOUR);
        const C0 = C(net);
        net.down('workstation');
        await removeOn(net, 'home', 'laptop');
        // Workstation starts while home-server and office-server are off; laptop hides the honest body from it.
        net.silence('laptop', ['exchange']);
        for (const id of ['home', 'office-server']) net.down(id);
        net.restart('workstation');
        await net.run();
        for (const id of ['home', 'office-server']) net.up(id);
        expect(net.v('workstation').mode).toBe('member');
        const before = net.calls.length;
        const bodies = Array.from({ length: 10 }, (_, i) => net.forge('laptop', { parent: C0, removed: ['home'], invited: ['workstation'], made_at: i }));
        await Promise.all(bodies.map(b => net.sendAs('laptop', 'workstation', { type: 'sign', body: b.body, sigs: b.sigs })).concat([net.run()]));
        await net.run();
        const asks = net.calls.slice(before).filter(c => c.from === 'workstation' && c.type === 'exchange');
        expect(asks.length).toBeLessThanOrEqual(3);   // home, office-server, laptop: once
        expect(net.node('workstation').isDropped('laptop')).toBe(true);
    });

    test('property 5, non-interference: whatever the removed laptop sends, the servers that signed are byte for byte the same', async () => {
        const { net } = await setOf(FOUR);
        const C0 = C(net);
        await removeOn(net, 'home', 'laptop');
        const snap = () => ['home', 'office-server', 'workstation'].map(id => JSON.stringify(net.node(id).state()));
        const before = snap();
        const R = net.forge('laptop', { parent: C0, removed: ['home'], invited: ['office-server', 'workstation'], made_at: 0 });
        const cur = net.node('home').state().cur;
        for (const msg of [{ type: 'sign', body: R.body, sigs: R.sigs }, { type: 'tell', chain: [{ body: R.body, sigs: R.sigs }] },
            { type: 'exchange', set_id: cur.body.set_id, state: { body: cur.body, sigs: [], pairs: [], unpairs: [], joins: [], forgets: [] } },
            { type: 'offer', set_id: R.body.set_id, away_last: C0, chain: [] }, { type: 'leave', note: {} }]) {
            await deliver(net, 'laptop', ['home', 'office-server', 'workstation'], msg);
        }
        expect(snap()).toEqual(before);
    });
});
