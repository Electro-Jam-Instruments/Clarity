// clarity-server/tests/security/pairRequests.test.js
//
// "ASK TO PAIR" ON A LOCKED SERVER (TODO 023, 4.11, 5.5, 5.6, 7.5; stage 3).
//
// What this protects:
//   - a request needs no key, and gets a code of three pairs, each 10 to 99;
//   - ONLY A PAIRED DEVICE APPROVES: the requester holds no key, its request
//     secret is no key, and a device can't approve a request it made itself;
//   - approved, the requester - on its own /pair-request socket, never
//     global-broadcast - gets a key of its own, which works; every paired page
//     hears the request and its decision;
//   - a request expires after exactly 5 minutes;
//   - the rate limits: one waiting per address, at most 3 waiting, 10 minutes
//     after a deny, 24 hours after 3, at most 20 an hour - refused with 429
//     { reason: 'rate-limited', retry_after };
//   - the request guard stands in front of it;
//   - A DEVICE THAT PAIRS ANOTHER WAY (a link, Use this browser, another of its
//     requests approved) has its waiting request withdrawn, and every page
//     hears "paired" - no page is left showing a device its own request (rc12).

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { io as connectClient } from 'socket.io-client';
import { createAuthMiddleware, createSocketAuthGuard } from '../../lib/auth.js';
import { isLocked } from '../../lib/access.js';
import { watchLockedSockets, activeRecords, issueLink, redeemLink, pairThisBrowser, removeKey } from '../../lib/authKeys.js';
import { createLockedAuthRouter } from '../../lib/routes/authKeys.js';
import { askToPair, askToJoin, approveRequest, denyRequest, waitingRequests, attachPairRequestSockets, __resetPairRequestsForTests } from '../../lib/pairRequests.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';

const BRETT = 'b'.repeat(43);
const BRETT_DEVICE = 'brett-laptop-edge';
let httpServer, ioServer, base, heard;
const clients = [];

function lock() {
    heard = [];
    locked({ access: { keys: [record(BRETT, { key_name: 'Brett laptop Edge' })] }, broadcast: (event, payload) => heard.push({ event, payload }) });
}

