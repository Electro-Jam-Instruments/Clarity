// clarity-server/tests/lib/addressTaken.test.js
//
// AN ADDRESS WHERE ANOTHER SERVER ANSWERS IS NOT LISTED FOR A MEMBER.
// The laptop's DHCP address came to answer as office-server. What this protects:
//   - checkAddress asks a listed address itself - its own answer decides, never
//     the page's word - and the address leaves the laptop's listing, so every
//     page of this server hears (onChange) and stops using it for the laptop;
//   - the laptop answering there as itself, or stating it afresh, lists it again;
//   - only a listed address of a listed server is asked: no open proxy;
//   - peerHealth's walk notes the same, as it skips such an address;
//   - a request or socket a page meant for another server is refused (lib/meantFor.js);
//   - an IPv4 link-local address (169.254.x.x) is never published.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import os from 'os';
import { initFleet, listFleet, addServerByAddress, checkAddress, fleetStatus } from '../../lib/fleet.js';
import { meantForMiddleware, meantForSocketGuard, __resetMeantForForTests } from '../../lib/meantFor.js';
import { machineAddresses } from '../../lib/serverIdentity.js';

const OLD = 'http://192.168.1.146:3001';
const NAME = 'http://laptop:3001';
let net, changes;

function fakeFetch(url) {
    const u = new URL(url);
    const id = net[u.origin];
    if (!id) return Promise.reject(new Error('unreachable'));
    if (u.pathname === '/health') return Promise.resolve({ status: 200, json: async () => ({ service: 'clarity-server', server_id: id, server_name: id, locked: false }) });
    return Promise.resolve({ status: 404, json: async () => ({}) });
}

beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    changes = 0;
    net = { [OLD]: 'laptop', [NAME]: 'laptop', 'http://office-server:3001': 'office-server' };
    initFleet({ selfId: 'home-server', selfName: 'home-server', selfAddresses: ['http://home-server:3001'], fetchFn: fakeFetch, onChange: () => { changes++; } });
    await addServerByAddress(OLD);
    await addServerByAddress(NAME);
    changes = 0;
});
afterEach(() => jest.restoreAllMocks());

const laptop = () => listFleet().find(e => e.server_id === 'laptop');

describe('an address another server answers at', () => {
    it('leaves the member\'s listing when this server finds someone else there, and pages hear', async () => {
        expect(laptop().addresses).toEqual([OLD, NAME]);
        net[OLD] = 'office-server';
        expect(await checkAddress('laptop', OLD)).toEqual({ answers_as: 'office-server' });
        expect(laptop().addresses).toEqual([NAME]);
        expect(changes).toBe(1);
        // Asked again with the same answer: nothing new to tell.
        await checkAddress('laptop', OLD);
        expect(changes).toBe(1);
    });

    it('is listed again when the member answers there as itself', async () => {
        net[OLD] = 'office-server';
        await checkAddress('laptop', OLD);
        net[OLD] = 'laptop';
        await checkAddress('laptop', OLD);
        expect(laptop().addresses).toEqual([OLD, NAME]);
        expect(changes).toBe(2);
    });

    it('a page\'s word decides nothing: an address that still answers as the member stays', async () => {
        expect(await checkAddress('laptop', OLD)).toEqual({ answers_as: 'laptop' });
        expect(laptop().addresses).toEqual([OLD, NAME]);
        expect(changes).toBe(0);
    });

    it('only a listed address of another listed server is asked', async () => {
        await expect(checkAddress('laptop', 'http://server-8:3001')).rejects.toMatchObject({ status: 400 });
        await expect(checkAddress('nobody', OLD)).rejects.toMatchObject({ status: 404 });
        await expect(checkAddress('home-server', 'http://home-server:3001')).rejects.toMatchObject({ status: 404 });
    });

    it('the health walk notes it too, as it skips the address', async () => {
        net[OLD] = 'office-server';
        const st = await fleetStatus({ version: null, updating: null, sessions: null });
        expect(st.find(e => e.server_id === 'laptop')).toMatchObject({ state: 'connected', address: NAME });
        expect(laptop().addresses).toEqual([NAME]);
    });
});

describe('a request a page meant for another server', () => {
    const run = (path, header) => {
        const res = { code: null, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
        const next = jest.fn();
        meantForMiddleware({ path, method: 'GET', headers: header ? { 'x-clarity-server-id': header } : {} }, res, next);
        return { res, next };
    };
    beforeEach(() => { __resetMeantForForTests(); process.env.CLARITY_SERVER_ID = 'office-server'; });
    afterEach(() => { delete process.env.CLARITY_SERVER_ID; });

    it('is refused with 421 - its own, or no name, goes on', () => {
        const wrong = run('/api/projects', 'laptop');
        expect(wrong.next).not.toHaveBeenCalled();
        expect(wrong.res.code).toBe(421);
        expect(wrong.res.body.error).toBe('Meant for laptop: this is office-server');
        expect(run('/api/projects', 'office-server').next).toHaveBeenCalled();
        expect(run('/api/projects', null).next).toHaveBeenCalled();
    });

    it('/health always answers: it is how a page learns who is there', () => {
        expect(run('/health', 'laptop').next).toHaveBeenCalled();
        expect(run('/api/health', 'laptop').next).toHaveBeenCalled();
    });

    it('a socket meant for another server is refused in its handshake', () => {
        const next = jest.fn();
        meantForSocketGuard({ handshake: { auth: { server_id: 'laptop' } } }, next);
        expect(next.mock.calls[0][0].message).toBe('Meant for laptop: this is office-server');
        const ok = jest.fn();
        meantForSocketGuard({ handshake: { auth: {} } }, ok);
        expect(ok).toHaveBeenCalledWith();
    });
});

describe('published addresses', () => {
    it('never an IPv4 link-local one (169.254.x.x)', () => {
        jest.spyOn(os, 'networkInterfaces').mockReturnValue({
            Ethernet: [{ family: 'IPv4', address: '192.168.1.7', internal: false }],
            'Ethernet 2': [{ family: 'IPv4', address: '169.254.185.4', internal: false }]
        });
        const out = machineAddresses(3001, null, '0.0.0.0');
        expect(out).toContain('http://192.168.1.7:3001');
        expect(out.join(' ')).not.toMatch(/169\.254/);
    });
});
