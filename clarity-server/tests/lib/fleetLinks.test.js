// clarity-server/tests/lib/fleetLinks.test.js
//
// UNLOCKED SERVERS LINK AND SHARE (issue #64, lib/fleet.js). Since 0.8.22 only
// a locked set shared the list, so unlocked servers' lists froze: a server set
// up later (laptop below) was known to the others by the one name typed, and
// when that name stopped resolving no page could reach it, though it answered
// at its office address. What this protects:
//   - adding an unlocked server on an unlocked one ASKS it to link, and only an
//     approval links them; a denial does not; a locked server never asks;
//   - a linked server's OWN addresses are taken on its word, and one it stops
//     stating is dropped;
//   - addresses passed on for ANOTHER server are taken only for a server listed
//     here, and only when they answer here as that same server;
//   - never a new server, never a removed one, never 169.254.x.x;
//   - a server that is not linked, or a locked server, takes no share;
//   - a sync shares with each linked server and says when one refuses.
// The network is a fake: address -> what answers there.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    initFleet, listFleet, addServerByAddress, removeServer, requestSync, fleetSyncProblems,
    linkApproved, takeShare, checkLinkAsk, sharePayload
} from '../../lib/fleet.js';

let dir, filePath, net, calls, locked;

const LAPTOP_OWN = ['http://laptop:3001', 'http://100.64.0.7:3001', 'http://192.168.1.60:3001', 'http://169.254.10.2:3001'];

function fakeFetch(url, init = {}) {
    const u = new URL(url);
    calls.push({ method: init.method || 'GET', url, body: init.body ? JSON.parse(init.body) : null, wait: !!init.wait });
    const server = net[u.origin];
    const reply = (status, body) => Promise.resolve({ status, json: async () => body });
    if (!server) return Promise.reject(new Error('unreachable'));
    if (u.pathname === '/health') return reply(200, { service: 'clarity-server', server_id: server.id, server_name: server.name, role: 'prod', locked: !!server.locked });
    if (u.pathname === '/api/fleet/link-requests') return reply(200, { ok: true, request_id: 'lr-1', request_secret: 's-1', code_spoken: '11 22 33' });
    if (u.pathname === '/api/fleet/link-requests/lr-1/collect') return reply(200, { ok: true, ...server.decision });
    if (u.pathname === '/api/fleet/share') return server.share ? reply(200, { ok: true, ...server.share }) : reply(403, { ok: false });
    return reply(404, {});
}

function start() {
    initFleet({ selfId: 'home-server', selfName: 'Home-Server', selfAddresses: ['http://home-server:3001'], filePath,
        locked: () => locked, inSet: () => false, fetchFn: fakeFetch });
}

/** Let the link request that runs after an add finish (it waits on its collect). */
async function settle() {
    for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));
}

const entry = (id) => listFleet().find(s => s.server_id === id);

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-links-'));
    filePath = path.join(dir, 'fleet-home-server.json');
    calls = [];
    locked = false;
    net = {
        'http://laptop:3001': { id: 'laptop', name: 'Laptop', decision: { decision: 'approved', server_id: 'laptop', server_name: 'Laptop', addresses: LAPTOP_OWN } },
        'http://192.168.1.60:3001': { id: 'laptop', name: 'Laptop' },
        'http://100.64.0.7:3001': { id: 'laptop', name: 'Laptop' },
        'http://workstation:3001': { id: 'workstation', name: 'Workstation' },
        'http://192.168.1.70:3001': { id: 'workstation', name: 'Workstation' },
        'http://192.168.1.99:3001': { id: 'someone-else', name: 'Someone-Else' }
    };
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('linking is asked, and only an approval links', () => {
    it('adding an unlocked server asks it to link; approved, its own addresses are listed here, never 169.254', async () => {
        start();
        const r = await addServerByAddress('http://laptop:3001', { link: true });
        expect(r.link).toBe('asked');
        await settle();
        const ask = calls.find(c => c.url.endsWith('/api/fleet/link-requests'));
        expect(ask.body).toMatchObject({ server_id: 'home-server', server_name: 'Home-Server', addresses: ['http://home-server:3001'] });
        expect(calls.find(c => c.url.endsWith('/collect')).wait).toBe(true);
        expect(entry('laptop').linked).toBe(true);
        expect(entry('laptop').addresses).toEqual(['http://laptop:3001', 'http://100.64.0.7:3001', 'http://192.168.1.60:3001']);
    });

    it('denied, it stays a plain entry: not linked, and nothing learned', async () => {
        start();
        net['http://laptop:3001'].decision = { decision: 'denied' };
        await addServerByAddress('http://laptop:3001', { link: true });
        await settle();
        expect(entry('laptop').linked).toBeUndefined();
        expect(entry('laptop').addresses).toEqual(['http://laptop:3001']);
    });

    it('a locked server never asks, and a locked server is never asked', async () => {
        locked = true;
        start();
        expect((await addServerByAddress('http://laptop:3001', { link: true })).link).toBeUndefined();
        locked = false;
        start();
        net['http://workstation:3001'].locked = true;
        expect((await addServerByAddress('http://workstation:3001', { link: true })).link).toBeUndefined();
        await settle();
        expect(calls.some(c => c.url.includes('/link-requests'))).toBe(false);
    });

    it('approved here: the asking server is listed and linked - again, if it had been removed', async () => {
        start();
        await addServerByAddress('http://workstation:3001', { link: true });
        net['http://workstation:3001'].decision = { decision: 'denied' };
        await settle();
        removeServer('workstation');
        expect(entry('workstation')).toBeUndefined();
        const answer = linkApproved({ server_id: 'workstation', server_name: 'Workstation', addresses: ['http://workstation:3001', 'http://192.168.1.70:3001'] });
        expect(answer).toMatchObject({ decision: 'approved', server_id: 'home-server', addresses: ['http://home-server:3001'] });
        expect(entry('workstation')).toMatchObject({ linked: true, addresses: ['http://workstation:3001', 'http://192.168.1.70:3001'] });
    });

    it('an add the app makes by itself (no `link`) never asks', async () => {
        start();
        expect((await addServerByAddress('http://laptop:3001')).link).toBeUndefined();
        await settle();
        expect(calls.some(c => c.url.includes('/link-requests'))).toBe(false);
    });

    it('a request to link from this server itself, or to a locked server, is refused', () => {
        start();
        expect(() => checkLinkAsk({ server_id: 'home-server' })).toThrow(/names the server asking/);
        locked = true;
        expect(() => checkLinkAsk({ server_id: 'laptop' })).toThrow(/locked/);
    });
});

