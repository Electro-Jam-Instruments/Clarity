// clarity-server/tests/security/locked.test.js
//
// A LOCKED SERVER (TODO 023, section 4).
//
// What this protects:
//   - EVERY CALLER IS REFUSED WITHOUT A KEY, including this machine (loopback):
//     HTTP and sockets. Where a caller comes from never grants anything (4.1);
//   - the public routes answer without a key (4.3), and the request guard
//     stands in front of redeem;
//   - a key is made only by pairing: a link (10 minutes, once) redeemed for a
//     new key of the device's own - its hash kept, never the key (7.4);
//   - a link opened is not a link used: only redeem uses it, and only once;
//   - clarity-pair: a direct local script only; --first only while no device
//     is paired; loud - every page hears it (4.7);
//   - "Use this browser": only a page at localhost on this computer gets a key
//     with one press, and every page hears it, loudly (Design 1);
//   - a link made on a localhost page carries the machine's name (Design 1);
//   - removing a key drops that device at once; the last device key cannot
//     be removed that way (7.10);
//   - no raw keys and no mode on a locked server (D15).

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Server } from 'socket.io';
import { io as connectClient } from 'socket.io-client';
import { createAuthMiddleware, createSocketAuthGuard } from '../../lib/auth.js';
import { isLocked } from '../../lib/access.js';
import { watchLockedSockets, __linksForTests } from '../../lib/authKeys.js';
import { createLockedAuthRouter } from '../../lib/routes/authKeys.js';
import healthRouter from '../../lib/routes/health.js';
import { machineName } from '../../lib/serverIdentity.js';
import { unlocked, locked, record, savedRecords } from '../fixtures/accessState.js';

const BRETT = 'b'.repeat(43);
const OLD_SHARED = 'f'.repeat(43);   // what a set's shared key looked like: no key at all now
let dir, accessFile, httpServer, ioServer, base, heard;
const clients = [];

async function start({ keys = [record(BRETT, { key_name: 'Brett laptop' })], bindHost = '127.0.0.1' } = {}) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'locked-'));
    accessFile = path.join(dir, 'access-3001.json');
    heard = [];
    locked({ access: { keys }, file: accessFile, broadcast: (event, payload) => heard.push({ event, payload }) });
    const app = express();
    app.use(createAuthMiddleware());
    app.use(express.json());
    app.use(healthRouter);
    const lockedRouter = createLockedAuthRouter({ port: 3001, bindHost });
    app.use((req, res, next) => (isLocked() ? lockedRouter(req, res, next) : next()));
    app.get('/api/projects', (req, res) => res.json({ ok: true }));
    httpServer = http.createServer(app);
    ioServer = new Server(httpServer);
    ioServer.use(createSocketAuthGuard());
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

const req = (method, p, { key, body, headers = {} } = {}) => fetch(`${base}${p}`, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
/** A request with any Host header (fetch keeps its own). */
const raw = (method, p, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const r = http.request(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => { let parsed = null; try { parsed = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: parsed }); });
    });
    r.on('error', reject);
    r.end(data);
});
const codeOf = (link) => JSON.parse(Buffer.from(link.split('#pair=')[1], 'base64url').toString('utf8'));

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
    jest.useRealTimers();
});

