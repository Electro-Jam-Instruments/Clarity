// clarity-server/tests/security/startState.test.js
//
// THE TWO STATES, AND WHAT A SERVER DECIDES AT START (lib/config.js
// resolveAccessState, lib/access.js).
//
// What this protects:
//   - a fresh profile with no settings starts UNLOCKED; CLARITY_ACCESS=unlocked
//     is unlocked even beside an access file, which it leaves alone.
//   - FAIL CLOSED: CLARITY_ACCESS=locked with the access file missing, damaged
//     or unreadable is locked with NO keys, and the log says how to recover; a
//     typo locks; an access file with no marker locks and writes the marker back.
//   - LOCKED, END TO END: clarity-pair makes a link, the device redeems it, its
//     key works; removed, it does not.
//   - UNLOCKED lets a keyless caller in, over HTTP and a socket.
//   - NO ROUTE FOR WARN, STRICT, THE SHARED KEY OR CONVERSION: 404 in both states.
//
// config.js reads its env file when it is imported, so the env is set first
// and the modules are imported after.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { execFileSync } from 'child_process';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { Server } from 'socket.io';
import { io as connectClient } from 'socket.io-client';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'start-state-'));
const ENV_FILE = path.join(dir, '.env');
const PROFILE = path.join(dir, 'profile');
const CONFIG_DIR = path.join(PROFILE, '.clarity-server');
fs.writeFileSync(ENV_FILE, '# scratch\n');
process.env.CLARITY_ENV_FILE = ENV_FILE;
for (const k of ['CLARITY_ACCESS', 'BIND_HOST', 'CLARITY_ALLOW_INSECURE_BIND', 'SERVER_PORT']) delete process.env[k];

const { resolveAccessState, loadConfig, envFileFor } = await import('../../lib/config.js');
const { initAccess, isLocked } = await import('../../lib/access.js');
const { createAuthMiddleware, createSocketAuthGuard } = await import('../../lib/auth.js');
const { watchLockedSockets } = await import('../../lib/authKeys.js');
const { hashKey } = await import('../../lib/keyStore.js');
const { initUsage } = await import('../../lib/keyUsage.js');
const { createLockedAuthRouter } = await import('../../lib/routes/authKeys.js');
const { createJoinRouter } = await import('../../lib/routes/joins.js');
const { createSecurityRouter } = await import('../../lib/routes/security.js');
const { createSessionControlRouter } = await import('../../lib/routes/sessionControl.js');
const { default: fleetRouter } = await import('../../lib/routes/fleet.js');
const { default: healthRouter } = await import('../../lib/routes/health.js');
const { initFleet } = await import('../../lib/fleet.js');
const { initAllowedOrigins, __resetAllowedOriginsForTests } = await import('../../lib/allowedOrigins.js');
const { __setLocalhostPeersForTests } = await import('../../lib/localhostPeers.js');
const { stopLooking } = await import('../../lib/tailnetDiscovery.js');
const { unlocked } = await import('../fixtures/accessState.js');

stopLooking('A test run does not look for servers on Tailscale');

const ACCESS_FILE = path.join(CONFIG_DIR, 'access-3001.json');
const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, NODE_ENV: process.env.NODE_ENV };
const CONFIG_JS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../lib/config.js');

/** Run as a real server start does - not as a jest run. */
function asServer(fn) {
    process.env.NODE_ENV = 'production';
    try { return fn(); } finally { process.env.NODE_ENV = saved.NODE_ENV; }
}

function startWith(start) {
    initUsage(null);
    initAccess({ start, accessFile: ACCESS_FILE, server_id: 'home-server', server_name: 'HOME-SERVER' });
}

let warn, httpServer, ioServer, base;
const clients = [];

