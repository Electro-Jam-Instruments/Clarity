// clarity-server/tests/lib/tailnetDiscovery.test.js
//
// FINDING SERVERS THROUGH TAILSCALE (lib/tailnetDiscovery.js, Brett 2026-10-25).
// What this protects:
//   - a server with no access key does not look at all;
//   - each online machine's front door is asked ONCE - again only after it went
//     offline and came back, or when Settings asks ("Look for servers now");
//   - an offline machine is sent nothing;
//   - every Clarity instance on a machine is handed to the list with EVERY
//     address it is reachable at (Tailscale name, short name, Tailscale IP);
//   - Tailscale's own answers - running, signed out, owned by another account
//     (Windows) - are read as what they are.
// Tailscale, the probe and the list are fakes: nothing touches a real network.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { parseStatusOutput, requestDiscovery, discoveryState, stopLooking, __setDiscoveryDepsForTests } from '../../lib/tailnetDiscovery.js';

const peer = (host, ip, online = true) => ({ HostName: host, DNSName: `${host}.example.ts.net.`, TailscaleIPs: [ip, 'fd7a::1'], Online: online });
const statusJson = (peers) => JSON.stringify({ BackendState: 'Running', Peer: Object.fromEntries(peers.map((p, i) => [`k${i}`, p])) });

let peers, health, added, probes, key;

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    peers = [peer('workstation', '100.64.0.2'), peer('server-b', '100.64.0.3'), peer('nas', '100.64.0.9', false)];
    health = {
        'workstation.example.ts.net': { service: 'clarity-server', instances: [{ port: 3001 }, { port: 3002 }] },
        'server-b.example.ts.net': { service: 'something-else' }
    };
    added = [];
    probes = [];
    key = 'k'.repeat(43);
    __setDiscoveryDepsForTests({
        readStatus: async () => parseStatusOutput({ stdout: statusJson(peers) }),
        fetchHealth: async (host, port) => { probes.push(`${host}:${port}`); return health[host] || null; },
        addFound: async (addresses) => { added.push(addresses); return addresses[0].includes(':3001') ? 'workstation' : null; },
        takesPart: () => !!key
    });
});
afterEach(() => jest.restoreAllMocks());

describe('looking', () => {
    it('asks each online machine once and hands every instance over with all its addresses', async () => {
        const { found } = await requestDiscovery();
        expect(probes.sort()).toEqual(['server-b.example.ts.net:3001', 'workstation.example.ts.net:3001']);   // nas is offline
        expect(added).toEqual([
            ['http://workstation.example.ts.net:3001', 'http://workstation:3001', 'http://100.64.0.2:3001'],
            ['http://workstation.example.ts.net:3002', 'http://workstation:3002', 'http://100.64.0.2:3002']
        ]);
        expect(found).toEqual(['workstation']);
        expect(discoveryState().tailscale).toBe('running');
    });

    it('a dev server asks each machine at its OWN port and adds only that port (2026-11-19)', async () => {
        __setDiscoveryDepsForTests({
            readStatus: async () => parseStatusOutput({ stdout: statusJson(peers) }),
            fetchHealth: async (host, port) => { probes.push(`${host}:${port}`); return health[host] || null; },
            addFound: async (addresses) => { added.push(addresses); return null; },
            takesPart: () => true,
            self: () => ({ role: 'dev', port: 3008 })
        });
        await requestDiscovery();
        expect(probes.sort()).toEqual(['server-b.example.ts.net:3008', 'workstation.example.ts.net:3008']);
        // workstation's answer lists 3001 and 3002 - a dev server adds neither, only its own port.
        expect(added).toEqual([['http://workstation.example.ts.net:3008', 'http://workstation:3008', 'http://100.64.0.2:3008']]);
    });

    it('does not ask again while a machine stays online; does after it went away and came back', async () => {
        await requestDiscovery();
        probes.length = 0;
        await requestDiscovery();
        expect(probes).toEqual([]);
        peers[0].Online = false;
        await requestDiscovery();
        peers[0].Online = true;
        await requestDiscovery();
        expect(probes).toEqual(['workstation.example.ts.net:3001']);
    });

    it('"Look for servers now" asks every online machine again', async () => {
        await requestDiscovery();
        probes.length = 0;
        await requestDiscovery({ fresh: true });
        expect(probes.sort()).toEqual(['server-b.example.ts.net:3001', 'workstation.example.ts.net:3001']);
    });

    it('a test run never looks, from any caller, and says why', async () => {
        let read = 0;
        __setDiscoveryDepsForTests({ readStatus: async () => { read++; return parseStatusOutput({ stdout: statusJson(peers) }); },
            fetchHealth: async (host, port) => { probes.push(`${host}:${port}`); return health[host] || null; }, takesPart: () => true });
        stopLooking('A test run does not look for servers on Tailscale');
        expect(await requestDiscovery()).toEqual({ found: [] });
        expect(await requestDiscovery({ fresh: true })).toEqual({ found: [] });
        expect(read).toBe(0);
        expect(probes).toEqual([]);
        expect(discoveryState()).toMatchObject({ tailscale: 'off', detail: 'A test run does not look for servers on Tailscale' });
    });

    it('a server with no access key does not look at all', async () => {
        key = null;
        let read = 0;
        __setDiscoveryDepsForTests({ readStatus: async () => { read++; return { state: 'running', peers: [] }; }, takesPart: () => false });
        expect(await requestDiscovery()).toEqual({ found: [] });
        expect(read).toBe(0);
    });

    it('looks requested together share one look', async () => {
        const a = requestDiscovery();
        const b = requestDiscovery();
        expect(a).toBe(b);
        await a;
    });
});

describe('what Tailscale says', () => {
    it('owned by another account (Windows): said as that, with who', () => {
        expect(parseStatusOutput({ stderr: '401 Unauthorized: Tailscale already in use by Brett' }))
            .toEqual({ state: 'owned_by_another_user', peers: [], detail: 'Tailscale here belongs to Brett' });
    });

    it('signed out, or not answering with a status', () => {
        expect(parseStatusOutput({ stdout: JSON.stringify({ BackendState: 'NeedsLogin' }) }).state).toBe('logged_out');
        expect(parseStatusOutput({ stdout: 'not json' }).state).toBe('logged_out');
    });

    it('running: each peer by its names and IPv4 addresses', () => {
        expect(parseStatusOutput({ stdout: statusJson([peer('workstation', '100.64.0.2')]) }).peers)
            .toEqual([{ host: 'workstation', dns_name: 'workstation.example.ts.net', addresses: ['100.64.0.2'], online: true }]);
    });

    it('a state that is not running is reported, and nothing is asked', async () => {
        __setDiscoveryDepsForTests({ readStatus: async () => ({ state: 'owned_by_another_user', peers: [], detail: 'Tailscale here belongs to Brett' }), takesPart: () => true });
        expect(await requestDiscovery()).toEqual({ found: [] });
        expect(discoveryState()).toMatchObject({ tailscale: 'owned_by_another_user', detail: 'Tailscale here belongs to Brett' });
    });
});
