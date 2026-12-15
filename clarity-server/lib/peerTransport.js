// clarity-server/lib/peerTransport.js
//
// THE ONE WAY OUT TO ANOTHER CLARITY SERVER (the flood of 2026-11-21).
//
// Every HTTP call this server makes to another server goes through peerFetch:
// the list sync, the /health walks, "who are you?", the Tailscale look,
// check-pass and joins. Before, each caller used fetch or http.request on its
// own: nothing capped the sockets, and a call given up on left its connect
// running for ten more seconds - thousands of half-open sockets per server.
//
// THE BOUND IS THE DESIGN, keyed by ORIGIN (not by peer: "who are you?" asks
// an address before anyone knows who answers there):
//   - at most MAX_SOCKETS_PER_ORIGIN calls at once to one origin, and at most
//     MAX_TOTAL_SOCKETS in all - http and https together. A call past that
//     WAITS ITS TURN, oldest first, and opens nothing while it waits. A call
//     has one socket, so these are the socket bounds too; an idle kept-alive
//     socket is closed when its place is needed.
//   - a call that does not connect in CONNECT_TIMEOUT_MS, or is not answered
//     in REQUEST_TIMEOUT_MS, is ended AND ITS SOCKET DESTROYED: nothing is left
//     connecting. Both run from the moment the call has its turn - a busy
//     origin is not a dead one. These are network timeouts, the only timers here.
//   - `wait` (a join waiting for a person to approve it) has no answer
//     timeout. It still takes one of the origin's two places and is counted.
//   - NO RETRIES. A call that fails has failed; the caller decides what next.
//
// node:http, no new dependency: the server has no undici package, and Node's
// own copy of it cannot be given an Agent. The same code on every Node version
// the server runs on. The turns are kept here and not by the Agent's
// maxTotalSockets: at its total, Node's Agent serves a waiting call of another
// origin only by chance (its own note: "not FIFO across origins") - calls were
// left waiting for ever in this file's tests - and an idle socket of one
// origin holds up a call to another until the far end closes it.
//
// HTTPS certificates are not checked, as joins never did: a server's
// certificate is self-signed. What is sent is no more exposed than over the
// plain http address of the same server.
//
// It answers like fetch, as far as its callers read: { status, json() }.
// It throws when no answer came.

import http from 'http';
import https from 'https';

export const MAX_SOCKETS_PER_ORIGIN = 2;
export const MAX_TOTAL_SOCKETS = 8;
export const CONNECT_TIMEOUT_MS = 3000;
export const REQUEST_TIMEOUT_MS = 4000;

function makeAgents(createConnection = null) {
    const options = { keepAlive: true, maxSockets: MAX_SOCKETS_PER_ORIGIN };
    const made = { 'http:': new http.Agent(options), 'https:': new https.Agent({ ...options, rejectUnauthorized: false }) };
    if (createConnection) for (const agent of Object.values(made)) agent.createConnection = createConnection;
    return made;
}

let agents = makeAgents();
let counts = { made: 0, in_flight: 0, peak_in_flight: 0, failed: 0 };
let waiting = [];          // calls waiting their turn, oldest first: { origin, start }
let turns = new Map();     // origin -> calls that have their turn now
let turnsTotal = 0;
let atCap = false;

/** How many calls to other servers this process made, has in flight now (waiting included), had in flight at most, and saw fail. */
export function peerCalls() {
    return { ...counts };
}

// Give a turn to every waiting call that may have one, oldest first.
function giveTurns() {
    for (let i = 0; i < waiting.length && turnsTotal < MAX_TOTAL_SOCKETS; i++) {
        const { origin, start } = waiting[i];
        if ((turns.get(origin) || 0) >= MAX_SOCKETS_PER_ORIGIN) continue;
        waiting.splice(i--, 1);
        turns.set(origin, (turns.get(origin) || 0) + 1);
        turnsTotal++;
        start();
    }
    // Said once, on reaching the cap - not for every call made while there.
    const full = turnsTotal >= MAX_TOTAL_SOCKETS;
    if (full && !atCap) console.warn(`[PEERS] ${counts.in_flight} calls to other servers are in flight: the cap of ${MAX_TOTAL_SOCKETS} at once is reached, so further calls wait their turn`);
    atCap = full;
}

