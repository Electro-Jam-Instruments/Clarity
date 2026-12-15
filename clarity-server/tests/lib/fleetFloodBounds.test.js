// clarity-server/tests/lib/fleetFloodBounds.test.js
//
// THE BOUNDS ON CALLS BETWEEN SERVERS (the flood of 2026-11-21). Fakes only.
//
// What this protects:
//   - ONE /health WALK PER PEER: however many callers of fleetStatus and
//     probeServer arrive at once, a peer's addresses are
//     walked once; when that walk settles, the next caller starts a new one;
//   - a walk is never shared between a signed and an unsigned one: an answer
//     given unsigned is not handed to a caller asking a member, signed;
//   - READING THE LIST NEVER SYNCS OR LOOKS: 100 GET /api/fleet start no sync
//     and no look on Tailscale;
//   - a client CONNECTING syncs, once; a client LEAVING never does.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import { EventEmitter } from 'events';
import { fileURLToPath } from 'url';
import fleetRouter from '../../lib/routes/fleet.js';
import { initFleet, mergeFleet, fleetStatus, probeServer, syncOnClientConnect, sendToPeer, __fleetStateForTests } from '../../lib/fleet.js';
import { __setDiscoveryDepsForTests } from '../../lib/tailnetDiscovery.js';
import { unlocked, locked } from '../fixtures/accessState.js';
import { callApp } from '../fixtures/callApp.js';
import { peer, answerAs, isSigned } from '../fixtures/peers.js';

const SELF = { version: '0.9.0', updating: null, sessions: { total: 0, running: 0 } };
const HOME = peer('home-server');
const LAPTOP = peer('laptop', { addresses: ['http://192.168.1.30:3001', 'http://laptop:3001'] });
const STUDIO = peer('workstation', { addresses: ['http://workstation:3001'] });
const PEERS = { laptop: LAPTOP, 'workstation': STUDIO };

let member, asked, held, answers;

// The other servers: origin -> (init) => { status, body }. None: unreachable.
// With `held` set, every answer waits until release() - so callers pile up.
function fakeFetch(url, init = {}) {
    const u = new URL(url);
    asked.push({ url, path: u.pathname, keyed: isSigned(init) });
    const give = () => {
        const a = answers[u.origin];
        if (!a) throw new Error('unreachable');
        const { status = 200, body = null, from = null } = a(init, u);
        // A member answers a signed request signed, as itself.
        return from && isSigned(init) ? answerAs(PEERS[from], init, status, body) : { status, json: async () => body };
    };
    if (!held) return Promise.resolve().then(give);
    return new Promise((resolve, reject) => held.push(() => { try { resolve(give()); } catch (e) { reject(e); } }));
}

/** Let every held answer go, and those that follow, until nothing waits. */
async function release() {
    const waiting = held;
    held = null;
    for (const go of waiting) go();
    await settle();
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };

const health = (id, more = {}) => () => ({ from: id, body: { status: 'ok', service: 'clarity-server', server_id: id, version: '0.9.0', locked: true, ...more } });
const entry = (id, addresses = [`http://${id}:3001`]) => ({ server_id: id, name: id, addresses, adds: [`a-${id}`] });
const walksOf = (path = '/health') => asked.filter(a => a.path === path);

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    member = true;
    asked = [];
    held = null;
    answers = {};
    // The set's members, each pinned to its key: these are asked signed.
    const members = () => (member ? [LAPTOP.member, STUDIO.member] : [STUDIO.member]);
    initFleet({ selfId: 'home-server', selfName: 'home-server', inSet: () => true, identity: () => ({ server_id: 'home-server', ...HOME.identity }), requestCount: HOME.count,
        members, syncSet: () => Promise.all(members().map(m => sendToPeer(m, { type: 'exchange' }))), fetchFn: fakeFetch });
});
afterEach(() => jest.restoreAllMocks());

