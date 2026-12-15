// clarity-server/tests/lib/fleetRealChange.test.js
//
// A CHANGE MEANS A REAL CHANGE (the flood of 2026-11-21). Every 'fleet-changed'
// sends every page to read every server's list, so one sent for nothing is
// load for nothing - and one sent in a loop is a flood. Fakes only, no network.
//
// What this protects:
//   - A SERVER'S OWN ADDRESSES ARE NOT ASKED OVER THE NETWORK: the addresses it
//     listens on are stated as they are, however slow or unreachable they are
//     from itself, and a repeat with nothing changed makes no change and no
//     'fleet-changed'. (It used to ask them: a real address that was slow was
//     dropped, stamped, sent to every server, and put back on the next pass.)
//   - an address a restart used to put back (https with HTTPS off) is dropped
//     ONCE and stays dropped across restarts;
//   - a COUNTER OR TIME STAMP ALONE triggers nothing: the newer one is kept,
//     and no page is told;
//   - CONVERGENCE: two and three real fleets exchanging lists through their
//     real sync routes - signed, each server with its own identity -
//     reach a fixed point in a bounded number of rounds, and after it no round
//     changes or says anything.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { initFleet, listFleet, requestSync } from '../../lib/fleet.js';
import { fetchInto } from '../fixtures/callApp.js';
import { peer, browserOf } from '../fixtures/peers.js';
import { stated } from '../fixtures/statements.js';

const savedEnv = {};