/** The routers lib/server.js mounts, in its order, over real HTTP and Socket.IO. */
async function serve() {
    initFleet({ selfId: 'home-server', selfName: 'HOME-SERVER', getKey: () => null, fetchFn: () => Promise.reject(new Error('offline')) });
    const app = express();
    app.use(createAuthMiddleware());
    app.use(express.json());
    app.use(healthRouter);
    const lockedAuthRouter = express.Router().use(createLockedAuthRouter({ port: 3001, bindHost: '127.0.0.1' }), createJoinRouter());
    app.use((req, res, next) => (isLocked() ? lockedAuthRouter(req, res, next) : next()));
    app.use(fleetRouter);
    app.use(createSecurityRouter({ port: 3001 }));
    app.use(createSessionControlRouter());
    httpServer = http.createServer(app);
    ioServer = new Server(httpServer);
    ioServer.use(createSocketAuthGuard());
    watchLockedSockets(ioServer);
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${httpServer.address().port}`;
}

const call = (method, p, { key, body } = {}) => fetch(`${base}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
});

function connect(token) {
    const socket = connectClient(base, { transports: ['websocket'], reconnection: false, forceNew: true, auth: token ? { token } : {} });
    clients.push(socket);
    return new Promise((resolve) => {
        socket.once('connect', () => resolve(null));
        socket.once('connect_error', (e) => resolve(e.message));
    });
}

