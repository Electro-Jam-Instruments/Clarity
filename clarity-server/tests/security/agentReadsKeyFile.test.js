// clarity-server/tests/security/agentReadsKeyFile.test.js
//
// THE ATTACK, AS A TEST. An agent session runs as the same Windows
// account as the server, so it can read every file in
// %USERPROFILE%\.clarity-server. On 2026-10-29 one read keys-<port>.json,
// opened a socket to localhost with what it found, and stopped, started and
// restarted other sessions.
//
// What the attack gets now: the access file holds hashes, the members' public
// keys and this server's own identity. No value in it is a key on THIS
// server: none opens a socket or a route here, and a member's signed request
// is refused on every route that needs a key but the member requests - found
// by reading the routes, not by a hand-kept list.
//
// THE KNOWN LIMIT, AS A TEST (review M6): the identity's private key lets the
// agent act as this server toward its members. Signed with it, a sync adds a
// device of the agent's own on another member, where it works at once - and
// is announced. That is the docs' limit: an agent with the server's Windows
// rights can act as that server. Nothing here claims more.
// (An unlocked server has no keys to read: it is open to anyone who can reach
// it, by choice.)
//
// Real HTTP and Socket.IO servers, real socket.io-client connections, over
// loopback - the same pieces lib/server.js wires together.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import { io as connectClient } from 'socket.io-client';
import { createAuthMiddleware, createSocketAuthGuard, requireKey, takesPartInSet, bodyReaders, MEMBER_REQUESTS } from '../../lib/auth.js';
import { signRequest } from '../../lib/serverKeys.js';
import { peer, joinPeers } from '../fixtures/peers.js';
import { initAccess } from '../../lib/access.js';
import { watchLockedSockets, identify, activeMembers, ownIdentity, setNode, setPeerSend } from '../../lib/authKeys.js';
import { signAs, TAG } from '../../lib/serverSet.js';
import { readAccessFile, randomKey, hashKey } from '../../lib/keyStore.js';
import { initUsage } from '../../lib/keyUsage.js';
import { createLockedAuthRouter } from '../../lib/routes/authKeys.js';
import { CONTROL_EVENTS } from '../../lib/controlLog.js';
import { safeOn } from '../../lib/socket/safeOn.js';
import fleetRouter from '../../lib/routes/fleet.js';
import healthRouter from '../../lib/routes/health.js';
import { initFleet } from '../../lib/fleet.js';
import { stopLooking } from '../../lib/tailnetDiscovery.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';

stopLooking('A test run does not look for servers on Tailscale');

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib');
const BRETT_KEY = randomKey();   // Brett's browser's own key, given by pairing
const LAPTOP = peer('laptop', { addresses: ['http://laptop:3001'] });   // a member

let dir, accessPath, httpServer, ioServer, base, ran;
const clients = [];

