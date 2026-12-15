// THE REAL rc9 FAILURE MUST BE IMPOSSIBLE (identity step 2). Four servers
// on one port; laptop joined home-server; office-server and workstation were installed
// fresh, each paired from laptop's browser with a link, and each joined
// home-server from its own page; then a "Use this browser" pairing on laptop.
// Afterwards all four must hold the same members and the same devices, in every
// order and with members away and back, and a page on office-server is accepted by
// home-server. Run with fixed seeds and one new seed each run (printed).

import { makeNet } from './simNet.js';

const SEEDS = [1, 2, 3, 7, 11, 42, 99, 1234, Date.now() % 100000];
const ALL = ['home', 'laptop', 'mini', 'studio'];

async function rc9(seed, { off = null, twice = false, order = null } = {}) {
    const net = makeNet({ seed });
    for (const id of ALL) net.add(id);
    net.join('laptop', 'home');
    await net.run();
    // Office-Server and workstation: fresh, each paired from laptop's browser by a link.
    const links = { mini: net.pairDevice('mini', 'Browser on laptop'), studio: net.pairDevice('studio', 'Browser on laptop') };
    const steps = order || ['mini', 'studio'];
    const pages = {};
    for (const id of steps) {
        if (off && off !== id) net.down(off);
        pages[id] = net.join(id, 'home', { approved_by: links[id].rec.key_id });
        await net.run();
        if (twice) {
            let said = null;
            try { net.join(id, 'home'); } catch (e) { said = e.reason; }
            expect(said).toBe('already-member');
        }
        if (off) { net.up(off); net.restart(off); await net.run(); }
    }
    // "Use this browser" on laptop: a pairing like any other, so it reaches all four.
    const here = net.pairDevice('laptop', 'This browser', { how: 'this-computer' });
    await net.run();
    return { net, pages, here, seed };
}

describe('rc9: four servers on one port, joined in the real order', () => {
    test.each(SEEDS)('every server holds the same members and devices (seed %i)', async (seed) => {
        const { net, pages, here } = await rc9(seed);
        const m = net.members('home');
        expect(m).toEqual(ALL.slice().sort());
        for (const id of ALL) {
            expect([id, net.members(id)]).toEqual([id, m]);
            expect([id, net.devices(id)]).toEqual([id, net.devices('home')]);
        }
        // Home-server never lost laptop, the one-press pairing reached everyone, and a page on office-server works on home-server.
        expect(net.works('home', here.key)).toBe(true);
        expect(net.works('studio', here.key)).toBe(true);
        expect(net.works('home', pages.mini.key)).toBe(true);
        expect(net.works('studio', pages.mini.key)).toBe(true);
    });

    test.each([['mini'], ['studio'], ['laptop']])('the same with %s off while the others join, then back', async (off) => {
        const { net } = await rc9(5, { off });
        for (const id of ALL) {
            expect([id, net.members(id)]).toEqual([id, ALL.slice().sort()]);
            expect([id, net.devices(id)]).toEqual([id, net.devices('home')]);
        }
    });

    test('in the other order, with Join pressed twice: nothing changes the second time, and it says so', async () => {
        const { net } = await rc9(8, { twice: true, order: ['studio', 'mini'] });
        for (const id of ALL) expect(net.members(id)).toEqual(ALL.slice().sort());
    });

    test('every way of creating a device goes through one signing function, which asks for a sync', async () => {
        // A link, clarity-pair (a link it makes), an approved request and "Use this browser" all call pairDevice, the one
        // place that signs a pair record (lib/serverSet.js pair, which asks for a sync). The browser that asks a join is
        // signed once by its own server (signOwnPair) and reaches the set inside the join record, which asks for a sync too.
        const fs = await import('fs');
        const read = (f) => fs.readFileSync(new URL(`../../lib/${f}`, import.meta.url), 'utf8');
        const lib = ['authKeys.js', 'joins.js', 'pairRequests.js', 'routes/authKeys.js', 'routes/joins.js', 'routes/fleet.js', 'serverSet.js', 'fleet.js'];
        const calls = (re) => lib.flatMap(f => (read(f).match(re) || []).map(() => f));
        expect(calls(/node\.pair\(/g)).toEqual(['authKeys.js']);
        expect(calls(/signOwnPair\(/g).filter(f => f !== 'serverSet.js')).toEqual(['joins.js']);   // serverSet.js defines it
        const authKeys = read('authKeys.js');
        const body = (n) => authKeys.slice(authKeys.indexOf(`export function ${n}(`)).split(/\nexport /)[0];
        for (const n of ['redeemLink', 'pairThisBrowser']) expect(body(n)).toMatch(/pairDevice\(/);
        expect(read('pairRequests.js')).toMatch(/pairDevice\(\{ device/);
        const set = read('serverSet.js');
        const fn = (n) => { const at = set.indexOf(`function ${n}(`); return set.slice(at, set.indexOf('\n    }\n', at)); };
        expect(fn('pair')).toMatch(/requestSync\(/);
        expect(fn('approveJoin')).toMatch(/requestSync\(/);
    });
});
