// clarity-server/tests/lib/frontendStatic.test.js
//
// THE APP, SERVED BY THE SERVER ITSELF (lib/frontendStatic.js). What this
// protects:
//   - the page is served at / and at any app path, marked as served by a
//     Clarity server, and never cached; the hashed assets are cached for good;
//   - the server's own paths (/api, /socket.io, /unified, /health) are never
//     answered with the app;
//   - a checkout with no built app serves nothing (Vite serves it there);
//   - the old address (5173) sends the browser to the server's own port, same
//     host and path - on by default only for production's 3001, off with 0.
//   - ON THIS COMPUTER, A LOCKED SERVER'S PAGE IS AT localhost: a page asked for
//     from this computer under its name or LAN address is sent there, same path;
//     never one from another machine, never a server path, never unlocked.

import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { createFrontendRouter, markServed, isAppPage, localhostAddressFor, createLocalhostRedirect } from '../../lib/frontendStatic.js';
import { testReconnectAttempts } from '../../lib/config.js';

let dist;
beforeAll(() => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-'));
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><head><title>Clarity</title></head><body></body></html>');
    fs.writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
    fs.writeFileSync(path.join(dist, 'sw.js'), '// sw');
});
afterAll(() => fs.rmSync(dist, { recursive: true, force: true }));

const listen = (app) => new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); });

