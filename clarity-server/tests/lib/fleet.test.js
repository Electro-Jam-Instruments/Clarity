// clarity-server/tests/lib/fleet.test.js
//
// THE FLEET LIST (lib/fleet.js). What this protects:
//   - ONE entry per server identity, however many addresses it is added under:
//     the server's own answer to "who are you?" decides - which is exactly
//     what 0.7.31 got wrong (office-server.local and office-server.<tailnet> became two servers);
//   - a removal is kept, so a sync with a server that has not heard yet cannot
//     bring the server back;
//   - a server never accepts its own removal;
//   - syncs triggered close together fold into one run plus one follow-up
//     (no timer anywhere);
//   - an exchange that fails is said once and reported with the list, with
//     why (2026-10-25: Workstation's were all refused, silently);
//   - a server FOUND on Tailscale is filed by identity with all its addresses,
//     never brings back a removed server, never adds one that is not locked;
//   - each server is the word on itself: an address that no longer reaches it
//     drops out of its statement, and a newer statement - a higher counter,
//     never a later clock - replaces older copies everywhere; an older
//     copy never puts a dropped address back;
//   - a sync is ONE signed exchange of the set with each MEMBER (lib/serverSet.js
//     sends it through sendToPeer), carrying the list both ways, and its answer
//     counts only when signed by that member.
// The network is a fake: a map of address -> what that server answers. A
// server with a `peer` has an identity: it checks a signed request against
// this server's key and answers it signed.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    initFleet, listFleet, fleetEntries, mergeFleet, addServerByAddress, removeServer,
    requestSync, normalizeAddress, FleetError, removedFleet, fleetSyncProblems, addFoundServer, takesPart,
    fleetStatus, probeServer, selfProbeAnswer, sendToPeer
} from '../../lib/fleet.js';
import { peer, receive, answerAs, isSigned } from '../fixtures/peers.js';
import { stated } from '../fixtures/statements.js';
import { openStatement } from '../../lib/serverKeys.js';

let dir, filePath, net, calls, keyed, count;
const SELF = peer('home-server', { server_name: 'Home-Server' });
const C = peer('office-server', { server_name: 'Office-Server', addresses: ['http://office-server.local:3001'] });
const identity = () => ({ server_id: 'home-server', ...SELF.identity });

// `self: true` is this very process at that address: it answers the self-probe challenge as /health does.
// `peer`: a member with an identity: signed by this server, it answers signed (`unsigned`: it
// does not). `strict: true` is a locked server as it really is: unsigned, it does not name
// itself, and refuses everything but /health.
function fakeFetch(url, init = {}) {
    calls.push(`${init.method || 'GET'} ${url}`);
    keyed.push({ url, auth: init.headers?.Authorization || null, signed: isSigned(init), body: init.body || '' });
    const u = new URL(url);
    const server = net[u.origin];
    const reply = (status, body) => Promise.resolve({ status, json: async () => body });
    if (!server) return Promise.reject(new Error('unreachable'));
    if (isSigned(init)) {
        if (!server.peer || server.openServer) return reply(server.openServer ? 403 : 401, { ok: false });
        if (server.refuse || !receive(server.peer, init, url, { 'home-server': SELF.identity.public_key }).ok) return reply(401, { ok: false });
        const signed = (status, body) => Promise.resolve(server.unsigned ? { status, json: async () => body } : answerAs(server.peer, init, status, body));
        if (u.pathname === '/health') return signed(200, { service: 'clarity-server', server_id: server.id, server_name: server.name, role: server.role || 'prod', locked: true });
        if (u.pathname === '/api/fleet/sync') return signed(200, { ok: true, entries: server.entries || [], set: { ok: true } });
        return signed(404, {});
    }
    const unkeyed = !!server.strict;
    if (unkeyed && u.pathname !== '/health') return reply(401, { ok: false });
    if (u.pathname === '/health') return reply(200, { service: 'clarity-server', server_id: unkeyed ? undefined : server.id, server_name: server.name, role: server.role || 'prod', locked: server.unlocked !== true,
        ...(server.self && selfProbeAnswer({ headers: init.headers }) ? { self_probe: selfProbeAnswer({ headers: init.headers }) } : {}) });
    if (u.pathname === '/api/fleet/sync') return reply(server.openServer ? 403 : 401, { ok: false });
    return reply(404, {});
}

