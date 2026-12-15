// THE SET, WIRED IN (identity step 2): four servers in one test process,
// each with its OWN copy of every module (jest.resetModules), its real key
// check (lib/auth.js), its real set and list routes (lib/routes/fleet.js) and
// its real way out (lib/fleet.js sendToPeer), wired to each other by a fake
// fetch that lands in the other server's app. No socket, no port.
//
// What this protects, through the real code paths rather than the module alone:
//   - rc9's order: laptop joins home-server; office-server and workstation each pair a
//     device from laptop's browser and join home-server; then a "Use this
//     browser" pairing on laptop - all four hold the same members and devices,
//     and a key from office-server's join works on home-server;
//   - a removal pressed on home-server, through the route and the two rounds:
//     the removed server's devices stop everywhere, and it is told;
//   - "Finish without the others" with one server off, and one Approve
//     bringing it back once it is on;
//   - the call counts stay inside the design's bounds.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import crypto from 'crypto';
import { fetchInto } from '../fixtures/callApp.js';
import { peer, browserOf } from '../fixtures/peers.js';

const IDS = ['home', 'laptop', 'mini', 'studio'];
const PEERS = Object.fromEntries(IDS.map(id => [id, peer(id, { server_name: id.toUpperCase(), addresses: [`http://${id}:3001`] })]));
let servers, calls, off;
const saved = {};

function wire(from) {
    const into = fetchInto((url) => (off.has(new URL(url).hostname) ? null : servers[new URL(url).hostname]?.app), { raw: true });
    return (url, init) => { calls.push({ from, to: new URL(url).hostname, path: new URL(url).pathname }); return into(url, init); };
}

/** One server, its own copy of every module, locked, alone, with nothing paired. */
async function server(id) {
    jest.resetModules();
    process.env.CLARITY_SERVER_ID = id;
    process.env.SERVER_NAME = id.toUpperCase();
    const { initServerIdentity } = await import('../../lib/serverIdentity.js');
    initServerIdentity({ port: 3001 });
    const { initUsage } = await import('../../lib/keyUsage.js');
    const { initAccess } = await import('../../lib/access.js');
    const { createAuthMiddleware, takesPartInSet, bodyReaders } = await import('../../lib/auth.js');
    const keys = await import('../../lib/authKeys.js');
    const fleet = await import('../../lib/fleet.js');
    const { default: fleetRouter } = await import('../../lib/routes/fleet.js');
    initUsage(null);
    const heard = [];
    const { initControlLog } = await import('../../lib/controlLog.js');
    initControlLog({ server_id: id, broadcast: (event, payload) => heard.push({ event, payload }) });   // what pages hear from the control log
    initAccess({ start: { locked: true, access: { keys: [], identity: PEERS[id].identity } }, server_id: id, server_name: id.toUpperCase(), broadcast: (event, payload) => heard.push({ event, payload }) });
    fleet.initFleet({
        selfId: id, selfName: id.toUpperCase(), selfRole: 'prod', selfAddresses: [`http://${id}:3001`],
        inSet: () => takesPartInSet(), identity: () => keys.ownIdentity(), nextCount: () => keys.nextCounter(), requestCount: () => keys.requestCount(),
        members: () => keys.activeMembers(), away: () => keys.awayServers(), wasMember: (s) => !!keys.setNode().isDropped(s),
        syncSet: () => keys.setNode().requestSync(), fetchFn: wire(id)
    });
    keys.setPeerSend(fleet.sendToPeer);
    const app = express();
    app.use(createAuthMiddleware());
    app.use(bodyReaders());   // as lib/server.js: each body read from its bytes, a signed one checked against its signature
    app.use(fleetRouter);
    return { app, fleet, keys, heard, node: () => keys.setNode() };
}

