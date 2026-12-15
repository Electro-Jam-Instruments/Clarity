// clarity-server/tests/security/listen.test.js
//
// WHERE A LOCKED SERVER LISTENS (TODO 023, 4.8 and 7.7; stage 2).
//
// What this protects:
//   - "Let other devices reach this server" changes where the server listens IN
//     PLACE: the same port, no restart, a connected page stays connected;
//   - back to this computer only, a connection from another machine is ended,
//     and one from this computer is kept;
//   - the choice is saved as `listen` in the access file, and every page hears it;
//   - any key may change it, and so may clarity-access as a direct local script;
//     a browser page without a key may not;
//   - refused on an unlocked server, and when the launcher sets BIND_HOST;
//   - GET /api/security says where it listens;
//   - a removed device is told to every page (key-removed), and the device list
//     says where each key was last used from.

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
import { watchLockedSockets } from '../../lib/authKeys.js';
import { createLockedAuthRouter } from '../../lib/routes/authKeys.js';
import { createSecurityRouter } from '../../lib/routes/security.js';
import { watchListeners, relisten, listeningHost, hostFor, listenOf } from '../../lib/listen.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';

const BRETT = 'b'.repeat(43);
const PIXEL = 'p'.repeat(43);
let dir, accessFile, httpServer, ioServer, port, heard;
const clients = [];

async function start({ launcher = false, unlockedServer = false } = {}) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listen-'));
    accessFile = path.join(dir, 'access-3001.json');
    heard = [];
    const access = { keys: [record(BRETT, { key_name: 'Brett laptop' }), record(PIXEL, { key_name: 'Pixel 8' })], listen: 'this-computer' };
    if (unlockedServer) unlocked();
    else locked({ access, file: accessFile, broadcast: (event, payload) => heard.push({ event, payload }),
        relisten: (listen) => relisten(hostFor(listen)), listenNow: () => listenOf(listeningHost()), listenByLauncher: () => launcher });
    const app = express();
    app.use(createAuthMiddleware());
    app.use(express.json());
    const lockedRouter = createLockedAuthRouter({ port: 3001, bindHost: '127.0.0.1' });
    app.use((req, res, next) => (isLocked() ? lockedRouter(req, res, next) : next()));
    app.use(createSecurityRouter({ port: 3001 }));
    httpServer = http.createServer(app);
    ioServer = new Server(httpServer);
    ioServer.use(createSocketAuthGuard());
    watchLockedSockets(ioServer);
    watchListeners([httpServer], '127.0.0.1');
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    port = httpServer.address().port;
}

function connect(host, token = BRETT) {
    const socket = connectClient(`http://${host}:${port}`, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token } });
    clients.push(socket);
    return new Promise((resolve) => {
        socket.once('connect', () => resolve({ socket, refused: null }));
        socket.once('connect_error', (e) => resolve({ socket, refused: e.message }));
    });
}

const req = (method, p, { key, body, headers = {} } = {}) => fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });
const setListen = (listen, opts = {}) => req('PUT', '/api/security/listen', { body: { listen }, ...opts }).then(json);
const savedListen = () => JSON.parse(fs.readFileSync(accessFile, 'utf8')).listen;

/** An address of this machine that is not loopback, or null (then that part is skipped). */
const otherAddress = () => Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address || null;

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

describe('let other devices reach this server: in place, no restart', () => {
    it('listens on 0.0.0.0 on the same port, keeps a connected page, saves listen, and every page hears it', async () => {
        await start();
        const page = await connect('127.0.0.1');
        expect(page.refused).toBeNull();
        const r = await setListen('network', { key: BRETT });
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ ok: true, listen: 'network' });
        expect(['present', 'missing', 'unknown']).toContain(r.body.firewall_rule);
        expect(httpServer.address()).toMatchObject({ address: '0.0.0.0', port });
        expect(savedListen()).toBe('network');
        expect(heard).toContainEqual({ event: 'listen-changed', payload: { server_id: 'office-server', listen: 'network' } });
        expect(page.socket.connected).toBe(true);
        expect((await req('GET', '/api/security', { key: BRETT }).then(json)).body).toMatchObject({ ok: true, listen: 'network', listen_by_launcher: false });
    });

    it('back to this computer only: 127.0.0.1 again; a page on another machine is ended, a page here is kept', async () => {
        await start();
        await setListen('network', { key: BRETT });
        const here = await connect('127.0.0.1');
        const address = otherAddress();
        const away = address ? await connect(address) : null;
        if (away) expect(away.refused).toBeNull();
        const gone = away ? new Promise(r => away.socket.once('disconnect', r)) : null;
        const r = await setListen('this-computer', { key: BRETT });
        expect(r.body).toMatchObject({ ok: true, listen: 'this-computer' });
        expect(httpServer.address()).toMatchObject({ address: '127.0.0.1', port });
        expect(savedListen()).toBe('this-computer');
        if (gone) await gone;
        expect(here.socket.connected).toBe(true);
        if (address) expect((await connect(address)).refused).toBeTruthy();
    });

    it('clarity-access, a direct local script on this machine, may change it without a key', async () => {
        await start();
        expect((await setListen('network')).body).toMatchObject({ ok: true, listen: 'network' });
        expect((await setListen('this-computer')).body).toMatchObject({ ok: true, listen: 'this-computer' });
    });

    it('a browser page without a key may not; nor a wrong key', async () => {
        await start();
        expect((await setListen('network', { headers: { Origin: `http://localhost:${port}`, 'Sec-Fetch-Site': 'same-origin' } })).status).toBe(401);
        expect((await setListen('network', { key: 'w'.repeat(43), headers: { Origin: `http://localhost:${port}` } })).status).toBe(401);
        expect(httpServer.address().address).toBe('127.0.0.1');
    });

    it('refused when the launcher sets BIND_HOST', async () => {
        await start({ launcher: true });
        expect(await setListen('network', { key: BRETT })).toMatchObject({ status: 409, body: { error: 'Set by the way this server is started.' } });
        expect((await req('GET', '/api/security', { key: BRETT }).then(json)).body).toMatchObject({ listen: 'this-computer', listen_by_launcher: true });
        expect(httpServer.address().address).toBe('127.0.0.1');
    });

    it('refused for a value that is not network or this-computer', async () => {
        await start();
        expect((await setListen('everywhere', { key: BRETT })).status).toBe(400);
    });

    it('refused on an unlocked server: it listens where its BIND_HOST says', async () => {
        await start({ unlockedServer: true });
        expect((await setListen('network', { key: BRETT })).status).toBe(409);
        expect(httpServer.address().address).toBe('127.0.0.1');
    });
});

describe('the device list (5.2)', () => {
    it('a removed device is told to every page, and each record says where it was last used from', async () => {
        await start();
        await req('GET', '/api/auth/whoami', { key: PIXEL, headers: { 'x-clarity-device': 'dev-pixel8aaaa', 'x-clarity-device-name': 'Pixel 8' } });
        const list = (await req('GET', '/api/auth/keys', { key: BRETT }).then(json)).body.keys;
        expect(list.find(k => k.key_name === 'Pixel 8')).toMatchObject({ last_address: '127.0.0.1' });
        const pixel = list.find(k => k.key_name === 'Pixel 8');
        expect((await req('DELETE', `/api/auth/keys/${pixel.key_id}`, { key: BRETT })).status).toBe(200);
        expect(heard).toContainEqual({ event: 'key-removed', payload: { server_id: 'office-server', key_id: pixel.key_id, key_name: 'Pixel 8' } });
    });
});