// This server in a set whose member is Office-Server, pinned to C's key. Its set's sync
// is one exchange with each member through the fleet's way out (lib/serverSet.js does this).
function start(selfAddresses = ['http://home-server:3001'], more = {}) {
    const members = more.members || (() => [C.member]);
    initFleet({ selfId: 'home-server', selfName: 'Home-Server', selfAddresses, filePath, inSet: () => true, identity, nextCount: () => ++count, requestCount: SELF.count,
        members, syncSet: () => Promise.all(members().map(m => sendToPeer(m, { type: 'exchange' }))), fetchFn: fakeFetch, ...more });
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-'));
    filePath = path.join(dir, 'fleet-home-server.json');
    calls = [];
    keyed = [];
    count = 0;
    net = {
        'http://office-server.local:3001': { id: 'office-server', name: 'Office-Server', peer: C },
        'http://office-server.lan:3001': { id: 'office-server', name: 'Office-Server' },
        'http://192.168.1.32:3001': { id: 'office-server', name: 'Office-Server' },
        'http://server-4:3001': { id: 'server-4', name: 'Server-4' },
        'http://home-server:3001': { id: 'home-server', name: 'Home-Server', self: true }
    };
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('one entry per identity', () => {
    it('starts with itself', () => {
        start();
        expect(listFleet()).toEqual([{ server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001'], adds: [], self_count: 0, role: null, found: null, self: true }]);
    });

    it('three addresses of one server are ONE entry with three addresses', async () => {
        start();
        net['http://office-server.lan:3001'].entries = [];   // the sync it triggers
        const a = await addServerByAddress('http://office-server.local:3001/');
        const b = await addServerByAddress('http://office-server.lan:3001');
        const c = await addServerByAddress('http://192.168.1.32:3001');
        expect([a.already_listed, b.already_listed, c.already_listed]).toEqual([false, true, true]);
        const serverC = listFleet().filter(e => e.server_id === 'office-server');
        expect(serverC).toHaveLength(1);
        expect(serverC[0].addresses).toEqual(expect.arrayContaining(['http://office-server.local:3001', 'http://office-server.lan:3001', 'http://192.168.1.32:3001']));
    });

    it('an address of THIS server goes under this server, not a new entry', async () => {
        start();
        net['http://home-server.local:3001'] = { id: 'home-server', name: 'Home-Server' };
        const r = await addServerByAddress('http://home-server.local:3001');
        expect(r).toMatchObject({ server_id: 'home-server', self: true, already_listed: true });
        expect(listFleet()).toHaveLength(1);
        expect(listFleet()[0].addresses).toEqual(['http://home-server:3001', 'http://home-server.local:3001']);
    });

    it('refuses an address where no Clarity server answers, and a non-address', async () => {
        start();
        await expect(addServerByAddress('http://server-8:3001')).rejects.toMatchObject({ status: 404 });
        await expect(addServerByAddress('not a url')).rejects.toBeInstanceOf(FleetError);
        expect(listFleet()).toHaveLength(1);
    });

    it('survives a restart', async () => {
        start();
        await addServerByAddress('http://office-server.local:3001');
        start();
        expect(listFleet().map(e => e.server_id)).toEqual(['home-server', 'office-server']);
    });
});

describe('removal', () => {
    it('is kept as a marker - a sync from a server that has not heard cannot bring it back', async () => {
        start(undefined, { members: () => [] });   // office-server here is no member: listed by adds and removals (a member is listed by its membership, review M5)
        await addServerByAddress('http://office-server.local:3001');
        const before = fleetEntries().find(e => e.server_id === 'office-server');
        removeServer('office-server');
        expect(listFleet().some(e => e.server_id === 'office-server')).toBe(false);
        mergeFleet([before]);   // a peer still holding the old entry
        expect(listFleet().some(e => e.server_id === 'office-server')).toBe(false);
    });

    it('a removal learned from a peer removes it here too', async () => {
        start(undefined, { members: () => [] });   // office-server here is no member: listed by adds and removals (a member is listed by its membership, review M5)
        await addServerByAddress('http://office-server.local:3001');
        const e = fleetEntries().find(x => x.server_id === 'office-server');
        mergeFleet([{ ...e, removes: e.adds }]);
        expect(listFleet().some(x => x.server_id === 'office-server')).toBe(false);
    });

    // M4 (step 2): whether a server is listed is decided by add and removal ids, never a clock.
    it('no clock decides it: a removal stays whatever time a copy says, and a copy stamped far ahead cannot undo it', async () => {
        start(undefined, { members: () => [] });   // office-server here is no member: listed by adds and removals (a member is listed by its membership, review M5)
        await addServerByAddress('http://office-server.local:3001');
        const held = fleetEntries().find(e => e.server_id === 'office-server');
        removeServer('office-server');
        mergeFleet([{ ...held, updated_at: '2099-01-01T00:00:00.000Z', removed_at: null }]);
        expect(listFleet().some(x => x.server_id === 'office-server')).toBe(false);
        // A removal stamped in the past by a slow clock still removes - it names the add.
        start(undefined, { members: () => [] });
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.local:3001'], adds: ['a-1'] }]);
        mergeFleet([{ server_id: 'office-server', adds: ['a-1'], removes: ['a-1'], removed_at: '1999-01-01T00:00:00.000Z' }]);
        expect(listFleet().some(x => x.server_id === 'office-server')).toBe(false);
    });

    it('an add another server made that this removal never saw keeps it listed: a removal names only the adds it has seen', () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.local:3001'], adds: ['a-1'] }]);
        removeServer('office-server');
        mergeFleet([{ server_id: 'office-server', adds: ['a-1', 'a-2'], removes: [] }]);
        expect(listFleet().some(x => x.server_id === 'office-server')).toBe(true);
        expect(fleetEntries().find(e => e.server_id === 'office-server')).toMatchObject({ adds: ['a-1', 'a-2'], removes: ['a-1'] });
    });

    it('adding it again later brings it back', async () => {
        start();
        await addServerByAddress('http://office-server.local:3001');
        removeServer('office-server');
        await new Promise(r => setTimeout(r, 5));
        await addServerByAddress('http://office-server.local:3001');
        expect(listFleet().some(x => x.server_id === 'office-server')).toBe(true);
    });

    it('a server never removes itself, nor accepts its own removal from a peer', () => {
        start();
        expect(() => removeServer('home-server')).toThrow(/cannot remove itself/);
        mergeFleet([{ server_id: 'home-server', addresses: [], adds: ['a-1'], removes: ['a-1'] }]);
        expect(listFleet()[0]).toMatchObject({ server_id: 'home-server', self: true });
    });
});

describe('merging and syncing', () => {
    it("unions addresses; a name from a copy never replaces one held - only the server's own signed statement does", () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Old', addresses: ['http://office-server.local:3001'], adds: ['a-1'] }]);
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.lan:3001'], adds: ['a-1'], updated_at: '2099-01-01T00:00:00Z' }]);
        expect(listFleet().find(e => e.server_id === 'office-server')).toMatchObject({
            name: 'Old', addresses: ['http://office-server.local:3001', 'http://office-server.lan:3001']
        });
    });

    it('a sync learns the peer\'s list, and moves the address that answered to the front', async () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://server-8:3001', 'http://office-server.local:3001'], adds: ['a-1'] }]);
        net['http://office-server.local:3001'].entries = [{ server_id: 'server-4', name: 'Server-4', addresses: ['http://server-4:3001'], adds: ['a-1'] }];
        await requestSync('test');
        expect(listFleet().map(e => e.server_id)).toEqual(['home-server', 'office-server', 'server-4']);
        expect(listFleet().find(e => e.server_id === 'office-server').addresses[0]).toBe('http://office-server.local:3001');
    });

    it('requests that overlap a running sync fold into one follow-up', async () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.local:3001'], adds: ['a-1'] }]);
        net['http://office-server.local:3001'].entries = [];
        calls.length = 0;
        const first = requestSync('a');
        requestSync('b'); requestSync('c'); requestSync('d');
        await first;
        expect(calls.filter(c => c.includes('/api/fleet/sync'))).toHaveLength(2);   // one run + one follow-up
    });

    it('each sync is ONE signed exchange with a member: this server\'s list and its set go, and the list it answers is merged', async () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.local:3001'], adds: ['a-1'] }]);
        Object.assign(net['http://office-server.local:3001'], { entries: [{ server_id: 'server-4', name: 'Server-4', addresses: ['http://server-4:3001'], adds: ['a-1'] }] });
        await requestSync('a device was paired');
        const sent = keyed.filter(k => k.url.endsWith('/api/fleet/sync'));
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ url: 'http://office-server.local:3001/api/fleet/sync', auth: null, signed: true });
        const body = JSON.parse(sent[0].body);
        expect(body.set).toEqual({ type: 'exchange' });
        expect(body.entries.map(e => e.server_id)).toEqual(expect.arrayContaining(['home-server', 'office-server']));
        expect(calls.filter(c => c.includes('/api/auth/key-records'))).toEqual([]);   // no second call
        expect(listFleet().some(e => e.server_id === 'server-4')).toBe(true);
    });

    it('an answer not signed by the member is no answer: nothing of it is merged, and the member is not reached', async () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.local:3001'], adds: ['a-1'] }]);
        // Unsigned, then signed by another machine's key, answering at the member's address.
        const D = peer('office-server');
        for (const answer of [{ unsigned: true }, { peer: D, unsigned: false }]) {
            Object.assign(net['http://office-server.local:3001'], { peer: C, unsigned: false, entries: [{ server_id: 'server-7', name: 'SERVER-7', addresses: ['http://server-7:3001'], adds: ['a-1'] }] }, answer);
            if (answer.peer) net['http://office-server.local:3001'].peer = { ...D, server_id: 'office-server' };
            await requestSync('t');
            expect(listFleet().some(e => e.server_id === 'server-7')).toBe(false);
            expect(fleetSyncProblems()['office-server']).toBeTruthy();
            expect((await fleetStatus({ version: null, updating: null, sessions: null })).find(e => e.server_id === 'office-server').state).toBe('offline');
        }
    });

    // nothing usable travels; a member's calls are signed, everyone else's are not.
    it('only a member is called signed - never a fleet entry that is not one, an address someone adds, one found on Tailscale, or a probe of a non-member - and no call carries a key', async () => {
        start();
        for (const a of ['http://office-server.local:3001', 'http://office-server.lan:3001', 'http://server-4:3001', 'http://192.168.1.32:3001']) Object.assign(net[a], { entries: [], ...(net[a].peer ? {} : { strict: true }) });
        net['http://home-server.tail:3001'] = { id: 'home-server', name: 'Home-Server', self: true };
        mergeFleet([
            { server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.lan:3001', 'http://office-server.local:3001'], adds: ['a-1'] },
            { server_id: 'server-4', name: 'Server-4', addresses: ['http://server-4:3001'], adds: ['a-1'] },
            { server_id: 'home-server', addresses: ['http://home-server.tail:3001'] }
        ]);
        await requestSync('t');                                                // the exchange, this server's own statement
        await fleetStatus({ version: null, updating: null, sessions: null });   // the health probe of every peer
        await probeServer('server-4');
        await addServerByAddress('http://192.168.1.32:3001').catch(() => {});  // a person adds an address
        await addFoundServer(['http://office-server.lan:3001']);                    // found on Tailscale

        expect(keyed.filter(k => k.auth)).toEqual([]);                          // no key, to anyone
        const signed = keyed.filter(k => k.signed);
        expect(signed.length).toBeGreaterThan(0);
        // Signed calls go to the member's addresses only; it answers at one of them.
        expect([...new Set(signed.map(k => new URL(k.url).origin))].every(o => ['http://office-server.lan:3001', 'http://office-server.local:3001'].includes(o))).toBe(true);
        expect(signed.some(k => k.url === 'http://office-server.local:3001/api/fleet/sync')).toBe(true);
        for (const asked of ['http://server-4:3001/health', 'http://192.168.1.32:3001/health', 'http://home-server.tail:3001/health']) {
            expect(keyed.filter(k => k.url === asked).length).toBeGreaterThan(0);
            expect(keyed.filter(k => k.url === asked).every(k => !k.signed)).toBe(true);
        }
        expect(calls.filter(c => c.startsWith('POST http://server-4:3001'))).toEqual([]);   // not a member: no exchange
        // This server's own other address answers its self-probe, so it stays listed.
        expect(listFleet().find(e => e.self).addresses).toEqual(expect.arrayContaining(['http://home-server.tail:3001']));
    });

    it('normalises an address to its origin', () => {
        expect(normalizeAddress('http://office-server.local:3001/api/x?y=1')).toBe('http://office-server.local:3001');
        expect(normalizeAddress('ftp://server-7')).toBeNull();
    });
});

