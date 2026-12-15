// THE rc23 REAL-MACHINE REPORT (2026-12-04), as in-process servers: three locked servers, each with its own
// page's browser paired while ungrouped (by command). WORKSTATION joins HOME-SERVER; then LAPTOP joins
// HOME-SERVER, approved by a device of WORKSTATION's. Every browser's key must work on every member, each
// server reached at its own address. Real module copies per server, real key check, real set routes.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import crypto from 'crypto';
import { fetchInto } from '../fixtures/callApp.js';
import { peer } from '../fixtures/peers.js';

const IDS = ['home-server', 'workstation', 'laptop'];
const addr = (id) => `http://${id}:3009`;
const PEERS = Object.fromEntries(IDS.map(id => [id, peer(id, { server_name: id, addresses: [addr(id)] })]));
let servers, calls;
const saved = {};

function wire(from) {
    const into = fetchInto((url) => servers[new URL(url).hostname]?.app, { raw: true });
    return (url, init) => { calls.push({ from, to: new URL(url).hostname, path: new URL(url).pathname }); return into(url, init); };
}

async function server(id) {
    jest.resetModules();
    process.env.CLARITY_SERVER_ID = id;
    process.env.SERVER_NAME = id;
    const { initServerIdentity } = await import('../../lib/serverIdentity.js');
    initServerIdentity({ port: 3009 });
    const { initUsage } = await import('../../lib/keyUsage.js');
    const { initAccess } = await import('../../lib/access.js');
    const { createAuthMiddleware, takesPartInSet, bodyReaders } = await import('../../lib/auth.js');
    const keys = await import('../../lib/authKeys.js');
    const fleet = await import('../../lib/fleet.js');
    const { default: fleetRouter } = await import('../../lib/routes/fleet.js');
    initUsage(null);
    const heard = [];
    const { initControlLog } = await import('../../lib/controlLog.js');
    initControlLog({ server_id: id, broadcast: (event, payload) => heard.push({ event, payload }) });
    initAccess({ start: { locked: true, access: { keys: [], identity: PEERS[id].identity } }, server_id: id, server_name: id, broadcast: (event, payload) => heard.push({ event, payload }) });
    fleet.initFleet({
        selfId: id, selfName: id, selfRole: 'test', selfAddresses: [addr(id)],
        inSet: () => takesPartInSet(), identity: () => keys.ownIdentity(), nextCount: () => keys.nextCounter(), requestCount: () => keys.requestCount(),
        members: () => keys.activeMembers(), away: () => keys.awayServers(), wasMember: (s) => !!keys.setNode().isDropped(s),
        syncSet: () => keys.setNode().requestSync(), fetchFn: wire(id)
    });
    keys.setPeerSend(fleet.sendToPeer);
    const app = express();
    app.use(createAuthMiddleware());
    app.use(bodyReaders());
    app.use(fleetRouter);
    return { app, fleet, keys, heard, node: () => keys.setNode() };
}

const settle = async () => { for (let i = 0; i < 80; i++) await new Promise(r => setImmediate(r)); };
let hashOf;
/** Join a server, pressed on `joiner`'s page; approved by `approved_by` (a key id), as lib/joins.js approveJoin and finish do. */
function join(joiner, approver, approved_by) {
    const key = crypto.randomBytes(32).toString('base64url');
    const browser = servers[joiner].node().signOwnPair({ key_id: `k-${crypto.randomBytes(5).toString('hex')}`, key_name: `Edge on ${joiner}`, key_hash: hashOf(key), key_kind: 'browser', paired_how: 'join', paired_by: null });
    const answer = servers[approver].node().approveJoin({ ...PEERS[joiner].member, browser }, { approved_by });
    servers[joiner].node().adoptJoin(JSON.parse(JSON.stringify(answer)), { browser, via: { server_id: approver, address: addr(approver) } });
    return key;
}
/** Each server's own page, paired by command while ungrouped. */
const pairOwn = (id) => servers[id].keys.pairDevice({ device: { device_id: `dev-${id}`, device_name: `Edge on ${id}` }, name: `Edge on ${id}`, paired_how: 'command', paired_by: 'command' });
const works = (id, key) => !!servers[id].keys.identify(key);
const members = (id) => servers[id].keys.activeMembers().map(m => m.server_id).concat(id).sort();

beforeEach(async () => {
    for (const n of ['CLARITY_SERVER_ID', 'SERVER_ID', 'SERVER_NAME']) saved[n] = process.env[n];
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    servers = {}; calls = [];
    for (const id of IDS) servers[id] = await server(id);
    ({ hashKey: hashOf } = await import('../../lib/keyStore.js'));
});
afterEach(() => {
    for (const [n, v] of Object.entries(saved)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; }
    jest.restoreAllMocks();
});

/** Every key on every member: the ones that do not work, as "what on where". */
function failures(keys) {
    const bad = [];
    for (const at of IDS) for (const [what, key] of Object.entries(keys)) if (!works(at, key)) bad.push(`${what} on ${at}`);
    return bad;
}

describe('rc23: the last server to join and the server it joined take each other\'s browsers', () => {
    const cases = [
        ['workstation then laptop; laptop approved by workstation\'s join browser (as on the real machines)', ['workstation', 'laptop'], 'workstation-join'],
        ['workstation then laptop; laptop approved on home-server\'s own page', ['workstation', 'laptop'], 'home-own'],
        ['laptop then workstation; workstation approved by laptop\'s join browser', ['laptop', 'workstation'], 'first-join'],
        ['workstation then laptop; laptop approved by workstation\'s own page', ['workstation', 'laptop'], 'workstation-own']
    ];
    it.each(cases)('%s', async (_, order, approver) => {
        const own = {};
        for (const id of IDS) own[`own:${id}`] = pairOwn(id);
        await settle();
        const keys = Object.fromEntries(Object.entries(own).map(([k, v]) => [k, v.key]));
        const [first, second] = order;
        keys[`join:${first}`] = join(first, 'home-server', own['own:home-server'].key_id);
        await settle();
        const firstJoinId = servers['home-server'].keys.activeRecords().find(r => r.key_hash === hashOf(keys[`join:${first}`])).key_id;
        const by = { 'workstation-join': firstJoinId, 'first-join': firstJoinId, 'home-own': own['own:home-server'].key_id, 'workstation-own': own['own:workstation'].key_id }[approver];
        keys[`join:${second}`] = join(second, 'home-server', by);
        await settle();
        for (const id of IDS) expect([id, members(id)]).toEqual([id, [...IDS].sort()]);
        expect(failures(keys)).toEqual([]);
    });
});
