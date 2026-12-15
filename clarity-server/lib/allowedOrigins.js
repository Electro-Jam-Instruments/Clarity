// clarity-server/lib/allowedOrigins.js
//
// WHICH APP PAGES THIS SERVER ANSWERS.
//
// Since 0.7.51 every Clarity server serves the app itself, so a page is
// opened at many addresses: its own machine's localhost, another server's
// machine name, a tailnet name, an old Vite port. A page served by ONE server
// drives all the others, and each of those is a different browser origin.
//
// Until this, the answer came only from .env CORS_ORIGINS - a hand-edited list
// per machine. A page at http://localhost:3001 on a laptop (Server-C) showed Server-A as
// OFFLINE: Server-A's list named only the old 5173-5175, so the browser threw away
// every answer it gave, health included. "Needs a key" and "is down" became the
// same thing, because the CORS check runs before everything (server.js).
//
// So the fleet decides. A server answers:
//   - its own app addresses (localhost / 127.0.0.1, http and https);
//   - every machine in its FLEET LIST (lib/fleet.js), on the app ports - the
//     port each address names and its https partner (+400, the install default);
//   - whatever .env CORS_ORIGINS adds, which is now extras, not the whole list.
//
// NOT "any localhost page" and not "any port on a known machine": on an
// unlocked server an answered page can drive it, so the hosts are the fleet's
// and the ports are the app's.
//
// The fleet changes while the server runs (a machine added anywhere reaches
// every server), so this is rebuilt on every fleet change - never on a restart.

import net from 'net';
import { listFleet } from './fleet.js';

// WHAT KIND OF NAME A HOST IS - one set of rules, used here and by the Host
// check (lib/requestGuard.js).
export const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1']);
export const HOME_NAME_SUFFIXES = ['.local', '.lan', '.home.arpa', '.internal'];
export const TAILNET_SUFFIX = '.ts.net';

/** localhost, *.localhost, 127.x or ::1: whatever runs on the browser's own machine. */
export function isLoopbackName(name) {
    return LOOPBACK_NAMES.has(name) || name.endsWith('.localhost') || (net.isIPv4(name) && name.startsWith('127.'));
}

/**
 * A name only a home network or a tailnet gives out: an IP literal, a bare
 * (dotless) name, a home suffix or a tailnet name. A public DNS name is not one:
 * whoever owns it can serve any page under it.
 */
export function isHomeNetworkName(name) {
    return !!net.isIP(name) || !name.includes('.') || HOME_NAME_SUFFIXES.some(suffix => name.endsWith(suffix)) || name.endsWith(TAILNET_SUFFIX);
}

// The https port an install gives a server by default (lib/instances.js).
const HTTPS_PORT_OFFSET = 400;

const DEFAULT_PORT = { 'http:': 80, 'https:': 443 };

let state = null;
let built = null;

/**
 * @param {object} o
 * @param {number} o.port           this server's HTTP port
 * @param {number} [o.httpsPort]    its HTTPS port
 * @param {string[]} [o.extra]      .env CORS_ORIGINS, else the compiled-in defaults
 * @param {string[]} [o.trusted]    the origins the OWNER set in CORS_ORIGINS - the
 *                                  only ones a server without an enforced key
 *                                  trusts besides its own page (lib/requestGuard.js)
 * @param {function} [o.fleet]      injectable for tests; defaults to the real list
 * @param {function} [o.locked]     () => is this server locked (lib/access.js isLocked)
 */
export function initAllowedOrigins({ port, httpsPort = null, extra = [], trusted = [], fleet = listFleet, locked = () => false } = {}) {
    state = {
        port: Number(port) || null,
        httpsPort: Number(httpsPort) || (Number(port) ? Number(port) + HTTPS_PORT_OFFSET : null),
        extra: new Set((extra || []).map(normalize).filter(Boolean)),
        trusted: new Set((trusted || []).map(normalize).filter(Boolean)),
        fleet,
        locked
    };
    refreshAllowedOrigins();
}

