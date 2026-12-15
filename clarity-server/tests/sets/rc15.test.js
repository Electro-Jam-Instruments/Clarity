// WHAT THE rc14 REAL-MACHINE TEST FOUND (four locked servers on 3009: home-server, office-server,
// laptop, workstation), as in-process tests. Each names the item.

import { makeNet } from './simNet.js';
import { removeOn } from './helpers.js';

const sorted = (a) => [...a].sort();

describe('item 1: a joining server brings its paired devices into the group (Brett, option 1)', () => {
    test('office-server, home-server, workstation and the laptop each pair devices alone, then join office-server: every device and every joining browser works on every member', async () => {
        const net = makeNet({ seed: 14 });
        const ids = ['office-server', 'home-server', 'workstation', 'laptop'];
        for (const id of ids) net.add(id);
        const own = {};
        for (const id of ids) own[id] = [net.pairDevice(id, `Edge on ${id}`), net.pairDevice(id, `Phone on ${id}`)];
        await net.run();
        const browsers = {};
        for (const id of ['workstation', 'home-server', 'laptop']) { browsers[id] = net.join(id, 'office-server'); await net.run(); }
        // And one more pairing on a member after the joins.
        own.after = [net.pairDevice('home-server', 'Tablet')];
        await net.run();
        for (const id of ids) net.node(id).requestSync();
        await net.run();
        const keys = [...Object.values(own).flat(), ...Object.values(browsers)].map(x => x.key);
        for (const id of ids) {
            expect([id, net.members(id)]).toEqual([id, sorted(ids)]);
            for (const k of keys) expect([id, net.works(id, k)]).toEqual([id, true]);
            expect(net.devices(id)).toEqual(net.devices('office-server'));
        }
    });

    test('a joining server\'s devices stay its own: removing it later stops them everywhere (F-1 kept)', async () => {
        const net = makeNet({ seed: 15 });
        for (const id of ['office-server', 'home-server', 'mini']) net.add(id);
        const phone = net.pairDevice('home-server', 'Phone on home-server');
        net.join('mini', 'office-server');
        await net.run();
        net.join('home-server', 'office-server');
        await net.run();
        expect(net.works('mini', phone.key)).toBe(true);
        await removeOn(net, 'office-server', 'home-server');
        for (const id of ['office-server', 'mini']) expect([id, net.works(id, phone.key)]).toEqual([id, false]);
    });
});

describe('item 2: a member that comes back on an old record learns its group changed, waits, and one Approve brings it back', () => {
    test.each([['plain', false], ['a server joined while it was off', true]])('%s: workstation waits, every member shows it needs to rejoin, Approve, and "back in the group"', async (_, joinedWhileOff) => {
        const net = makeNet({ seed: 7 });
        for (const id of ['office-server', 'home-server', 'edm', 'workstation', 'laptop']) net.add(id);
        for (const id of ['workstation', 'home-server', 'edm']) { net.join(id, 'office-server'); await net.run(); }
        net.down('workstation');
        if (joinedWhileOff) { net.join('laptop', 'office-server'); await net.run(); }
        await removeOn(net, 'office-server', 'edm', { finish: Promise.resolve() });
        net.restart('workstation');
        await net.run();
        const v = net.v('workstation');
        expect(v.mode).toBe('waiting');
        expect(v.resolution.R.map(X => X.body.made_by)).toEqual(['office-server']);   // it holds and checked the body that closed its group
        expect(v.dropped.has('edm')).toBe(true);
        for (const id of ['office-server', 'home-server']) expect([id, net.away(id)]).toEqual([id, ['workstation']]);
        let out; net.node('home-server').approve('workstation').then(x => { out = x; });
        await net.run();
        expect(out.state).toBe('back');
        expect(net.events.some(e => e.at === 'workstation' && e.event === 'set-rejoined')).toBe(true);
        const members = sorted(['office-server', 'home-server', 'workstation', ...(joinedWhileOff ? ['laptop'] : [])]);
        for (const id of members) expect([id, net.members(id)]).toEqual([id, members]);
    });
});

describe('item 4: a member that stays in its group is never told it is alone', () => {
    test('while home-server joins office-server, every "changed" event workstation and office-server hear says they are members', async () => {
        const net = makeNet({ seed: 4 });
        for (const id of ['office-server', 'workstation', 'home-server']) net.add(id);
        net.join('workstation', 'office-server');
        await net.run();
        const from = net.events.length;
        net.join('home-server', 'office-server');
        await net.run();
        const changed = net.events.slice(from).filter(e => e.event === 'changed' && ['office-server', 'workstation'].includes(e.at));
        expect(changed.length).toBeGreaterThan(0);
        expect(changed.map(e => [e.at, e.payload.mode])).toEqual(changed.map(e => [e.at, 'member']));
    });
});

