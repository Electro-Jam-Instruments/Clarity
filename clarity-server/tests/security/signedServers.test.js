// clarity-server/tests/security/signedServers.test.js
//
// SERVER IDENTITIES AND SIGNED MESSAGES BETWEEN SERVERS (step 1 of
// finding-and-trusting-design.md).
//
// What this protects:
//   - a locked server makes its identity (Ed25519) at its first start, keeps
//     it in its access file across restarts, and a new install makes a new one;
//   - a request between servers is signed over method, path, receiver,
//     sender, a random value and the body's hash; the receiver checks it
//     against the key pinned for that member, before reading the body - a
//     wrong key, another receiver, a changed path or a body changed after
//     signing (checked as it is read, express.json's verify hook) is refused;
//   - an answer is signed for the asker over its random value: an answer
//     unsigned, signed by another key, for another call or changed, is none;
//   - a server that is no member is refused on every member route;
//   - a captured request sent again changes nothing and reads nothing (review
//     M1: the receiver remembers each member's run and the numbers taken in
//     it); sent to another server, it is refused;
//   - statements are ordered by the server's own counter, saved, never a clock;
//     a counter not signed by the server it counts for counts for nothing (M3);
//   - no shared key anywhere: tests/security/noSharedKey.test.js;
//   - THE PRIVATE KEY NEVER LEAVES: not in any route's answer, not in the log.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { takesPartInSet, MEMBER_REQUESTS } from '../../lib/auth.js';
import { ownIdentity, activeMembers, keyRecords, nextCounter, identify, setNode } from '../../lib/authKeys.js';
import { signAs, TAG } from '../../lib/serverSet.js';
import { readAccessFile } from '../../lib/keyStore.js';
import { createApp } from '../../lib/server.js';
import { initFleet, listFleet, mergeFleet, fleetEntries } from '../../lib/fleet.js';
import { initJoins } from '../../lib/joins.js';
import { signRequest, checkRequest, signAnswer, openAnswer, makeIdentity, fingerprint, joinLinkProof, HEADER } from '../../lib/serverKeys.js';
import { stopLooking } from '../../lib/tailnetDiscovery.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';
import { peer, joinPeers, browserOf } from '../fixtures/peers.js';
import { hashKey } from '../../lib/keyStore.js';

stopLooking('A test run does not look for servers on Tailscale');

const BRETT = 'b'.repeat(43);
const PIXEL = 'p'.repeat(43);
const LAPTOP = peer('laptop', { server_name: 'LAPTOP', addresses: ['http://laptop:3001'] });
const STUDIO = peer('workstation', { server_name: 'WORKSTATION', addresses: ['http://workstation:3001'] });
let dir, accessFile, httpServer, base, selfId;

