// clarity-server/tests/security/lockedCors.test.js
//
// A LOCKED SERVER'S REFUSAL CAN BE READ BY A HOME-NETWORK PAGE (2026-11-28).
//
// What this protects: a page at http://server-4:3009, paired only
// with that server, heard "workstation can't be reached", "home-server can't be reached",
// "office-server can't be reached". Each of those LOCKED servers answered 401, but sent
// no Access-Control-Allow-Origin for that page, so the browser hid the 401 and
// the page could not say "Not paired with ... yet". So:
//   - a locked server echoes the Origin of any home-network page (a bare name,
//     an IP, .local, a tailnet name), without credentials, on its 401 and on
//     the preflight for the headers the page sends;
//   - never for a public DNS name, nor a loopback page on another port;
//   - what such a page can do without a key is unchanged: the guarded public
//     routes still refuse it, and /health gives the public fields only;
//   - with a key (a member's page, by name, IP or .local), it is answered;
//   - an unlocked server answers as before: its own and its fleet's pages only.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import cors from 'cors';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createAuthMiddleware } from '../../lib/auth.js';
import { isLocked } from '../../lib/access.js';
import { createLockedAuthRouter } from '../../lib/routes/authKeys.js';
import healthRouter from '../../lib/routes/health.js';
import { initAllowedOrigins, corsOptions, __resetAllowedOriginsForTests } from '../../lib/allowedOrigins.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';

const KEY = 'b'.repeat(43);
const HOME_PAGES = ['http://server-4:3009', 'http://100.64.0.18:3009', 'http://home-server.local:3009', 'https://home-server.example.ts.net:3409'];
const NOT_HOME = ['https://evil.example.com', 'http://localhost:5555'];
const FLEET_PAGE = 'http://office-server:3009';
let dir, httpServer, base;

async function start({ lock = true } = {}) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locked-cors-'));
    if (lock) locked({ access: { keys: [record(KEY, { key_name: 'Laptop' })] }, file: path.join(dir, 'access-3009.json') });
    else unlocked();
    initAllowedOrigins({ port: 3009, fleet: () => [{ server_id: 'office-server', addresses: [FLEET_PAGE] }], locked: isLocked });
    const app = express();
    app.use(cors(corsOptions()));
    app.use(createAuthMiddleware());
    app.use(express.json());
    app.use(healthRouter);
    const lockedRouter = createLockedAuthRouter({ port: 3009, bindHost: '127.0.0.1' });
    app.use((req, res, next) => (isLocked() ? lockedRouter(req, res, next) : next()));
    app.get('/api/projects', (req, res) => res.json({ ok: true, projects: ['secret'] }));
    httpServer = http.createServer(app);
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${httpServer.address().port}`;
}

/** A request with any Origin (fetch keeps its own). */
const send = (method, p, headers = {}, body) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request(`${base}${p}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => { let parsed = null; try { parsed = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, body: parsed }); });
    });
    r.on('error', reject);
    r.end(data);
});
const PAGE_HEADERS = 'authorization,x-clarity-device,content-type';
const preflight = (origin, p = '/api/auth/whoami') => send('OPTIONS', p, { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': PAGE_HEADERS });

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
    if (httpServer) await new Promise(r => httpServer.close(() => r()));
    httpServer = null;
    unlocked();
    __resetAllowedOriginsForTests();
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
});

describe('a locked server', () => {
    it("lets a home-network page read its 401, without credentials", async () => {
        await start();
        for (const origin of HOME_PAGES) {
            const r = await send('GET', '/api/auth/whoami', { Origin: origin });
            expect(r.status).toBe(401);
            expect(r.body).toEqual({ ok: false, error: 'This server needs pairing' });
            expect(r.headers['access-control-allow-origin']).toBe(origin);
            expect(r.headers['access-control-allow-credentials']).toBeUndefined();
        }
    });

    it('answers the preflight for the headers the page sends', async () => {
        await start();
        for (const origin of HOME_PAGES) {
            const r = await preflight(origin);
            expect(r.status).toBe(204);
            expect(r.headers['access-control-allow-origin']).toBe(origin);
            expect(r.headers['access-control-allow-headers']).toBe(PAGE_HEADERS);
            expect(r.headers['access-control-allow-credentials']).toBeUndefined();
        }
    });

    it('never for a public name, nor a loopback page on another port', async () => {
        await start();
        for (const origin of NOT_HOME) {
            expect((await send('GET', '/api/auth/whoami', { Origin: origin })).headers['access-control-allow-origin']).toBeUndefined();
            expect((await preflight(origin)).headers['access-control-allow-origin']).toBeUndefined();
        }
    });

    it('still gives such a page without a key nothing but refusals and the public health', async () => {
        await start();
        const origin = HOME_PAGES[0];
        expect((await send('GET', '/api/projects', { Origin: origin })).status).toBe(401);
        expect((await send('POST', '/api/auth/pair-requests', { Origin: origin }, { device_id: 'd-1', device_name: 'Phone' })).status).toBe(403);
        expect((await send('POST', '/api/auth/pair/redeem', { Origin: origin }, { code: 'x' })).status).toBe(403);
        expect((await send('POST', '/api/auth/pair/local', { Origin: origin }, {})).status).toBe(403);
        expect((await send('GET', '/health', { Origin: origin })).body).toEqual({ status: 'ok', service: 'clarity-server', version: expect.any(String), wire_version: expect.anything(), folder_claims: true, locked: true, server_name: expect.any(String) });
    });

    it("answers a member's page, by name, IP or .local, that holds a key", async () => {
        await start();
        for (const origin of HOME_PAGES) {
            const r = await send('GET', '/api/projects', { Origin: origin, Authorization: `Bearer ${KEY}` });
            expect(r.status).toBe(200);
            expect(r.headers['access-control-allow-origin']).toBe(origin);
        }
    });
});

describe('an unlocked server is unchanged', () => {
    it('answers its fleet pages, with credentials, and no other home-network page', async () => {
        await start({ lock: false });
        const fleet = await send('GET', '/health', { Origin: FLEET_PAGE, Host: 'office-server:3009' });
        expect(fleet.headers['access-control-allow-origin']).toBe(FLEET_PAGE);
        expect(fleet.headers['access-control-allow-credentials']).toBe('true');
        for (const origin of HOME_PAGES) {
            expect((await send('GET', '/health', { Origin: origin })).headers['access-control-allow-origin']).toBeUndefined();
            expect((await preflight(origin, '/health')).headers['access-control-allow-origin']).toBeUndefined();
        }
    });
});