describe('what a linked server shares is taken by the rules', () => {
    beforeEach(async () => {
        start();
        linkApproved({ server_id: 'laptop', server_name: 'Laptop', addresses: ['http://laptop:3001'] });
        await addServerByAddress('http://workstation:3001', { link: true });   // listed here, not linked
        net['http://workstation:3001'].decision = { decision: 'denied' };
        await settle();
        calls = [];
    });

    it('its own word: a new address is listed, one it no longer states is dropped', () => {
        takeShare({ server_id: 'laptop', addresses: ['http://laptop:3001', 'http://192.168.1.60:3001'] });
        expect(entry('laptop').addresses).toEqual(['http://laptop:3001', 'http://192.168.1.60:3001']);
        takeShare({ server_id: 'laptop', addresses: ['http://192.168.1.60:3001', 'http://169.254.1.1:3001'] });
        expect(entry('laptop').addresses).toEqual(['http://192.168.1.60:3001']);
    });

    it('passed on for another server: taken only where it answers here as that server, and never a new or removed server', async () => {
        takeShare({ server_id: 'laptop', addresses: ['http://laptop:3001'], servers: [
            { server_id: 'workstation', addresses: ['http://192.168.1.70:3001', 'http://192.168.1.99:3001', 'http://192.168.1.81:3001'] },
            { server_id: 'office-server', addresses: ['http://192.168.1.99:3001'] }
        ] });
        await settle();
        expect(entry('workstation').addresses).toEqual(['http://workstation:3001', 'http://192.168.1.70:3001']);
        expect(entry('office-server')).toBeUndefined();
        removeServer('workstation');
        takeShare({ server_id: 'laptop', addresses: ['http://laptop:3001'], servers: [{ server_id: 'workstation', addresses: ['http://192.168.1.70:3001'] }] });
        await settle();
        expect(entry('workstation')).toBeUndefined();
    });

    it('a server that is not linked, and any server while this one is locked, is refused', () => {
        expect(() => takeShare({ server_id: 'workstation', addresses: ['http://192.168.1.70:3001'] })).toThrow(/not linked/);
        locked = true;
        expect(() => takeShare({ server_id: 'laptop', addresses: ['http://192.168.1.60:3001'] })).toThrow(/locked/);
    });

    it('its share carries its own addresses and those of the servers it lists', () => {
        expect(sharePayload()).toEqual({ server_id: 'home-server', server_name: 'Home-Server', addresses: ['http://home-server:3001'], servers: [
            { server_id: 'laptop', addresses: ['http://laptop:3001'] },
            { server_id: 'workstation', addresses: ['http://workstation:3001'] }
        ] });
    });

    it('a sync shares with each linked server, both ways; one that refuses is said', async () => {
        net['http://laptop:3001'].share = { server_id: 'laptop', server_name: 'Laptop', addresses: ['http://laptop:3001', 'http://100.64.0.7:3001'], servers: [] };
        await requestSync('a test');
        const sent = calls.find(c => c.url === 'http://laptop:3001/api/fleet/share');
        expect(sent.body.server_id).toBe('home-server');
        expect(calls.some(c => c.url === 'http://workstation:3001/api/fleet/share')).toBe(false);   // not linked
        expect(entry('laptop').addresses).toEqual(['http://laptop:3001', 'http://100.64.0.7:3001']);
        expect(fleetSyncProblems().laptop).toBeUndefined();
        delete net['http://laptop:3001'].share;
        await requestSync('a test');
        expect(fleetSyncProblems().laptop).toBe('is not linked with this server - add it again to ask');
    });
});