describe('an exchange that fails is said, with why (2026-10-25)', () => {
    const serverC = { server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.local:3001', 'http://server-8:3001'], adds: ['a-1'] };

    it('a member that does not know this server: logged once, reported per server, cleared when it works again', async () => {
        const onChange = jest.fn();
        start(['http://home-server:3001'], { onChange });
        mergeFleet([serverC]);
        net['http://office-server.local:3001'].refuse = true;
        await requestSync('t');
        await requestSync('t');
        // One address refused this server, the other did not answer: the refusal is the reason.
        expect(fleetSyncProblems()).toEqual({ 'office-server': 'does not know this server as a member' });
        const said = console.warn.mock.calls.map(c => c[0]).filter(m => m.includes('Cannot share'));
        expect(said).toEqual(['[FLEET] Cannot share the server list with Office-Server: it does not know this server as a member - join it again']);
        expect(onChange).toHaveBeenCalled();
        net['http://office-server.local:3001'].refuse = false;
        await requestSync('t');
        expect(fleetSyncProblems()).toEqual({});
        expect(console.log.mock.calls.map(c => c[0])).toContain('[FLEET] Sharing the server list with Office-Server again');
    });

    it('a server in no set takes no part: sends nothing, says so once, and joins once it is in one', async () => {
        let key = null;
        start(['http://home-server:3001'], { inSet: () => !!key });
        mergeFleet([serverC]);
        calls.length = 0;
        await requestSync('t');
        await requestSync('t');
        expect(calls.filter(c => c.includes('/api/fleet/sync'))).toEqual([]);
        expect(fleetSyncProblems()).toEqual({ 'home-server': 'has not joined other servers' });
        expect(console.log.mock.calls.filter(c => /has not joined other servers/.test(c[0]))).toHaveLength(1);
        key = 'a member now';
        await requestSync('t');
        expect(calls.filter(c => c.includes('/api/fleet/sync')).length).toBeGreaterThan(0);
        expect(fleetSyncProblems()).toEqual({});
    });

    it('a peer in no set is reported as such, not as refusing this server', async () => {
        start();
        mergeFleet([{ ...serverC, addresses: ['http://office-server.local:3001'] }]);
        net['http://office-server.local:3001'].openServer = true;
        await requestSync('t');
        expect(fleetSyncProblems()).toEqual({ 'office-server': 'has not joined other servers' });
    });

    it('a server that does not answer at any address', async () => {
        start();
        mergeFleet([{ ...serverC, addresses: ['http://server-8:3001'] }]);
        delete net['http://office-server.local:3001'];   // where it joined from: gone too
        await requestSync('t');
        expect(fleetSyncProblems()).toEqual({ 'office-server': 'does not answer' });
    });

    it('removals are reported with the adds they name, for an app combining lists', () => {
        start(undefined, { members: () => [] });   // office-server here is no member: listed by adds and removals (a member is listed by its membership, review M5)
        mergeFleet([{ ...serverC, removes: ['a-1'] }]);
        expect(removedFleet()).toEqual([{ server_id: 'office-server', removes: ['a-1'] }]);
    });
});

describe('found on Tailscale (2026-10-25)', () => {
    const at = ['http://office-server.lan:3001', 'http://office-server:3001', 'http://192.168.1.32:3001'];
    beforeEach(() => { net['http://office-server:3001'] = { id: 'office-server', name: 'Office-Server' }; });

    it('is added with every address it was found at, marked as found there, with its role', async () => {
        start();
        expect(await addFoundServer(at)).toBe('Office-Server');
        expect(listFleet().find(e => e.server_id === 'office-server')).toMatchObject({ addresses: at, found: 'tailscale', role: 'prod' });
    });

    it('asks the next address when the first does not answer', async () => {
        start();
        expect(await addFoundServer(['http://server-8:3001', ...at])).toBe('Office-Server');
    });

    it('is never added when it is not locked', async () => {
        start();
        for (const a of at) if (net[a]) net[a].unlocked = true;
        expect(await addFoundServer(at)).toBeNull();
        expect(listFleet().some(e => e.server_id === 'office-server')).toBe(false);
    });

    it('never brings back a server that was removed', async () => {
        start(undefined, { members: () => [] });   // office-server here is no member: listed by adds and removals (a member is listed by its membership, review M5)
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server.local:3001'], adds: ['a-1'], removes: ['a-1'] }]);
        expect(await addFoundServer(at)).toBeNull();
        expect(listFleet().some(e => e.server_id === 'office-server')).toBe(false);
    });

    it('a server already listed gains the addresses - one entry, not a new one', async () => {
        start();
        await addServerByAddress('http://office-server.local:3001');
        expect(await addFoundServer(at)).toBeNull();
        const serverC = listFleet().filter(e => e.server_id === 'office-server');
        expect(serverC).toHaveLength(1);
        expect(serverC[0].addresses).toEqual(['http://office-server.local:3001', ...at]);
        expect(serverC[0].found).toBe('tailscale');
    });

    it('only a server of its own role is added: a dev server finds dev servers, not production', async () => {
        start([], { selfId: 'home-server-dev', selfName: 'Home-Server dev', selfRole: 'dev' });
        expect(await addFoundServer(at)).toBeNull();                       // Office-Server is prod
        net['http://workstation:3008'] = { id: 'workstation-dev', name: 'Workstation dev', role: 'dev' };
        expect(await addFoundServer(['http://workstation:3008'])).toBe('Workstation dev');
        expect(listFleet().map(e => e.server_id)).toEqual(['home-server-dev', 'workstation-dev']);
    });

    it('a production server does not add a dev server it finds', async () => {
        start();
        net['http://workstation:3008'] = { id: 'workstation-dev', name: 'Workstation dev', role: 'dev' };
        expect(await addFoundServer(['http://workstation:3008'])).toBeNull();
    });

    it('takes part only in a set', () => {
        initFleet({ selfId: 'home-server', selfName: 'Home-Server', filePath, fetchFn: fakeFetch });
        expect(takesPart()).toBe(false);
        start();
        expect(takesPart()).toBe(true);
    });
});

describe('each server is the word on itself (2026-10-25)', () => {
    const T1 = '2026-10-25T10:00:00.000Z', T2 = '2026-10-25T11:00:00.000Z';
    // The statement's counter decides, never a clock: here the later statement carries the EARLIER time.
    const N1 = 1, N2 = 2;
    const mine = () => listFleet().find(e => e.self);
    const serverCNow = () => listFleet().find(e => e.server_id === 'office-server');

    // The addresses it LISTENS ON are its own word and are not asked (the flood
    // of 2026-11-21, tests/lib/fleetRealChange.test.js). Those someone else
    // listed for it are asked.
    it('of the addresses others listed for it, keeps only those that answer as this very server, says what it dropped, and stamps it', async () => {
        net['http://server-6:3001'] = { id: 'office-server', name: 'Office-Server' };                 // the IP went to another machine
        net['http://server-5:3001'] = { id: 'home-server', name: 'Home-Server' };          // a copied setup: same identity, not this process
        start(['http://home-server:3001'], { selfRole: 'prod' });
        mergeFleet([{ server_id: 'home-server', addresses: ['http://192.168.1.31:3001', 'http://server-6:3001', 'http://server-5:3001'] }]);
        await requestSync('t');
        expect(mine()).toMatchObject({ addresses: ['http://home-server:3001'], role: 'prod', self_count: 1 });
        expect(console.log.mock.calls.map(c => c[0]).find(m => /No longer listed/.test(m)))
            .toBe('[FLEET] No longer listed for this server (they do not reach it): http://192.168.1.31:3001, http://server-6:3001, http://server-5:3001');
        await requestSync('t');
        expect(mine().self_count).toBe(1);                                          // nothing changed: no new statement
        expect(count).toBe(1);                                                      // and the counter was not raised
    });

    // IT ADDS, NOT ONLY REMOVES. The statement used to narrow
    // the list it already held, so a running server could never publish an
    // address it gained - its https port, a new IP - and an address that failed
    // once was gone everywhere, for good.
    it('publishes an address this server gains while it runs - no restart', async () => {
        let mine_ = ['http://home-server:3001'];
        start(() => mine_);
        await requestSync('t');
        expect(mine().addresses).toEqual(['http://home-server:3001']);

        // The https port comes up, and a new IP appears on this machine.
        net['https://home-server:3401'] = { id: 'home-server', name: 'Home-Server', self: true };
        net['http://192.168.1.39:3001'] = { id: 'home-server', name: 'Home-Server', self: true };
        mine_ = ['http://home-server:3001', 'https://home-server:3401', 'http://192.168.1.39:3001'];
        await requestSync('t');
        expect(mine().addresses).toEqual(['http://home-server:3001', 'https://home-server:3401', 'http://192.168.1.39:3001']);
        expect(console.log.mock.calls.map(c => c[0]).find(m => /Now listed/.test(m)))
            .toBe('[FLEET] Now listed for this server: https://home-server:3401, http://192.168.1.39:3001');
    });

    // AND IT NEVER PUBLISHES NOTHING. Workstation was listed with NO addresses and
    // could not be reached by anyone, with nothing able to put it right: it had
    // stated its own unreachability, and that statement won (2026-10-30).
    // (A server bound to this computer only: it listens on no address another
    // machine reaches, so all it has is what others listed for it.)
    it('a server that cannot reach itself keeps the addresses it published', async () => {
        start([]);
        mergeFleet([{ server_id: 'home-server', addresses: ['http://home-server:3001'] }]);
        await requestSync('t');
        expect(mine().addresses).toEqual(['http://home-server:3001']);

        delete net['http://home-server:3001'];          // the name does not resolve for a moment
        await requestSync('t');
        expect(mine().addresses).toEqual(['http://home-server:3001']);
        expect(console.warn.mock.calls.map(c => c[0]).find(m => /could not reach itself/.test(m))).toBeTruthy();

        net['http://home-server:3001'] = { id: 'home-server', name: 'Home-Server', self: true };   // and it is back
        await requestSync('t');
        expect(mine().addresses).toEqual(['http://home-server:3001']);
    });

    it('a newer statement replaces the addresses, name and role held for that server', () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://100.1.1.1:3001', 'http://office-server:3001'], adds: ['a-1'] }]);
        mergeFleet([stated(C, { name: 'Office-Server (renamed)', role: 'prod', addresses: ['http://office-server:3001', 'http://100.2.2.2:3001'], adds: ['a-1'], self_count: N2 })]);
        expect(serverCNow()).toMatchObject({ name: 'Office-Server (renamed)', addresses: ['http://office-server:3001', 'http://100.2.2.2:3001'], self_count: N2 });
    });

    it("a member's own signed word on its addresses is passed to pages as `stated`; a copy that does not state carries none", () => {
        start();
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://100.1.1.1:3001'], adds: ['a-1'] }]);
        expect(listFleet().find(e => e.server_id === 'office-server').stated).toBeUndefined();
        mergeFleet([stated(C, { name: 'Office-Server', addresses: ['http://100.9.9.9:3001'], adds: ['a-1'], self_count: N2 })]);
        expect(listFleet().find(e => e.server_id === 'office-server').stated).toEqual(['http://100.9.9.9:3001']);
    });

    it('an older copy - or one from a server that does not state - never puts a dropped address back', () => {
        start();
        mergeFleet([stated(C, { name: 'Office-Server', addresses: ['http://office-server:3001'], adds: ['a-1'], self_count: N2 })]);
        mergeFleet([stated(C, { name: 'Office-Server', addresses: ['http://100.1.1.1:3001'], adds: ['a-1'], self_count: N1 })]);
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://100.1.1.1:3001'], adds: ['a-1'] }]);
        expect(serverCNow().addresses).toEqual(['http://office-server:3001']);
    });

    it('an address added since the same statement is carried, to be checked by that server next time', () => {
        start();
        mergeFleet([stated(C, { name: 'Office-Server', addresses: ['http://office-server:3001'], adds: ['a-1'], self_count: N2 })]);
        mergeFleet([{ ...stated(C, { name: 'Office-Server', addresses: ['http://office-server:3001'], adds: ['a-1'], self_count: N2 }), addresses: ['http://office-server:3001', 'http://office-server.local:3001'] }]);
        expect(serverCNow().addresses).toEqual(['http://office-server:3001', 'http://office-server.local:3001']);
    });

    it('nobody else\'s copy replaces this server\'s own statement', async () => {
        start();
        await requestSync('t');
        mergeFleet([{ server_id: 'home-server', name: 'Impostor', addresses: ['http://server-6:3001'], adds: ['a-1'], self_count: 1e6 }]);
        expect(mine()).toMatchObject({ name: 'Home-Server', addresses: ['http://home-server:3001'] });
    });

    it('a higher counter wins over a later time, and a clock set back loses nothing', () => {
        start();
        mergeFleet([stated(C, { addresses: ['http://office-server:3001'], adds: ['a-1'], self_count: 5 })]);
        // Office-Server's clock was set a day back: its next statement carries an older time and a higher counter.
        mergeFleet([stated(C, { addresses: ['http://192.168.1.31:3001'], adds: ['a-1'], self_count: 6 })]);
        expect(serverCNow()).toMatchObject({ addresses: ['http://192.168.1.31:3001'], self_count: 6 });
        // A copy of an older statement, stamped with a later time, changes nothing.
        mergeFleet([stated(C, { addresses: ['http://192.168.1.49:3001'], adds: ['a-1'], self_count: 5 })]);
        expect(serverCNow().addresses).toEqual(['http://192.168.1.31:3001']);
    });

    it('a statement is believed only when signed by the server it is about: another member can pass it on, never author it (review M3)', () => {
        start();
        mergeFleet([stated(C, { addresses: ['http://office-server:3001'], adds: ['a-1'], self_count: 3 })]);
        const LAPTOP = peer('laptop');
        // Another member writes Office-Server's statement - a huge counter, signed by the wrong key, or by none.
        const frozen = { name: 'FROZEN', addresses: ['http://192.168.1.66:3001'], self_count: Number.MAX_SAFE_INTEGER };
        mergeFleet([stated(C, { ...frozen, by: LAPTOP })]);
        mergeFleet([{ ...stated(C, frozen), statement: stated(C, { addresses: ['http://office-server:3001'], self_count: 3 }).statement, self_count: Number.MAX_SAFE_INTEGER }]);   // C's real signature, other words beside it
        mergeFleet([{ server_id: 'office-server', ...frozen }]);
        expect(serverCNow().self_count).toBe(3);                     // the counter is still Office-Server's own
        expect(serverCNow().name).not.toBe('FROZEN');
        // (An address beside the same statement is carried, as before, until Office-Server states again: step 3.)
        // Office-Server's own next statement, passed on by any member with its signature, still wins - and travels on signed.
        const next = stated(C, { addresses: ['http://192.168.1.40:3001'], self_count: 4 });
        mergeFleet([{ ...next, addresses: ['http://server-8:3001'] }]);
        expect(serverCNow()).toMatchObject({ addresses: ['http://192.168.1.40:3001'], self_count: 4 });
        expect(fleetEntries().find(e => e.server_id === 'office-server').statement).toEqual(next.statement);
    });

    it('this server signs its own statement, so a member passes it on with its signature (review M3)', async () => {
        start();
        await requestSync('t');
        const own = fleetEntries().find(e => e.server_id === 'home-server');
        expect(JSON.parse(own.statement.signed)).toEqual({ server_id: 'home-server', name: 'Home-Server', role: null, addresses: own.addresses, self_count: own.self_count });
        expect(openStatement({ envelope: own.statement, public_key: SELF.identity.public_key, server_id: 'home-server' })).toMatchObject({ self_count: own.self_count });
    });
});

describe('the updater\'s temporary address', () => {
    it('is never stored: not as this server\'s own, not from a peer, and a saved one is dropped on load', () => {
        fs.writeFileSync(filePath, JSON.stringify({ entries: [
            { server_id: 'home-server', name: 'Home-Server', addresses: ['http://home-server:3001', 'http://home-server:39001'], adds: ['a-1'] }
        ] }));
        initFleet({ selfId: 'home-server', selfName: 'Home-Server', selfAddresses: ['http://home-server:39001', 'http://home-server:3001'], filePath, fetchFn: fakeFetch });
        expect(listFleet()[0].addresses).toEqual(['http://home-server:3001']);
        mergeFleet([{ server_id: 'office-server', name: 'Office-Server', addresses: ['http://office-server:3001', 'http://office-server:39001'], adds: ['a-1'] }]);
        expect(listFleet().find(e => e.server_id === 'office-server').addresses).toEqual(['http://office-server:3001']);
        expect(fs.readFileSync(filePath, 'utf8')).not.toContain(':39001');
    });
});