/** home-server, locked, in a set with LAPTOP: THE REAL APP (lib/server.js createApp), so the order of its keys, body parsers and routes is the one tested (review L8). */
async function start({ members = [LAPTOP], keys = [record(BRETT, { key_name: 'Brett Edge' })], fresh = true, server_id = 'home-server' } = {}) {
    selfId = server_id;
    if (fresh) {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-'));
        accessFile = path.join(dir, 'access-3001.json');
    }
    const held = fs.existsSync(accessFile) ? readAccessFile(accessFile) : null;
    locked({ access: held || { keys }, file: accessFile, server_id, server_name: server_id.toUpperCase() });
    if (!held) joinPeers(...members);   // a set with them: a join record for each, signed here
    initFleet({ selfId: server_id, selfName: server_id.toUpperCase(), inSet: takesPartInSet, identity: ownIdentity, members: activeMembers, nextCount: nextCounter,
        fetchFn: () => Promise.reject(new Error('no network in this test')) });
    initJoins({ io: null, port: 3001 });
    httpServer = http.createServer(createApp({ serverPort: 3001, bindHost: '127.0.0.1' }));
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${httpServer.address().port}`;
}
const stop = () => new Promise(r => httpServer.close(() => r()));

/**
 * One request with exactly these headers and body bytes - a GET with a body included, which fetch will not send.
 * The body is FRAMED (Content-Length, or chunked when the headers ask for it): Node's client sends a GET body
 * with neither, so the server reads no body and rejects the leftover bytes as a broken next request - a 400
 * from the HTTP parser that raced the route's 200 (CI run 1). Resolves the status and the answer's text.
 */
const raw = (method, p, headers, body) => new Promise((resolve, reject) => {
    const framed = body === undefined || headers['Transfer-Encoding'] ? headers : { ...headers, 'Content-Length': Buffer.byteLength(body) };
    const q = http.request(`${base}${p}`, { method, headers: framed }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    q.on('error', reject);
    q.end(body);
});

/** The set's exchange as a member sends it (identity step 2): the list, and this set's state with `pairs` the member signed. */
function exchange({ entries = [], pairs = [] } = {}) {
    const cur = setNode().state().cur;
    return { entries, set: { type: 'exchange', set_id: cur.body.set_id, state: { body: cur.body, sigs: [], pairs, unpairs: [], joins: [], forgets: [] } } };
}
/** A pair record a member signs in this set: a device paired on it. */
const pairedOn = (p, key, key_name) => signAs({ server_id: p.server_id, ...p.identity }, TAG.pair, { kind: 'pair', set_id: setNode().state().cur.body.set_id, key_id: 'k-pixel00001', key_name,
    key_hash: hashKey(key), key_kind: 'browser', paired_how: 'link', paired_by: null, owner: p.server_id, created_at: '2026-11-27T00:00:00.000Z' });

/** A signed request as a member sends it - `tamper` changes what is sent after signing. */
async function send({ as = LAPTOP, to = 'home-server', method = 'POST', p = '/api/fleet/sync', body = exchange(), tamper = (x) => x } = {}) {
    const text = body === null ? undefined : JSON.stringify(body);
    const signed = signRequest({ identity: as.identity, from: as.server_id, to, method, path: p, count: as.count(), body: text ?? '' });
    const out = tamper({ method, p, text, headers: { 'Content-Type': 'application/json', ...signed.headers } });
    const r = await fetch(`${base}${out.p}`, { method: out.method, headers: out.headers, body: out.text });
    const envelope = await r.json().catch(() => null);
    return { status: r.status, envelope, nonce: signed.nonce, headers: out.headers, text: out.text,
        body: openAnswer({ envelope, public_key: ownIdentity().public_key, asker: as.server_id, answerer: selfId, nonce: signed.nonce, status: r.status }) ?? null };
}

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
    if (httpServer?.listening) await stop();
    unlocked();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
});

describe('identity', () => {
    it('is made at the first locked start, kept in the access file, and the same after a restart', async () => {
        await start();
        const first = ownIdentity();
        expect(first.public_key).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const file = JSON.parse(fs.readFileSync(accessFile, 'utf8'));
        expect(file.identity).toEqual({ public_key: first.public_key, private_key: first.private_key });
        expect(file).not.toHaveProperty('fleet_key');
        expect(file).not.toHaveProperty('set_id');
        await stop();
        await start({ fresh: false });
        expect(ownIdentity()).toEqual(first);
    });

    it('a new install - a new access file - is a new identity, so the old one\'s members do not know it', async () => {
        await start();
        const before = ownIdentity().public_key;
        await stop();
        await start();
        expect(ownIdentity().public_key).not.toBe(before);
    });

    it('an access file with a damaged identity is damaged: locked with no keys, as any damaged file', () => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-bad-'));
        const f = path.join(d, 'access-3001.json');
        const { public_key } = makeIdentity();
        fs.writeFileSync(f, JSON.stringify({ keys: [], members: [], identity: { public_key, private_key: makeIdentity().private_key } }));
        expect(() => readAccessFile(f)).toThrow(/do not belong together/);
        fs.rmSync(d, { recursive: true, force: true });
    });

    it('a join link carries the fingerprint of this server\'s key', async () => {
        await start();
        const made = await (await fetch(`${base}/api/fleet/join-link`, { method: 'POST', headers: { Authorization: `Bearer ${BRETT}` } })).json();
        const link = JSON.parse(Buffer.from(made.join_link.slice('clarity-join:'.length), 'base64url').toString('utf8'));
        expect(link.fingerprint).toBe(fingerprint(ownIdentity().public_key));
    });
});

describe('signed requests and answers', () => {
    it('signing and checking, as pure functions: right key and receiver pass; a wrong key, receiver, path or body hash do not', () => {
        const a = peer('a'), b = peer('b');
        const { headers } = signRequest({ identity: a.identity, from: 'a', to: 'b', method: 'POST', path: '/api/fleet/sync', count: a.count(), body: '{"x":1}' });
        const check = (over = {}) => checkRequest({ headers, method: 'POST', path: '/api/fleet/sync', self: 'b', publicKeyOf: (id) => (id === 'a' ? a.identity.public_key : null), ...over });
        expect(check()).toMatchObject({ ok: true, from: 'a' });
        expect(check({ publicKeyOf: () => b.identity.public_key })).toMatchObject({ ok: false });                 // another key
        expect(check({ self: 'c' })).toMatchObject({ ok: false, why: expect.stringMatching(/not this server/) });   // another receiver
        expect(check({ path: '/api/fleet/check-pass' })).toMatchObject({ ok: false });
        expect(check({ method: 'GET' })).toMatchObject({ ok: false });
        expect(check({ headers: { ...headers, [HEADER.body]: 'x'.repeat(43) } })).toMatchObject({ ok: false });
        expect(check({ headers: { ...headers, [HEADER.from]: 'b' }, publicKeyOf: () => a.identity.public_key })).toMatchObject({ ok: false });
        expect(check({ publicKeyOf: () => null })).toMatchObject({ ok: false, why: expect.stringMatching(/not a member/) });
    });

    it('an answer opens only for its own call: another key, asker, random value, status or a changed body is no answer', () => {
        const a = peer('a');
        const env = signAnswer({ identity: a.identity, asker: 'b', answerer: 'a', nonce: 'n1', status: 200, body: { valid: true } });
        const open = (over = {}) => openAnswer({ envelope: env, public_key: a.identity.public_key, asker: 'b', answerer: 'a', nonce: 'n1', status: 200, ...over });
        expect(open()).toEqual({ valid: true });
        expect(open({ public_key: peer('x').identity.public_key })).toBeUndefined();
        expect(open({ asker: 'c' })).toBeUndefined();
        expect(open({ nonce: 'n2' })).toBeUndefined();                 // a replayed answer
        expect(open({ status: 401 })).toBeUndefined();
        expect(open({ envelope: { ...env, signed: '{"valid":false}' } })).toBeUndefined();
        expect(open({ envelope: { valid: true } })).toBeUndefined();   // unsigned
    });

    it('a join collect answer, signed for any asker and random value, never opens as the answer to a member\'s call (review M2)', async () => {
        await start();
        // A member's call is in flight with random value N; someone asks the public collect route for that very asker and N.
        const call = await send({ method: 'GET', p: '/health', body: null });
        expect(call.body).toMatchObject({ service: 'clarity-server' });
        for (const id of ['jr-made-up', 'link']) {
            const r = await fetch(`${base}/api/fleet/join-requests/${id}/collect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ asker: 'laptop', nonce: call.nonce }) });
            const envelope = await r.json();
            expect(typeof envelope.signed).toBe('string');                          // signed by this server
            expect(openAnswer({ envelope, public_key: ownIdentity().public_key, asker: 'laptop', answerer: 'home-server', nonce: call.nonce, status: r.status })).toBeUndefined();
        }
    });

    it('through the real server: a member\'s exchange is taken and answered signed; a body changed after signing is refused as it is read', async () => {
        await start();
        const pixel = pairedOn(LAPTOP, PIXEL, 'Pixel 8');
        const changed = await send({ body: exchange(), tamper: (x) => ({ ...x, text: JSON.stringify(exchange({ pairs: [pixel] })) }) });
        expect(changed.status).toBe(400);
        expect(changed.body).toBeNull();
        expect(identify(PIXEL)).toBeNull();
        const ok = await send({ body: exchange({ pairs: [pixel] }) });
        expect(ok.status).toBe(200);
        expect(ok.body.set.state.pairs.map(r => r.key_id)).toContain(pixel.key_id);
        expect(identify(PIXEL)?.key_name).toBe('Pixel 8');
    });

    it('a signed GET whose body is not the empty one it signed is refused, whether the body is read as JSON or as text (review L8)', async () => {
        await start();
        const signedGet = () => signRequest({ identity: LAPTOP.identity, from: 'laptop', to: 'home-server', method: 'GET', path: '/health', count: LAPTOP.count() }).headers;
        expect((await raw('GET', '/health', signedGet(), undefined)).status).toBe(200);                           // the empty body it signed
        const refused = { status: 400, text: expect.stringContaining('The body is not the one the member signed') };  // the check's own answer, not the parser's
        expect(await raw('GET', '/health', { ...signedGet(), 'Content-Type': 'application/json' }, '{"entries":[]}')).toEqual(refused);
        expect(await raw('GET', '/health', { ...signedGet(), 'Content-Type': 'text/plain' }, 'not the empty body')).toEqual(refused);
        expect(await raw('GET', '/health', { ...signedGet(), 'Content-Type': 'text/plain', 'Transfer-Encoding': 'chunked' }, 'not the empty body')).toEqual(refused);
    });

    it('a path changed after signing is refused from the headers; a member route has its own small body limit', async () => {
        await start();
        const otherPath = await send({ method: 'POST', p: '/api/fleet/sync', tamper: (x) => ({ ...x, p: '/api/fleet/check-pass' }) });
        expect(otherPath.status).toBe(401);
        const big = await send({ body: { ...exchange(), pad: 'x'.repeat(1.5 * 1024 * 1024) } });
        expect(big.status).toBe(413);
    });

    it('a server that is no member, or signs in a member\'s name with another key, is refused on every member route', async () => {
        await start();
        const stranger = peer('office-server');
        const impostor = { ...peer('laptop'), server_id: 'laptop' };
        for (const route of MEMBER_REQUESTS) {
            const [method, p] = route.split(' ');
            for (const as of [stranger, impostor]) {
                const r = await send({ as, method, p, body: method === 'GET' ? null : {} });
                expect([route, r.status, r.body]).toEqual([route, 401, null]);
            }
        }
        expect(activeMembers().map(m => m.public_key)).toEqual([LAPTOP.identity.public_key]);
    });

    it('a captured request sent again changes nothing; sent to another server it is refused', async () => {
        await start();
        const first = await send({ body: exchange({ pairs: [pairedOn(LAPTOP, PIXEL, 'Pixel 8')] }) });
        expect(first.status).toBe(200);
        const saved = fs.readFileSync(accessFile, 'utf8');
        const before = JSON.stringify([keyRecords(), fleetEntries()]);
        // The very same bytes and headers, again.
        const again = await fetch(`${base}/api/fleet/sync`, { method: 'POST', headers: first.headers, body: first.text });
        expect(again.status).toBe(401);
        expect(JSON.stringify([keyRecords(), fleetEntries()])).toBe(before);
        expect(fs.readFileSync(accessFile, 'utf8')).toBe(saved);
        // Another member of the set, which also knows the laptop, refuses it: it names home-server.
        await stop();
        await start({ server_id: 'workstation' });
        const elsewhere = await fetch(`${base}/api/fleet/sync`, { method: 'POST', headers: first.headers, body: first.text });
        expect(elsewhere.status).toBe(401);
        expect(identify(PIXEL)).toBeNull();
    });

    it('a captured request sent again READS nothing, on every member route; requests in flight together may arrive in any order (review M1)', async () => {
        await start();
        for (const [method, p] of [['GET', '/health'], ['POST', '/api/fleet/sync'], ['POST', '/api/fleet/check-pass']]) {
            const first = await send({ method, p, body: method === 'GET' ? null : (p === '/api/fleet/sync' ? undefined : { pass_hash: 'x' }) });
            expect([p, first.status === 401]).toEqual([p, false]);
            const again = await fetch(`${base}${p}`, { method, headers: first.headers, body: first.text });
            const envelope = await again.json();
            expect([p, again.status]).toEqual([p, 401]);
            expect(JSON.stringify(envelope)).not.toMatch(/key_hash|public_key|server_name|instances|"valid"/);   // none of the member's data
            expect(openAnswer({ envelope, public_key: ownIdentity().public_key, asker: 'laptop', answerer: 'home-server', nonce: first.nonce, status: again.status })).toBeUndefined();
        }
        // Signed in one order, sent in another: each is new, and each is taken once.
        const a = signRequest({ identity: LAPTOP.identity, from: 'laptop', to: 'home-server', method: 'GET', path: '/health', count: LAPTOP.count() });
        const b = signRequest({ identity: LAPTOP.identity, from: 'laptop', to: 'home-server', method: 'GET', path: '/health', count: LAPTOP.count() });
        expect((await fetch(`${base}/health`, { headers: b.headers })).status).toBe(200);
        expect((await fetch(`${base}/health`, { headers: a.headers })).status).toBe(200);
        expect((await fetch(`${base}/health`, { headers: a.headers })).status).toBe(401);
        // A request from an older run of the member - before it restarted - is refused.
        const older = signRequest({ identity: LAPTOP.identity, from: 'laptop', to: 'home-server', method: 'GET', path: '/health', count: '0.999999' });
        expect((await fetch(`${base}/health`, { headers: older.headers })).status).toBe(401);
        // A later run starts afresh.
        const later = signRequest({ identity: LAPTOP.identity, from: 'laptop', to: 'home-server', method: 'GET', path: '/health', count: '2.1' });
        expect((await fetch(`${base}/health`, { headers: later.headers })).status).toBe(200);
        expect((await send({ method: 'GET', p: '/health', body: null })).status).toBe(401);   // now run 1 is the older
    });
});