/** The fleet changed: build the hosts and ports again. */
export function refreshAllowedOrigins() {
    if (!state) return;
    const hosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
    const ports = new Set();
    if (state.port) { ports.add(state.port); ports.add(state.port + HTTPS_PORT_OFFSET); }
    if (state.httpsPort) ports.add(state.httpsPort);
    // +400 is derived from an HTTP port only: an https port has no https partner.

    // The exact page origins the fleet's servers serve: each address and, for
    // an http one, its https partner. What an UNLOCKED server lets act on it -
    // so only under a home-network name: never a loopback one (that is whatever
    // runs on the BROWSER's machine; a server never publishes it for itself) and
    // never a public DNS name (anyone who reaches an unlocked server once could
    // list their own site).
    const pages = new Set();
    let servers = [];
    try { servers = state.fleet() || []; } catch { /* a list we cannot read is no list */ }
    for (const entry of servers) {
        for (const address of entry?.addresses || []) {
            try {
                const u = new URL(address);
                hosts.add(u.hostname.toLowerCase());
                const name = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
                const page = !isLoopbackName(name) && isHomeNetworkName(name);
                if (page) pages.add(u.origin);
                const p = Number(u.port);
                if (p) {
                    ports.add(p);
                    if (u.protocol === 'http:') { ports.add(p + HTTPS_PORT_OFFSET); if (page) pages.add(`https://${u.hostname}:${p + HTTPS_PORT_OFFSET}`); }
                }
            } catch { /* an address that is not one tells us nothing */ }
        }
    }
    built = { hosts, ports, pages };
}

/**
 * May a page at this origin talk to this server?
 * @param {string|undefined} origin - the browser's Origin header; absent for a
 *        same-origin page (the app this server serves) and for anything that is
 *        not a browser, both of which CORS does not govern.
 */
export function isOriginAllowed(origin) {
    if (!origin) return true;
    const o = normalize(origin);
    if (!o) return false;
    if (state?.extra.has(o)) return true;
    if (!built) return false;
    try {
        const u = new URL(o);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        const port = Number(u.port) || DEFAULT_PORT[u.protocol];
        return built.hosts.has(u.hostname.toLowerCase()) && built.ports.has(port);
    } catch { return false; }
}

/**
 * Did the owner name this origin in CORS_ORIGINS? Answering a page (CORS) lets
 * it READ; this is what lets a page ACT on a server that has no enforced key.
 */
export function isOriginTrusted(origin) {
    const o = normalize(origin);
    return !!o && !!state?.trusted.has(o);
}

/**
 * Is this the page of a server in this server's own fleet list? An UNLOCKED
 * server lets those act on it (one page, many servers); a locked one does not -
 * there a fleet page pairs and uses a key (lib/requestGuard.js).
 */
export function isFleetPage(origin) {
    const o = normalize(origin);
    return !!o && !!built?.pages.has(o);
}

/** What is answered right now - for the startup log and for tests. */
export function allowedOriginsNow() {
    return {
        hosts: built ? [...built.hosts].sort() : [],
        ports: built ? [...built.ports].sort((a, b) => a - b) : [],
        extra: state ? [...state.extra].sort() : []
    };
}

/**
 * A page under a home-network name (isHomeNetworkName), never a loopback one:
 * what a LOCKED server lets READ its answers. Every useful answer there needs
 * that browser's own key, held only by the page it paired, so all such a page
 * can read without one is the refusal - "needs pairing" - instead of a
 * blocked answer that looks like a server that is down (2026-11-28).
 */
export function isHomeNetworkPage(origin) {
    const o = normalize(origin);
    if (!o) return false;
    const u = new URL(o);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const name = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return !isLoopbackName(name) && isHomeNetworkName(name);
}

/**
 * Express/Socket.IO cors() options, per request: live, so a fleet change needs
 * no restart. The app pages above as before; on a locked server also any
 * home-network page, its Origin echoed WITHOUT credentials (the key is a
 * header, never a cookie).
 * @param {object} [base]  further cors() options (Socket.IO: methods)
 */
export function corsOptions(base = {}) {
    return (req, callback) => {
        const origin = req.headers.origin;
        if (isOriginAllowed(origin)) return callback(null, { ...base, origin: true, credentials: true });
        if (state?.locked() && isHomeNetworkPage(origin)) return callback(null, { ...base, origin: true });
        callback(null, { ...base, origin: false });
    };
}

function normalize(raw) {
    try { return new URL(String(raw).trim()).origin; } catch { return null; }
}

/** Tests only. */
export function __resetAllowedOriginsForTests() { state = null; built = null; }
