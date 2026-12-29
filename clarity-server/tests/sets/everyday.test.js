// EVERYDAY HISTORIES OF A GROUP OF SERVERS: what really happens to five linked
// servers, each written out by name. After each, every server that is on holds
// the same members and the same devices, and nobody is left out without a word.
// The same every run: messages arrive in one of three fixed orders. Something
// new that people do with a group gets its own line here.

import { makeNet } from './simNet.js';

const ALL = ['home', 'laptop', 'mini', 'studio', 'tower'];

/** Five servers, each joined on home. */
async function group(seed) {
    const net = makeNet({ seed });
    for (const id of ALL) net.add(id);
    for (const id of ALL.slice(1)) { net.join(id, 'home'); await net.run(); }
    return net;
}
const off = (net, ...ids) => ids.forEach(net.down);
/** On again: started from what it saved, as after sleep, an update or a restart of the computer. */
async function on(net, ...ids) { for (const id of ids) net.restart(id); await net.run(); }
async function remove(net, by, target) {
    let finish; const pressed = new Promise(r => { finish = r; });
    const done = net.node(by).remove({ targets: [target], finish: pressed });
    await net.run(); finish(); await net.run();
    await done;
}

const HISTORIES = {
    'one is off overnight and comes back in the morning': async (net) => {
        off(net, 'laptop'); await net.run(); await on(net, 'laptop');
        return { members: ALL };
    },
    'all are updated, one after another': async (net) => {
        for (const id of ALL) { off(net, id); await net.run(); await on(net, id); }
        return { members: ALL };
    },
    'the power goes: all are off, and come back together': async (net) => {
        off(net, ...ALL); await on(net, ...ALL);
        return { members: ALL };
    },
    'the network between two drops and comes back': async (net) => {
        net.cut('home', 'laptop');
        const phone = net.pairDevice('laptop'); await net.run();
        net.mend('home', 'laptop'); await on(net, 'laptop');
        return { members: ALL, works: [phone] };
    },
    'a phone is paired while one is off': async (net) => {
        off(net, 'studio');
        const phone = net.pairDevice('home'); await net.run(); await on(net, 'studio');
        return { members: ALL, works: [phone] };
    },
    'a phone is removed while one is off': async (net) => {
        const phone = net.pairDevice('home'); await net.run();
        off(net, 'studio'); net.node('home').unpair(phone.rec.key_hash); await net.run(); await on(net, 'studio');
        return { members: ALL, refused: [phone] };
    },
    'a server is removed with all of them on': async (net) => {
        await remove(net, 'home', 'tower');
        return { members: ALL.filter(id => id !== 'tower') };
    },
    'a server is removed while another is off, which is approved when it is back': async (net) => {
        off(net, 'laptop'); await remove(net, 'home', 'tower'); await on(net, 'laptop');
        for (const id of net.away('home')) { const p = net.node('home').approve(id); await net.run(); await p; }
        return { members: ALL.filter(id => id !== 'tower') };
    },
    'a server leaves, and joins again later': async (net) => {
        net.node('mini').leave(); await net.run();
        net.join('mini', 'home'); await net.run();
        return { members: ALL };
    },
    'a server is removed, and joins again later': async (net) => {
        await remove(net, 'home', 'mini');
        net.join('mini', 'home'); await net.run();
        return { members: ALL };
    },
    'a computer is set up anew: the old server is removed, the new one joins': async (net) => {
        off(net, 'tower'); await remove(net, 'home', 'tower');
        net.add('tower-new'); net.join('tower-new', 'home'); await net.run();
        return { members: [...ALL.filter(id => id !== 'tower'), 'tower-new'] };
    },
    'a new server joins while one is off': async (net) => {
        off(net, 'laptop'); net.add('new'); net.join('new', 'home'); await net.run(); await on(net, 'laptop');
        return { members: [...ALL, 'new'] };
    },
};

describe('everyday histories of a group of servers', () => {
    const cases = Object.keys(HISTORIES).flatMap(name => [1, 2, 3].map(order => [name, order]));
    test.each(cases)('%s (order %i)', async (name, order) => {
        const net = await group(order);
        const { members, works = [], refused = [] } = await HISTORIES[name](net);
        for (const id of members) {
            expect([id, net.members(id)]).toEqual([id, [...members].sort()]);
            expect([id, net.devices(id)]).toEqual([id, net.devices(members[0])]);
            for (const p of works) expect([id, net.works(id, p.key)]).toEqual([id, true]);
            for (const p of refused) expect([id, net.works(id, p.key)]).toEqual([id, false]);
        }
    });
});
