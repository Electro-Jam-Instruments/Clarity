// clarity-server/lib/localhostPeers.js
//
// A PAGE AT localhost ON ANOTHER LISTED MACHINE (Brett, 2026-12-06).
//
// A Clarity page opened at http://localhost:<port> on one machine drives the
// other servers in its list, and stays at localhost: on a corporate network
// the machine names often do not resolve, so the page cannot move to one.
// Its Origin is then "http://localhost:<port>" - which, on any server but its
// own, says only "some page on the browser's own machine". So an UNLOCKED
// server (lib/auth.js) takes such a page ONLY WHEN BOTH hold:
//   1. the connection comes from an address of a server in THIS server's list
//      (lib/fleet.js listFleet: removed servers are not in it) - an IP it
//      records, or a name it records that resolves to it here. A connection
//      from this computer itself (127.0.0.1, ::1, one of its own interface
//      addresses) counts as any listed address that is this computer;
//   2. that server answers at that address, on <port>, as Clarity with the
//      identity on record: its /health server_id is the listed server_id.
// A confirmation is kept for CONFIRM_FOR_MS per (address, port), with the
// identity and the addresses it was confirmed for; it is asked again when it
// is older, or when the list no longer says the same. A check that fails or
// gets no answer refuses - nothing else is ever assumed.
// A recorded NAME is resolved here at most once per NAME_FOR_MS, whatever it
// came to - one lookup in flight per name - and a held confirmation is
// checked before anything is resolved: on a network where names do not
// resolve, each failed lookup takes seconds (2.7 s on Windows), and every
// request waiting on one would leave the page timing out.
// A request a proxy names itself in (lib/localTrust.js hasProxyHeader) is
// never taken this way: its source address is the proxy's, not the browser's.

import os from 'os';
import net from 'net';
import dns from 'dns';
import { listFleet } from './fleet.js';
import { peerFetch } from './peerTransport.js';
import { hasProxyHeader, plainAddress } from './localTrust.js';

export const CONFIRM_FOR_MS = 10 * 60 * 1000;
export const NAME_FOR_MS = 60 * 1000;

const LOCALHOST_PAGE_HOSTS = new Set(['localhost', '127.0.0.1']);
const OWN_LOOPBACK = new Set(['127.0.0.1', '::1']);
const DEFAULT_PORT = { 'http:': 80, 'https:': 443 };

const deps = { fleet: listFleet, probe: peerFetch, lookup: (name) => dns.promises.lookup(name, { all: true }), interfaces: () => os.networkInterfaces(), now: () => Date.now() };
const confirmed = new Map();   // "address|port|scheme" -> { server_id, addresses, at }
const asking = new Map();      // the same key -> the probe in flight
const names = new Map();       // recorded name -> { ips: Promise<string[]>, at }

/** "http://localhost:3001" -> { scheme: 'http:', port: 3001 }; null for any other origin. */
export function localhostPage(origin) {
    try {
        const u = new URL(String(origin));
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        if (!LOCALHOST_PAGE_HOSTS.has(u.hostname.toLowerCase())) return null;
        return { scheme: u.protocol, port: Number(u.port) || DEFAULT_PORT[u.protocol] };
    } catch { return null; }
}

function isThisComputer(address) {
    if (OWN_LOOPBACK.has(address)) return true;
    return Object.values(deps.interfaces() || {}).some(list => (list || []).some(i => plainAddress(i.address) === address));
}

/** The IPs one recorded address stands for, here: its literal, or what its name resolves to. */
async function ipsOf(address) {
    let host;
    try { host = new URL(address).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return []; }
    if (net.isIP(host)) return [plainAddress(host)];
    const held = names.get(host);
    if (held && deps.now() - held.at < NAME_FOR_MS) return held.ips;
    const ips = deps.lookup(host).then(list => list.map(r => plainAddress(r.address)), () => []);
    names.set(host, { ips, at: deps.now() });
    return ips;
}

/** The listed servers one of whose addresses is `source` (or this computer, when `source` is). */
function listed() {
    try { return deps.fleet() || []; } catch { return []; }
}

async function listedAt(source) {
    const servers = listed();
    const here = isThisComputer(source);
    const found = [];
    for (const s of servers) {
        for (const address of s?.addresses || []) {
            const ips = await ipsOf(address);
            if (ips.includes(source) || (here && ips.some(isThisComputer))) { found.push(s); break; }
        }
    }
    return found;
}

const urlHost = (address) => (net.isIPv6(address) ? `[${address}]` : address);

/** Who answers at address:port as Clarity: its server_id, or null (no answer, not Clarity, no identity). */
async function identityAt(address, port, scheme) {
    try {
        const res = await deps.probe(`${scheme}//${urlHost(address)}:${port}/health`);
        if (res.status !== 200) return null;
        const data = await res.json();
        return data?.service === 'clarity-server' && typeof data.server_id === 'string' && data.server_id ? data.server_id : null;
    } catch { return null; }
}

const addressesKey = (s) => JSON.stringify([...(s.addresses || [])].sort());

/**
 * May an UNLOCKED server take this request from a page at localhost on another
 * listed machine? Never throws; false unless both checks above hold.
 * @param {{ origin?: string, remoteAddress?: string, headers?: object }} conn
 */
export async function isListedLocalhostPage({ origin, remoteAddress, headers = {} } = {}) {
    const page = localhostPage(origin);
    if (!page) return false;
    if (hasProxyHeader(headers)) return false;
    const source = plainAddress(remoteAddress);
    if (!source || !net.isIP(source)) return false;
    const key = `${source}|${page.port}|${page.scheme}`;
    const held = confirmed.get(key);
    if (held && deps.now() - held.at < CONFIRM_FOR_MS && listed().some(s => s.server_id === held.server_id && addressesKey(s) === held.addresses)) return true;
    confirmed.delete(key);
    const candidates = await listedAt(source);
    if (!candidates.length) return false;
    if (!asking.has(key)) asking.set(key, identityAt(source, page.port, page.scheme).finally(() => asking.delete(key)));
    const answered = await asking.get(key);
    const match = candidates.find(s => s.server_id === answered);
    if (!match) return false;
    confirmed.set(key, { server_id: match.server_id, addresses: addressesKey(match), at: deps.now() });
    return true;
}

/** Tests only: inject the list, the probe (peerFetch), the resolver, the interfaces, the clock; and forget every confirmation. */
export function __setLocalhostPeersForTests(o = {}) {
    Object.assign(deps, o);
    confirmed.clear();
    asking.clear();
    names.clear();
}