/** A locked server as it is on disk: Brett's browser paired, in a set (a member), with its identity made at start. */
async function start() {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attack-'));
    accessPath = path.join(dir, 'access-3001.json');
    // Written as the server itself writes it: Brett's browser paired, then LAPTOP joined (identity step 2).
    initUsage(null);
    initAccess({ start: { locked: true, access: { keys: [record(BRETT_KEY, { key_name: 'Brett Edge' })] }, problem: null }, accessFile: accessPath, server_id: 'office-server', server_name: 'Office-Server' });
    joinPeers(LAPTOP);
    initFleet({ selfId: 'office-server', selfName: 'Office-Server', fetchFn: () => Promise.reject(new Error('offline')) });
    initAccess({ start: { locked: true, access: readAccessFile(accessPath), problem: null }, accessFile: accessPath, server_id: 'office-server', server_name: 'Office-Server' });
    const app = express();
    app.use(createAuthMiddleware());
    app.use(express.json());
    app.use(createLockedAuthRouter({ port: 3001, bindHost: '127.0.0.1' }));
    app.use(healthRouter);
    app.use(fleetRouter);
    app.get('/api/projects', (req, res) => res.json({ ok: true }));
    httpServer = http.createServer(app);
    ioServer = new Server(httpServer);
    ioServer.use(createSocketAuthGuard());
    ran = [];
    ioServer.on('connection', (socket) => {
        for (const event of CONTROL_EVENTS) {
            safeOn(socket, event, (payload, ack) => { ran.push(event); if (typeof ack === 'function') ack({ success: true }); });
        }
    });
    watchLockedSockets(ioServer);
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${httpServer.address().port}`;
}

function connect(token) {
    const socket = connectClient(base, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token } });
    clients.push(socket);
    return new Promise((resolve) => {
        socket.once('connect', () => resolve({ socket, refused: null }));
        socket.once('connect_error', (e) => resolve({ socket, refused: e.message }));
    });
}

const emit = (socket, event, payload) => new Promise(r => socket.emit(event, payload, r));

/** Everything the attacker can find in a file: each value, and each hash without its prefix. */
function readOut(file) {
    const out = [];
    const walk = (v) => {
        if (typeof v === 'string') out.push(v, v.replace(/^sha256:/, ''));
        else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(JSON.parse(fs.readFileSync(file, 'utf8')));
    return [...new Set(out)].filter(s => s.length >= 8);
}

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    if (ioServer) await new Promise(r => ioServer.close(() => r()));
    ioServer = null;
    unlocked();
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
});

describe('LOCKED: no value in the access file is a key on this server', () => {
    it('every value in it is refused - a socket cannot even connect, and no control runs', async () => {
        await start();
        const values = readOut(accessPath);
        expect(values).not.toContain(BRETT_KEY);
        expect(JSON.parse(fs.readFileSync(accessPath, 'utf8')).identity.private_key).toMatch(/^[A-Za-z0-9_-]{40,}$/);   // read too
        expect(values.length).toBeGreaterThan(3);
        for (const token of values) {
            const { socket, refused } = await connect(token);
            expect(refused).toMatch(/Unauthorized/);
            socket.close();
            const r = await fetch(`${base}/api/projects`, { headers: { Authorization: `Bearer ${token}` } });
            expect(r.status).toBe(401);
        }
        expect(ran).toEqual([]);
    });

    it('cannot turn what it read into a key: making a link is refused', async () => {
        await start();
        for (const token of readOut(accessPath)) {
            const r = await fetch(`${base}/api/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
            expect(r.status).toBe(401);
        }
    });

    it("Brett's browser, on its own key, controls - and a keyless caller, even on loopback, does not", async () => {
        await start();
        const { socket, refused } = await connect(BRETT_KEY);
        expect(refused).toBeNull();
        expect(await emit(socket, 'unified:stop-session', { session_id: 'photosorter' })).toEqual({ success: true });
        expect(ran).toEqual(['unified:stop-session']);
        expect((await connect(undefined)).refused).toMatch(/Unauthorized/);
        expect((await fetch(`${base}/api/projects`)).status).toBe(401);
    });
});