describe('one /health walk per peer, shared', () => {
    it('50 callers of fleetStatus and probeServer at once: the peer is walked once', async () => {
        // The laptop's first address is dead; its second answers.
        mergeFleet([entry('laptop', ['http://192.168.1.30:3001', 'http://laptop:3001'])]);
        answers['http://laptop:3001'] = health('laptop', { on_current_key: true });
        held = [];

        const callers = [];
        for (let i = 0; i < 50; i++) {
            callers.push(i % 2 === 0 ? fleetStatus(SELF) : probeServer('laptop'));
        }
        await release();
        const results = await Promise.all(callers);

        expect(asked.map(a => a.url)).toEqual(['http://192.168.1.30:3001/health', 'http://laptop:3001/health']);
        expect(asked.every(a => a.keyed)).toBe(true);
        // Every caller got the answer, in its own form.
        expect(results[0].find(s => s.server_id === 'laptop')).toMatchObject({ state: 'connected', address: 'http://laptop:3001' });
        expect(results[1]).toEqual({ reachable: true, wire_version: null, version: '0.9.0', locked: true });
    });

    it('nothing is kept once the walk settles: the next caller asks again', async () => {
        mergeFleet([entry('laptop')]);
        answers['http://laptop:3001'] = health('laptop');
        held = [];
        const first = Array.from({ length: 50 }, () => probeServer('laptop'));
        await release();
        await Promise.all(first);
        expect(walksOf()).toHaveLength(1);
        expect(__fleetStateForTests().healthWalks.size).toBe(0);

        delete answers['http://laptop:3001'];   // it went away: a kept answer would still say reachable
        expect(await probeServer('laptop')).toMatchObject({ reachable: false });
        expect(walksOf().filter(a => a.url === 'http://laptop:3001/health')).toHaveLength(2);   // a new walk (it tries the laptop's other address too)
    });

    it('each peer has its own walk', async () => {
        mergeFleet([entry('laptop'), entry('workstation')]);
        answers['http://laptop:3001'] = health('laptop');
        answers['http://workstation:3001'] = health('workstation');
        held = [];
        const callers = Array.from({ length: 50 }, () => fleetStatus(SELF));
        await release();
        await Promise.all(callers);
        expect(asked.map(a => a.url).sort()).toEqual(['http://laptop:3001/health', 'http://workstation:3001/health']);
    });

    it('a walk made unsigned is never shared with a caller asking a member, signed', async () => {
        mergeFleet([entry('laptop')]);
        // A locked server: it names itself only to a member's signed request.
        answers['http://laptop:3001'] = (init) => ({ from: 'laptop', body: { status: 'ok', service: 'clarity-server', version: '0.9.0', locked: true,
            ...(isSigned(init) ? { server_id: 'laptop' } : {}) } });
        held = [];

        member = false;
        const keyless = Array.from({ length: 10 }, () => fleetStatus(SELF));
        member = true;
        const keyed = Array.from({ length: 10 }, () => fleetStatus(SELF));
        await release();

        expect(asked.map(a => a.keyed)).toEqual([false, true]);   // two walks: one for each
        const stateOf = async (p) => (await p).find(s => s.server_id === 'laptop').state;
        expect(await Promise.all(keyless.map(stateOf))).toEqual(Array(10).fill('needs_key'));
        expect(await Promise.all(keyed.map(stateOf))).toEqual(Array(10).fill('connected'));
    });
});

describe('what starts a sync', () => {
    let looks, app;
    // One run exchanges with each member once: counted at the laptop.
    const syncs = () => walksOf('/api/fleet/sync').filter(a => a.url.startsWith('http://laptop:3001')).length;

    beforeEach(() => {
        locked({ access: { keys: [] } });
        looks = 0;
        __setDiscoveryDepsForTests({ readStatus: async () => { looks++; throw new Error('no Tailscale in a test'); }, takesPart: () => true });
        mergeFleet([entry('laptop')]);
        answers['http://laptop:3001'] = () => ({ from: 'laptop', body: { ok: true, entries: [], set: { ok: true } } });
        app = express();
        app.use(fleetRouter);
    });

    it('100 GET /api/fleet: no sync, and no look on Tailscale', async () => {
        for (let i = 0; i < 100; i++) {
            const r = await callApp(app, 'GET', '/api/fleet');
            expect(r.body.servers.map(s => s.server_id)).toEqual(['home-server', 'laptop']);
        }
        await settle();
        expect(asked).toEqual([]);
        expect(syncs()).toBe(0);
        expect(looks).toBe(0);
    });

    it('a client connecting syncs once; 100 clients leaving never do', async () => {
        const io = new EventEmitter();
        syncOnClientConnect(io);
        const sockets = Array.from({ length: 100 }, () => new EventEmitter());

        io.emit('connection', sockets[0]);
        await settle();
        expect(syncs()).toBe(1);

        // The rest arrive while nothing is asked of them here, then all leave.
        held = [];
        for (const s of sockets.slice(1)) io.emit('connection', s);
        await release();
        const afterArrivals = syncs();
        for (const s of sockets) s.emit('disconnect', 'transport close');
        await settle();
        expect(syncs()).toBe(afterArrivals);
    });

    it('the server wires only that: its other syncs are at start, and the set asks for its own when something changes here (never on a merge)', () => {
        const src = fs.readFileSync(fileURLToPath(new URL('../../lib/server.js', import.meta.url)), 'utf8');
        expect(src).toMatch(/syncOnClientConnect\(io\)/);
        expect(src.match(/requestSync\([^)]*\)/g)).toEqual(["requestSync('a sync')", "requestSync('this server started')"]);
        // The set (lib/serverSet.js) asks for a sync when a device is paired or removed, a server joins or one is removed - and never when it takes a member's records.
        const set = fs.readFileSync(fileURLToPath(new URL('../../lib/serverSet.js', import.meta.url)), 'utf8');
        const takeBody = set.slice(set.indexOf('function take(state)'), set.indexOf('function prune('));
        expect(takeBody).not.toMatch(/requestSync|exchangeWith|send\(/);
    });
});
