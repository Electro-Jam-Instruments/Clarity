// clarity-server/tests/routes/fleetStatus.routes.test.js
//
// GET /api/fleet/status - WHAT THE RAIL WOULD SAY, without a browser.
//
// What this protects:
//   - it on a locked server, needs a key (it names the fleet's machines);
//   - for this server and each one in its fleet: server_id, name, state as THIS
//     server sees it, the rail's own word for that state, version, sessions
//     (total and running) and when it last answered;
//   - a peer that names itself to this server's key is connected (updating
//     while an update runs); one that answers but will not name itself is
//     needs_key; one that does not answer is offline, with last_seen kept from
//     when it last answered.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import express from 'express';
import http from 'http';

import fleetRouter from '../../lib/routes/fleet.js';
import { unlocked, locked } from '../fixtures/accessState.js';
import { initFleet, mergeFleet } from '../../lib/fleet.js';
import { serverIdentity } from '../../lib/serverIdentity.js';
import { peer as withIdentity, answerAs, isSigned } from '../fixtures/peers.js';

const SELF = withIdentity('me');
const PEERS = Object.fromEntries(['laptop', 'workstation', 'server-d', 'office-server'].map(id => [id, withIdentity(id, { addresses: [`http://${id}:3001`] })]));
let server, baseUrl, net;

// The other servers, as this one reaches them: address -> what /health answers.
// A member names itself to this server's signed request, signed; `refuses`:
// it answers only its public fields, unsigned - no answer from a member.
function fakeFetch(url, init = {}) {
    const u = new URL(url);
    const peer = net[u.origin];
    if (!peer || u.pathname !== '/health') return Promise.reject(new Error('unreachable'));
    if (peer.refuses || !isSigned(init)) return Promise.resolve({ status: 200, json: async () => ({ status: 'ok', service: 'clarity-server', version: peer.version }) });
    return Promise.resolve(answerAs(PEERS[peer.id], init, 200, { status: 'ok', service: 'clarity-server', version: peer.version, server_id: peer.id, update: peer.update || null, sessions: peer.sessions }));
}

const get = (headers = {}) => fetch(`${baseUrl}/api/fleet/status`, { headers });
const byId = (servers) => Object.fromEntries(servers.map(s => [s.server_id, s]));

beforeAll(async () => {
    const app = express();
    // Stands in for the auth middleware: "x-test-key: good" authenticated with a valid key.
    app.use((req, res, next) => { req.auth_key_name = req.headers['x-test-key'] === 'good' ? 'fleet' : null; next(); });
    app.use(fleetRouter);
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

beforeEach(() => {
    locked({ access: { keys: [] } });
    net = {
        'http://laptop:3001': { id: 'laptop', version: '0.8.21-beta', sessions: { total: 4, running: 1 } },
        'http://workstation:3001': { id: 'workstation', version: '0.8.20-beta', refuses: true },
        'http://office-server:3001': { id: 'office-server', version: '0.8.21-beta', update: { phase: 'installing' }, sessions: { total: 2, running: 0 } }
    };
    const me = serverIdentity().server_id;
    // Every peer is a member, pinned to its key: asked signed.
    initFleet({ selfId: me, selfName: me, inSet: () => true, identity: () => ({ server_id: me, ...SELF.identity }), requestCount: SELF.count, members: () => Object.values(PEERS).map(p => p.member), fetchFn: fakeFetch });
    mergeFleet(['laptop', 'workstation', 'server-d', 'office-server'].map(id => ({ server_id: id, name: id.toUpperCase(), addresses: [`http://${id}:3001`], adds: [`a-${id}`] })));
});

describe('GET /api/fleet/status', () => {
    it('on a locked server, needs a key', async () => {
        const res = await get();
        expect(res.status).toBe(401);
        expect((await res.json()).error).toMatch(/valid key/);
    });

    it('says each server\'s state in the rail\'s words, with version, sessions and last_seen', async () => {
        const res = await get({ 'x-test-key': 'good' });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.ok).toBe(true);
        const s = byId(body.servers);
        const me = s[serverIdentity().server_id];
        expect(me).toMatchObject({ self: true, state: 'connected', state_word: 'connected' });
        expect(me.sessions).toEqual({ total: expect.any(Number), running: expect.any(Number) });
        expect(Date.parse(me.last_seen)).not.toBeNaN();

        expect(s['laptop']).toMatchObject({ name: 'LAPTOP', state: 'connected', state_word: 'connected', version: '0.8.21-beta',
            sessions: { total: 4, running: 1 }, address: 'http://laptop:3001' });
        expect(Date.parse(s['laptop'].last_seen)).not.toBeNaN();
        // A member whose answer is not signed by it gave no answer: not connected.
        expect(s['workstation']).toMatchObject({ state: 'offline', state_word: 'Offline', version: null, sessions: null });
        expect(s['server-d']).toMatchObject({ state: 'offline', state_word: 'Offline', version: null, sessions: null, last_seen: null });
        expect(s['office-server']).toMatchObject({ state: 'updating', state_word: 'updating' });
    });

    it('a server that stops answering is offline, and keeps when it last answered', async () => {
        const first = byId((await (await get({ 'x-test-key': 'good' })).json()).servers)['laptop'].last_seen;
        delete net['http://laptop:3001'];
        const b = byId((await (await get({ 'x-test-key': 'good' })).json()).servers)['laptop'];
        expect(b).toMatchObject({ state: 'offline', state_word: 'Offline', last_seen: first });
    });
});
