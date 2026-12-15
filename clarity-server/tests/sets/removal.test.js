// REMOVING A SERVER STARTS A FRESH SET (identity step 2): the honest
// paths - all on, one off then Approve, Approve while off, two removals in a
// row, Remove on an away row, Finish without the others, acts during a removal,
// leaving, and joining two sets again. Each names the design case it covers.

import { setOf, removeOn, sorted } from './helpers.js';
import { makeIdentity } from '../../lib/serverKeys.js';

const FOUR = ['home', 'laptop', 'mini', 'studio'];

describe('removing with everyone on', () => {
    test('three move with no approval; the removed one knows; its devices stop on the other three', async () => {
        const { net, phone, browsers } = await setOf(FOUR);
        const r = await removeOn(net, 'home', 'laptop');
        expect(sorted(r.signed)).toEqual(['home', 'mini', 'studio']);
        for (const id of ['home', 'mini', 'studio']) {
            expect(net.v(id).set_id).toBe(r.set_id);
            expect(net.members(id)).toEqual(['home', 'mini', 'studio']);
            expect(net.works(id, phone.laptop.key)).toBe(false);
            expect(net.works(id, browsers.laptop.key)).toBe(false);
            expect(net.works(id, phone.mini.key)).toBe(true);
        }
        expect(net.v('laptop').mode).toBe('waiting');
        expect(net.v('laptop').removed_by?.body.made_by).toBe('home');
        // Laptop is refused from the headers' answer: told, nothing taken from it.
        expect(net.node('home').isDropped('laptop')).toBe(true);
        expect(net.events.some(e => e.at === 'home' && e.event === 'set-changed' && e.payload.here)).toBe(true);
        expect(net.events.some(e => e.at === 'mini' && e.event === 'set-changed' && !e.payload.here)).toBe(true);
    });

    test('the device doing the removing stays, visibly, as the remover\'s own', async () => {
        const { net, browsers } = await setOf(FOUR);
        const mine = net.v('home').devices.find(d => d.key_hash === browsers.laptop.browser.key_hash);
        await removeOn(net, 'home', 'laptop', { by_key: mine.key_id });
        const kept = net.v('mini').devices.find(d => d.key_hash === browsers.laptop.browser.key_hash);
        expect(kept.owner).toBe('home');
        expect(kept.paired_how).toBe('remover');
    });

    test('a ticked device stops on every server, including a copy of its key another server signed (H2 first review, M1)', async () => {
        const { net, phone } = await setOf(FOUR);
        // Office-Server holds its own record of the same key (a copy under another id).
        net.node('mini').pair({ key_id: 'k-copyofkey1', key_name: 'copy', key_hash: phone.laptop.rec.key_hash, paired_how: 'link' });
        await net.run();
        await removeOn(net, 'home', 'studio', { drop: [phone.laptop.rec.key_hash] });
        for (const id of ['home', 'laptop', 'mini']) expect(net.works(id, phone.laptop.key)).toBe(false);
    });
});

