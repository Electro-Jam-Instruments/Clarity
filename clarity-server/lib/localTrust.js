// clarity-server/lib/localTrust.js
//
// IS THIS CONNECTION REALLY FROM THIS MACHINE? (Brett, 2026-10-18)
//
// Used for exactly two things since 2026-10-20 (docs/features/018): setting a
// server's FIRST key (only from its own machine), and the updater's progress
// report. "Local" no longer stands in for a key. It is still decided strictly.
// A connection is local ONLY when ALL of these hold:
//   - its TCP peer is a loopback address (127.0.0.1 / ::1);
//   - it carries NO proxy header at all - Forwarded, X-Forwarded-*, X-Real-IP,
//     Via, or Tailscale Serve's Tailscale-* headers. A proxy on this machine
//     (Tailscale Serve, a dev or preview web server) also connects from
//     loopback; these headers are how it gives itself away;
//   - its Host header names a loopback host AND the port the connection
//     actually arrived on - the server's own port, not a proxy's;
//   - its Origin, if any, is a loopback page. Scripts reading the key over
//     HTTP may send no Origin and no Sec-Fetch-Site/-Dest header: a browser
//     gets the key over its socket instead.

import os from 'os';

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const PROXY_HEADER = /^(forwarded|x-forwarded-.*|x-real-ip|via|tailscale-.*|x-original-.*|cf-connecting-ip|true-client-ip)$/i;

function hostIsOwnLoopback(host, localPort) {
    const m = /^(localhost|127\.0\.0\.1|\[::1\]):(\d+)$/i.exec(String(host || '').trim());
    return !!m && Number(m[2]) === Number(localPort);
}

function originIsLoopback(origin) {
    try { return LOOPBACK_HOSTS.has(new URL(origin).hostname.toLowerCase()); } catch { return false; }
}

/**
 * @param {{ remoteAddress?: string, localPort?: number, headers?: object }} conn
 * @param {{ browser?: boolean }} opts  browser: a loopback Origin is allowed;
 *        otherwise (a script over HTTP) any Origin or Sec-Fetch-* header refuses.
 */
export function isTrueLoopback({ remoteAddress, localPort, headers = {} } = {}, { browser = false } = {}) {
    if (!LOOPBACK_ADDRESSES.has(String(remoteAddress || ''))) return false;
    if (hasProxyHeader(headers)) return false;
    if (!hostIsOwnLoopback(headers.host, localPort)) return false;
    const origin = headers.origin;
    if (browser) return origin === undefined || originIsLoopback(origin);
    if (origin !== undefined) return false;
    // Every browser sends Sec-Fetch-Site (and -Dest); Node's own fetch sends
    // only Sec-Fetch-Mode, so that one alone must not look like a browser.
    return !Object.keys(headers).some(n => /^sec-fetch-(site|dest|user)$/i.test(n));
}

export function isTrueLoopbackRequest(req, opts) {
    return isTrueLoopback({ remoteAddress: req.socket?.remoteAddress, localPort: req.socket?.localPort, headers: req.headers }, opts);
}

// --- a browser on this computer (the https-and-pairing design, Design 1) ---------------

/** "::ffff:192.168.1.20" -> "192.168.1.20", "fe80::1%12" -> "fe80::1", lower case. */
export function plainAddress(address) {
    return String(address || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '').replace(/%.*$/, '');
}

/** Does a proxy name itself in these headers? Then the caller may be anywhere. */
export function hasProxyHeader(headers = {}) {
    return Object.keys(headers).some(name => PROXY_HEADER.test(name));
}

/**
 * Is this TCP peer this computer itself: loopback, or one of its own interface
 * addresses (a browser here that opened the page by the machine's name or LAN
 * address connects from that address)? IPv4, IPv6 and IPv4-mapped forms.
 * @param {string} remoteAddress
 * @param {object} [interfaces]  os.networkInterfaces()
 */
export function isFromThisComputer(remoteAddress, interfaces = os.networkInterfaces()) {
    const peer = plainAddress(remoteAddress);
    if (!peer) return false;
    if (LOOPBACK_ADDRESSES.has(peer)) return true;
    return Object.values(interfaces || {}).some(list => (list || []).some(i => plainAddress(i.address) === peer));
}

/**
 * MAY THIS REQUEST USE "Use this browser"? Only a browser page this server
 * served at localhost, on this computer, straight to this server:
 *   - its TCP peer is loopback and it carries no proxy header;
 *   - its Host is localhost, 127.0.0.1 or [::1] with the port it arrived on;
 *   - its Origin is exactly that page: the same scheme, host and port.
 * (The request guard, lib/auth.js, is passed before this.)
 * @param {{ remoteAddress?: string, localPort?: number, protocol?: string, headers?: object }} conn
 */
export function isThisComputerPage({ remoteAddress, localPort, protocol = 'http', headers = {} } = {}) {
    if (!LOOPBACK_ADDRESSES.has(String(remoteAddress || ''))) return false;
    if (hasProxyHeader(headers)) return false;
    if (!hostIsOwnLoopback(headers.host, localPort)) return false;
    return headers.origin === `${protocol}://${String(headers.host).trim().toLowerCase()}`;
}

export function isThisComputerPageRequest(req) {
    return isThisComputerPage({ remoteAddress: req.socket?.remoteAddress, localPort: req.socket?.localPort, protocol: req.protocol, headers: req.headers });
}
