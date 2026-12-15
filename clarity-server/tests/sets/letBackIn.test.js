// THE rc26 REAL-MACHINE REPORT (2026-12-05): WORKSTATION had left the group a day before and came back by Join;
// LAPTOP joined too. LAPTOP pressed Leave, and HOME-SERVER's fresh set left WORKSTATION out: it waited, "removed
// from the group on home-server". A server removed on the path and let back in by a person's join stays let in
// in every fresh set after it: only the server that leaves or is removed goes, whoever does it.

import { makeNet } from './simNet.js';
import { removeOn, sorted } from './helpers.js';

const THREE = ['home-server', 'workstation', 'laptop'];

/** HOME-SERVER's group; WORKSTATION joins, then is gone (`prior`), then joins again; LAPTOP (and `more`) join after it. */
async function history(prior, { seed = 1, more = [], before = [] } = {}) {
    const net = makeNet({ seed });
    for (const id of [...THREE, ...before, ...more]) net.add(id);
    for (const id of ['workstation', ...before]) { net.join(id, 'home-server'); await net.run(); }
    if (prior === 'left') { net.node('workstation').leave(); await net.run(); } else await removeOn(net, 'home-server', 'workstation');
    await net.run();
    net.join('workstation', 'home-server'); await net.run();
    for (const id of ['laptop', ...more]) { net.join(id, 'home-server'); await net.run(); }
    const all = sorted(['home-server', 'workstation', 'laptop', ...before, ...more]);
    for (const id of all) expect(net.members(id)).toEqual(all);
    return { net, all };
}

/** Everyone but `gone` is a member of one set with every one of them, none waiting since event `from`; `gone` is out. */
function onlyGone(net, all, gone, mode, from) {
    const stay = all.filter(id => id !== gone);
    const set = net.v(stay[0]).set_id;
    for (const id of stay) {
        expect(net.v(id).mode).toBe('member');
        expect(net.v(id).set_id).toBe(set);
        expect(net.members(id)).toEqual(stay);
    }
    expect(net.v(gone).mode).toBe(mode);
    expect(net.events.slice(from).some(e => stay.includes(e.at) && e.event === 'set-waiting')).toBe(false);
}

const leave = async (net, id) => { net.node(id).leave(); await net.run(); };

describe.each(['left', 'removed'])('WORKSTATION %s before and came back by Join', (prior) => {
    test.each([1, 2, 3])('LAPTOP leaves: WORKSTATION stays a member everywhere (rc26; seed %i)', async (seed) => {
        const { net, all } = await history(prior, { seed });
        const at = net.events.length;
        await leave(net, 'laptop');
        onlyGone(net, all, 'laptop', 'alone', at);
    });

    test('WORKSTATION itself leaves: HOME-SERVER and LAPTOP stay', async () => {
        const { net, all } = await history(prior);
        const at = net.events.length;
        await leave(net, 'workstation');
        onlyGone(net, all, 'workstation', 'alone', at);
    });

    test('HOME-SERVER leaves: WORKSTATION and LAPTOP stay', async () => {
        const { net, all } = await history(prior);
        const at = net.events.length;
        await leave(net, 'home-server');
        onlyGone(net, all, 'home-server', 'alone', at);
    });

    test('Remove instead of Leave, pressed on HOME-SERVER', async () => {
        const { net, all } = await history(prior);
        const at = net.events.length;
        await removeOn(net, 'home-server', 'laptop');
        onlyGone(net, all, 'laptop', 'waiting', at);
    });

    test('Remove pressed on WORKSTATION, the server let back in: its fresh set is honoured', async () => {
        const { net, all } = await history(prior);
        const at = net.events.length;
        await removeOn(net, 'workstation', 'laptop');
        onlyGone(net, all, 'laptop', 'waiting', at);
    });

    test('a member that heard the join from another: two removals in a row, WORKSTATION stays in both', async () => {
        const { net } = await history(prior, { before: ['office-server'], more: ['server-4'] });
        let at = net.events.length;
        await leave(net, 'laptop');
        onlyGone(net, sorted(['home-server', 'workstation', 'laptop', 'office-server', 'server-4']), 'laptop', 'alone', at);
        at = net.events.length;
        await removeOn(net, 'office-server', 'server-4');
        onlyGone(net, sorted(['home-server', 'workstation', 'office-server', 'server-4']), 'server-4', 'waiting', at);
    });
});

test('a server removed again after it came back is out again', async () => {
    const { net, all } = await history('removed');
    let at = net.events.length;
    await removeOn(net, 'home-server', 'workstation');
    onlyGone(net, all, 'workstation', 'waiting', at);
    at = net.events.length;
    await leave(net, 'laptop');
    onlyGone(net, ['home-server', 'laptop'], 'laptop', 'alone', at);
    expect(net.v('home-server').members.size).toBe(1);
});