describe('every caller is refused without a key - even on this machine', () => {
    it('HTTP from loopback, with no key, a wrong key, or an old shared key: 401', async () => {
        await start();
        expect((await req('GET', '/api/projects')).status).toBe(401);
        expect((await req('GET', '/api/projects', { key: 'w'.repeat(43) })).status).toBe(401);
        expect((await req('GET', '/api/projects', { key: OLD_SHARED })).status).toBe(401);
        expect((await req('GET', '/api/auth/whoami')).status).toBe(401);
        expect((await req('GET', '/api/projects', { key: BRETT })).status).toBe(200);
    });

    it('a socket from loopback with no key, or an old shared key, is refused; a paired key connects', async () => {
        await start();
        expect((await connect(undefined)).refused).toMatch(/Unauthorized/);
        expect((await connect(OLD_SHARED)).refused).toMatch(/Unauthorized/);
        expect((await connect(BRETT)).refused).toBeNull();
    });

    it('the public routes answer without a key', async () => {
        await start();
        expect((await req('GET', '/health')).status).toBe(200);
        expect((await req('GET', '/api/health')).status).toBe(200);
        expect((await json(await req('POST', '/api/auth/pair/redeem', { body: { code: 'nope' } }))).body).toMatchObject({ ok: false, reason: 'link-unknown' });
    });

    it('the request guard stands in front of redeem: a website in a browser is refused', async () => {
        await start();
        expect((await req('POST', '/api/auth/pair/redeem', { body: { code: 'x' }, headers: { Origin: 'https://evil.example.com' } })).status).toBe(403);
    });

    // refusals are said once a minute per device, so a refused pairing link hid behind
    // that device's other refusals (an old key it still sent). A refused redeem is always said.
    it("a refused redeem is always in the log, one line, no key - even right after that device's other refusals", async () => {
        await start();
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const device = { 'X-Clarity-Device': 'dev-edge000001' };
            expect((await req('GET', '/api/projects', { key: OLD_SHARED, headers: device })).status).toBe(401);
            for (let i = 0; i < 2; i++) {
                expect((await req('POST', '/api/auth/pair/redeem', { key: OLD_SHARED, body: { code: 'x' }, headers: { ...device, Origin: 'https://evil.example.com' } })).status).toBe(403);
            }
            const lines = warn.mock.calls.map(c => String(c[0]));
            expect(lines.filter(l => l.includes('Refused POST /api/auth/pair/redeem'))).toHaveLength(2);
            expect(lines.filter(l => l.includes('Refused GET /api/projects'))).toHaveLength(1);
            expect(lines.join(' ')).not.toContain(OLD_SHARED);
        } finally { warn.mockRestore(); }
    });

    it('no raw keys and no mode on a locked server (D15)', async () => {
        await start();
        expect((await req('POST', '/api/auth/keys', { key: BRETT, body: { key_name: 'mine', key: 'm'.repeat(43) } })).status).toBe(404);
        expect((await req('PUT', '/api/auth/mode', { key: BRETT, body: { auth_mode: 'warn' } })).status).toBe(404);
    });

    it('whoami says which record a key is', async () => {
        await start();
        expect((await json(await req('GET', '/api/auth/whoami', { key: BRETT }))).body).toMatchObject({ ok: true, key_name: 'Brett laptop', key_kind: 'browser', server_id: 'office-server' });
    });
});

