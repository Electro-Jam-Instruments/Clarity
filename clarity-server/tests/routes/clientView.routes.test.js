// clarity-server/tests/routes/clientView.routes.test.js
//
// POST /api/client-view/request: the server asks every page connected to
// it to post its view of its servers, once, as "[CLIENT] server-view" lines.
// What this protects - who may ask:
//   - unlocked: only a program on this computer (loopback, no browser Origin);
//   - locked: only a caller with a key.

import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import express from 'express';
import http from 'http';

import clientLogRouter, { setViewRequester } from '../../lib/routes/clientLog.js';
import { unlocked, locked } from '../fixtures/accessState.js';

let server, baseUrl, port;
const asked = jest.fn(() => 2);

beforeAll(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    setViewRequester(asked);
    const app = express();
    app.use(express.json());
    // Stands in for the key middleware: "x-test-key: good" carries a valid key.
    app.use((req, res, next) => { req.auth_key_name = req.headers['x-test-key'] === 'good' ? 'k' : null; next(); });
    app.use(clientLogRouter);
    server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    baseUrl = `http://localhost:${port}`;
});
afterAll(async () => { await new Promise(resolve => server.close(resolve)); jest.restoreAllMocks(); });

const ask = (headers = {}) => fetch(`${baseUrl}/api/client-view/request`, { method: 'POST', headers });

describe('asking the pages for their view', () => {
    it('unlocked: a program on this computer may ask; each page is asked once', async () => {
        unlocked();
        asked.mockClear();
        const r = await ask();
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ ok: true, pages: 2 });
        expect(asked).toHaveBeenCalledTimes(1);
    });

    it('unlocked: a browser page may not', async () => {
        unlocked();
        asked.mockClear();
        expect((await ask({ Origin: 'http://server-8:3001' })).status).toBe(403);
        expect(asked).not.toHaveBeenCalled();
    });

    it('locked: only with a key', async () => {
        locked();
        asked.mockClear();
        expect((await ask()).status).toBe(401);
        expect((await ask({ 'x-test-key': 'good' })).status).toBe(200);
        expect(asked).toHaveBeenCalledTimes(1);
    });
});
