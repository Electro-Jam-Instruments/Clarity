// clarity-server/lib/serverIdentity.js
//
// WHICH SERVER THIS IS - one fixed id per server instance, made once and kept
// (docs/features/017-SERVER_IDENTITY.md, phase 2, 2026-10-19).
//
// The id is what the app builds every session id from ("<server_id>:<project>")
// and what it will file every address of this server under. So it must never
// change, and must differ between instances - a dev server on 3002 used to share
// Server-A's id with the production server on 3001, so their sessions collided.
//
// A NEW INSTALL is given its id by setup (or an external machine-setup system), written
// into its settings file before the server ever starts: newServerId() below -
// "<machine>-<code>", plus "-<port>" for any instance not on 3001. The random
// code means a new box that reuses an old machine's name still gets a
// different id.
//
// AN EXISTING INSTALL (upgraded, no id saved yet) keeps what it has always
// reported - changing it would orphan every saved session id - chosen once:
//   - the main instance (port 3001) keeps the id it has always had - SERVER_ID
//     if set, else the machine name - so no saved session, setting, draft or
//     resume record anywhere changes;
//   - any other port gets "<machine>-<port>", so it can never equal the main's;
//   - then it is SAVED as CLARITY_SERVER_ID in the server's active settings
//     file (the env file it was started with), and read back on every start
//     after - surviving updates (the updater carries the env file) and a
//     renamed machine.
// A SERVER_ID put in the environment by a launcher is used as given and not
// saved: the launcher owns it.
//
// boot_id is new on every start. /health reports it so a client can tell one
// server restarting from two machines answering with the same id (a copied
// configuration) - those must be flagged, never merged.

import os from 'os';
import crypto from 'crypto';
import net from 'net';
import { setEnvVar } from './envFile.js';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const bootId = crypto.randomUUID();
let identity = null;

// A short code without look-alike characters (no 0/o, 1/l/i).
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

/** The id for a NEW install: "<machine>-<code>", or "<machine>-<code>-<port>" off 3001. */
export function newServerId(port = 3001) {
    let code = '';
    for (const b of crypto.randomBytes(4)) code += CODE_CHARS[b % CODE_CHARS.length];
    return Number(port) === 3001 ? `${machineName()}-${code}` : `${machineName()}-${code}-${port}`;
}

export function machineName() {
    return os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '') || 'server';
}

/**
 * EVERY ADDRESS THIS SERVER CAN BE REACHED AT FROM ANOTHER MACHINE:
 * what it PUBLISHES for itself in the fleet list, so another
 * machine - and a page served by one - can reach it however it is addressed.
 *
 * FROM WHAT IT LISTENS ON, AND NOTHING ELSE (the flood of 2026-11-21). It used
 * to offer its https address whether or not HTTPS ran, and every IPv6 address
 * whatever it was bound to, and leave a check over the network to drop the
 * ones that did not answer. Every start put them back, the check dropped them
 * again, and each round was a change sent to every server. Now:
 *   - bound to this computer only: nothing - no other machine reaches it;
 *   - bound to every IPv4 address (0.0.0.0): its name and each real IPv4 address;
 *   - bound to every address (::): those and each real IPv6 address;
 *   - bound to one address: that address;
 *   - the https port only when the caller says HTTPS is listening.
 * These are true by construction, so nothing asks them over the network.
 *
 * NEVER localhost or 127.0.0.1: they mean "this machine" on every machine, so a
 * peer following one would reach itself and believe it had found this server.
 *
 * @param {number|string} port
 * @param {number|string|null} httpsPort  null when HTTPS is not listening
 * @param {string} host                   the address the server listens on
 * @returns {string[]}
 */
export function machineAddresses(port, httpsPort, host) {
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return [];
    const everyIPv4 = host === '0.0.0.0';
    const every = host === '::';
    const hosts = everyIPv4 || every ? [machineName()] : [net.isIPv6(host) ? `[${host}]` : host];
    for (const addrs of everyIPv4 || every ? Object.values(os.networkInterfaces() || {}) : []) {
        for (const a of addrs || []) {
            if (a.internal || !a.address) continue;
            // An IPv6 address is bracketed in a URL. A LINK-LOCAL one (fe80::,
            // with or without a %zone) only means anything on the wire it came
            // from, so publishing it would hand peers an address that cannot work.
            // An IPv4 LINK-LOCAL one (169.254.x.x, an adapter that got no DHCP
            // answer) is the same: another machine either cannot reach it
            // or reaches someone else there.
            if (a.family === 'IPv6' || a.family === 6) {
                if (every && !/^fe80:/i.test(a.address) && !a.address.includes('%')) hosts.push(`[${a.address}]`);
            } else if (!/^169\.254\./.test(a.address)) {
                hosts.push(a.address);
            }
        }
    }
    const out = [];
    for (const h of [...new Set(hosts)]) {
        if (port) out.push(`http://${h}:${port}`);
        if (httpsPort) out.push(`https://${h}:${httpsPort}`);
    }
    return out;
}

function clean(raw) {
    return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
}

/**
 * Settle this server's id. Called once by startServer, after the env files are
 * loaded and the port is known.
 * @param {object} o
 * @param {number} o.port         this server's HTTP port
 * @param {function} o.envFileFor (name) => { file } - where a setting persists
 */
export function initServerIdentity({ port, envFileFor } = {}) {
    const saved = clean(process.env.CLARITY_SERVER_ID);
    let server_id;
    if (saved) {
        if (!ID_RE.test(saved)) throw new Error(`CLARITY_SERVER_ID "${saved}" must be 1-63 lowercase letters, digits or -`);
        server_id = saved;
    } else if (clean(process.env.SERVER_ID)) {
        server_id = clean(process.env.SERVER_ID);           // the launcher's; not saved
    } else {
        server_id = Number(port) === 3001 ? machineName() : `${machineName()}-${port}`;
        // Saved so it never changes.
        const target = envFileFor?.('CLARITY_SERVER_ID') || { file: null };
        if (target.file) {
            try {
                setEnvVar(target.file, 'CLARITY_SERVER_ID', server_id);
                console.log(`[IDENTITY] This server is "${server_id}" - saved to ${target.file}`);
            } catch (e) {
                console.warn(`[IDENTITY] This server is "${server_id}" but it could not be saved (${e.message}); it is worked out the same way next time`);
            }
        }
    }
    identity = {
        server_id,
        server_name: String(process.env.SERVER_NAME || '').trim() || server_id,
        boot_id: bootId
    };
    // Settled and held here. Nothing this server starts (agent sessions, and a
    // dev server one of them launches) may inherit it and claim to be this server.
    for (const name of ['CLARITY_SERVER_ID', 'SERVER_ID', 'SERVER_NAME']) delete process.env[name];
    return identity;
}

/** This server's identity. Before startServer has settled it (tests), the old rule. */
export function serverIdentity() {
    if (identity) return identity;
    const server_id = clean(process.env.CLARITY_SERVER_ID) || clean(process.env.SERVER_ID) || machineName();
    return { server_id, server_name: String(process.env.SERVER_NAME || '').trim() || server_id, boot_id: bootId };
}

/** Tests only. */
export function __resetServerIdentityForTests() { identity = null; }