function endTurn(origin) {
    if (turns.get(origin) > 1) turns.set(origin, turns.get(origin) - 1); else turns.delete(origin);
    turnsTotal--;
    giveTurns();
}

// An idle kept-alive socket is closed when its place is needed: with it, the
// call about to start would take the sockets past the total.
function makeRoom(u) {
    const open = (pick) => Object.values(agents).flatMap(a => Object.entries(pick(a)))
        .flatMap(([name, sockets]) => sockets.filter(s => !s.destroyed).map(socket => ({ name, socket })));
    const idle = open(a => a.freeSockets);
    if (idle.length + open(a => a.sockets).length < MAX_TOTAL_SOCKETS) return;
    const own = `${u.hostname.replace(/^\[|\]$/g, '')}:${u.port || (u.protocol === 'https:' ? 443 : 80)}:`;
    if (idle.some(i => i.name.startsWith(own))) return;   // it has an idle socket of its own to use
    idle[0]?.socket.destroy();
}

/**
 * One call to another server.
 * @param {string} url
 * @param {object} [o]
 * @param {string} [o.method]
 * @param {object} [o.headers]
 * @param {string} [o.body]
 * @param {boolean} [o.wait]  no answer timeout: a join waiting for approval
 * @returns {Promise<{ status: number, json: function(): Promise<any> }>} rejects when no answer came
 */
export function peerFetch(url, { method = 'GET', headers = {}, body, wait = false } = {}) {
    return new Promise((resolve, reject) => {
        const u = new URL(url);
        if (!agents[u.protocol]) throw new Error(`Not a web address: ${url}`);
        counts.made++;
        counts.in_flight++;
        if (counts.in_flight > counts.peak_in_flight) counts.peak_in_flight = counts.in_flight;

        const start = () => {
            let connectTimer = null;
            let requestTimer = null;
            let open = true;
            const settle = (give, value, failed) => {
                if (!open) return;
                open = false;
                clearTimeout(connectTimer);
                clearTimeout(requestTimer);
                counts.in_flight--;
                if (failed) counts.failed++;
                give(value);
                endTurn(u.origin);
            };
            const fail = (e) => settle(reject, e, true);
            // A CALL THAT CANNOT EVEN START GIVES ITS TURN BACK. http.request
            // throws on a header it will not send (a key holding a curly quote
            // or a dash that is not ASCII). Thrown past here, the turn was
            // never returned: eight of those and every later call to another
            // server waited for ever (code review, 2026-11-21).
            try {
                makeRoom(u);
                const req = (u.protocol === 'https:' ? https : http).request(u, {
                    method, agent: agents[u.protocol],
                    headers: { ...headers, ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }) }
                }, (res) => {
                    let text = '';
                    res.setEncoding('utf8');
                    res.on('data', (c) => { text += c; });
                    res.on('end', () => settle(resolve, { status: res.statusCode, json: async () => JSON.parse(text) }, false));
                    res.on('error', fail);
                    res.on('close', () => fail(new Error('The answer was cut off')));
                });
                if (!wait) requestTimer = setTimeout(() => req.destroy(new Error(`No answer in ${REQUEST_TIMEOUT_MS} ms`)), REQUEST_TIMEOUT_MS);
                req.on('socket', (socket) => {
                    if (!socket.connecting) return;   // a kept-alive socket: connected already
                    connectTimer = setTimeout(() => req.destroy(new Error(`No connection in ${CONNECT_TIMEOUT_MS} ms`)), CONNECT_TIMEOUT_MS);
                    socket.once(u.protocol === 'https:' ? 'secureConnect' : 'connect', () => clearTimeout(connectTimer));
                });
                req.on('error', fail);
                req.end(body);
            } catch (e) {
                fail(e);
            }
        };
        waiting.push({ origin: u.origin, start });
        giveTurns();
    });
}

/**
 * Tests only: fresh counts and turns, and fresh Agents - whose sockets
 * `createConnection` makes, so a test can count them with no network.
 */
export function __resetPeerTransportForTests(createConnection = null) {
    for (const agent of Object.values(agents)) agent.destroy();
    agents = makeAgents(createConnection);
    counts = { made: 0, in_flight: 0, peak_in_flight: 0, failed: 0 };
    waiting = [];
    turns = new Map();
    turnsTotal = 0;
    atCap = false;
}
