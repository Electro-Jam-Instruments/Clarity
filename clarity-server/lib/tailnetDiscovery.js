// clarity-server/lib/tailnetDiscovery.js
//
// FINDING SERVERS THROUGH TAILSCALE, again (Brett, 2026-10-25). 0.7.31 found
// servers here and added them by ADDRESS, so one server reached under two names
// was listed twice; it was taken out in 0.7.35. The list is kept by identity
// now (lib/fleet.js), so what is found here goes into it through
// addFoundServer: filed under whoever answers, never a second entry.
//
// The rules:
//   - ONLY A SERVER IN A SET LOOKS (takesPart), and only locked servers are
//     added. An unlocked server is never joined.
//   - A server someone removed is never brought back; one unchecked on a
//     device stays unchecked there (the app's choice, never touched here).
//   - Every address it is found at is kept: Tailscale name, short name and
//     Tailscale IP, so the app has another to try when one stops working.
//   - NO TIMER, NO BACKGROUND PINGING (Brett, 2026-10-18). It looks when this
//     server starts, when a client loads the list, and when asked ("Look for
//     servers now"). Online/offline comes from Tailscale's own status, read
//     locally. Each machine is asked ONCE - GET http://<machine>:3001/health
//     (a dev or test server asks its own port instead, and adds only that),
//     UNSIGNED (only a member's request is signed) - the first time it is
//     seen online, and again only after Tailscale shows it went away and came
//     back. A locked server lists its instances only to a key holder, so a
//     locked machine adds only its front door, and that only if it then names
//     itself to this server (fleet.js identify).
//   - ON WINDOWS, TAILSCALE ANSWERS ONLY THE ACCOUNT SIGNED IN TO IT, so a
//     server running as a service account there cannot read it. Only one
//     server needs to: what it finds reaches every server through the list.

import { execFile } from 'child_process';
import fs from 'fs';
import { addFoundServer, takesPart } from './fleet.js';
import { listInstances } from './instances.js';
import { peerFetch } from './peerTransport.js';

const STATUS_TIMEOUT_MS = 5000;
const FRONT_DOOR = 3001;

function candidates() {
    const list = ['tailscale'];
    if (process.platform === 'win32') list.push('C:\\Program Files\\Tailscale\\tailscale.exe');
    else list.push('/usr/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale');
    return list;
}

function run(cmd, args) {
    return new Promise((resolve) => {
        execFile(cmd, args, { windowsHide: true, timeout: STATUS_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
            resolve({ err, stdout, stderr: String(stderr || '') });
        });
    });
}

// "401 Unauthorized: Tailscale already in use by <user>" (2026-10-18): Tailscale
// is fine, it just will not talk to this account.
const OWNED_BY_OTHER = /already in use by|401 unauthorized/i;