beforeEach(() => {
    fs.rmSync(PROFILE, { recursive: true, force: true });
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(ENV_FILE, '# scratch\n');
    process.env.USERPROFILE = PROFILE;
    process.env.HOME = PROFILE;
    delete process.env.CLARITY_ACCESS;
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    if (ioServer) await new Promise(r => ioServer.close(() => r()));
    ioServer = null;
    unlocked();
    __resetAllowedOriginsForTests();
    for (const k of ['USERPROFILE', 'HOME']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    for (const k of ['CLARITY_ACCESS', 'BIND_HOST', 'CLARITY_ALLOW_INSECURE_BIND', 'SERVER_PORT']) delete process.env[k];
    jest.restoreAllMocks();
});


describe('a fresh profile, and CLARITY_ACCESS=unlocked', () => {
    it('no settings and no access file: unlocked - loadConfig and the access state agree', async () => {
        const config = await asServer(() => loadConfig());
        expect(config.accessStart).toMatchObject({ locked: false, access: null });
        startWith(config.accessStart);
        expect(isLocked()).toBe(false);
        expect(fs.readFileSync(ENV_FILE, 'utf8')).toBe('# scratch\n');   // nothing written
    });

    it('CLARITY_ACCESS=unlocked beside an access file: unlocked, and the file is kept as it was', () => {
        const body = JSON.stringify({ keys: [], fleet_key: null });
        fs.writeFileSync(ACCESS_FILE, body);
        process.env.CLARITY_ACCESS = 'unlocked';
        expect(asServer(() => resolveAccessState(3001))).toMatchObject({ locked: false, access: null });
        expect(fs.readFileSync(ACCESS_FILE, 'utf8')).toBe(body);
    });

    it('unlocked on a network bind needs the insecure opt-in', async () => {
        process.env.BIND_HOST = '0.0.0.0';
        await expect(asServer(() => loadConfig())).rejects.toThrow(/Refusing to listen on 0\.0\.0\.0: this server is unlocked/);
        process.env.CLARITY_ALLOW_INSECURE_BIND = '1';
        expect((await asServer(() => loadConfig())).bindHost).toBe('0.0.0.0');
    });
});

describe('fail closed', () => {
    it.each([
        ['missing', () => {}],
        ['damaged', () => fs.writeFileSync(ACCESS_FILE, '{ "keys": [ { "key_id": "nope" } ] }')],
        ['unreadable', () => fs.writeFileSync(ACCESS_FILE, 'not json {')]
    ])('the marker with the access file %s: locked with NO keys, and the log says how to recover', async (_, make) => {
        make();
        process.env.CLARITY_ACCESS = 'locked';
        const start = asServer(() => resolveAccessState(3001));
        expect(start).toMatchObject({ locked: true, access: null });
        startWith(start);
        expect(isLocked()).toBe(true);
        await serve();
        expect((await call('GET', '/api/fleet')).status).toBe(401);
        expect(warn.mock.calls.map(c => c[0]).join('\n')).toContain("HOME-SERVER's access file is missing or damaged. HOME-SERVER is locked with no keys. On HOME-SERVER, run clarity-pair to pair a device.");
    });

    it("the updater's trial start (a temporary run on 39001, the carried .env saying locked): one line says so, no access file is read or written, the real one is untouched", () => {
        const real = JSON.stringify({ keys: [], identity: null, counter: 7 });
        fs.writeFileSync(ACCESS_FILE, real);
        const trialFile = path.join(CONFIG_DIR, 'access-39001.json');
        fs.writeFileSync(trialFile, '{ "keys": [ { "key_id": "stale" } ] }');   // a stale file at the trial's port is not read either
        process.env.CLARITY_ACCESS = 'locked';
        process.env.CLARITY_VERIFY_ONLY = '1';
        try {
            const start = asServer(() => resolveAccessState(39001));
            expect(start).toMatchObject({ locked: true, access: null, problem: null });
            initUsage(null);
            initAccess({ start, accessFile: null, temporaryPort: 39001, server_id: 'home-server', server_name: 'HOME-SERVER' });
        } finally { delete process.env.CLARITY_VERIFY_ONLY; }
        expect(isLocked()).toBe(true);
        const said = [...warn.mock.calls, ...console.log.mock.calls].map(c => c[0]).join('\n');
        expect(said).toContain("[AUTH] A temporary run on port 39001 (the updater's trial start): locked with no keys, in memory only. It reads and writes no access file.");
        expect(said).not.toMatch(/missing or damaged|made its identity/);
        expect(fs.readFileSync(ACCESS_FILE, 'utf8')).toBe(real);
        expect(fs.readFileSync(trialFile, 'utf8')).toBe('{ "keys": [ { "key_id": "stale" } ] }');
        expect(fs.readdirSync(CONFIG_DIR).sort()).toEqual(['access-3001.json', 'access-39001.json']);
    });

    it('a marker that is neither "locked" nor "unlocked" (a typo) locks', () => {
        process.env.CLARITY_ACCESS = 'unlockd';
        expect(asServer(() => resolveAccessState(3001))).toMatchObject({ locked: true, access: null });
    });

    it('an access file and no marker: locked, and the marker is written back', () => {
        fs.writeFileSync(ACCESS_FILE, JSON.stringify({ keys: [], fleet_key: null }));
        expect(asServer(() => resolveAccessState(3001))).toMatchObject({ locked: true });
        expect(fs.readFileSync(envFileFor('CLARITY_ACCESS').file, 'utf8')).toMatch(/^CLARITY_ACCESS=locked$/m);
    });

    it("a converted server's record of the old shared key is a key like any other: the file reads, and that key opens the server", async () => {
        // The converted-but-not-retired server whose keys file was deleted by hand (H2).
        const sharedKey = 's'.repeat(43);
        const old = { key_id: 'k-0000000001', key_name: 'Old shared key', key_hash: hashKey(sharedKey), key_kind: 'shared-old', paired_how: 'conversion', state: 'active', removed_at: null };
        fs.writeFileSync(ACCESS_FILE, JSON.stringify({ keys: [old] }));
        process.env.CLARITY_ACCESS = 'locked';
        const start = asServer(() => resolveAccessState(3001));
        expect(start).toMatchObject({ locked: true, problem: null });
        expect(start.access.keys).toHaveLength(1);
        startWith(start);
        await serve();
        expect((await call('GET', '/api/fleet', { key: sharedKey })).status).toBe(200);
        expect(await connect(sharedKey)).toBeNull();
        // Removed, it opens nothing, and the file still reads.
        fs.writeFileSync(ACCESS_FILE, JSON.stringify({ keys: [{ ...old, removed_at: '2026-11-20T00:00:00.000Z' }] }));
        expect(asServer(() => resolveAccessState(3001)).access.keys).toHaveLength(1);
    });

    it('a record of a kind no build made is damage, removed or not: locked with no keys', () => {
        const odd = { key_id: 'k-0000000001', key_name: 'Odd', key_hash: `sha256:${'a'.repeat(43)}`, key_kind: 'robot', paired_how: 'link', state: 'active', removed_at: '2026-11-20T00:00:00.000Z' };
        fs.writeFileSync(ACCESS_FILE, JSON.stringify({ keys: [odd] }));
        process.env.CLARITY_ACCESS = 'locked';
        expect(asServer(() => resolveAccessState(3001))).toMatchObject({ locked: true, access: null });
    });
});

describe("a server's own env file decides its access (H3)", () => {
    // config.js reads the environment when it is imported, so each case is a
    // fresh node process - as a server started from an agent session is.
    const childState = (env) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
        `const c = await import(${JSON.stringify(pathToFileURL(CONFIG_JS).href)});
         const s = c.resolveAccessState(39419);
         const before = process.env.CLARITY_ACCESS;
         c.forgetStartSettings();
         process.stdout.write('\\n' + JSON.stringify({ locked: s.locked, before: before ?? null,
           after: ['CLARITY_ENV_FILE', 'CLARITY_ACCESS', 'BIND_HOST', 'CLARITY_ALLOW_INSECURE_BIND'].filter(n => process.env[n] !== undefined) }));`
    ], { encoding: 'utf-8', timeout: 30000, windowsHide: true, env: { ...process.env, USERPROFILE: PROFILE, HOME: PROFILE, NODE_ENV: 'production', ...env } }).trim().split(/\r?\n/).pop());

    it('an inherited CLARITY_ACCESS=unlocked does not unlock a server whose .env says locked', () => {
        const envFile = path.join(dir, 'h3-locked.env');
        fs.writeFileSync(envFile, 'CLARITY_ACCESS=locked\n');
        expect(childState({ CLARITY_ENV_FILE: envFile, CLARITY_ACCESS: 'unlocked' })).toMatchObject({ locked: true, before: 'locked' });
    }, 30000);

    it('an inherited CLARITY_ACCESS=locked does not lock a server whose .env says unlocked', () => {
        const envFile = path.join(dir, 'h3-unlocked.env');
        fs.writeFileSync(envFile, 'CLARITY_ACCESS=unlocked\n');
        expect(childState({ CLARITY_ENV_FILE: envFile, CLARITY_ACCESS: 'locked' })).toMatchObject({ locked: false, before: 'unlocked' });
    }, 30000);

    it('once read, the env file name, the marker, the bind host and the opt-in are gone from the environment its children get', () => {
        const envFile = path.join(dir, 'h3-forget.env');
        fs.writeFileSync(envFile, 'CLARITY_ACCESS=locked\nBIND_HOST=0.0.0.0\nCLARITY_ALLOW_INSECURE_BIND=1\n');
        expect(childState({ CLARITY_ENV_FILE: envFile }).after).toEqual([]);
    }, 30000);

    // The same rule for WHO a server is (2026-11-21: a first run from another
    // server's shell): an id in the environment is never this server's.
    const childId = (env) => execFileSync(process.execPath, ['--input-type=module', '-e',
        `await import(${JSON.stringify(pathToFileURL(CONFIG_JS).href)});
         process.stdout.write('\\n' + JSON.stringify(process.env.CLARITY_SERVER_ID ?? null));`
    ], { encoding: 'utf-8', timeout: 30000, windowsHide: true, env: { ...process.env, USERPROFILE: PROFILE, HOME: PROFILE, NODE_ENV: 'production', ...env } }).trim().split(/\r?\n/).pop();

    it('an inherited CLARITY_SERVER_ID is not adopted by a server whose .env has none', () => {
        const envFile = path.join(dir, 'id-none.env');
        fs.writeFileSync(envFile, 'CLARITY_ACCESS=locked\n');
        expect(childId({ CLARITY_ENV_FILE: envFile, CLARITY_SERVER_ID: 'another-server' })).toBe('null');
    }, 30000);

    it('an inherited CLARITY_SERVER_ID does not replace the one in the server\'s own .env', () => {
        const envFile = path.join(dir, 'id-own.env');
        fs.writeFileSync(envFile, 'CLARITY_SERVER_ID=laptop-k3x9\n');
        expect(childId({ CLARITY_ENV_FILE: envFile, CLARITY_SERVER_ID: 'another-server' })).toBe('"laptop-k3x9"');
    }, 30000);
});