describe('a member that was off needs one press', () => {
    test('remove with one off, then Approve: it says it needs to rejoin, one press brings it back, all agree', async () => {
        const { net, phone } = await setOf(FOUR);
        net.down('studio');
        const r = await removeOn(net, 'home', 'laptop');
        expect(r.away).toEqual(['STUDIO']);
        expect(net.away('mini')).toEqual(['studio']);
        // Workstation comes on: its start sync hears it, it drops laptop and waits.
        net.restart('studio');
        await net.run();
        expect(net.v('studio').mode).toBe('waiting');
        expect(net.works('studio', phone.laptop.key)).toBe(false);
        expect(net.works('studio', phone.studio.key)).toBe(true);
        expect(net.works('studio', phone.home.key)).toBe(false);   // alone: its own devices only
        // Approve signs nothing before workstation answers (H3).
        const joinsBefore = Object.keys(net.node('mini').state().cur.joins).length;
        const p = net.node('mini').approve('studio');
        expect(Object.keys(net.node('mini').state().cur.joins).length).toBe(joinsBefore);
        let out; p.then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
        for (const id of ['home', 'mini', 'studio']) {
            expect(net.members(id)).toEqual(['home', 'mini', 'studio']);
            expect(net.devices(id)).toEqual(net.devices('home'));
            expect(net.away(id)).toEqual([]);
        }
        expect(net.works('home', phone.studio.key)).toBe(true);
    });

    // Properties seed 928978: Approve pressed on two members at once. Both offers name the same body. home's welcome
    // arrives after mini's offer; mini has heard home's join by then, so it sends no welcome of its own. home's
    // welcome must still be taken, or studio waits for ever while every member lists it.
    test('Approve on two members at once: the first offerer\'s welcome is taken after the second offer', async () => {
        const { net } = await setOf(FOUR);
        net.down('studio');
        await removeOn(net, 'home', 'laptop');
        net.restart('studio');
        await net.run();
        expect(net.v('studio').mode).toBe('waiting');
        const studio = net.node('studio');
        const handle = studio.handle;
        const held = [];
        studio.handle = (from, msg) => (['offer', 'welcome'].includes(msg?.type) ? new Promise(res => held.push({ from, msg, res })) : handle(from, msg));
        // A held call counts as in flight: while any is held, a run stops after a few thousand steps, not 20000.
        const settle = () => net.run({ limit: 3000 });
        const release = async (from, type) => { const i = held.findIndex(h => h.from === from && h.msg.type === type); const [h] = held.splice(i, 1); const p = handle(h.from, h.msg); await settle(); h.res(await p); await settle(); };
        const ps = ['home', 'mini'].map(id => net.node(id).approve('studio'));
        await settle();
        await release('home', 'offer');                     // home signs its join and sends its welcome (held)
        net.node('home').requestSync();
        await settle();                                     // mini hears home's join: studio is a member there now
        await release('mini', 'offer');                     // mini's offer, answered after home's: mini sends no welcome
        await release('home', 'welcome');
        await Promise.all(ps);
        for (const id of ['home', 'mini', 'studio']) expect([id, net.v(id).mode, net.members(id)]).toEqual([id, 'member', ['home', 'mini', 'studio']]);
    });

    test('Approve while it is still off: an unsigned mark; it comes back when it next calls, by itself', async () => {
        const { net } = await setOf(FOUR);
        net.down('studio');
        await removeOn(net, 'home', 'laptop');
        const p = net.node('home').approve('studio');
        let out; p.then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('marked');
        expect(Object.values(net.node('home').state().cur.joins).some(j => j.server_id === 'studio')).toBe(false);
        net.restart('studio');
        await net.run();
        for (const id of ['home', 'mini', 'studio']) expect(net.members(id)).toEqual(['home', 'mini', 'studio']);
    });

    test('two removals in a row with one server away throughout: its row stays, and it can still be shown the path (H2)', async () => {
        const ids = ['home', 'laptop', 'mini', 'studio', 'tower'];
        const { net } = await setOf(ids);
        net.down('studio');
        await removeOn(net, 'home', 'laptop');
        await removeOn(net, 'home', 'mini');
        expect(net.away('home')).toEqual(['studio']);
        expect(net.away('tower')).toEqual(['studio']);
        net.restart('studio');
        await net.run();
        expect(net.v('studio').mode).toBe('waiting');
        let out; net.node('tower').approve('studio').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
        for (const id of ['home', 'studio', 'tower']) expect(net.members(id)).toEqual(['home', 'studio', 'tower']);
    });

    test('a stolen server that is away: Remove on its row stops its devices, and it is never offered Approve again (H4)', async () => {
        const { net, phone } = await setOf(FOUR);
        net.down('studio');
        await removeOn(net, 'home', 'laptop');
        expect(net.works('mini', phone.studio.key)).toBe(true);   // away servers' devices carry over
        net.node('mini').forget('studio', { drop: [phone.studio.rec.key_hash] });
        await net.run();
        for (const id of ['home', 'mini']) {
            expect(net.away(id)).toEqual([]);
            expect(net.works(id, phone.studio.key)).toBe(false);
        }
        net.restart('studio');
        await net.run();
        expect(net.v('studio').mode).toBe('waiting');
        await expect(net.node('home').approve('studio')).rejects.toThrow(/does not need to rejoin/);
    });
});

describe('a Remove always finishes (H5)', () => {
    test('one member takes the body and never answers: Finish without the others ends the wait; it shows as needs to rejoin', async () => {
        const { net } = await setOf(FOUR);
        net.silence('studio');
        let finish; const pressed = new Promise(r => { finish = r; });
        const p = net.node('home').remove({ targets: ['laptop'], finish: pressed });
        let out; p.then(x => { out = x; });
        await net.run();
        expect(out).toBeUndefined();   // still waiting for workstation
        finish();
        await net.run();
        expect(out.away).toEqual(['STUDIO']);   // the removal finished; workstation may still sign later, by any path
    });
});