const settle = async () => { for (let i = 0; i < 60; i++) await new Promise(r => setImmediate(r)); };
/** A person presses Join on `joiner`'s page and a device of `approver` approves: the join record, the answer, taken. */
function join(joiner, approver, approved_by = null) {
    const key = crypto.randomBytes(32).toString('base64url');
    const browser = servers[joiner].node().signOwnPair({ key_id: `k-${crypto.randomBytes(5).toString('hex')}`, key_name: `Browser on ${joiner}`, key_hash: hashOf(key), key_kind: 'browser', paired_how: 'join', paired_by: null });
    const answer = servers[approver].node().approveJoin({ ...PEERS[joiner].member, browser }, { approved_by });
    servers[joiner].node().adoptJoin(JSON.parse(JSON.stringify(answer)), { browser, via: { server_id: approver, address: `http://${approver}:3001` } });   // as lib/joins.js finish does
    return key;
}
let hashOf;
const devices = (id) => servers[id].keys.activeRecords().map(r => r.key_hash).sort();
const members = (id) => servers[id].keys.activeMembers().map(m => m.server_id).concat(id).sort();
const works = (id, key) => !!servers[id].keys.identify(key);

beforeEach(async () => {
    for (const n of ['CLARITY_SERVER_ID', 'SERVER_ID', 'SERVER_NAME']) saved[n] = process.env[n];
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    servers = {}; calls = []; off = new Set();
    for (const id of IDS) servers[id] = await server(id);
    ({ hashKey: hashOf } = await import('../../lib/keyStore.js'));
});
afterEach(() => {
    for (const [n, v] of Object.entries(saved)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
    jest.restoreAllMocks();
});

async function rc9() {
    const keys = {};
    keys.laptop = join('laptop', 'home');
    await settle();
    // Office-Server and workstation: fresh, each paired from laptop's browser with a link, then joined from its own page.
    const link = (id) => servers[id].keys.pairDevice({ device: { device_id: 'laptop-edge', device_name: 'Laptop Edge' }, name: 'Laptop Edge', paired_how: 'link', paired_by: null });
    const viaLaptop = { mini: link('mini'), studio: link('studio') };
    keys.mini = join('mini', 'home', viaLaptop.mini.key_id);
    await settle();
    keys.studio = join('studio', 'home', viaLaptop.studio.key_id);
    await settle();
    // "Use this browser" on laptop.
    keys.viaMini = viaLaptop.mini.key;
    keys.viaStudio = viaLaptop.studio.key;
    keys.here = servers.laptop.keys.pairThisBrowser({ device_id: 'laptop-here', device_name: 'This browser' }).key;
    await settle();
    for (const id of IDS) await servers[id].fleet.requestSync('a client connected');
    await settle();
    return keys;
}

describe('the set through the real routes', () => {
    it('rc9: all four hold the same members and devices, the one-press pairing reached all, and a page on office-server works on home-server', async () => {
        const keys = await rc9();
        for (const id of IDS) {
            expect([id, members(id)]).toEqual([id, IDS.slice().sort()]);
            expect([id, devices(id)]).toEqual([id, devices('home')]);
        }
        expect(works('home', keys.mini)).toBe(true);
        expect(works('studio', keys.here)).toBe(true);
        expect(works('mini', keys.laptop)).toBe(true);
        // Only the set's two routes were used between servers; no call went to an address nobody answers.
        expect([...new Set(calls.map(c => c.path))].sort()).toEqual(['/api/fleet/sync']);
    });

    it('a removal pressed on home-server: two rounds through the routes; laptop\'s devices stop on every server, and laptop is told', async () => {
        const keys = await rc9();
        const before = calls.length;
        const out = await servers.home.keys.startRemoval({ server_ids: ['laptop'] });
        await settle();
        expect(out.signed.sort()).toEqual(['home', 'mini', 'studio']);
        for (const id of ['home', 'mini', 'studio']) {
            expect([id, members(id)]).toEqual([id, ['home', 'mini', 'studio']]);
            expect([id, works(id, keys.laptop), works(id, keys.here)]).toEqual([id, false, false]);
            expect(works(id, keys.mini)).toBe(true);
        }
        expect(servers.laptop.node().view().mode).toBe('waiting');
        expect(servers.home.heard.some(h => h.event === 'set-progress' && h.payload.step === 'done')).toBe(true);
        expect(servers.mini.heard.some(h => h.event === 'set-changed' && h.payload.here === false)).toBe(true);
        // Flood bounds: about 10 calls for four servers, once (round 1, round 2, the asks, the tell, the syncs).
        expect(calls.length - before).toBeLessThanOrEqual(40);
    });

    it('one server off: "Finish without the others", it needs to rejoin on every page, and one Approve brings it back when it is on', async () => {
        const keys = await rc9();
        off.add('studio');
        const pressed = servers.home.keys.startRemoval({ server_ids: ['laptop'] });
        await settle();
        servers.home.keys.finishRemoval();
        await pressed;
        await settle();
        expect(servers.mini.keys.awayServers().map(a => a.server_id)).toEqual(['studio']);
        expect(servers.home.fleet.listFleet().find(e => e.server_id === 'studio')).toMatchObject({ rejoin: true });
        off.delete('studio');
        servers.studio.node().start();
        await settle();
        // rc16 item 7: studio, off for the removal, reaches the others first, by its own server-list share.
        expect(servers.studio.fleet.fleetSyncProblems ? Object.values(servers.studio.fleet.fleetSyncProblems()).filter(p => /HTTP 400/.test(p)) : []).toEqual([]);
        expect(servers.studio.node().view().mode).toBe('waiting');
        expect(servers.studio.heard.some(h => h.event === 'set-waiting')).toBe(true);
        expect(works('studio', keys.laptop)).toBe(false);
        const back = await servers.mini.keys.approveServer('studio');
        await settle();
        expect(back.state).toBe('back');
        for (const id of ['home', 'mini', 'studio']) expect([id, members(id)]).toEqual([id, ['home', 'mini', 'studio']]);
        expect(devices('studio')).toEqual(devices('home'));
    });

    it('H1 through the real routes: malformed set messages from a member are answered, and the server keeps working', async () => {
        const keys = await rc9();
        const home = servers.mini.keys.activeMembers().find(m => m.server_id === 'home');
        for (const msg of [{ type: 'exchange', siblings: 5, state: 'x' }, { type: 'sign', body: 7, sigs: 'x' }, { type: 'tell', chain: { a: 1 } }, { type: 'offer', chain: 3 },
            { type: 'welcome', state: [], siblings: 'x' }, { type: 'leave', note: 9 }, { type: 'nonsense' }]) {
            const answer = await servers.mini.fleet.sendToPeer(home, msg);
            expect([msg.type, answer === null || typeof answer === 'object']).toEqual([msg.type, true]);
        }
        await servers.mini.fleet.requestSync('after the junk');
        await settle();
        expect(members('home')).toEqual(IDS.slice().sort());
        expect(works('home', keys.mini)).toBe(true);
    });

    it('rc15 item 3: group traffic between members never raises the keyless warning, and a join approved here is said once, by the approve dialog', async () => {
        await rc9();
        await servers.home.keys.startRemoval({ server_ids: ['laptop'] });
        await settle();
        for (const id of IDS) expect([id, servers[id].heard.filter(h => h.event === 'control-by-unknown').map(h => h.payload.action)]).toEqual([id, []]);
        // home approved every join here: no "added" sentence on home for them (the approve dialog says "Approved ...").
        expect(servers.home.heard.filter(h => h.event === 'member-merged')).toEqual([]);
        // Elsewhere a server another member let in is said, as joined the group.
        expect(servers.mini.heard.some(h => h.event === 'member-merged' && h.payload.member_server_id === 'studio')).toBe(true);
    });

    it('rc15 items 1 and 6: devices a server paired before it joined come in with it, and work on every member, as do the joining browsers', async () => {
        const keys = await rc9();
        for (const id of IDS) for (const k of ['viaMini', 'viaStudio', 'mini', 'studio', 'laptop', 'here']) expect([id, k, works(id, keys[k])]).toEqual([id, k, true]);
    });

    it('rc16 item 1: A first, then B, C and D join A in turn, each with a device of its own - with no later sync, every device works on every member, D and A both ways', async () => {
        const own = {};
        for (const id of IDS) own[id] = servers[id].keys.pairDevice({ device: { device_id: `own-${id}`, device_name: `Edge on ${id}` }, name: `Edge on ${id}`, paired_how: 'link', paired_by: null }).key;
        const browsers = {};
        for (const id of ['laptop', 'mini', 'studio']) { browsers[id] = join(id, 'home'); await settle(); }
        const bad = [];
        for (const at of IDS) for (const [what, key] of [...Object.entries(own).map(([k, v]) => [`own:${k}`, v]), ...Object.entries(browsers).map(([k, v]) => [`browser:${k}`, v])]) if (!works(at, key)) bad.push(`${what} on ${at}`);
        expect(bad).toEqual([]);
    });
});