describe('locked, end to end', () => {
    it('clarity-pair makes a link; the device redeems it; its key works; removed, it does not', async () => {
        process.env.CLARITY_ACCESS = 'locked';
        startWith(asServer(() => resolveAccessState(3001)));
        await serve();
        expect((await call('GET', '/api/fleet')).status).toBe(401);
        expect(await connect(null)).toMatch(/Unauthorized/);

        const pairKey = async (name) => {
            const made = await (await call('POST', '/api/auth/pair/local', { body: { address: 'http://localhost:3001' } })).json();
            expect(made.ok).toBe(true);
            const code = JSON.parse(Buffer.from(made.link.split('#pair=')[1], 'base64url').toString('utf8')).code;
            const paired = await (await call('POST', '/api/auth/pair/redeem', { body: { code, device_id: `device-${name}`, device_name: name } })).json();
            expect(paired).toMatchObject({ ok: true, key_name: name });
            return paired;
        };
        const laptop = await pairKey('laptop');
        const phone = await pairKey('phone');
        expect((await call('GET', '/api/fleet', { key: laptop.key })).status).toBe(200);
        expect(await connect(phone.key)).toBeNull();

        const keys = (await (await call('GET', '/api/auth/keys', { key: laptop.key })).json()).keys;
        const phoneId = keys.find(k => k.key_name === 'phone').key_id;
        expect((await call('DELETE', `/api/auth/keys/${phoneId}`, { key: laptop.key })).status).toBe(200);
        expect((await call('GET', '/api/fleet', { key: phone.key })).status).toBe(401);
        expect(await connect(phone.key)).toMatch(/Unauthorized/);
        expect((await call('GET', '/api/fleet', { key: laptop.key })).status).toBe(200);
        expect(fs.readFileSync(ACCESS_FILE, 'utf8')).not.toContain(laptop.key);   // only a hash of the key is kept
    });
});

