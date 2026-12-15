// A page at localhost on another listed machine (lib/localhostPeers.js): an
// unlocked server takes it only from the address of a server in its own list,
// and only when that server answers there, on the page's port, as itself.
import { describe, test, expect, beforeEach } from '@jest/globals';
import { isListedLocalhostPage, localhostPage, CONFIRM_FOR_MS, NAME_FOR_MS, __setLocalhostPeersForTests } from '../../lib/localhostPeers.js';

const LAPTOP = { server_id: 'laptop', addresses: ['http://192.0.2.20:3001'] };
const OFFICE = { server_id: 'office-server', addresses: ['http://office-server.lan:3001'] };   // recorded by name

let listed, answers, asked, clock, lookups;
const answer = (id) => ({ status: 200, json: async () => ({ service: 'clarity-server', server_id: id }) });

beforeEach(() => {
    listed = [LAPTOP, OFFICE];
    answers = {};                     // "address:port" -> what answers there
    asked = [];
    clock = 1_000_000;
    lookups = 0;
    __setLocalhostPeersForTests({
        fleet: () => listed,
        lookup: async (name) => (lookups++, name === 'office-server.lan' ? [{ address: '192.0.2.30', family: 4 }] : Promise.reject(new Error('ENOTFOUND'))),
        interfaces: () => ({ Ethernet: [{ address: '192.0.2.10' }], Loopback: [{ address: '127.0.0.1' }, { address: '::1' }] }),
        now: () => clock,
        probe: async (url) => {
            asked.push(url);
            const u = new URL(url);
            const a = answers[`${u.hostname}:${u.port}`];
            if (a === undefined) throw new Error('no answer');
            if (a instanceof Error) throw a;
            return typeof a === 'function' ? a() : a;
        }
    });
});

const page = (origin, remoteAddress, headers = {}) => isListedLocalhostPage({ origin, remoteAddress, headers });

describe('the good case', () => {
    test('a page at localhost on a listed machine, answered there as that server: in', async () => {
        answers['192.0.2.20:3001'] = answer('laptop');
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(true);
        expect(await page('http://127.0.0.1:3001', '::ffff:192.0.2.20')).toBe(true);   // IPv6-mapped, and 127.0.0.1
        expect(asked).toEqual(['http://192.0.2.20:3001/health']);
    });

    test('an https page is asked over https, at its own port', async () => {
        answers['192.0.2.20:3401'] = answer('laptop');
        expect(await page('https://localhost:3401', '192.0.2.20')).toBe(true);
        expect(asked).toEqual(['https://192.0.2.20:3401/health']);
    });

    test('a machine recorded by NAME: what the name resolves to here', async () => {
        answers['192.0.2.30:3001'] = answer('office-server');
        expect(await page('http://localhost:3001', '192.0.2.30')).toBe(true);
    });

    test("from this server's own computer (loopback or its own address): any listed server on this computer", async () => {
        listed = [{ server_id: 'home-server', addresses: ['http://192.0.2.10:3001'] }];
        answers['127.0.0.1:3001'] = answer('home-server');
        expect(await page('http://localhost:3001', '127.0.0.1')).toBe(true);
        answers['[::1]:3001'] = answer('home-server');
        expect(await page('http://localhost:3001', '::1')).toBe(true);
    });
});