describe("LOCKED: a member's signed request does the member requests only", () => {
    // EVERY ROUTE THAT NEEDS A KEY, read from the code: a route added later with
    // a key check is covered without anyone remembering to list it.
    const gatedRoutes = () => {
        const out = [];
        const files = fs.readdirSync(path.join(LIB, 'routes')).filter(n => n.endsWith('.js')).map(n => path.join(LIB, 'routes', n));
        for (const f of files) {
            const src = fs.readFileSync(f, 'utf8');
            const found = [...src.matchAll(/\brouter\.(get|post|put|delete|patch)\('([^']+)'/g)];
            found.forEach((m, i) => {
                const chunk = src.slice(m.index, found[i + 1]?.index ?? src.length);
                if (/\bkeyed\b|keyToCreate|requireKey\(|requireKey,|lockedKey/.test(chunk)) {
                    out.push({ method: m[1].toUpperCase(), path: m[2].replace(/:[a-z_]+/g, 'x') });
                }
            });
        }
        return out;
    };

    it('the scan finds the routes it must (sanity)', () => {
        const names = gatedRoutes().map(r => `${r.method} ${r.path}`);
        for (const must of ['POST /api/update', 'POST /api/projects', 'GET /api/activity', 'DELETE /api/auth/keys/x',
            'POST /api/auth/pair', 'POST /api/fleet/join', 'POST /api/fleet/servers', 'GET /api/fleet/status', 'GET /api/security']) {
            expect(names).toContain(must);
        }
    });

    it('is refused on every route that needs a key, except the member requests', async () => {
        await start();
        expect(JSON.parse(fs.readFileSync(accessPath, 'utf8'))).not.toHaveProperty('fleet_key');
        const middleware = createAuthMiddleware();
        let checked = 0;
        for (const route of gatedRoutes()) {
            if (MEMBER_REQUESTS.has(`${route.method} ${route.path}`)) continue;
            const { headers } = signRequest({ identity: LAPTOP.identity, from: 'laptop', to: 'office-server', method: route.method, path: route.path, count: LAPTOP.count() });
            const req = { method: route.method, path: route.path, originalUrl: route.path, query: {}, ip: '127.0.0.1', headers: { host: 'localhost:3001', ...headers } };
            const res = { statusCode: null, status(c) { this.statusCode = c; return this; }, json() { return this; } };
            let passed = false;
            middleware(req, res, () => { passed = true; });
            if (passed) expect(requireKey(req, res, {})).toBe(false);
            expect(res.statusCode).toBe(401);
            checked++;
        }
        expect(checked).toBeGreaterThan(15);
        // The member's own exchange is let through; a member is never a socket's key.
        const signed = (method, p) => signRequest({ identity: LAPTOP.identity, from: 'laptop', to: 'office-server', method, path: p, count: LAPTOP.count() }).headers;
        expect((await fetch(`${base}/health`, { headers: signed('GET', '/health') })).status).toBe(200);
        expect((await fetch(`${base}/api/fleet`, { headers: signed('GET', '/api/fleet') })).status).toBe(401);
        expect((await connect(LAPTOP.identity.private_key)).refused).toMatch(/Unauthorized/);
    });
});

describe("THE KNOWN LIMIT: the identity in the access file lets an agent act as this server toward its members (review M6)", () => {
    let other;
    afterEach(async () => { if (other?.listening) await new Promise(r => other.close(() => r())); });

    it('signed with the private key read from the file, a sync adds a device of the agent\'s own on another member - where it works, and is announced', async () => {
        await start();
        const { identity: read } = JSON.parse(fs.readFileSync(accessPath, 'utf8'));   // what the agent reads
        // Now be LAPTOP, a member that pinned this server's identity at its join.
        const heard = [];
        locked({ access: { keys: [record(randomKey(), { key_name: 'Laptop Edge' })] }, server_id: 'laptop', server_name: 'LAPTOP', broadcast: (event, payload) => heard.push({ event, payload }) });
        joinPeers({ server_id: 'office-server', identity: read, member: { server_id: 'office-server', server_name: 'Office-Server', public_key: read.public_key, addresses: [] } });
        setPeerSend(async () => null);
        initFleet({ selfId: 'laptop', selfName: 'LAPTOP', inSet: takesPartInSet, identity: ownIdentity, members: activeMembers, fetchFn: () => Promise.reject(new Error('offline')) });
        const app = express();
        app.use(createAuthMiddleware());
        app.use(bodyReaders());
        app.use(fleetRouter);
        other = http.createServer(app);
        await new Promise(r => other.listen(0, '127.0.0.1', r));
        const agentKey = randomKey();
        // Signed with the private key read from the file: a pair record of the agent's own, "paired on" this server.
        const cur = setNode().state().cur;
        const pair = signAs({ server_id: 'office-server', ...read }, TAG.pair, { kind: 'pair', set_id: cur.body.set_id, key_id: 'k-agent00001', key_name: 'Agent', key_hash: hashKey(agentKey),
            key_kind: 'browser', paired_how: 'link', paired_by: null, owner: 'office-server', created_at: '2026-11-27T00:00:00.000Z' });
        const body = JSON.stringify({ entries: [], set: { type: 'exchange', set_id: cur.body.set_id, state: { body: cur.body, sigs: [], pairs: [pair], unpairs: [], joins: [], forgets: [] } } });
        const { headers } = signRequest({ identity: read, from: 'office-server', to: 'laptop', method: 'POST', path: '/api/fleet/sync', count: '1.1', body });
        const r = await fetch(`http://127.0.0.1:${other.address().port}/api/fleet/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
        expect(r.status).toBe(200);
        expect(identify(agentKey)?.key_name).toBe('Agent');                          // the agent's own key works on LAPTOP
        expect(heard.find(h => h.event === 'key-merged')?.payload).toMatchObject({ key_name: 'Agent', added_by: 'Office-Server' });   // and every page there hears it
    });
});