describe('unlocked', () => {
    it('lets a keyless caller in, over HTTP and a socket; /health says locked: false', async () => {
        startWith(asServer(() => resolveAccessState(3001)));
        await serve();
        expect((await call('GET', '/api/fleet')).status).toBe(200);
        expect((await call('POST', '/api/fleet/servers', { body: { address: 'not an address' } })).status).toBe(400);   // the route ran
        expect(await connect(null)).toBeNull();
        expect(await (await call('GET', '/health')).json()).toMatchObject({ locked: false, server_id: expect.any(String) });
    });

    it('refuses a page of another website, and a name that is not this machine\'s, over HTTP and a socket (H4)', async () => {
        initAllowedOrigins({ port: 3001, trusted: ['http://workstation:5174'] });
        startWith(asServer(() => resolveAccessState(3001)));
        await serve();
        const host = new URL(base).host;
        const from = (headers) => fetch(`${base}/api/fleet`, { headers });
        const socketFrom = (extraHeaders) => {
            const socket = connectClient(base, { transports: ['websocket'], reconnection: false, forceNew: true, extraHeaders });
            clients.push(socket);
            return new Promise((resolve) => { socket.once('connect', () => resolve(null)); socket.once('connect_error', (e) => resolve(e.message)); });
        };
        // A script (no Origin), its own page, and a page the owner named in CORS_ORIGINS: in.
        expect((await from({})).status).toBe(200);
        expect((await from({ Origin: `http://${host}` })).status).toBe(200);
        expect((await from({ Origin: 'http://workstation:5174' })).status).toBe(200);
        expect(await socketFrom({})).toBeNull();
        expect(await socketFrom({ Origin: `http://${host}` })).toBeNull();
        expect(await socketFrom({ Origin: 'http://workstation:5174' })).toBeNull();
        // Any other website, and a rebinding name: refused, and the route never runs.
        const evil = await from({ Origin: 'https://evil.example' });
        expect(evil.status).toBe(403);
        expect((await evil.json()).error).toBe('Refused: a page at https://evil.example may not use this server');
        expect((await fetch(`${base}/api/fleet/servers`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'text/plain' }, body: 'x' })).status).toBe(403);
        // fetch will not send another Host, so this one is plain http.
        const rebound = await new Promise((resolve, reject) => http.get(`${base}/api/fleet`, { headers: { Host: 'rebind.evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }).on('error', reject));
        expect(rebound).toBe(403);
        expect(await socketFrom({ Origin: 'https://evil.example' })).toBe('Refused: a page at https://evil.example may not use this server');
    });

    it('lets in the page of a server in its own list, over HTTP and a socket - one page, many unlocked servers', async () => {
        initAllowedOrigins({ port: 3001, trusted: [], fleet: () => [{ server_id: 'office-server', addresses: ['http://server-4:3001'] }] });
        startWith(asServer(() => resolveAccessState(3001)));
        await serve();
        const from = (headers) => fetch(`${base}/api/fleet`, { headers });
        const socketFrom = (extraHeaders) => {
            const socket = connectClient(base, { transports: ['websocket'], reconnection: false, forceNew: true, extraHeaders });
            clients.push(socket);
            return new Promise((resolve) => { socket.once('connect', () => resolve(null)); socket.once('connect_error', (e) => resolve(e.message)); });
        };
        expect((await from({ Origin: 'http://server-4:3001' })).status).toBe(200);
        expect(await socketFrom({ Origin: 'http://server-4:3001' })).toBeNull();
        expect((await from({ Origin: 'https://evil.example' })).status).toBe(403);
        expect(await socketFrom({ Origin: 'https://evil.example' })).toBe('Refused: a page at https://evil.example may not use this server');
    });

    it('lets in a page at localhost on a machine in its list that answers there as the listed server - over HTTP and a socket by one rule', async () => {
        // This test's client connects from 127.0.0.1: the machine listed at 127.0.0.1 is the one it comes from.
        const listed = [{ server_id: 'laptop', addresses: ['http://127.0.0.1:3011'] }];
        initAllowedOrigins({ port: 3001, trusted: [], fleet: () => listed });
        const asked = [];
        const answers = { 3011: 'laptop', 3012: 'someone-else' };
        __setLocalhostPeersForTests({ fleet: () => listed, interfaces: () => ({}),
            probe: async (url) => { asked.push(url); const id = answers[new URL(url).port]; if (!id) throw new Error('no answer'); return { status: 200, json: async () => ({ service: 'clarity-server', server_id: id }) }; } });
        startWith(asServer(() => resolveAccessState(3001)));
        await serve();
        const from = (headers) => fetch(`${base}/api/fleet`, { headers });
        const socketFrom = (extraHeaders) => {
            const socket = connectClient(base, { transports: ['websocket'], reconnection: false, forceNew: true, extraHeaders });
            clients.push(socket);
            return new Promise((resolve) => { socket.once('connect', () => resolve(null)); socket.once('connect_error', (e) => resolve(e.message)); });
        };
        expect((await from({ Origin: 'http://localhost:3011' })).status).toBe(200);
        expect(await socketFrom({ Origin: 'http://localhost:3011' })).toBeNull();
        expect(asked).toEqual(['http://127.0.0.1:3011/health']);   // confirmed once, then held
        // Another identity answers there, or nothing does: refused, over both.
        expect((await from({ Origin: 'http://localhost:3012' })).status).toBe(403);
        expect(await socketFrom({ Origin: 'http://localhost:3012' })).toBe('Refused: a page at http://localhost:3012 may not use this server');
        expect((await from({ Origin: 'http://localhost:3013' })).status).toBe(403);
        expect(await socketFrom({ Origin: 'http://localhost:3013' })).toBe('Refused: a page at http://localhost:3013 may not use this server');
        // A proxy that names itself: its address is not the browser's. Refused.
        expect((await from({ Origin: 'http://localhost:3011', 'X-Forwarded-For': '192.0.2.7' })).status).toBe(403);
        // The machine taken out of the list: refused, though it still answers.
        listed.length = 0;
        expect((await from({ Origin: 'http://localhost:3011' })).status).toBe(403);
        expect(await socketFrom({ Origin: 'http://localhost:3011' })).toBe('Refused: a page at http://localhost:3011 may not use this server');
    });
});

describe('no route for warn, strict, the shared key or conversion', () => {
    const GONE = [
        ['PUT', '/api/auth/mode'], ['POST', '/api/auth/keys'], ['POST', '/api/auth/devices/device-laptop/approve'],
        ['GET', '/api/security/convert-check'], ['POST', '/api/security/convert'], ['POST', '/api/security/revert'],
        ['POST', '/api/security/retire-old-key']
    ];
    const UNLOCKED_GONE = [['GET', '/api/auth/whoami'], ['POST', '/api/auth/pair'], ['POST', '/api/auth/pair/redeem'], ['POST', '/api/fleet/join']];

    it('unlocked: every one of them, and every key route, is 404', async () => {
        startWith(asServer(() => resolveAccessState(3001)));
        await serve();
        for (const [method, p] of [...GONE, ...UNLOCKED_GONE]) {
            expect([method, p, (await call(method, p, method === 'GET' ? {} : { body: {} })).status]).toEqual([method, p, 404]);
        }
    });

    it('locked, with a key: every one of them is 404', async () => {
        process.env.CLARITY_ACCESS = 'locked';
        startWith(asServer(() => resolveAccessState(3001)));
        await serve();
        const made = await (await call('POST', '/api/auth/pair/local', { body: { address: 'http://localhost:3001' } })).json();
        const code = JSON.parse(Buffer.from(made.link.split('#pair=')[1], 'base64url').toString('utf8')).code;
        const { key } = await (await call('POST', '/api/auth/pair/redeem', { body: { code, device_id: 'device-laptop', device_name: 'laptop' } })).json();
        for (const [method, p] of GONE) {
            expect([method, p, (await call(method, p, method === 'GET' ? { key } : { key, body: {} })).status]).toEqual([method, p, 404]);
        }
    });

    it('nothing in the server code names a removed route or setting', () => {
        const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../lib');
        const files = [];
        const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else if (n.name.endsWith('.js')) files.push(p); } };
        walk(LIB);
        for (const f of files) {
            const src = fs.readFileSync(f, 'utf8');
            expect([f, /\/api\/auth\/mode|\/api\/security\/(convert|revert|retire-old-key)|\/api\/auth\/devices\/|accessAsBefore|keylessLog/.test(src)]).toEqual([f, false]);
            expect([f, /CLARITY_AUTH_(KEYS|MODE|TOKENS?)|oldAccessSettingLine/.test(src)]).toEqual([f, false]);
        }
    });
});