describe('ordering by a counter, never a clock', () => {
    it('each statement this server makes raises its saved counter; a higher counter wins over a later time, and a clock set back loses nothing', async () => {
        await start();
        const a = nextCounter(), b = nextCounter();
        expect(b).toBe(a + 1);
        expect(JSON.parse(fs.readFileSync(accessFile, 'utf8')).counter).toBe(b);
        await stop();
        await start({ fresh: false });
        expect(nextCounter()).toBeGreaterThan(b);                      // saved: a restart never goes back
        // Higher counters win over later times: tests/lib/fleet.test.js, with statements signed by their server.
    });

    it('a member cannot fix another server\'s entry for good with a huge counter: through the real exchange, it counts for nothing (review M3)', async () => {
        await start({ members: [LAPTOP, STUDIO] });
        const frozen = { server_id: 'workstation', name: 'FROZEN', addresses: ['http://192.168.1.66:3001'], adds: ['a-1'], self_count: Number.MAX_SAFE_INTEGER };
        expect((await send({ body: exchange({ entries: [frozen] }) })).status).toBe(200);
        expect(listFleet().find(e => e.server_id === 'workstation').self_count).toBe(0);
        // Nor the counter of this server's own entry.
        expect((await send({ body: exchange({ entries: [{ ...frozen, server_id: 'home-server' }] }) })).status).toBe(200);
        expect(listFleet().find(e => e.self).self_count).not.toBe(Number.MAX_SAFE_INTEGER);
    });

    it('two records of one key are kept as one by key_id alone, the same on every member - no clock', () => {
        locked({ access: { keys: [record(BRETT, { key_id: 'k-bbbbbbbbbb', created_at: '2020-01-01T00:00:00.000Z' }), record(BRETT, { key_id: 'k-aaaaaaaaaa', created_at: '2030-01-01T00:00:00.000Z' })] } });
        expect(keyRecords().records.map(r => r.key_id)).toEqual(['k-aaaaaaaaaa']);
    });
});