describe('pairing links (7.4)', () => {
    it('a key holder makes a link at an address; redeemed once, it gives a NEW key of the device\'s own, kept only as a hash', async () => {
        await start();
        const made = (await json(await req('POST', '/api/auth/pair', { key: BRETT, body: { address: 'http://home-server:3001' } }))).body;
        expect(made.link).toMatch(/^http:\/\/home-server:3001#pair=/);
        expect(codeOf(made.link)).toMatchObject({ server: 'http://home-server:3001', id: 'office-server' });
        expect(Date.parse(made.expires_at) - Date.now()).toBeGreaterThan(9 * 60 * 1000);
        const { code } = codeOf(made.link);
        const paired = (await json(await req('POST', '/api/auth/pair/redeem', { body: { code, device_id: 'dev-pixel8aaaa', device_name: 'Pixel 8' } }))).body;
        expect(paired).toMatchObject({ ok: true, key_name: 'Pixel 8', server_id: 'office-server', members: [] });
        expect(paired.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect((await req('GET', '/api/projects', { key: paired.key })).status).toBe(200);
        const saved = fs.readFileSync(accessFile, 'utf8');
        expect(saved).not.toContain(paired.key);
        expect(savedRecords(saved).find(k => k.key_id === paired.key_id)).toMatchObject({ key_kind: 'browser', paired_how: 'link', paired_by: expect.stringMatching(/^k-/) });
        // Once only.
        expect((await json(await req('POST', '/api/auth/pair/redeem', { body: { code } }))).status).toBe(410);
        expect(heard).toContainEqual({ event: 'key-paired', payload: expect.objectContaining({ key_name: 'Pixel 8', paired_how: 'link' }) });
    });

    it("a link made with a name names the device it pairs, over the device's own name", async () => {
        await start();
        const { link } = (await json(await req('POST', '/api/auth/pair', { key: BRETT, body: { address: 'http://home-server:3001', label: 'Studio laptop' } }))).body;
        const paired = (await json(await req('POST', '/api/auth/pair/redeem', { body: { code: codeOf(link).code, device_id: 'dev-studio0001', device_name: 'Browser on Win32' } }))).body;
        expect(paired).toMatchObject({ ok: true, key_name: 'Studio laptop' });
        expect(savedRecords(fs.readFileSync(accessFile, 'utf8')).find(k => k.key_id === paired.key_id).key_name).toBe('Studio laptop');
    });

    it("a link made in Settings has no name of its own: the device is named by its own name, not the linking device's (H5)", async () => {
        await start();
        const { link } = (await json(await req('POST', '/api/auth/pair', { key: BRETT, body: { address: 'http://home-server:3001' } }))).body;
        const paired = (await json(await req('POST', '/api/auth/pair/redeem', { body: { code: codeOf(link).code, device_id: 'dev-pixel00001', device_name: 'Pixel 8' } }))).body;
        expect(paired).toMatchObject({ ok: true, key_name: 'Pixel 8' });
    });

    it('clarity-pair --device names the device it pairs, over its own name', async () => {
        await start();
        const { link } = (await json(await req('POST', '/api/auth/pair/local', { body: { address: 'http://localhost:3001', label: 'Studio laptop' } }))).body;
        const paired = (await json(await req('POST', '/api/auth/pair/redeem', { body: { code: codeOf(link).code, device_id: 'dev-studio0002', device_name: 'Browser on Win32' } }))).body;
        expect(paired).toMatchObject({ ok: true, key_name: 'Studio laptop' });
    });

    it('a clarity-pair link has no name of its own: the device names itself', async () => {
        await start();
        const { link } = (await json(await req('POST', '/api/auth/pair/local', { body: { address: 'http://localhost:3001' } }))).body;
        const paired = (await json(await req('POST', '/api/auth/pair/redeem', { body: { code: codeOf(link).code, device_id: 'dev-laptop0001', device_name: 'laptop' } }))).body;
        expect(paired).toMatchObject({ ok: true, key_name: 'laptop' });
    });

    it('a link is good for 10 minutes, then it is refused', async () => {
        await start();
        const { link } = (await json(await req('POST', '/api/auth/pair', { key: BRETT, body: { address: 'http://home-server:3001' } }))).body;
        const entry = __linksForTests().get(codeOf(link).code);
        entry.expires = Date.now() - 1;
        expect((await req('POST', '/api/auth/pair/redeem', { body: { code: codeOf(link).code } })).status).toBe(410);
    });

    it('making a link needs a key', async () => {
        await start();
        expect((await req('POST', '/api/auth/pair', { body: {} })).status).toBe(401);
    });
});

describe('clarity-pair (4.7)', () => {
    it('works only as a direct local script: a browser page, or a proxied request, is refused', async () => {
        await start();
        expect((await req('POST', '/api/auth/pair/local', { body: {}, headers: { Origin: 'http://localhost:5173' } })).status).toBe(403);
        expect((await req('POST', '/api/auth/pair/local', { body: {}, headers: { 'X-Forwarded-For': '192.168.1.5' } })).status).toBe(403);
    });

    it('a server locked with NO keys is paired by it - the recovery path - and every page hears it, loudly', async () => {
        await start({ keys: [] });
        expect((await req('GET', '/api/projects', { key: BRETT })).status).toBe(401);
        const made = (await json(await req('POST', '/api/auth/pair/local', { body: { first: true, account: 'ClarityService' } }))).body;
        expect(made).toMatchObject({ ok: true, address: expect.stringMatching(/^http:\/\/localhost:3001$/) });
        expect(heard[0]).toEqual({ event: 'pair-link-by-command', payload: expect.objectContaining({ server_id: 'office-server', account: 'ClarityService' }) });
        const paired = (await json(await req('POST', '/api/auth/pair/redeem', { body: { code: codeOf(made.link).code, device_name: 'Brett Edge' } }))).body;
        expect(paired.ok).toBe(true);
        expect(heard[1]).toEqual({ event: 'key-paired', payload: expect.objectContaining({ key_name: 'Brett Edge', paired_how: 'command' }) });
        expect((await req('GET', '/api/projects', { key: paired.key })).status).toBe(200);
        expect(savedRecords(fs.readFileSync(accessFile, 'utf8'))[0]).toMatchObject({ paired_how: 'command', paired_by: 'command' });
    });

    it('--first is refused once a device is paired; without it, another link is made', async () => {
        await start();
        expect((await req('POST', '/api/auth/pair/local', { body: { first: true } })).status).toBe(409);
        expect((await req('POST', '/api/auth/pair/local', { body: { address: 'http://workstation:3001' } })).status).toBe(200);
    });
});

describe('"Use this browser" on the server\'s own computer (Design 1)', () => {
    const THIS = '/api/auth/pair/this-browser';
    const DEVICE = { device_id: 'dev-edge000001', device_name: 'Edge on Windows' };
    const port = () => new URL(base).port;
    const localPage = () => ({ Host: `localhost:${port()}`, Origin: `http://localhost:${port()}` });

    it('a page at localhost on this computer gets a NEW key of its own with one press; every page hears it, and the control log has it', async () => {
        await start();
        const r = await raw('POST', THIS, { headers: localPage(), body: DEVICE });
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ ok: true, key_name: 'Edge on Windows', server_id: 'office-server' });
        expect(r.body.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect((await req('GET', '/api/projects', { key: r.body.key })).status).toBe(200);
        expect(savedRecords(fs.readFileSync(accessFile, 'utf8')).find(k => k.key_id === r.body.key_id)).toMatchObject({ key_kind: 'browser', paired_how: 'this-computer', paired_by: 'this-computer' });
        expect(heard.filter(h => h.event === 'key-paired')).toEqual([{ event: 'key-paired', payload: expect.objectContaining({ key_name: 'Edge on Windows', paired_how: 'this-computer' }) }]);
        expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^\[CONTROL\] pair-this-browser /));
        // 127.0.0.1 and its own Origin are the same page.
        expect((await raw('POST', THIS, { headers: { Host: `127.0.0.1:${port()}`, Origin: `http://127.0.0.1:${port()}` }, body: DEVICE })).status).toBe(200);
    });

    it.each([
        ["the machine's name as Host", () => ({ Host: `home-server:${port()}`, Origin: `http://home-server:${port()}` })],
        ['the LAN address as Host', () => ({ Host: `192.168.1.20:${port()}`, Origin: `http://192.168.1.20:${port()}` })],
        ['no Origin (a script)', () => ({ Host: `localhost:${port()}` })],
        ['another page at localhost', () => ({ Host: `localhost:${port()}`, Origin: 'http://localhost:5173' })],
        ['a website', () => ({ Host: `localhost:${port()}`, Origin: 'https://evil.example.com' })],
        ['a proxy on this computer', () => ({ ...localPage(), 'X-Forwarded-For': '192.168.1.21' })],
        ['another port as Host', () => ({ Host: 'localhost:3001', Origin: 'http://localhost:3001' })]
    ])('refused, 403, with no key made: %s', async (_l, headers) => {
        await start();
        const r = await raw('POST', THIS, { headers: headers(), body: DEVICE });
        expect(r.status).toBe(403);
        expect(r.body).toMatchObject({ ok: false });
        expect(r.body.key).toBeUndefined();
        expect(heard.filter(h => h.event === 'key-paired')).toEqual([]);
    });

    it('an unlocked server has no such route (404), as with its other key routes', async () => {
        await start();
        unlocked();
        expect((await raw('POST', THIS, { headers: localPage(), body: DEVICE })).status).toBe(404);
    });
});

