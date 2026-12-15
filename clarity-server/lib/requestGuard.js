// clarity-server/lib/requestGuard.js
//
// A LOCKED SERVER'S PUBLIC ROUTES, AND EVERY ROUTE OF AN UNLOCKED ONE, ANSWER ONLY
// ITS OWN PAGES (2026-11-13; unlocked: H4, 2026-11-21).
//
// Pairing, "Ask to pair" and a join request need no key (lib/auth.js), so
// nothing but this stands between them and a website open in a browser on a
// machine that can reach the server. Such a page can call the server two ways:
//   - by calling http://localhost:<port> directly. CORS only stops the page
//     READING an answer; the request still runs. The page's Origin header
//     gives it away.
//   - by DNS rebinding: its own name, re-pointed at 127.0.0.1, so the browser
//     calls it "same origin". The Host header gives that away - it is the
//     attacker's name, not one of this machine's.
// So both are checked.
//
// The Origin must be the page this server itself served (same origin), or one
// the owner named in CORS_ORIGINS. On an UNLOCKED server (o.fleetPages) the page
// of a server in its own fleet list counts too: one page drives every server in
// the list. On a locked server's public routes nothing else counts without a
// key - not a fleet page: it pairs and uses a key.
// (Which pages may READ an answer is CORS, lib/allowedOrigins.js - wider.)
//
// The Host must be one of this machine's names. NO NETWORK SERVICE IS REQUIRED:
// localhost and loopback addresses, any IP literal (a rebinding page always
// arrives under a DNS name), this computer's own name - bare, .local, .lan,
// .home.arpa, .internal, or a Tailscale name, which is only one way in among
// these - every host in the fleet list and in CORS_ORIGINS, and any name added
// in CLARITY_ALLOWED_HOSTS (comma-separated) for a name none of these covers.

import os from 'os';
import net from 'net';
import { isOriginTrusted, isFleetPage, allowedOriginsNow, isLoopbackName, HOME_NAME_SUFFIXES, TAILNET_SUFFIX } from './allowedOrigins.js';

/** "name:port" or "[v6]:port" -> "name" / "v6", lower case. Null if empty. */
export function hostName(hostHeader) {
    const h = String(hostHeader || '').trim().toLowerCase();
    if (!h) return null;
    if (h.startsWith('[')) return h.slice(1, h.indexOf(']') > 0 ? h.indexOf(']') : undefined);
    const colon = h.lastIndexOf(':');
    return colon > 0 && h.indexOf(':') === colon ? h.slice(0, colon) : h;
}

function configuredHosts(env) {
    return String(env.CLARITY_ALLOWED_HOSTS || '')
        .split(',').map(s => hostName(s)).filter(Boolean);
}

/**
 * Is this Host header one of this machine's names? Pure apart from the inputs.
 * @param {string} hostHeader
 * @param {object} [o]
 * @param {string} [o.machine]   this computer's name (os.hostname())
 * @param {string[]} [o.known]   fleet and CORS_ORIGINS hosts
 * @param {object} [o.env]       process.env
 */
export function isHostAllowed(hostHeader, { machine = os.hostname(), known = [], env = process.env } = {}) {
    const name = hostName(hostHeader);
    if (!name) return false;
    if (isLoopbackName(name)) return true;
    if (net.isIP(name)) return true;
    const own = String(machine || '').toLowerCase();
    if (own) {
        if (name === own) return true;
        if (HOME_NAME_SUFFIXES.some(suffix => name === own + suffix)) return true;
        if (name.startsWith(own + '.') && name.endsWith(TAILNET_SUFFIX)) return true;
    }
    if (known.includes(name)) return true;
    return configuredHosts(env).includes(name);
}

/** Every host the fleet list and CORS_ORIGINS name, right now. */
function knownHosts() {
    const now = allowedOriginsNow();
    const hosts = [...now.hosts];
    for (const origin of now.extra) {
        try { hosts.push(new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, '')); } catch { /* not an address */ }
    }
    return hosts;
}

/**
 * May this keyless request reach a locked server's public route, or an
 * unlocked server at all?
 * @param {{ host?: string, origin?: string }} headers
 * @param {object} [o]
 * @param {boolean} [o.fleetPages]  unlocked: the pages of its fleet's servers count
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkRequestSource({ host, origin } = {}, o = {}) {
    const known = o.known || knownHosts();
    if (!isHostAllowed(host, { ...o, known })) {
        return { ok: false, bad_host: true, reason: `"${hostName(host) || '(none)'}" is not a name of this server. If it is one, add it to CLARITY_ALLOWED_HOSTS in .env.` };
    }
    // No Origin: not a browser, or the app's own page loading - neither is a website.
    if (!origin) return { ok: true };
    if ((o.isOriginTrusted || isOriginTrusted)(origin)) return { ok: true };
    if (o.fleetPages && isFleetPage(origin)) return { ok: true };
    // The page this server itself served, under one of its own names.
    try {
        if (new URL(origin).host.toLowerCase() === String(host).trim().toLowerCase()) return { ok: true };
    } catch { /* "null" or not an address: a website, refused below */ }
    return { ok: false, reason: `a page at ${origin} may not use this server` };
}
