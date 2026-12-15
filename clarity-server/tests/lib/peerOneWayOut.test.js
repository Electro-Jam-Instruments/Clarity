// clarity-server/tests/lib/peerOneWayOut.test.js
//
// ONE WAY OUT, AS A TEST (the flood of 2026-11-21). Every call this server
// makes to another Clarity server goes through lib/peerTransport.js - its
// socket cap and its timeouts. A new `fetch(` or `http.request(` anywhere else
// in the server's code is a way around the cap, and fails here until it is
// either moved onto the transport or named below WITH THE REASON it is not a
// call to another server.

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Files that may make an HTTP call of their own, and why each is not a peer call.
const ALLOWED = {
    'lib/peerTransport.js': 'the transport itself',
    'lib/siblingGuard.js': 'asks 127.0.0.1 only: the other Clarity servers on this machine',
    'lib/update-checker.js': 'asks the release channel, not a Clarity server',
    'lib/kokoroAddon.js': 'downloads the Kokoro voice add-on from the release channel, not a Clarity server'
};

// The callers the review of the flood named, each of which must be on the transport.
const ON_THE_TRANSPORT = ['lib/fleet.js', 'lib/joins.js', 'lib/tailnetDiscovery.js'];

const OUTBOUND = /\bfetch\(|\bhttps?\b[^\n]*\.(request|get)\(|\bnew\s+(WebSocket|XMLHttpRequest)\b|from\s+['"](undici|axios|node-fetch|got)['"]/;

function sources(dir) {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return sources(rel);
        return /\.(js|mjs)$/.test(e.name) ? [rel] : [];
    });
}

/** The code of a file: comment lines left out, so prose about fetch is not a call. */
const code = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').split(/\r?\n/).filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

describe('one way out to another server', () => {
    it('no file in lib or src makes an HTTP call of its own, but those named with a reason', () => {
        const callers = [...sources('lib'), ...sources('src')].filter(rel => OUTBOUND.test(code(rel))).sort();
        expect(callers).toEqual(Object.keys(ALLOWED).sort());
    });

    it('the sibling guard asks this machine only', () => {
        const urls = code('lib/siblingGuard.js').match(/https?:\/\/[^/`'"]+/g) || [];
        expect(urls.length).toBeGreaterThan(0);
        expect(urls.every(u => u.startsWith('http://127.0.0.1:'))).toBe(true);
    });

    it('the list sync, joins and the Tailscale look call the transport', () => {
        for (const rel of ON_THE_TRANSPORT) expect(code(rel)).toMatch(/import \{ peerFetch \} from '\.\/peerTransport\.js'/);
    });

    // no key travels between servers. A request to another server carries no
    // Authorization at all; a member's is SIGNED, in one place (fleet.js callMember).
    it('no request to another server carries a key; only fleet.js signs one, and the Tailscale look signs none', () => {
        const keyed = sources('lib').filter(rel => /Authorization|Bearer /.test(code(rel)) && !['lib/keyUsage.js', 'lib/auth.js'].includes(rel)).sort();
        expect(keyed).toEqual([]);
        const signers = [...sources('lib'), ...sources('src')].filter(rel => /\bsignRequest\(/.test(code(rel)) && rel !== 'lib/serverKeys.js');
        expect(signers).toEqual(['lib/fleet.js']);
        expect(code('lib/fleet.js').match(/signRequest\(/g)).toHaveLength(1);
        expect(code('lib/tailnetDiscovery.js')).not.toMatch(/Authorization|Bearer |signRequest|callMember/);
    });

    it('check-pass goes through the fleet (askMember), which is on the transport', () => {
        expect(code('lib/sessionControl.js')).toMatch(/askMember\(member, '\/api\/fleet\/check-pass'/);
    });
});