beforeEach(() => {
    for (const n of ['CLARITY_SERVER_ID', 'SERVER_ID', 'SERVER_NAME']) savedEnv[n] = process.env[n];
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    for (const [n, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
    jest.restoreAllMocks();
});

describe("a server's own addresses", () => {
    let asked, changes, dir;
    const mine = () => listFleet().find(e => e.self);
    // Nothing answers: this server cannot reach even itself (it is busy, or its name does not resolve).
    const nothingAnswers = (url) => { asked.push(url); return Promise.reject(new Error('unreachable')); };
    const start = (selfAddresses, filePath = null) => initFleet({
        selfId: 'home-server', selfName: 'home-server', selfAddresses, filePath,
        inSet: () => true, identity: () => ({ server_id: 'home-server', ...PEERS['home-server'].identity }), nextCount: () => ++counter, fetchFn: nothingAnswers, onChange: () => { changes++; }
    });

    let counter;
    beforeEach(() => { asked = []; changes = 0; counter = 0; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-real-')); });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('the addresses it listens on are stated without being asked, even when it cannot reach itself', async () => {
        start(['http://home-server:3001', 'http://192.168.1.20:3001']);

        await requestSync('t');

        expect(asked).toEqual([]);                                   // not one call to itself
        expect(changes).toBe(0);                                     // stated in the words already held: no news
        expect(mine()).toMatchObject({ addresses: ['http://home-server:3001', 'http://192.168.1.20:3001'], self_count: 1 });
        expect(console.log.mock.calls.map(c => String(c[0])).filter(m => /No longer listed/.test(m))).toEqual([]);
        expect(console.warn.mock.calls.map(c => String(c[0])).filter(m => /could not reach itself/.test(m))).toEqual([]);
    });

    it('a repeat with nothing changed makes no change and no fleet-changed', async () => {
        start(['http://home-server:3001', 'http://192.168.1.20:3001']);
        await requestSync('t');
        const stated = JSON.stringify(mine());
        changes = 0;

        for (let i = 0; i < 20; i++) await requestSync('t');

        expect(JSON.stringify(mine())).toBe(stated);                 // same stamp, same everything
        expect(changes).toBe(0);
        expect(asked).toEqual([]);
    });

    it('an https address listed while HTTPS is off is dropped once, and a restart does not put it back', async () => {
        const filePath = path.join(dir, 'fleet-home-server.json');
        // What an older build saved: it listed :3401 whether or not HTTPS ran.
        fs.writeFileSync(filePath, JSON.stringify({ entries: [{ server_id: 'home-server', name: 'home-server',
            addresses: ['http://home-server:3001', 'https://home-server:3401'], self_count: 7 }] }));
        const listening = ['http://home-server:3001'];               // HTTPS is not running

        start(() => listening, filePath);
        await requestSync('t');
        expect(mine().addresses).toEqual(['http://home-server:3001']);
        expect(asked).toEqual(['https://home-server:3401/health']);  // asked once: it is not one this server listens on
        const stated = mine().self_count;

        for (let restart = 0; restart < 5; restart++) {
            asked = []; changes = 0;
            start(() => listening, filePath);
            await requestSync('t');
            expect(mine()).toMatchObject({ addresses: ['http://home-server:3001'], self_count: stated });
            expect(changes).toBe(0);
            expect(asked).toEqual([]);
        }
    });
});

// --- real fleets, wired to each other -------------------------------------------------

let servers, calls, changes;

function wire(from) {
    // "laptop.local" is the laptop too: an address someone added for it.
    const into = fetchInto((url) => servers[new URL(url).hostname.replace(/\.local$/, '')]?.app);
    return (url, init) => { calls.push(`${from} -> ${new URL(url).hostname} ${new URL(url).pathname}`); return into(url, init); };
}

// Each server's identity, and its member record as the others pinned it at a
// join, recorded at its own name (lib/joins.js): the servers it exchanges with.
const PEERS = Object.fromEntries(['home-server', 'laptop', 'workstation'].map(id => [id, peer(id, { addresses: [`http://${id}:3001`] })]));

/** One server: its own copy of every module, its real auth, /health and fleet routes, listing `known`, in a set with `set`. */
async function server(id, known, set) {
    jest.resetModules();
    process.env.CLARITY_SERVER_ID = id;
    process.env.SERVER_NAME = id;
    const { initServerIdentity } = await import('../../lib/serverIdentity.js');
    initServerIdentity({ port: 3001 });
    const { initUsage } = await import('../../lib/keyUsage.js');
    const { initAccess } = await import('../../lib/access.js');
    const { createAuthMiddleware, takesPartInSet } = await import('../../lib/auth.js');
    const { ownIdentity, activeMembers, nextCounter, requestCount, setNode, setPeerSend } = await import('../../lib/authKeys.js');
    const fleet = await import('../../lib/fleet.js');
    const { default: healthRouter } = await import('../../lib/routes/health.js');
    const { default: fleetRouter } = await import('../../lib/routes/fleet.js');
    initUsage(null);
    initAccess({ start: { locked: true, access: { keys: [], identity: PEERS[id].identity } }, server_id: id, server_name: id });
    changes[id] = 0;
    fleet.initFleet({
        selfId: id, selfName: id, selfRole: 'prod', selfAddresses: [`http://${id}:3001`],
        inSet: () => takesPartInSet(), identity: () => ownIdentity(), nextCount: () => nextCounter(), requestCount: () => requestCount(), members: () => activeMembers(),
        syncSet: () => setNode().requestSync(), fetchFn: wire(id), onChange: () => { changes[id]++; }
    });
    setPeerSend(fleet.sendToPeer);
    // The set: the first server's, each other server joined to it (lib/serverSet.js), as a join does.
    if (id !== set[0] && servers[set[0]]) {
        const browser = browserOf(PEERS[id]);
        const answer = servers[set[0]].node.approveJoin({ ...PEERS[id].member, browser }, {});
        setNode().adoptJoin(JSON.parse(JSON.stringify(answer)), { browser });
    }
    await new Promise(r => setImmediate(r));
    fleet.mergeFleet(known);
    const app = express();
    app.use(createAuthMiddleware());
    app.use(healthRouter);
    app.use(fleetRouter);
    return { app, fleet, node: setNode() };
}

// Listed by an add (a member's join id, the same on every server), never a clock.
const knows = (id, more = {}) => ({ server_id: id, name: id, addresses: [`http://${id}:3001`], adds: [`a-${id}`], ...more });
const ids = () => Object.keys(servers);
/** Everything every server holds, stamps included. */
const snapshot = () => JSON.stringify(ids().map(id => [...servers[id].fleet.fleetEntries()].sort((a, b) => a.server_id.localeCompare(b.server_id))));
/** What each server SAYS of the fleet: who is listed, under which name, role and addresses. */
const view = (id) => servers[id].fleet.listFleet().map(e => [e.server_id, e.name, e.role, [...e.addresses].sort()]).sort((a, b) => a[0].localeCompare(b[0]));
/** What a held entry's own statement says: its words, to state again. */
const said = (e) => { const { name, role, addresses } = JSON.parse(e.statement.signed); return { name, role, addresses }; };
const totalChanges = () => Object.values(changes).reduce((a, b) => a + b, 0);

/** Every server syncs, in turn. Returns what the round changed and cost. */
async function round() {
    const before = { snap: snapshot(), changes: totalChanges(), calls: calls.length };
    for (const id of ids()) await servers[id].fleet.requestSync('round');
    return { moved: snapshot() !== before.snap, changes: totalChanges() - before.changes, calls: calls.length - before.calls };
}

/** Rounds until one changes nothing; the number of rounds that changed something. */
async function converge(limit) {
    for (let n = 0; n <= limit; n++) {
        const r = await round();
        if (!r.moved && r.changes === 0) return n;
    }
    throw new Error(`no fixed point in ${limit} rounds`);
}

describe('fleets exchanging lists', () => {
    beforeEach(() => { servers = {}; calls = []; changes = {}; });

    it('two servers reach a fixed point in at most 2 rounds, and then nothing changes and no page is told', async () => {
        const set = ['home-server', 'laptop'];
        servers['home-server'] = await server('home-server', [knows('laptop')], set);
        servers.laptop = await server('laptop', [knows('home-server', { addresses: [] })], set);   // listed at its join, no address yet

        expect(await converge(10)).toBeLessThanOrEqual(2);

        expect(view('laptop')).toEqual(view('home-server'));
        expect(view('laptop').map(e => e[0])).toEqual(['home-server', 'laptop']);
        for (let i = 0; i < 5; i++) expect(await round()).toEqual({ moved: false, changes: 0, calls: 2 });   // one sync each, nothing else
    });

    it('three servers that each know a different part reach a fixed point in at most 3 rounds, and agree', async () => {
        // A chain: home-server knows the laptop, the laptop knows workstation, workstation knows no one.
        // The laptop was also added under a second address - one it was not recorded at: it is
        // asked there signed, as itself - and office-server, no member, was removed on one
        // server while another still lists it.
        const set = ['home-server', 'laptop', 'workstation'];
        servers['home-server'] = await server('home-server', [knows('laptop', { addresses: ['http://laptop.local:3001', 'http://laptop:3001'] }), knows('office-server', { removes: ['a-office-server'] })], set);
        servers.laptop = await server('laptop', [knows('home-server', { addresses: [] }), knows('workstation'), knows('office-server')], set);
        servers['workstation'] = await server('workstation', [], set);

        expect(await converge(10)).toBeLessThanOrEqual(3);

        expect(view('laptop')).toEqual(view('home-server'));
        expect(view('workstation')).toEqual(view('home-server'));
        expect(view('home-server')).toEqual([
            ['home-server', 'home-server', 'prod', ['http://home-server:3001']],
            ['laptop', 'laptop', 'prod', ['http://laptop.local:3001', 'http://laptop:3001']],
            ['workstation', 'workstation', 'prod', ['http://workstation:3001']]
        ]);                                                          // office-server: removed everywhere
        // At the fixed point a round is one exchange per server per member, and the laptop asking the
        // one address it does not listen on: a fixed cost, and nothing said to any page.
        for (let i = 0; i < 5; i++) expect(await round()).toEqual({ moved: false, changes: 0, calls: 3 * 2 + 1 });
    });

    it('a newer counter on the same content is kept, and triggers nothing', async () => {
        const set = ['home-server', 'laptop'];
        servers['home-server'] = await server('home-server', [knows('laptop')], set);
        servers.laptop = await server('laptop', [knows('home-server', { addresses: [] })], set);
        await converge(10);
        const { fleet } = servers.laptop;
        const held = fleet.fleetEntries().find(e => e.server_id === 'home-server');
        const before = totalChanges();

        // home-server states itself again, the same in every word, at a later moment.
        const changed = fleet.mergeFleet([{ ...held, ...stated(PEERS['home-server'], { ...said(held), self_count: held.self_count + 1 }) }]);

        expect(changed).toBe(false);
        expect(totalChanges()).toBe(before);                         // no fleet-changed, on any server
        expect(fleet.fleetEntries().find(e => e.server_id === 'home-server')).toMatchObject({ self_count: held.self_count + 1, addresses: held.addresses });
        // And the stamp travelling on to the next server says nothing there either.
        expect((await round()).changes).toBe(0);
    });

    it('a real difference is still a change: a new address, a new name - and an unsigned removal of a member is none (review M5)', async () => {
        const set = ['home-server', 'laptop'];
        servers['home-server'] = await server('home-server', [knows('laptop')], set);
        servers.laptop = await server('laptop', [knows('home-server', { addresses: [] })], set);
        await converge(10);
        const { fleet } = servers.laptop;
        const held = fleet.fleetEntries().find(e => e.server_id === 'home-server');
        const restated = (more) => ({ ...held, ...stated(PEERS['home-server'], { ...said(held), self_count: held.self_count + 1, ...more }) });

        expect(fleet.mergeFleet([restated({ addresses: [...held.addresses, 'http://192.168.1.20:3001'] })])).toBe(true);
        expect(fleet.mergeFleet([restated({ self_count: held.self_count + 2, name: 'Home server' })])).toBe(true);
        expect(fleet.mergeFleet([{ server_id: 'home-server', removes: held.adds }])).toBe(false);   // a member is listed by its membership
        expect(fleet.listFleet().some(e => e.server_id === 'home-server')).toBe(true);
        expect(changes.laptop).toBeGreaterThanOrEqual(2);
    });
});

