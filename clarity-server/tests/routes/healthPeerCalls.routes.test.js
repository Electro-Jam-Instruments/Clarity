// clarity-server/tests/routes/healthPeerCalls.routes.test.js
//
// /health SAYS HOW MANY CALLS THIS SERVER MAKES TO OTHER SERVERS - TO A CALLER
// WITH A KEY ONLY (the flood of 2026-11-21: nothing said how busy a server was
// with its peers). peer_calls: { made, in_flight, peak_in_flight, failed },
// counted by the one way out (lib/peerTransport.js).
//
// An unlocked server gives the rest of /health to anyone, but never the
// counts: it has no keys. A locked server gives them to a device key or a
// member, never to an unpaired caller.

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import healthRouter from '../../lib/routes/health.js';
import { createAuthMiddleware } from '../../lib/auth.js';
import { peerFetch, __resetPeerTransportForTests } from '../../lib/peerTransport.js';
import { unlocked, locked } from '../fixtures/accessState.js';
import { callApp } from '../fixtures/callApp.js';
import { fakeNet } from '../fixtures/fakeSockets.js';

const KEY = 'k'.repeat(43);

function app(before = createAuthMiddleware()) {
    const a = express();
    a.use(before);
    a.use(healthRouter);
    return a;
}

beforeEach(async () => {
    // One call answered and one refused, on fake sockets: made 2, failed 1.
    __resetPeerTransportForTests(fakeNet({ 'laptop:3001': 'answers', 'workstation:3001': 'refuses' }).createConnection);
    await peerFetch('http://laptop:3001/health');
    await peerFetch('http://workstation:3001/health').catch(() => {});
});
afterEach(() => __resetPeerTransportForTests());

describe('peer_calls in /health', () => {
    it('unlocked: any caller gets the usual answer, without the counts', async () => {
        unlocked();
        for (const key of [null, 'x'.repeat(43)]) {
            const r = await callApp(app(), 'GET', '/health', { key });
            expect(r.status).toBe(200);
            expect(r.body.server_id).toBeTruthy();
            expect(r.body).not.toHaveProperty('peer_calls');
        }
    });

    it('locked: a device key or a member reads the counts; an unpaired caller does not', async () => {
        locked({ access: null });
        // Stands in for the locked middleware: what it leaves on the request.
        const as = (who) => app((req, res, next) => { req.auth_key_name = who === 'device' ? 'Laptop' : null; req.auth_member = who === 'member' ? { server_id: 'laptop' } : null; next(); });
        expect((await callApp(as('device'), 'GET', '/health')).body.peer_calls).toEqual({ made: 2, in_flight: 0, peak_in_flight: 1, failed: 1 });
        expect((await callApp(as('member'), 'GET', '/health')).body.peer_calls).toEqual({ made: 2, in_flight: 0, peak_in_flight: 1, failed: 1 });
        const unpaired = (await callApp(as('nobody'), 'GET', '/health')).body;
        expect(unpaired).toMatchObject({ service: 'clarity-server', locked: true });
        expect(unpaired).not.toHaveProperty('peer_calls');
    });
});