describe('each attack, refused', () => {
    test('a website: its Origin is its own, never localhost - not this rule at all', async () => {
        answers['192.0.2.20:3001'] = answer('laptop');
        for (const o of ['https://evil.example', 'http://localhost.evil.example:3001', 'http://127.0.0.1.evil.example:3001', 'null', undefined, 'file://', 'http://app.localhost:3001']) {
            expect(await page(o, '192.0.2.20')).toBe(false);
        }
        expect(asked).toEqual([]);
        expect(localhostPage('http://LOCALHOST:3001')).toEqual({ scheme: 'http:', port: 3001 });
    });

    test('a machine not in the list: refused without asking it anything', async () => {
        answers['192.0.2.99:3001'] = answer('laptop');   // even copying a listed identity
        expect(await page('http://localhost:3001', '192.0.2.99')).toBe(false);
        expect(asked).toEqual([]);
    });

    test('another app on that port of a listed machine: not Clarity, or not the identity on record', async () => {
        answers['192.0.2.20:8080'] = { status: 200, json: async () => ({ ok: true }) };                  // any web app
        answers['192.0.2.20:8081'] = answer('some-other-server');                                       // another Clarity
        answers['192.0.2.20:8082'] = { status: 200, json: async () => ({ service: 'clarity-server' }) };  // no identity (a locked server)
        answers['192.0.2.20:8083'] = answer('office-server');                                                  // a listed identity, but not this machine's
        answers['192.0.2.20:8084'] = { status: 404, json: async () => ({ service: 'clarity-server', server_id: 'laptop' }) };
        for (const p of [8080, 8081, 8082, 8083, 8084]) expect(await page(`http://localhost:${p}`, '192.0.2.20')).toBe(false);
    });

    test('no answer, or a failed one: refused, never assumed', async () => {
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(false);   // nothing listening
        answers['192.0.2.20:3001'] = new Error('timeout');
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(false);
        answers['192.0.2.20:3001'] = { status: 200, json: async () => { throw new Error('not JSON'); } };
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(false);
    });

    test('a proxy that names itself: its address is not the browser\'s', async () => {
        answers['192.0.2.20:3001'] = answer('laptop');
        expect(await page('http://localhost:3001', '192.0.2.20', { 'x-forwarded-for': '203.0.113.5' })).toBe(false);
        expect(await page('http://localhost:3001', '192.0.2.20', { 'tailscale-user-login': 'x' })).toBe(false);
    });

    test('a removed server: out of the list, refused - even with a confirmation held', async () => {
        answers['192.0.2.20:3001'] = answer('laptop');
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(true);
        listed = [OFFICE];
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(false);
    });

    test("a loopback address that is not this computer's (127.0.0.4) is not this computer", async () => {
        listed = [{ server_id: 'home-server', addresses: ['http://192.0.2.10:3001'] }];
        answers['127.0.0.4:3001'] = answer('home-server');
        expect(await page('http://localhost:3001', '127.0.0.4')).toBe(false);
    });
});

describe('the confirmation, held and asked again', () => {
    test('held for CONFIRM_FOR_MS, then asked again', async () => {
        answers['192.0.2.20:3001'] = answer('laptop');
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(true);
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(true);
        expect(asked.length).toBe(1);
        clock += CONFIRM_FOR_MS;
        answers['192.0.2.20:3001'] = answer('someone-else');   // reinstalled, or another app now
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(false);
        expect(asked.length).toBe(2);
    });

    test('the list says something else for that server (its addresses changed): asked again', async () => {
        answers['192.0.2.20:3001'] = answer('laptop');
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(true);
        listed = [{ ...LAPTOP, addresses: [...LAPTOP.addresses, 'http://laptop.lan:3001'] }, OFFICE];
        answers['192.0.2.20:3001'] = answer('someone-else');
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(false);
        expect(asked.length).toBe(2);
    });

    test('a refusal is not held: the right server answering later is let in', async () => {
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(false);
        answers['192.0.2.20:3001'] = answer('laptop');
        expect(await page('http://localhost:3001', '192.0.2.20')).toBe(true);
    });

    test('many requests at once ask once', async () => {
        let release;
        answers['192.0.2.20:3001'] = () => new Promise(r => { release = () => r(answer('laptop')); });
        const all = Promise.all([1, 2, 3].map(() => page('http://localhost:3001', '192.0.2.20')));
        while (!release) await new Promise(r => setImmediate(r));
        release();
        expect(await all).toEqual([true, true, true]);
        expect(asked.length).toBe(1);
    });

    test('a name that does not resolve is looked up once per NAME_FOR_MS, not once per request (they take seconds)', async () => {
        let lookups = 0;
        __setLocalhostPeersForTests({ lookup: async () => { lookups++; throw new Error('ENOTFOUND'); } });
        listed = [{ server_id: 'home-server', addresses: ['http://home-server:3002'] }];
        expect(await Promise.all([1, 2, 3].map(() => page('http://localhost:3002', '127.0.0.1')))).toEqual([false, false, false]);
        expect(await page('http://localhost:3002', '127.0.0.1')).toBe(false);
        expect(lookups).toBe(1);
        clock += NAME_FOR_MS;
        expect(await page('http://localhost:3002', '127.0.0.1')).toBe(false);
        expect(lookups).toBe(2);
        expect(asked).toEqual([]);
    });

    test('a held confirmation is used before any name is resolved', async () => {
        answers['192.0.2.30:3001'] = answer('office-server');
        expect(await page('http://localhost:3001', '192.0.2.30')).toBe(true);
        const before = lookups;
        clock += NAME_FOR_MS;   // the name's lookup is no longer held; the confirmation is
        expect(await page('http://localhost:3001', '192.0.2.30')).toBe(true);
        expect(lookups).toBe(before);
        expect(asked.length).toBe(1);
    });
});