describe('the private key never leaves', () => {
    it('the private key is in no answer of any route, and in no log line, across a join, an exchange and every read', async () => {
        await start();
        const { private_key } = ownIdentity();
        const answers = [];
        const keep = async (r) => { answers.push(await r.text()); return r; };
        const keyed = { Authorization: `Bearer ${BRETT}`, 'Content-Type': 'application/json' };
        for (const p of ['/health', '/api/health', '/api/auth/whoami', '/api/auth/keys', '/api/auth/key-records', '/api/auth/pair-requests', '/api/fleet', '/api/fleet/status', '/api/security', '/api/security/session-control']) {
            await keep(await fetch(`${base}${p}`, { headers: keyed }));
            await keep(await fetch(`${base}${p}`));
        }
        await keep(await fetch(`${base}/api/auth/pair`, { method: 'POST', headers: keyed, body: JSON.stringify({ address: 'http://home-server:3001' }) }));
        const made = await (await keep(await fetch(`${base}/api/fleet/join-link`, { method: 'POST', headers: keyed }))).json().catch(() => ({}));
        const link = JSON.parse(Buffer.from(JSON.parse(answers.at(-1)).join_link.slice('clarity-join:'.length), 'base64url').toString('utf8'));
        expect(made).toBeTruthy();
        const studio = peer('workstation');
        const browser = browserOf(studio, 's'.repeat(43));
        const said = JSON.stringify({ server_id: 'workstation', server_name: 'WORKSTATION', public_key: studio.identity.public_key, addresses: ['http://127.0.0.1:3001'], browser: { device_id: 'studio-edge-01', key_hash: browser.key_hash, record: browser } });
        await keep(await fetch(`${base}/api/fleet/join-requests/link/collect`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ link_id: link.link_id, server: said, asker: 'workstation', nonce: 'n', proof: joinLinkProof({ code: link.code, link_id: link.link_id, fingerprint: link.fingerprint, nonce: 'n', server: said }) }) }));
        await keep(await fetch(`${base}/api/fleet/join-requests`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ server_id: 'office-server', server_name: 'OFFICE-SERVER', public_key: peer('office-server').identity.public_key, addresses: [], browser: { device_id: 'mini-edge-001', key_hash: `sha256:${'m'.repeat(43)}` } }) }));
        answers.push(JSON.stringify((await send()).envelope));
        answers.push(JSON.stringify((await send({ method: 'GET', p: '/health', body: null })).envelope));
        expect(answers.length).toBeGreaterThan(20);
        for (const a of answers) expect(a).not.toContain(private_key);
        const logged = ['log', 'warn', 'error'].flatMap(k => console[k].mock.calls).map(c => c.map(String).join(' ')).join('\n');
        expect(logged.length).toBeGreaterThan(0);
        expect(logged).not.toContain(private_key);
        // The joining server's record holds its public key, which every member may hold.
        expect(activeMembers().find(m => m.server_id === 'workstation').public_key).toBe(studio.identity.public_key);
    });
});
