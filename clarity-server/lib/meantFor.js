// clarity-server/lib/meantFor.js
//
// A REQUEST MEANT FOR ANOTHER SERVER IS REFUSED.
//
// A page reaches each server of its list at one address. An address can come to
// belong to another machine - a laptop's DHCP address handed to another server
// while the laptop slept - and the page, still using it for the laptop, would
// have the other server act on what it sent for the laptop. So the page names
// the server each request and socket is meant for (frontend config/serverKeys.js:
// the x-clarity-server-id header, the socket's auth.server_id), and a server that
// is not that one refuses it: HTTP 421 (Misdirected Request), a refused handshake.
// Nothing is named, nothing is checked: a caller that says nothing is let through.
//
// /health is never refused: it is how a page learns who answers at an address.

import { serverIdentity } from './serverIdentity.js';

export const MEANT_FOR_HEADER = 'x-clarity-server-id';
const HEALTH = new Set(['/health', '/api/health']);
const logged = new Set();   // one log line per server asked for, per run

/** The id a request names when it is not this server's, else null. */
function otherThan(wanted) {
    const w = String(wanted || '').trim();
    return w && w !== serverIdentity().server_id ? w.slice(0, 80) : null;
}

function refusal(wanted, what) {
    const own = serverIdentity().server_id;
    if (!logged.has(wanted)) {
        logged.add(wanted);
        console.log(`[FLEET] Refused ${what} meant for ${wanted}: this is ${own}. A page uses this address for ${wanted}; it is not that server's now`);
    }
    return `Meant for ${wanted}: this is ${own}`;
}

/** Express middleware, before the keys: a request meant for another server goes no further. */
export function meantForMiddleware(req, res, next) {
    const wanted = HEALTH.has(req.path) ? null : otherThan(req.headers[MEANT_FOR_HEADER]);
    if (!wanted) return next();
    res.status(421).json({ ok: false, error: refusal(wanted, `${req.method} ${req.path}`), server_id: serverIdentity().server_id });
}

/** Socket.IO handshake guard, before the key check. */
export function meantForSocketGuard(socket, next) {
    const wanted = otherThan(socket.handshake?.auth?.server_id);
    if (!wanted) return next();
    next(new Error(refusal(wanted, 'a socket connection')));
}

/** Tests only. */
export function __resetMeantForForTests() { logged.clear(); }