describe('serving the built app', () => {
    let server, base;
    beforeAll(async () => {
        const app = express();
        app.use(createFrontendRouter({ distDir: dist }));
        app.get('/api/projects', (req, res) => res.json({ api: true }));
        app.use((req, res) => res.status(404).send('nope'));
        server = await listen(app);
        base = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(() => new Promise((r) => server.close(r)));

    it('the page at / and at app paths: marked as served by the server, never cached', async () => {
        for (const p of ['/', '/index.html', '/session/song-sketch']) {
            const r = await fetch(base + p);
            expect(r.status).toBe(200);
            expect(r.headers.get('cache-control')).toBe('no-cache');
            expect(await r.text()).toContain('<meta name="clarity-served-by" content="server">');
        }
    });

    // An admin agent, 2026-11-20: a rebuild under a running server left it serving the
    // old page, which named assets the rebuild had deleted; the missing file got
    // the API's 401 and the page hung. The page is read fresh; a missing asset is 404.
    it('a rebuild is served at once, and a missing asset is a 404 (never the API)', async () => {
        const index = path.join(dist, 'index.html')
        const before = fs.readFileSync(index, 'utf8')
        try {
            fs.writeFileSync(index, before.replace('</head>', '<meta name="rebuilt" content="yes"></head>'))
            expect(await (await fetch(base + '/')).text()).toContain('name="rebuilt"')
        } finally { fs.writeFileSync(index, before) }
        const gone = await fetch(`${base}/assets/index-gone999.js`)
        expect(gone.status).toBe(404)
    });

    it('hashed assets are cached for good; other files are not', async () => {
        expect((await fetch(`${base}/assets/index-abc123.js`)).headers.get('cache-control')).toMatch(/immutable/);
        expect((await fetch(`${base}/sw.js`)).headers.get('cache-control')).toBe('no-cache');
    });

    it("the server's own paths are never answered with the app", async () => {
        expect(await (await fetch(`${base}/api/projects`)).json()).toEqual({ api: true });
        for (const p of ['/api/nothing', '/health', '/socket.io/', '/unified/x', '/missing.js']) {
            expect((await fetch(base + p)).status).toBe(404);
        }
    });

    it('nothing to serve without a built app', () => {
        expect(createFrontendRouter({ distDir: path.join(dist, 'no-such') })).toBeNull();
    });
});

describe('the pieces', () => {
    it('marks the page once, in its head', () => {
        const once = markServed('<html><head><title>x</title></head></html>');
        expect(once).toMatch(/<head>\n\s+<meta name="clarity-served-by" content="server">/);
        expect(markServed(once)).toBe(once);
    });

    it('a dev or test server marks its page to record what it speaks; production never does', () => {
        const page = '<html><head><title>x</title></head></html>';
        expect(markServed(page, { speechTrace: true })).toContain('<meta name="clarity-speech-trace" content="on">');
        expect(markServed(page)).not.toContain('clarity-speech-trace');
    });

    it("a test run's smaller retry budget is marked on the page; no other page carries one", () => {
        const page = '<html><head><title>x</title></head></html>';
        expect(markServed(page, { reconnectAttempts: 3 })).toContain('<meta name="clarity-test-reconnect-attempts" content="3">');
        expect(markServed(page)).not.toContain('clarity-test-reconnect-attempts');
        const saved = { run: process.env.CLARITY_TEST_RUN, n: process.env.CLARITY_TEST_RECONNECT_ATTEMPTS };
        try {
            process.env.CLARITY_TEST_RECONNECT_ATTEMPTS = '3';
            delete process.env.CLARITY_TEST_RUN;
            expect(testReconnectAttempts()).toBe(0);      // not a test run: ignored
            process.env.CLARITY_TEST_RUN = '1'; process.env.SERVER_PORT = '3002';   // test switches never work on 3001
            expect(testReconnectAttempts()).toBe(3);
        } finally {
            for (const [k, v] of [['CLARITY_TEST_RUN', saved.run], ['CLARITY_TEST_RECONNECT_ATTEMPTS', saved.n]]) {
                if (v === undefined) delete process.env[k]; else process.env[k] = v;
            }
        }
    });

    it('an app page is a GET for a path with no file extension, outside the server paths', () => {
        expect(isAppPage('GET', '/session/x')).toBe(true);
        expect(isAppPage('POST', '/session/x')).toBe(false);
        expect(isAppPage('GET', '/apiary')).toBe(true);
        expect(isAppPage('GET', '/api')).toBe(false);
        expect(isAppPage('GET', '/favicon.ico')).toBe(false);
    });
});

describe('on this computer, a locked server\'s page is at localhost (Design 1)', () => {
    const INTERFACES = {
        lo: [{ address: '127.0.0.1' }, { address: '::1' }],
        Ethernet: [{ address: '192.168.1.20' }, { address: 'fd00::20' }]
    };
    const ask = (over = {}, o = {}) => localhostAddressFor(
        { method: 'GET', path: '/session/x', originalUrl: '/session/x?y=1', remoteAddress: '::ffff:192.168.1.20', headers: { host: 'home-server:3001' }, ...over },
        { port: 3001, locked: true, listensOn: '0.0.0.0', interfaces: INTERFACES, ...o });

    it('a page asked for from this computer by its name or LAN address goes to localhost, same path', () => {
        expect(ask()).toBe('http://localhost:3001/session/x?y=1');
        expect(ask({ headers: { host: '192.168.1.20:3001' } })).toBe('http://localhost:3001/session/x?y=1');
        expect(ask({ headers: { host: 'home-server.local:3001' }, remoteAddress: 'fd00::20' })).toBe('http://localhost:3001/session/x?y=1');
        expect(ask({ remoteAddress: '127.0.0.1', headers: { host: 'home-server:3001' } })).toBe('http://localhost:3001/session/x?y=1');
        expect(ask({ path: '/', originalUrl: '/' })).toBe('http://localhost:3001/');
    });

    it('never one from another machine, nor through a proxy', () => {
        expect(ask({ remoteAddress: '192.168.1.21' })).toBeNull();
        expect(ask({ remoteAddress: '::ffff:192.168.1.21' })).toBeNull();
        expect(ask({ remoteAddress: '127.0.0.1', headers: { host: 'home-server.example.ts.net', 'tailscale-user-login': 'x' } })).toBeNull();
    });

    it('never the server\'s own paths or files: the API and sockets are never redirected', () => {
        for (const p of ['/api/projects', '/socket.io/', '/unified/x', '/health', '/assets/index-abc123.js']) expect(ask({ path: p, originalUrl: p })).toBeNull();
        expect(ask({ method: 'POST' })).toBeNull();
    });

    it('never on an unlocked server, at localhost already, or where localhost would not answer', () => {
        expect(ask({}, { locked: false })).toBeNull();
        expect(ask({ headers: { host: 'localhost:3001' } })).toBeNull();
        expect(ask({ headers: { host: '127.0.0.1:3001' } })).toBeNull();
        expect(ask({}, { listensOn: '192.168.1.20' })).toBeNull();
        expect(ask({}, { listensOn: '127.0.0.1' })).toBe('http://localhost:3001/session/x?y=1');
    });

    it('as middleware: a 302 to localhost before the app; the API is answered as before', async () => {
        let locked = true;
        const app = express();
        app.use(createLocalhostRedirect({ port: 3001, isLocked: () => locked, listensOn: () => '0.0.0.0' }), createFrontendRouter({ distDir: dist }));
        app.get('/api/projects', (req, res) => res.json({ api: true }));
        const server = await listen(app);
        const get = (p, host) => new Promise((resolve, reject) => {
            http.get({ host: '127.0.0.1', port: server.address().port, path: p, headers: { host } }, (res) => { res.resume(); resolve(res); }).on('error', reject);
        });
        try {
            const page = await get('/session/x', 'home-server:3001');
            expect(page.statusCode).toBe(302);
            expect(page.headers.location).toBe('http://localhost:3001/session/x');
            expect((await get('/api/projects', 'home-server:3001')).statusCode).toBe(200);
            expect((await get('/session/x', `localhost:${server.address().port}`)).statusCode).toBe(200);
            locked = false;
            expect((await get('/session/x', 'home-server:3001')).statusCode).toBe(200);
        } finally {
            await new Promise((r) => server.close(r));
        }
    });
});