/** What `tailscale status --json` said. Pure, so each answer can be tested with its real text. */
export function parseStatusOutput({ stdout = '', stderr = '' } = {}) {
    const said = `${stderr} ${stdout}`;
    if (OWNED_BY_OTHER.test(said)) {
        const who = (/already in use by\s+([^\s"]+)/i.exec(said) || [])[1] || null;
        return { state: 'owned_by_another_user', peers: [], detail: who ? `Tailscale here belongs to ${who}` : 'Tailscale here belongs to another account' };
    }
    let status;
    try { status = JSON.parse(stdout || ''); } catch { return { state: 'logged_out', peers: [] }; }
    if (status.BackendState && status.BackendState !== 'Running') return { state: 'logged_out', peers: [] };
    const node = (p) => ({
        host: String(p.HostName || '').toLowerCase(),
        dns_name: String(p.DNSName || '').replace(/\.$/, '').toLowerCase(),
        addresses: (p.TailscaleIPs || []).filter(a => /^\d+\.\d+\.\d+\.\d+$/.test(a)),
        online: p.Online !== false
    });
    return { state: 'running', peers: Object.values(status.Peer || {}).map(node).filter(p => p.dns_name) };
}

/** Tailscale's view of the tailnet, read from the local daemon. */
async function readTailscaleStatus() {
    for (const cmd of candidates()) {
        if ((cmd.includes('\\') || cmd.includes('/')) && !fs.existsSync(cmd)) continue;
        const r = await run(cmd, ['status', '--json']);
        if (r.err && r.err.code === 'ENOENT') continue;
        return parseStatusOutput(r);
    }
    return { state: 'missing', peers: [] };
}

/** A machine's /health on its front door, asked with no key, through the one way out (lib/peerTransport.js); the parsed body, or null. */
async function fetchHealth(host, port) {
    try {
        const res = await peerFetch(`http://${host}:${port}/health`, {});
        return res.status === 200 ? await res.json() : null;
    } catch {
        return null;
    }
}

// This server's role and port: a production server asks each machine's front
// door (3001), which lists every instance there; any other server asks its own
// port - a dev set runs on one port on every machine (3008).
function self() {
    const me = listInstances()[0];
    return { role: me?.role || 'prod', port: me?.port || FRONT_DOOR };
}

const DEFAULT_DEPS = { readStatus: readTailscaleStatus, fetchHealth, addFound: addFoundServer, takesPart, self };
let deps = { ...DEFAULT_DEPS };
const asked = new Map();     // dns_name -> online when last seen (asked once per time online)
let state = { tailscale: null, detail: null, checked_at: null };
let inFlight = null;
let off = null;              // why this server never looks (a test run), or null

/**
 * This server never looks for servers on Tailscale (startServer, for a test
 * run - config.js isTestRun): every look, from any caller, finds nothing.
 */
export function stopLooking(reason) {
    off = reason;
    state = { tailscale: 'off', detail: reason, checked_at: null };
}

/** Tests swap Tailscale, the probe and the list so nothing touches a real network. */
export function __setDiscoveryDepsForTests(d = {}) {
    deps = { ...DEFAULT_DEPS, self: () => ({ role: 'prod', port: FRONT_DOOR }), ...d };
    asked.clear();
    state = { tailscale: null, detail: null, checked_at: null };
    inFlight = null;
    off = null;
}

/** What finding servers came to last time: Tailscale's state here, and when. */
export function discoveryState() {
    return { ...state };
}

const WORDS = {
    missing: 'Tailscale is not installed on this machine',
    logged_out: 'Tailscale is not signed in on this machine'
};

function noteState(next, detail = null) {
    if (next !== state.tailscale) {
        if (next === 'running') console.log('[FLEET] Finding servers through Tailscale');
        else console.log(`[FLEET] Not finding servers through Tailscale here: ${detail || WORDS[next] || next}. Servers your other servers find still come through the shared list.`);
    }
    state = { tailscale: next, detail: detail || WORDS[next] || null, checked_at: new Date().toISOString() };
}

/** Every address one instance is reachable at: Tailscale name, short name, Tailscale IP. */
function addressesFor(peer, port) {
    return [peer.dns_name, peer.host, ...peer.addresses].filter(Boolean).map(h => `http://${h}:${port}`);
}

/** One machine: ask it once, then add each Clarity instance found (fleet.js keeps those of this server's role). */
async function lookAt(peer) {
    const { role, port } = deps.self();
    const door = role === 'prod' ? FRONT_DOOR : port;
    const h = await deps.fetchHealth(peer.dns_name, door);
    if (!h || h.service !== 'clarity-server') return [];
    const ports = role === 'prod' && Array.isArray(h.instances) && h.instances.length ? h.instances.map(i => i.port).filter(Number.isInteger) : [door];
    const added = [];
    for (const port of ports) {
        const name = await deps.addFound(addressesFor(peer, port));
        if (name) added.push(name);
    }
    return added;
}

async function discoverNow({ fresh }) {
    if (!deps.takesPart()) return { found: [] };
    if (fresh) asked.clear();
    const status = await deps.readStatus();
    noteState(status.state, status.detail);
    if (status.state !== 'running') return { found: [] };
    const found = [];
    await Promise.all(status.peers.map(async (peer) => {
        const wasOnline = asked.get(peer.dns_name);
        asked.set(peer.dns_name, peer.online);
        // Offline: sent nothing. Seen online before and still online: nothing new.
        if (!peer.online || wasOnline) return;
        found.push(...await lookAt(peer));
    }));
    return { found };
}

/**
 * Look for servers. Concurrent callers share one look; `fresh` (the Settings
 * button) asks every online machine again.
 * @returns {Promise<{found: string[]}>} the names newly added to the list
 */
export function requestDiscovery({ fresh = false } = {}) {
    if (off) return Promise.resolve({ found: [] });
    if (!inFlight) {
        inFlight = discoverNow({ fresh })
            .catch((e) => { console.warn(`[FLEET] Looking for servers failed: ${e.message}`); return { found: [] }; })
            .finally(() => { inFlight = null; });
    }
    return inFlight;
}
