// clarity-server/lib/listen.js
//
// WHERE A LOCKED SERVER LISTENS: THIS COMPUTER ONLY, OR OTHER DEVICES TOO
// (TODO 023, 4.8 and 7.7).
//
//   this-computer  127.0.0.1 - a fresh install, until someone opens it up
//   network        0.0.0.0 - other devices can reach it, and still need pairing
//
// A CHANGE IS MADE IN PLACE, WITHOUT A RESTART: each listening server (HTTP,
// and HTTPS when it runs) stops listening and listens again on the new
// address, on the same port, so sessions keep running. Going back to this
// computer only also ends every connection from another machine, so a page
// there cannot carry on over a connection it already had; pages here keep theirs.
// If the new address cannot be bound, the old one is listened on again and the
// change is refused.
//
// The server cannot add a Windows firewall rule itself (clarity-access
// open-network does, in an administrator terminal). It only looks for one, by
// the name that command gives it.

import { execFile } from 'child_process';
import { isLoopbackHost } from './config.js';

const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

const state = { servers: [], host: null, connections: new Set() };

/** The address a `listen` value binds. */
export const hostFor = (listen) => (listen === 'network' ? '0.0.0.0' : '127.0.0.1');

/** The `listen` value an address means. */
export const listenOf = (host) => (isLoopbackHost(host) ? 'this-computer' : 'network');

/** The name clarity-access open-network gives the firewall rule for this port. */
export const firewallRuleName = (port) => `Clarity server ${port}`;

/**
 * The servers that listen, and where they listen now (lib/server.js, at start).
 * Their connections are followed, so a change to this computer only can end
 * the ones from other machines.
 * @param {Array<import('net').Server|null>} servers
 * @param {string} host
 */
export function watchListeners(servers, host) {
    state.servers = servers.filter(Boolean);
    state.host = host;
    state.connections.clear();
    for (const s of state.servers) {
        s.on('connection', (socket) => {
            state.connections.add(socket);
            socket.once('close', () => state.connections.delete(socket));
        });
    }
}

/** Where this server listens now, or null before it listens. */
export function listeningHost() {
    return state.host;
}

function listenOn(server, port, host) {
    return new Promise((resolve, reject) => {
        const failed = (e) => { server.removeListener('listening', done); reject(e); };
        const done = () => { server.removeListener('error', failed); resolve(); };
        server.once('error', failed);
        server.once('listening', done);
        server.listen(port, host);
    });
}

/**
 * Listen on `host` instead, in place. Throws (listening as before) when the
 * new address cannot be bound.
 * @param {string} host
 */
export async function relisten(host) {
    if (!state.servers.length) throw new Error('This server is not listening yet');
    if (host === state.host) return;
    const before = state.host;
    const moved = [];
    try {
        for (const s of state.servers) {
            const { port } = s.address();
            s.close();
            moved.push({ s, port });
            await listenOn(s, port, host);
        }
    } catch (e) {
        for (const { s, port } of moved) {
            if (s.listening) s.close();
            await listenOn(s, port, before).catch(() => {});
        }
        throw new Error(`Could not listen on ${host}: ${e.message}`);
    }
    state.host = host;
}

/** End every connection from another machine (after a change to this computer only). Returns how many. */
export function endConnectionsFromOtherMachines() {
    let ended = 0;
    for (const socket of state.connections) {
        if (LOOPBACK_PEERS.has(String(socket.remoteAddress || ''))) continue;
        socket.end();
        ended++;
    }
    return ended;
}

/**
 * Is the firewall rule clarity-access open-network adds there? 'present',
 * 'missing', or 'unknown' (not Windows, or the firewall could not be asked).
 * @param {number|string} port
 */
export function firewallRule(port) {
    if (process.platform !== 'win32') return Promise.resolve('unknown');
    return new Promise((resolve) => {
        execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${firewallRuleName(port)}`], { windowsHide: true }, (err) => {
            if (!err) return resolve('present');
            resolve(err.code === 1 ? 'missing' : 'unknown');
        });
    });
}