async function start() {
    lock();
    const app = express();
    app.use(createAuthMiddleware());
    app.use(express.json());
    const lockedRouter = createLockedAuthRouter({ port: 3001, bindHost: '127.0.0.1' });
    app.use((req, res, next) => (isLocked() ? lockedRouter(req, res, next) : next()));
    app.get('/api/projects', (req, res) => res.json({ ok: true }));
    httpServer = http.createServer(app);
    ioServer = new Server(httpServer);
    ioServer.use(createSocketAuthGuard());
    watchLockedSockets(ioServer);
    attachPairRequestSockets(ioServer);
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${httpServer.address().port}`;
}

function connect(ns, auth) {
    const socket = connectClient(`${base}${ns}`, { transports: ['websocket'], reconnection: false, forceNew: true, auth });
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
const ask = (name = 'Pixel 8') => req('POST', '/api/auth/pair-requests', { body: { device_id: 'pixel-8-chrome', device_name: name } }).then(json);
const nextEvent = (socket, event) => new Promise(r => socket.once(event, r));

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    if (ioServer) await new Promise(r => ioServer.close(() => r()));
    ioServer = null;
    __resetPairRequestsForTests();
    unlocked();
    jest.restoreAllMocks();
    jest.useRealTimers();
});

describe('asking', () => {
    it('needs no key; the code is three pairs, each from 10 to 99; every paired page hears it', async () => {
        await start();
        const r = await ask();
        expect(r.status).toBe(200);
        expect(r.body).toEqual(expect.objectContaining({ ok: true, request_id: expect.any(String), request_secret: expect.any(String), code_spoken: expect.any(String), expires_at: expect.any(String) }));
        expect(r.body.code_spoken).toMatch(/^\d\d \d\d \d\d$/);
        for (const pair of r.body.code_spoken.split(' ')) expect(Number(pair)).toBeGreaterThanOrEqual(10);
        const shown = heard.find(h => h.event === 'pair-request').payload;
        expect(shown).toEqual(expect.objectContaining({ server_id: 'office-server', request_id: r.body.request_id, kind: 'device', name: 'Pixel 8', address: '127.0.0.1', code_spoken: r.body.code_spoken, waiting: 1 }));
        expect(shown.request_secret).toBeUndefined();
    });

    it('every code, many times over, is pairs from 10 to 99 - never a 0 to 9 pair', () => {
        lock();
        for (let i = 0; i < 400; i++) {
            const { code_spoken, request_id } = askToPair({ device_name: 'x' }, `192.168.1.${(i % 250) + 1}`);
            expect(code_spoken.split(' ').every(p => /^[1-9]\d$/.test(p))).toBe(true);
            denyRequest(request_id, { key_id: 'k' });
            __resetPairRequestsForTests();
        }
    });

    it('a name is cut to 32 characters with control characters removed', () => {
        lock();
        askToPair({ device_name: `Pixel\u0007 8 ${'x'.repeat(60)}` }, '192.168.1.51');
        expect(waitingRequests()[0].name).toBe(`Pixel 8 ${'x'.repeat(24)}`);
    });

    it('the request guard stands in front of it: a website is refused', async () => {
        await start();
        const r = await req('POST', '/api/auth/pair-requests', { body: { device_name: 'x' }, headers: { Origin: 'https://evil.example' } });
        expect(r.status).toBe(403);
    });
});

describe('only a paired device approves - never the requester', () => {
    it('the requester, with no key or with its request secret as one, cannot approve, deny or list', async () => {
        await start();
        const { body } = await ask();
        for (const key of [undefined, body.request_secret]) {
            expect((await req('POST', `/api/auth/pair-requests/${body.request_id}/approve`, { key })).status).toBe(401);
            expect((await req('POST', `/api/auth/pair-requests/${body.request_id}/deny`, { key })).status).toBe(401);
            expect((await req('GET', '/api/auth/pair-requests', { key })).status).toBe(401);
        }
        expect(waitingRequests()).toHaveLength(1);
        expect(activeRecords()).toHaveLength(1);
    });

    it('a paired device cannot approve a request its own device made', async () => {
        await start();
        const asked = await req('POST', '/api/auth/pair-requests', { body: { device_id: BRETT_DEVICE, device_name: 'Me again' } }).then(json);
        const r = await json(await req('POST', `/api/auth/pair-requests/${asked.body.request_id}/approve`, { key: BRETT, headers: { 'x-clarity-device': BRETT_DEVICE } }));
        expect(r.status).toBe(403);
        expect(activeRecords()).toHaveLength(1);
    });

    it('approved: the requester hears it on its own socket with a key of its own, which works; the pages hear who approved', async () => {
        await start();
        const { body } = await ask();
        const listed = await json(await req('GET', '/api/auth/pair-requests', { key: BRETT }));
        expect(listed.body.requests).toEqual([expect.objectContaining({ request_id: body.request_id, code_spoken: body.code_spoken, name: 'Pixel 8' })]);

        const { socket, refused } = await connect('/pair-request', { request_id: body.request_id, request_secret: body.request_secret });
        expect(refused).toBeNull();
        const decided = nextEvent(socket, 'pair-request-decided');
        const r = await json(await req('POST', `/api/auth/pair-requests/${body.request_id}/approve`, { key: BRETT, headers: { 'x-clarity-device': BRETT_DEVICE } }));
        expect(r.status).toBe(200);
        expect(r.body.record).toEqual(expect.objectContaining({ key_name: 'Pixel 8', paired_how: 'request' }));
        const got = await decided;
        expect(got).toEqual(expect.objectContaining({ decision: 'approved', key_name: 'Pixel 8', key: expect.any(String), server_id: 'office-server' }));
        expect((await req('GET', '/api/projects', { key: got.key })).status).toBe(200);
        const rec = activeRecords().find(k => k.key_name === 'Pixel 8');
        expect(rec).toEqual(expect.objectContaining({ paired_how: 'request', paired_by: activeRecords()[0].key_id }));
        expect(heard.find(h => h.event === 'pair-request-decided').payload).toEqual(expect.objectContaining({
            request_id: body.request_id, decision: 'approved', name: 'Pixel 8', by: { key_id: activeRecords()[0].key_id, key_name: 'Brett laptop Edge' }
        }));
        // Decided once: approving again is refused.
        expect((await req('POST', `/api/auth/pair-requests/${body.request_id}/approve`, { key: BRETT })).status).toBe(410);
    });

    it('the requester socket: refused without the right secret; it is not a paired page (no global events)', async () => {
        await start();
        const { body } = await ask();
        expect((await connect('/pair-request', { request_id: body.request_id, request_secret: 'w'.repeat(43) })).refused).toMatch(/request-unknown/);
        expect((await connect('/pair-request', { request_id: body.request_id })).refused).toMatch(/request-unknown/);
        // The secret is no key on the main socket.
        expect((await connect('/', { token: body.request_secret })).refused).toMatch(/Unauthorized/);
        expect([...ioServer.of('/').adapter.rooms.keys()]).not.toContain('global-broadcast');
    });

    it('an answer made while the requester was away is given when it connects', async () => {
        await start();
        const { body } = await ask();
        await req('POST', `/api/auth/pair-requests/${body.request_id}/approve`, { key: BRETT });
        const socket = connectClient(`${base}/pair-request`, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { request_id: body.request_id, request_secret: body.request_secret } });
        clients.push(socket);
        const got = await nextEvent(socket, 'pair-request-decided');   // listened for before it connects
        expect(got.decision).toBe('approved');
        expect(got.key).toEqual(expect.any(String));
        expect(waitingRequests()).toHaveLength(0);
    });

    it('denied: the requester hears it; no key is made', async () => {
        await start();
        const { body } = await ask();
        const { socket } = await connect('/pair-request', { request_id: body.request_id, request_secret: body.request_secret });
        const decided = nextEvent(socket, 'pair-request-decided');
        expect((await req('POST', `/api/auth/pair-requests/${body.request_id}/deny`, { key: BRETT })).status).toBe(200);
        expect(await decided).toEqual({ decision: 'denied' });
        expect(activeRecords()).toHaveLength(1);
    });

    it('cancelled by the requester: the pages hear it, nothing is made', async () => {
        await start();
        const { body } = await ask();
        const { socket } = await connect('/pair-request', { request_id: body.request_id, request_secret: body.request_secret });
        socket.emit('pair-request-cancel');
        await new Promise(r => setTimeout(r, 200));
        expect(waitingRequests()).toHaveLength(0);
        expect(heard.find(h => h.event === 'pair-request-decided').payload).toEqual(expect.objectContaining({ decision: 'cancelled', by: null }));
    });
});

describe('a device that pairs another way: its waiting request is withdrawn (rc12)', () => {
    const PIXEL = { device_id: 'pixel-8-chrome', device_name: 'Pixel 8' };
    const linkCode = () => {
        const { link } = issueLink({ address: 'http://home-server:3001', by_command: true });
        return JSON.parse(Buffer.from(link.split('#pair=')[1], 'base64url').toString('utf8')).code;
    };
    const decided = () => heard.filter(h => h.event === 'pair-request-decided').map(h => h.payload);

    it('every page is told which device asked, so a page never shows its own request', () => {
        lock();
        const { request_id } = askToPair(PIXEL, '192.168.1.51');
        expect(waitingRequests()).toEqual([expect.objectContaining({ request_id, device_id: 'pixel-8-chrome' })]);
        expect(heard.find(h => h.event === 'pair-request').payload.device_id).toBe('pixel-8-chrome');
    });

    it('paired by a link: its request goes, and every page hears "paired"', () => {
        lock();
        const { request_id } = askToPair(PIXEL, '192.168.1.51');
        askToPair({ device_id: 'other-phone', device_name: 'Other phone' }, '192.168.1.52');
        redeemLink(linkCode(), PIXEL, '192.168.1.51');
        expect(waitingRequests().map(r => r.device_id)).toEqual(['other-phone']);
        expect(decided()).toEqual([expect.objectContaining({ request_id, decision: 'paired', name: 'Pixel 8', by: null })]);
        expect(() => approveRequest(request_id, { key_id: 'k', device_id: 'pixel-8-chrome' })).toThrow(/no longer waiting/);
    });

    it('paired by a link in another tab: the tab that asked hears "paired" on its own socket, with no key', async () => {
        await start();
        const { body } = await ask();
        const { socket } = await connect('/pair-request', { request_id: body.request_id, request_secret: body.request_secret });
        const got = nextEvent(socket, 'pair-request-decided');
        redeemLink(linkCode(), PIXEL, '192.168.1.51');
        expect(await got).toEqual({ decision: 'paired' });
        expect(waitingRequests()).toHaveLength(0);
    });

    it('paired while the asking tab was away: it hears "paired" when it connects again', async () => {
        await start();
        const { body } = await ask();
        redeemLink(linkCode(), PIXEL, '192.168.1.51');
        const socket = connectClient(`${base}/pair-request`, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { request_id: body.request_id, request_secret: body.request_secret } });
        clients.push(socket);
        expect(await nextEvent(socket, 'pair-request-decided')).toEqual({ decision: 'paired' });
    });

    it('paired by Use this browser: its request goes', () => {
        lock();
        const { request_id } = askToPair(PIXEL, '192.168.1.51');
        pairThisBrowser(PIXEL, '127.0.0.1');
        expect(waitingRequests()).toHaveLength(0);
        expect(decided()).toEqual([expect.objectContaining({ request_id, decision: 'paired' })]);
    });

    it('a browser whose key was removed here does not pair itself on a later first visit; the press still pairs (Brett, rc26 B)', () => {
        lock();
        const never = { device_id: 'dev-neverpaired', device_name: 'Edge on Office-Server' };
        expect(pairThisBrowser(never, '127.0.0.1', { first: true }).key).toBeTruthy();   // a first visit: automatic
        const { key_id } = pairThisBrowser(PIXEL, '127.0.0.1', { first: true });
        removeKey(key_id);
        let refused = null;
        try { pairThisBrowser(PIXEL, '127.0.0.1', { first: true }); } catch (e) { refused = e; }
        expect(refused).toMatchObject({ status: 409, reason: 'removed' });
        expect(pairThisBrowser(PIXEL, '127.0.0.1').key).toBeTruthy();                    // "Use this browser"
    });

    it('one of its requests approved: its other one goes; the approved one is approved, once', () => {
        lock();
        const first = askToPair(PIXEL, '192.168.1.51');
        const second = askToPair(PIXEL, '192.168.1.59');
        approveRequest(first.request_id, { key_id: 'k', key_name: 'Brett laptop Edge', device_id: BRETT_DEVICE });
        expect(waitingRequests()).toHaveLength(0);
        expect(decided()).toEqual([
            expect.objectContaining({ request_id: second.request_id, decision: 'paired' }),
            expect.objectContaining({ request_id: first.request_id, decision: 'approved' })
        ]);
    });
});

describe('a join request from a server whose id was away under another key (L1)', () => {
    it('every page is told it replaces the old key; a plain join is told it does not; a device request says nothing of keys', () => {
        lock();
        askToJoin({ server_id: 'laptop', server_name: 'LAPTOP', browser: { device_id: 'laptop-edge', device_name: 'Edge' } }, '192.168.1.21', true);
        askToJoin({ server_id: 'server-4', server_name: 'SERVER-4', browser: { device_id: 'server-4-edge', device_name: 'Edge' } }, '192.168.1.22');
        askToPair({ device_name: 'Pixel 8' }, '192.168.1.23');
        expect(waitingRequests().map(r => [r.name, r.replaces_key])).toEqual([['LAPTOP', true], ['SERVER-4', false], ['Pixel 8', undefined]]);
        expect(heard.filter(h => h.event === 'pair-request').map(h => h.payload.replaces_key)).toEqual([true, false, undefined]);
    });
});

describe('expiry: 5 minutes, exactly', () => {
    it('still waiting a moment before; expired at 5 minutes, and every page hears it', () => {
        jest.useFakeTimers();
        lock();
        const { request_id, expires_at } = askToPair({ device_name: 'Pixel 8' }, '192.168.1.51');
        expect(Date.parse(expires_at) - Date.now()).toBe(5 * 60 * 1000);
        jest.advanceTimersByTime(5 * 60 * 1000 - 1);
        expect(waitingRequests()).toHaveLength(1);
        jest.advanceTimersByTime(1);
        expect(waitingRequests()).toHaveLength(0);
        expect(heard.find(h => h.event === 'pair-request-decided').payload).toEqual(expect.objectContaining({ request_id, decision: 'expired' }));
        expect(() => approveRequest(request_id, { key_id: 'k' })).toThrow(/no longer waiting/);
    });
});

describe('the rate limits (4.11)', () => {
    const limited = (address) => {
        try { askToPair({ device_name: 'x' }, address); return null } catch (e) { return e }
    };

    it('one waiting per address; at most 3 waiting', () => {
        lock();
        askToPair({ device_name: 'a' }, '192.168.1.51');
        const again = limited('192.168.1.51');
        expect(again).toEqual(expect.objectContaining({ status: 429, reason: 'rate-limited', retry_after: expect.any(String) }));
        askToPair({ device_name: 'b' }, '192.168.1.52');
        askToPair({ device_name: 'c' }, '192.168.1.53');
        expect(limited('192.168.1.54')?.status).toBe(429);
    });

    it('after a deny, 10 minutes; after 3 denies, 24 hours', () => {
        jest.useFakeTimers();
        lock();
        const denyOnce = () => denyRequest(askToPair({ device_name: 'x' }, '192.168.1.51').request_id, { key_id: 'k' });
        denyOnce();
        expect(Date.parse(limited('192.168.1.51').retry_after) - Date.now()).toBe(10 * 60 * 1000);
        jest.advanceTimersByTime(10 * 60 * 1000);
        denyOnce();
        jest.advanceTimersByTime(10 * 60 * 1000);
        denyOnce();
        expect(Date.parse(limited('192.168.1.51').retry_after) - Date.now()).toBe(24 * 60 * 60 * 1000);
        expect(limited('192.168.1.52')).toBeNull();   // another address is not held back
    });

    it('at most 20 an hour', () => {
        jest.useFakeTimers();
        lock();
        for (let i = 0; i < 20; i++) denyRequest(askToPair({ device_name: 'x' }, `192.168.1.${100 + i}`).request_id, { key_id: 'k' });
        expect(limited('192.168.1.150')?.status).toBe(429);
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(limited('192.168.1.150')).toBeNull();
    });

    it('over HTTP: 429 with the reason and when to ask again', async () => {
        await start();
        await ask();
        const r = await ask();
        expect(r.status).toBe(429);
        expect(r.body).toEqual(expect.objectContaining({ ok: false, reason: 'rate-limited', retry_after: expect.any(String) }));
    });
});