describe('acts during a removal survive (H6, property 9)', () => {
    test('an unpairing made on a member between round 1 and its signing stays unpaired', async () => {
        const { net, phone } = await setOf(FOUR);
        // Office-Server unpairs studio's phone while home-server's round 2 is on its way.
        const p = net.node('home').remove({ targets: ['laptop'] });
        // Deliver round 1 only, then unpair on office-server.
        for (let i = 0; i < 6 && net.queue.length; i++) { const item = net.queue.find(q => q.kind === 'call' && q.msg?.type === 'exchange'); if (!item) break; net.queue.splice(net.queue.indexOf(item), 1); await (async () => { const t = net.nodes.get(item.to).node; const ans = await t.handle(item.from, item.msg); item.resolve(JSON.parse(JSON.stringify(ans))); })(); }
        net.node('mini').unpair(phone.studio.rec.key_hash);
        await net.run();
        await p;
        for (const id of ['home', 'mini', 'studio']) expect(net.works(id, phone.studio.key)).toBe(false);
    });
});

describe('leaving', () => {
    test('leave with all on: the leaver works alone with its own devices; the others start a fresh set without it, never contacting it', async () => {
        const { net, phone } = await setOf(FOUR);
        let told; net.node('laptop').leave().then(x => { told = x; });
        await net.run();
        expect(told.told).toBeTruthy();
        expect(net.v('laptop').mode).toBe('alone');
        expect(net.works('laptop', phone.laptop.key)).toBe(true);
        expect(net.works('laptop', phone.home.key)).toBe(false);
        for (const id of ['home', 'mini', 'studio']) {
            expect(net.members(id)).toEqual(['home', 'mini', 'studio']);
            expect(net.works(id, phone.laptop.key)).toBe(false);
        }
        const madeFor = net.v('home').held.get(net.node('home').state().cur.hash).body;
        expect(madeFor.removed[0].how).toBe('left');
    });

    test('leave with nobody answering, then two members call: one set in the end (Rule F)', async () => {
        const { net } = await setOf(FOUR);
        for (const id of ['home', 'mini', 'studio']) net.down(id);
        let told; net.node('laptop').leave().then(x => { told = x; });
        await net.run();
        expect(told.told).toBe(null);
        for (const id of ['home', 'mini', 'studio']) net.up(id);
        net.node('home').requestSync();
        net.node('mini').requestSync();
        await net.run();
        const set = net.v('home').set_id;
        for (const id of ['home', 'mini', 'studio']) {
            expect(net.v(id).set_id).toBe(set);
            expect(net.members(id)).toEqual(['home', 'mini', 'studio']);
        }
    });
});

describe('two sets after a mutual removal are joined by a person', () => {
    test('an unpairing made on the joining side is still in force (M-N2, F final check)', async () => {
        const { net, phone } = await setOf(FOUR);
        // Home-server removes laptop while laptop removes home-server: cut apart, each with one signer.
        net.cut('home', 'laptop'); net.cut('home', 'studio'); net.cut('mini', 'laptop'); net.cut('mini', 'studio');
        await Promise.all([removeOn(net, 'home', 'laptop'), removeOn(net, 'laptop', 'home')]);
        expect(net.v('home').set_id).not.toBe(net.v('laptop').set_id);
        // On laptop's side, studio's phone was unpaired.
        net.node('studio').unpair(phone.mini.rec.key_hash);
        await net.run();
        for (const pair of [['home', 'laptop'], ['home', 'studio'], ['mini', 'laptop'], ['mini', 'studio']]) net.mend(...pair);
        // A person joins workstation to home-server's set.
        net.join('studio', 'home');
        await net.run();
        expect(net.works('home', phone.mini.key)).toBe(false);
        expect(net.works('studio', phone.studio.key)).toBe(true);
    });
});

describe('a Join of a server that is away (L1)', () => {
    test('under another key (a reinstall) the join check says it replaces the old key; with its own key, or a server never in the set, it does not', async () => {
        const { net } = await setOf(['home-server', 'workstation', 'laptop', 'office-server'], { phones: false });
        net.down('laptop');
        await removeOn(net, 'home-server', 'office-server');
        expect(net.away('home-server')).toEqual(['laptop']);
        net.add('server-4');
        const joiner = (id, public_key = net.nodes.get(id).identity.public_key) => ({ server_id: id, public_key, server_name: id.toUpperCase(), addresses: [], browser: null });
        const check = (j) => net.node('home-server').joinCheck(j).replaces_key;
        expect(check(joiner('laptop', makeIdentity().public_key))).toBe(true);
        expect(check(joiner('laptop'))).toBe(false);
        expect(check(joiner('server-4'))).toBe(false);
    });
});