describe('a link is for a name, never for localhost (Design 1)', () => {
    it("made on a localhost page of a server other devices can reach: the machine's name", async () => {
        await start({ bindHost: '0.0.0.0' });
        const name = machineName();
        for (const address of ['http://localhost:3001', 'http://127.0.0.1:3001', 'http://[::1]:3001']) {
            const made = (await json(await req('POST', '/api/auth/pair', { key: BRETT, body: { address } }))).body;
            expect(made).toMatchObject({ ok: true, address: `http://${name}:3001` });
            expect(codeOf(made.link).server).toBe(`http://${name}:3001`);
        }
        // An address that is already a name stays.
        expect((await json(await req('POST', '/api/auth/pair', { key: BRETT, body: { address: 'http://home-server.local:3001' } }))).body.address).toBe('http://home-server.local:3001');
        // clarity-pair: the same address.
        expect((await json(await req('POST', '/api/auth/pair/local', { body: {} }))).body.address).toBe(`http://${name}:3001`);
    });

    it('a server that listens on its own computer only keeps localhost - nothing else would answer', async () => {
        await start();
        expect((await json(await req('POST', '/api/auth/pair', { key: BRETT, body: { address: 'http://localhost:3001' } }))).body.address).toBe('http://localhost:3001');
    });
});

describe('removing a device (7.10)', () => {
    it('drops that device at once; the last device key cannot go this way', async () => {
        const phone = 'p'.repeat(43);
        await start({ keys: [record(BRETT), record(phone, { key_name: 'Phone' })] });
        const { socket } = await connect(phone);
        const gone = new Promise(r => socket.once('disconnect', r));
        const ids = JSON.parse(JSON.stringify((await json(await req('GET', '/api/auth/keys', { key: BRETT }))).body.keys));
        const phoneId = ids.find(k => k.key_name === 'Phone').key_id;
        expect((await req('DELETE', `/api/auth/keys/${phoneId}`, { key: BRETT })).status).toBe(200);
        await gone;
        expect((await req('GET', '/api/projects', { key: phone })).status).toBe(401);
        const brettId = ids.find(k => k.key_kind === 'browser' && k.key_name !== 'Phone').key_id;
        expect((await json(await req('DELETE', `/api/auth/keys/${brettId}`, { key: BRETT }))).body.error).toMatch(/last paired device/);
    });
});
