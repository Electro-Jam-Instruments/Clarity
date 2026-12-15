// clarity-server/tests/routes/fleetProbe.routes.test.js
//
// GET /api/fleet/probe?server_id= - A FLEET SERVER'S PUBLIC /health, ASKED FOR A
// PAGE THAT CORS STOPS (an older build sends no CORS header for a newer page).
//
// What this protects:
//   - it answers what a listed server's /health says: reachable, wire_version
//     (null when the server reports none), version, locked;
//   - only a server in this server's list: anything else is refused - never an
//     address from the caller, so it is no open proxy;
//   - it on a locked server, needs a key;
//   - a listed server that does not answer is reachable: false.

import { describe, it, expect, beforeAll, afterAll, beforeEach } from '@jest/globals';
import express from 'express';
import http from 'http';

import fleetRouter from '../../lib/routes/fleet.js';
import { unlocked, locked } from '../fixtures/accessState.js';
import { initFleet, mergeFleet } from '../../lib/fleet.js';
import { serverIdentity } from '../../lib/serverIdentity.js';

const KEY = { key_name: 'fleet', key: 'k'.repeat(43) };
let server, baseUrl, net, asked;

// The other servers, as this one reaches them: address -> what /health answers.
function fakeFetch(url) {
    asked.push(url);
    const u = new URL(url);
    const body = net[u.origin];
    if (!body || u.pathname !== '/health') return Promise.reject(new Error('unreachable'));
    return Promise.resolve({ status: 200, json: async () => body });
}

const probe = (server_id, headers = { 'x-test-key': 'good' }) =>
    fetch(`${baseUrl}/api/fleet/probe?server_id=${encodeURIComponent(server_id)}`, { headers });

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
    asked = [];
    net = {
        'http://office-server:3001': { status: 'ok', service: 'clarity-server', version: '0.9.0', wire_version: 2, locked: true },
        'http://server-4:3001': { status: 'ok', service: 'clarity-server', version: '0.8.21-beta' },
        'http://workstation:3001': { status: 'ok', service: 'clarity-server', version: '0.9.0', wire_version: 2, locked: false }
    };
    const me = serverIdentity().server_id;
    initFleet({ selfId: me, selfName: me, inSet: () => true, fetchFn: fakeFetch });
    mergeFleet(['office-server', 'server-4', 'gone-d'].map(id => ({ server_id: id, name: id, addresses: [`http://${id}:3001`], adds: [`a-${id}`] })));
});

describe('GET /api/fleet/probe', () => {
    it("answers a listed server's wire_version, version and whether it is locked", async () => {
        const res = await probe('office-server');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true, reachable: true, wire_version: 2, version: '0.9.0', locked: true });
    });

    it('an old server that reports no wire_version: reachable, wire_version null', async () => {
        expect(await (await probe('server-4')).json()).toEqual({ ok: true, reachable: true, wire_version: null, version: '0.8.21-beta', locked: false });
    });

    it('a server not in the list is refused, and nothing is asked', async () => {
        const res = await probe('workstation');
        expect(res.status).toBe(404);
        expect((await res.json()).ok).toBe(false);
        expect(asked).toEqual([]);
        expect((await probe('')).status).toBe(400);
    });

    it('on a locked server, needs a key', async () => {
        const res = await probe('office-server', {});
        expect(res.status).toBe(401);
        expect((await res.json()).error).toMatch(/valid key/);
        expect(asked).toEqual([]);
    });

    it('a listed server that does not answer: reachable false', async () => {
        expect(await (await probe('gone-d')).json()).toEqual({ ok: true, reachable: false, wire_version: null, version: null, locked: null });
    });
});
