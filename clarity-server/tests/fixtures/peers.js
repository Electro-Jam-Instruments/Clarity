// clarity-server/tests/fixtures/peers.js
//
// SERVERS WITH IDENTITIES, for tests of what servers send each other
// (lib/serverKeys.js). Each has its own key pair; its member record is how a
// set names it (identity step 2: id, key, name, addresses).
//
//   const c = peer('workstation', { addresses: ['http://workstation:3001'] })
//   c.member                                 { server_id, server_name, public_key, addresses, role }
//   c.count()                                the next "<run>.<number>" its signed requests carry
//   joinPeers(c, d)                          this server's set takes c and d as members: a join record
//                                            for each, signed here, with a browser record c signed
//   receive(c, init, url, { from })          what c makes of a signed request: { ok, from } or { ok: false }
//   answerAs(c, init, 200, body)             c's signed answer to that request, as a fetch answer

import crypto from 'crypto';
import { makeIdentity, signAnswer, checkRequest, HEADER } from '../../lib/serverKeys.js';
import { signAs, TAG } from '../../lib/serverSet.js';
import { setNode } from '../../lib/authKeys.js';
import { hashKey, newKeyId } from '../../lib/keyStore.js';

export function peer(server_id, { server_name = server_id, addresses = [], role = null } = {}) {
    const identity = makeIdentity();
    let sent = 0;
    return {
        server_id, identity,
        count: () => `1.${++sent}`,   // each signed request's place among this peer's (review M1)
        member: { server_id, server_name, public_key: identity.public_key, addresses, role }
    };
}

/** A browser record a peer signs for itself, as a joining server does (lib/joins.js browserRecord). */
export function browserOf(p, key = crypto.randomBytes(32).toString('base64url')) {
    return signAs({ server_id: p.server_id, ...p.identity }, TAG.pair, { kind: 'pair', set_id: null, key_id: newKeyId(), key_name: `Browser on ${p.server_id}`, key_hash: hashKey(key),
        key_kind: 'browser', paired_how: 'join', paired_by: null, owner: p.server_id, created_at: new Date().toISOString() });
}

/** This (locked) server's set takes these peers as members: a join each, signed here (lib/serverSet.js approveJoin). */
export function joinPeers(...peers) {
    for (const p of peers) setNode().approveJoin({ ...p.member, browser: browserOf(p) }, { approved_by: null });
}

const lower = (headers = {}) => Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));

/** Is this request one `p` would accept: signed for it, by a server in `knows` ({ server_id: public_key })? */
export function receive(p, init, url, knows) {
    const u = new URL(url);
    return checkRequest({ headers: lower(init.headers), method: init.method || 'GET', path: u.pathname + u.search, self: p.server_id, publicKeyOf: (id) => knows[id] || null });
}

/** `p`'s answer to a signed request, signed for its asker over the asker's random value. */
export function answerAs(p, init, status, body) {
    const h = lower(init.headers);
    const envelope = signAnswer({ identity: p.identity, asker: h[HEADER.from], answerer: p.server_id, nonce: h[HEADER.nonce], status, body });
    return { status, json: async () => envelope };
}

export const isSigned = (init) => !!lower(init?.headers)[HEADER.signature];
