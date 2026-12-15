// clarity-server/tests/security/joins.test.js
//
// JOINING SERVERS (TODO 023, 7.6, 5.3, 6(c); stage 5).
//
// What this protects:
//   - the EXISTING server makes the code (pairs 10 to 99), and its paired pages
//     hear a join request of kind "server" - the approve dialog's;
//   - the joining server waits for the decision on one collect request that
//     answers when it is decided; approved, it collects the members and the
//     records - and the browser that asked gets a key that works on the set;
//   - IDENTITIES: each server pins the other's public key, with one
//     join id; the joiner's browser key is made on the joiner, so only its
//     hash crosses, and nothing in the answer opens anything; the answer is
//     signed by the server joined, and the joiner refuses one that is not -
//     by request, the key it took the request with; by link, the key whose
//     fingerprint the link carries; a joiner with no identity, or another key
//     under a member's server_id, is refused;
//   - ONE WAY: nothing the joining server sends becomes a record of the set;
//     the joiner's own records are replaced by the set's;
//   - a join link works once, without approval;
//   - THE LINK'S CODE NEVER TRAVELS (review H1): the joining server sends the
//     link's id and a proof keyed by the code; someone in the middle who has
//     the request can't join as itself, and can't use the proof again;
//   - joining counts its own rate limits, apart from pairing;
//   - the joining server: not found, already a member, needs to let other
//     devices reach it, and the key handed only to the browser that asked.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import { io as connectClient } from 'socket.io-client';
import { createAuthMiddleware, createSocketAuthGuard } from '../../lib/auth.js';
import { watchLockedSockets, activeRecords, activeMembers, awayServers, inSet, identify, ownIdentity, setNode } from '../../lib/authKeys.js';
import { makeSetNode, signAs, TAG } from '../../lib/serverSet.js';
import { SET_WORDS } from '../../../shared/config/setWords.js';
import { hashKey } from '../../lib/keyStore.js';
import { signAnswer, signJoinAnswer, openJoinAnswer, openAnswer, newNonce, fingerprint, joinLinkProof } from '../../lib/serverKeys.js';
import { peer, browserOf, joinPeers } from '../fixtures/peers.js';
import { createLockedAuthRouter } from '../../lib/routes/authKeys.js';
import { createJoinRouter } from '../../lib/routes/joins.js';
import { initJoins } from '../../lib/joins.js';
import { initFleet, listFleet, mergeFleet } from '../../lib/fleet.js';
import { __resetPairRequestsForTests } from '../../lib/pairRequests.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';

const BRETT = 'b'.repeat(43);
const SURFACE = 's'.repeat(43);
let httpServer, ioServer, base, heard;
const clients = [];
const others = [];
const env = {};

function as(server_id, server_name) {
    env.CLARITY_SERVER_ID = process.env.CLARITY_SERVER_ID;
    env.SERVER_NAME = process.env.SERVER_NAME;
    process.env.CLARITY_SERVER_ID = server_id;
    process.env.SERVER_NAME = server_name;
}

async function start({ server_id = 'home-server', server_name = 'HOME-SERVER', keys = [record(BRETT, { key_name: 'Brett laptop Edge' })], listen = 'this-computer', port = 3001 } = {}) {
    as(server_id, server_name);
    heard = [];
    locked({ access: { keys, listen }, server_id, server_name, broadcast: (event, payload) => heard.push({ event, payload }) });
    initFleet({ selfId: server_id, selfName: server_name, members: activeMembers, away: awayServers, inSet });
    const app = express();
    app.use(createAuthMiddleware());
    app.use(express.json());
    app.use(createLockedAuthRouter({ port, bindHost: '127.0.0.1' }), createJoinRouter());
    httpServer = http.createServer(app);
    ioServer = new Server(httpServer);
    ioServer.use(createSocketAuthGuard());
    watchLockedSockets(ioServer);
    initJoins({ io: ioServer, port });
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${httpServer.address().port}`;
}

const req = (method, p, { key, body, headers = {}, at = base } = {}) => fetch(`${at}${p}`, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });

const STUDIO = peer('workstation');
const STUDIO_BROWSER = 'e'.repeat(43);   // the key WORKSTATION made for its browser: only its hash is sent
/** WORKSTATION's word on itself, with the record of its browser that it signed (it owns it). On this server's port. */
const studioPc = (over = {}) => {
    const record = signAs({ server_id: 'workstation', ...STUDIO.identity }, TAG.pair, { kind: 'pair', set_id: null, key_id: 'k-studioedge', key_name: 'WORKSTATION Edge', key_hash: hashKey(STUDIO_BROWSER),
        key_kind: 'browser', paired_how: 'join', paired_by: null, owner: 'workstation', created_at: '2026-11-27T00:00:00.000Z' });
    return { server_id: 'workstation', server_name: 'WORKSTATION', public_key: STUDIO.identity.public_key, role: 'prod', addresses: ['http://127.0.0.1:3001'], boot_id: 'boot-1',
        browser: { device_id: 'workstation-edge', device_name: 'WORKSTATION Edge', key_hash: hashKey(STUDIO_BROWSER), record }, ...over };
};
const STUDIO_PC = studioPc();
const askJoin = (body = STUDIO_PC) => req('POST', '/api/fleet/join-requests', { body }).then(json);
/** The joiner's collect, and the answer opened with this server's key: { status, body } - body null when it is not signed by this server for this call. */
const collect = async (id, request_secret, extra = {}) => {
    const nonce = newNonce();
    const r = await req('POST', `/api/fleet/join-requests/${id}/collect`, { body: { request_secret, asker: 'workstation', nonce, ...extra } });
    const envelope = await r.json().catch(() => null);
    return { status: r.status, envelope, body: openJoinAnswer({ envelope, public_key: ownIdentity().public_key, asker: 'workstation', answerer: 'home-server', nonce, status: r.status }) ?? null };
};
/** What a join link carries. */
const readLink = (made) => JSON.parse(Buffer.from(made.body.join_link.slice('clarity-join:'.length), 'base64url').toString('utf8'));
/** A joining server's collect by link, as lib/joins.js sends it: the link's id, its word on itself, and the proof - never the code. */
const linkBody = (link, server, nonce = newNonce()) => {
    const said = JSON.stringify(server);
    return { link_id: link.link_id, server: said, nonce, asker: server.server_id, proof: joinLinkProof({ code: link.code, link_id: link.link_id, fingerprint: link.fingerprint, nonce, server: said }) };
};
/** Send a collect by link; the answer opened with this server's key: { status, body }. */
const sendLink = async (body) => {
    const r = await req('POST', '/api/fleet/join-requests/link/collect', { body });
    const envelope = await r.json().catch(() => null);
    return { status: r.status, envelope, body: openJoinAnswer({ envelope, public_key: ownIdentity().public_key, asker: body.asker, answerer: 'home-server', nonce: body.nonce, status: r.status }) ?? null };
};
const collectByLink = (link, server) => sendLink(linkBody(link, server));
const decide = (id, how) => req('POST', `/api/auth/pair-requests/${id}/${how}`, { key: BRETT }).then(json);
const joinOf = (state, server_id) => state.joins.find(j => j.server_id === server_id);

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    __resetPairRequestsForTests();
});
afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    if (ioServer) await new Promise(r => ioServer.close(() => r()));
    for (const s of others.splice(0)) await new Promise(r => s.close(() => r()));
    ioServer = null;
    unlocked();
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    jest.restoreAllMocks();
});

describe('on the server joined: the request, its code, the approval', () => {
    it('another server asks with no key; THIS server makes the code; its pages hear a join request', async () => {
        await start();
        const r = await askJoin();
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ ok: true, server_id: 'home-server', server_name: 'HOME-SERVER', request_id: expect.stringMatching(/^jr-/), request_secret: expect.any(String) });
        expect(r.body.code_spoken).toMatch(/^[1-9]\d [1-9]\d [1-9]\d$/);
        expect(heard.find(h => h.event === 'pair-request').payload).toMatchObject({ kind: 'server', name: 'WORKSTATION', code_spoken: r.body.code_spoken });
    });

    it('approved: collect answers, signed - the whole set, with a join record this server signed naming the device that approved it; nothing usable as a key; nothing of the joiner\'s but its own browser', async () => {
        await start();
        // The joiner tries to bring records of its own: they are not even read.
        const { body: asked } = await askJoin({ ...STUDIO_PC, records: [record(SURFACE, { key_name: 'Surface Edge' })] });
        expect(asked.public_key).toBe(ownIdentity().public_key);                     // the key the joiner pins for the answer
        const answer = collect(asked.request_id, asked.request_secret);   // waits for the decision
        expect(activeMembers()).toEqual([]);
        const approved = await decide(asked.request_id, 'approve');
        expect(approved.body).toMatchObject({ ok: true, record: { key_kind: 'browser', paired_how: 'join', came_with: 'workstation' }, member: { server_id: 'workstation', server_name: 'WORKSTATION' } });
        const got = (await answer).body;
        expect(got).toMatchObject({ ok: true, decision: 'approved', public_key: ownIdentity().public_key });
        expect(got.server).toMatchObject({ server_id: 'home-server', server_name: 'HOME-SERVER', public_key: ownIdentity().public_key });
        // The join record (identity step 2): signed here, naming the joiner's key and the device that approved it, carrying its browser's record.
        const join = joinOf(got.set.state, 'workstation');
        expect(join).toMatchObject({ kind: 'join', by: 'home-server', public_key: STUDIO.identity.public_key, approved_by: activeRecords().find(r => r.key_name === 'Brett laptop Edge').key_id });
        expect(join.browser).toMatchObject({ key_hash: hashKey(STUDIO_BROWSER), owner: 'workstation' });
        expect(got.members.map(m => m.server_id)).toEqual(['home-server']);
        expect(got.browser_key).toEqual({ key_id: 'k-studioedge', key_name: 'WORKSTATION Edge' });   // its record - no key
        expect(identify(STUDIO_BROWSER)?.key_name).toBe('WORKSTATION Edge');           // the key the joiner made works here
        expect(activeRecords().find(r => r.key_name === 'WORKSTATION Edge')).toMatchObject({ key_hash: hashKey(STUDIO_BROWSER), paired_on: 'workstation', came_with: 'workstation' });
        // Nothing in the answer opens anything here: no value in it is a key this server takes.
        const values = JSON.stringify(got).match(/[A-Za-z0-9_-]{32,}/g) || [];
        expect(values.filter(v => identify(v) || identify(v.replace(/^sha256:/, '')))).toEqual([]);
        expect(JSON.stringify(got)).not.toContain(ownIdentity().private_key);
        expect(identify(SURFACE)).toBeNull();                                         // one way: the joiner's own records are nowhere
        expect(activeRecords().map(r => r.key_name).sort()).toEqual(['Brett laptop Edge', 'WORKSTATION Edge']);
        expect(activeMembers()).toEqual([expect.objectContaining({ server_id: 'workstation', public_key: STUDIO.identity.public_key, approved_by: activeRecords().find(r => r.key_name === 'Brett laptop Edge').key_id })]);
        expect(listFleet().map(e => e.server_id)).toContain('workstation');
        expect(heard.find(h => h.event === 'server-joined').payload).toMatchObject({ joined_server_id: 'workstation', joined_server_name: 'WORKSTATION', how: 'request' });
        // Collected once.
        expect((await collect(asked.request_id, asked.request_secret)).status).toBe(410);
    });

    it('a joiner with no identity, no hash or record for its browser, or a record it did not sign, is refused; another key under a member\'s server_id is refused', async () => {
        await start();
        const { public_key, ...noIdentity } = STUDIO_PC;
        expect((await askJoin(noIdentity)).status).toBe(400);
        expect((await askJoin({ ...STUDIO_PC, browser: { device_id: 'x-edge-0001' } })).status).toBe(400);
        expect((await askJoin({ ...STUDIO_PC, browser: { ...STUDIO_PC.browser, record: { ...STUDIO_PC.browser.record, owner: 'laptop' } } })).status).toBe(400);
        const link = readLink(await json(await req('POST', '/api/fleet/join-link', { key: BRETT })));
        expect((await collectByLink(link, STUDIO_PC)).body).toMatchObject({ decision: 'approved' });
        const link2 = readLink(await json(await req('POST', '/api/fleet/join-link', { key: BRETT })));
        const impostor = { ...STUDIO_PC, public_key: peer('workstation').identity.public_key };
        const r = await collectByLink(link2, impostor);
        expect(r).toMatchObject({ status: 409, body: { ok: false, error: 'A server named workstation is already a member, with another identity' } });
        expect(activeMembers().map(m => m.public_key)).toEqual([STUDIO.identity.public_key]);
    });

    it("refused in words before any dialog opens: already in the set (33); a joiner's other port is never named here (Brett, 2026-11-26)", async () => {
        await start();
        const other = await askJoin(studioPc({ addresses: ['http://127.0.0.1:3009'] }));
        expect(JSON.stringify(other.body)).not.toMatch(/port/i);   // nothing here speaks of ports: the joiner never asks one that is not its own
        __resetPairRequestsForTests();
        heard.length = 0;
        const link = readLink(await json(await req('POST', '/api/fleet/join-link', { key: BRETT })));
        expect((await collectByLink(link, STUDIO_PC)).body).toMatchObject({ decision: 'approved' });
        expect(await askJoin()).toMatchObject({ status: 409, body: { reason: 'already-member', error: SET_WORDS.alreadyInSet('WORKSTATION') } });
        expect(heard.filter(h => h.event === 'pair-request')).toEqual([]);   // no approve dialog opened for any of them
    });

    it('denied, or the wrong secret: no key, no member', async () => {
        await start();
        const { body: asked } = await askJoin();
        expect((await collect(asked.request_id, 'x'.repeat(43))).status).toBe(410);
        const answer = collect(asked.request_id, asked.request_secret);
        await decide(asked.request_id, 'deny');
        expect((await answer).body).toEqual({ ok: true, decision: 'denied', public_key: ownIdentity().public_key });
        expect(activeMembers()).toEqual([]);
    });

    it('a join link works once, with no approval; its pages hear "joined"; the join names the key that made the link', async () => {
        await start();
        const made = await json(await req('POST', '/api/fleet/join-link', { key: BRETT }));
        expect(made.body.join_link).toMatch(/^clarity-join:/);
        const link = readLink(made);
        expect(link).toMatchObject({ server_id: 'home-server', fingerprint: fingerprint(ownIdentity().public_key), link_id: expect.stringMatching(/^l-/), code: expect.any(String) });
        expect(link.addresses).toContain(base);
        const r = await collectByLink(link, STUDIO_PC);
        expect(r.body).toMatchObject({ decision: 'approved', browser_key: { key_name: 'WORKSTATION Edge' } });
        expect(activeMembers()[0]).toMatchObject({ server_id: 'workstation', approved_by: expect.stringMatching(/^k-/), public_key: STUDIO.identity.public_key });   // F-2: "let in by" can be followed
        expect(heard.find(h => h.event === 'server-joined').payload).toMatchObject({ how: 'join-link' });
        expect((await collectByLink(link, STUDIO_PC)).body).toMatchObject({ ok: false, reason: 'link-unknown' });
        expect((await req('POST', '/api/fleet/join-link')).status).toBe(401);       // only a paired device makes one
    });

    it('a join answer and a member\'s answer are signed in two contexts: neither opens as the other (review M2)', async () => {
        await start();
        const nonce = newNonce();
        const r = await req('POST', '/api/fleet/join-requests/jr-made-up/collect', { body: { asker: 'workstation', nonce } });
        const envelope = await r.json();
        const opened = { envelope, public_key: ownIdentity().public_key, asker: 'workstation', answerer: 'home-server', nonce, status: r.status };
        expect(openJoinAnswer(opened)).toMatchObject({ ok: false });
        expect(openAnswer(opened)).toBeUndefined();
        const member = signAnswer({ identity: STUDIO.identity, asker: 'home-server', answerer: 'workstation', nonce, status: 200, body: { decision: 'approved' } });
        const asMember = { envelope: member, public_key: STUDIO.identity.public_key, asker: 'home-server', answerer: 'workstation', nonce, status: 200 };
        expect(openAnswer(asMember)).toEqual({ decision: 'approved' });
        expect(openJoinAnswer(asMember)).toBeUndefined();
    });

    it('someone in the middle who holds a joining server\'s request by link cannot join as itself, and cannot use the proof again (review H1)', async () => {
        await start();
        const link = readLink(await json(await req('POST', '/api/fleet/join-link', { key: BRETT })));
        const sent = linkBody(link, STUDIO_PC);                       // WORKSTATION's request, as it travels
        expect(JSON.stringify(sent)).not.toContain(link.code);         // the code is not in it
        // The one in the middle keeps the proof and puts itself in: its own identity and its own browser's hash.
        const MIDDLE = peer('workstation');
        const middle = { ...STUDIO_PC, public_key: MIDDLE.identity.public_key, browser: { ...STUDIO_PC.browser, key_hash: hashKey('m'.repeat(43)) } };
        expect(await sendLink({ ...sent, server: JSON.stringify(middle) })).toMatchObject({ status: 410, body: { ok: false, reason: 'link-unknown' } });
        expect(await sendLink({ ...sent, nonce: newNonce() })).toMatchObject({ status: 410 });                       // the proof is for its random value
        expect(await sendLink({ ...sent, server: JSON.stringify({ ...STUDIO_PC, server_id: 'office-server' }) })).toMatchObject({ status: 410 });
        expect(activeMembers()).toEqual([]);
        expect(identify('m'.repeat(43))).toBeNull();
        // Passed on unchanged, it joins the server that made it - WORKSTATION, its key, its browser.
        expect((await sendLink(sent)).body).toMatchObject({ decision: 'approved' });
        expect(activeMembers().map(m => m.public_key)).toEqual([STUDIO.identity.public_key]);
        expect(identify(STUDIO_BROWSER)?.key_name).toBe('WORKSTATION Edge');
        // And once: the same proof again is refused.
        expect(await sendLink(sent)).toMatchObject({ status: 410, body: { reason: 'link-unknown' } });
        expect(activeMembers()).toHaveLength(1);
    });

    it('joining is rate-limited apart from pairing: a device waiting does not stop a server asking', async () => {
        await start();
        expect((await req('POST', '/api/auth/pair-requests', { body: { device_id: 'pixel', device_name: 'Pixel 8' } })).status).toBe(200);
        expect((await askJoin()).status).toBe(200);
        expect((await askJoin()).body).toMatchObject({ reason: 'rate-limited' });   // one join waiting per address
    });
});

// The server joined, standing in for another machine's Clarity: a real set node with an identity of its own.
const HOME = peer('home-server', { server_name: 'HOME-SERVER', addresses: ['http://home-server:3001'] });
const LAPTOP = peer('laptop', { server_name: 'Laptop', addresses: ['http://laptop:3001'] });
const LINK_CODE = 'c'.repeat(43);   // the secret a fake join link carries

/**
 * A server to join: it answers like a locked one, and signs its collect answers
 * as `signer` (HOME; another key: a different machine at its address). Its set
 * is HOME's node, with Brett's laptop paired and LAPTOP joined.
 */
async function fakeSet({ host = '127.0.0.1', decision = 'approved', signer = HOME } = {}) {
    const seen = [];
    let asked = 0;   // every request it was sent, /health included
    let release;
    const decided = new Promise(r => { release = r; });
    // HOME's set as each answer finds it: Brett's laptop paired, LAPTOP joined (a fresh one per answer: the fake has no memory of joins).
    const freshNode = () => {
        let held = null;
        const node = makeSetNode({ identity: { server_id: 'home-server', server_name: 'HOME-SERVER', ...HOME.identity }, store: { load: () => held, save: (x) => { held = JSON.parse(JSON.stringify(x)); } }, send: async () => null });
        node.pair({ key_id: 'k-brettlaptp', key_name: 'Brett laptop Edge', key_hash: hashKey(BRETT), paired_how: 'link' });
        node.approveJoin({ ...LAPTOP.member, browser: browserOf(LAPTOP) });
        return node;
    };
    const app = express();
    app.use((q, s, next) => { asked++; next(); });
    const heardRaw = [];   // every request as it arrived: path, headers and body bytes
    app.use(express.json({ verify: (q, s, buf) => heardRaw.push(`${q.url} ${JSON.stringify(q.headers)} ${buf.toString('utf8')}`) }));
    const signed = (q, status, body) => signJoinAnswer({ identity: signer.identity, asker: q.body.asker, answerer: 'home-server', nonce: q.body.nonce, status, body: { ...body, public_key: signer.identity.public_key } });
    const approved = (joiner) => {
        const made = freshNode().approveJoin({ server_id: joiner.server_id, server_name: joiner.server_name, public_key: joiner.public_key, addresses: joiner.addresses, browser: joiner.browser.record }, { approved_by: 'k-brettlaptp' });
        return { ok: true, decision, server: HOME.member, set: made, members: [HOME.member, LAPTOP.member],
            browser_key: { key_id: joiner.browser.record.key_id, key_name: joiner.browser.record.key_name } };
    };
    app.get('/health', (q, s) => s.json({ status: 'ok', service: 'clarity-server', locked: true, server_name: 'HOME-SERVER' }));
    app.post('/api/fleet/join-requests', (q, s) => { seen.push(q.body); s.json({ ok: true, request_id: 'jr-1', request_secret: 'secret', code_spoken: '61 04 28', expires_at: '2026-11-20T15:44:00.000Z', server_id: 'home-server', server_name: 'HOME-SERVER', public_key: HOME.identity.public_key }); });
    app.post('/api/fleet/join-requests/jr-1/collect', async (q, s) => {
        await decided;
        s.json(signed(q, 200, decision === 'approved' ? approved(seen[0]) : { ok: true, decision }));
    });
    app.post('/api/fleet/join-requests/link/collect', (q, s) => { const joiner = JSON.parse(q.body.server); seen.push(joiner); s.json(signed(q, 200, approved(joiner))); });
    const s = http.createServer(app);
    others.push(s);
    await new Promise(r => s.listen(0, host, r));
    const url = `http://${host}:${s.address().port}`;
    const joinLink = (print = fingerprint(HOME.identity.public_key)) => 'clarity-join:' + Buffer.from(JSON.stringify({ addresses: [url], server_id: 'home-server', fingerprint: print, link_id: 'l-aaaaaaaaaaaaaaaaaaaaaa', code: LINK_CODE })).toString('base64url');
    return { url, seen, heardRaw, release, joinLink, asked: () => asked };
}

const portOf = (url) => Number(new URL(url).port);
// This server is on that set's port: a server joins only servers on its own port.
const onPortOf = (set) => initJoins({ io: ioServer, port: portOf(set.url) });

function connect(token, device_id) {
    const socket = connectClient(base, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token, device_id, device_name: device_id } });
    clients.push(socket);
    return new Promise((resolve) => socket.once('connect', () => resolve(socket)));
}

describe('on the server joining', () => {
    it('asks, waits for the decision, then takes the set\'s state in place of its own; only the browser that asked is handed its key, made here and recorded by this server', async () => {
        const set = await fakeSet();
        const port = portOf(set.url);   // a server joins only servers on its own port
        await start({ server_id: 'workstation', server_name: 'WORKSTATION', keys: [record(SURFACE, { key_name: 'Surface Edge' }), record(BRETT, { key_name: 'Brett on WORKSTATION' })], port });
        const asker = await connect(BRETT, 'brett-edge');
        const other = await connect(SURFACE, 'surface-edge');
        const heardBy = (s) => new Promise(r => s.once('join-decided', r));
        const [mine, theirs] = [heardBy(asker), heardBy(other)];
        const r = await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { address: set.url }, headers: { 'x-clarity-device': 'brett-edge' } }));
        expect(r.body).toMatchObject({ ok: true, request_id: 'jr-1', code_spoken: '61 04 28', target: { server_id: 'home-server', server_name: 'HOME-SERVER' } });
        expect(set.seen[0]).toMatchObject({ server_id: 'workstation', server_name: 'WORKSTATION', public_key: ownIdentity().public_key, browser: { device_id: 'brett-edge', key_hash: expect.stringMatching(/^sha256:/) } });
        // The browser's record, signed by this server, which owns it (identity step 2).
        expect(set.seen[0].browser.record).toMatchObject({ kind: 'pair', owner: 'workstation', key_hash: set.seen[0].browser.key_hash, paired_how: 'join' });
        expect(set.seen[0].addresses.slice(0, 2)).toEqual([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);   // the set is on this machine: it reaches us here - by name first
        expect(set.seen[0]).not.toHaveProperty('records');
        expect(r.body.collect_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const result = (secret) => req('POST', '/api/fleet/join/result', { body: { collect_secret: secret } }).then(json);
        expect((await result(r.body.collect_secret)).body).toMatchObject({ decision: 'waiting' });
        set.release();
        expect(await mine).not.toHaveProperty('browser_key');              // join-decided carries no key, even to the page that asked
        // Review M4: the page that asked COLLECTS its result - with no key (its own was replaced) and no socket.
        expect((await result('x'.repeat(43))).status).toBe(404);           // any other secret: nothing
        const got = (await result(r.body.collect_secret)).body;
        expect(got).toMatchObject({ decision: 'approved', target: { server_name: 'HOME-SERVER' }, browser_key: { key_name: expect.any(String), key: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) } });
        expect(hashKey(got.browser_key.key)).toBe(set.seen[0].browser.key_hash);   // the key made here; only its hash went
        expect(identify(got.browser_key.key)).toBeTruthy();
        expect((await result(r.body.collect_secret)).status).toBe(404);    // once
        expect(got.members.map(m => m.server_id)).toEqual(['home-server', 'laptop']);
        // Names before numbers (2026-11-21): the address the join was made by comes first, the server's own after it.
        expect(got.members[0].addresses).toEqual([set.url, 'http://home-server:3001']);
        expect(listFleet().find(e => e.server_id === 'home-server').addresses).toContain(set.url);
        expect(await theirs).not.toHaveProperty('browser_key');
        // The set's state in place of this server's own: Brett's key is the set's record of it, Surface is gone.
        // The group's devices, the browser that asked, and - Brett, 2026-11-28, option 1 - this server's own paired
        // devices, which came in with it, still its own.
        const joinBrowser = activeRecords().find(r => r.key_hash === set.seen[0].browser.key_hash);
        expect(joinBrowser).toMatchObject({ paired_on: 'workstation', came_with: 'workstation' });
        expect(identify(BRETT)).toBeTruthy();
        expect(identify(SURFACE)).toMatchObject({ key_name: 'Surface Edge', paired_on: 'workstation' });
        expect(activeRecords().map(r => r.key_name)).toEqual(expect.arrayContaining(['Browser on laptop', 'Surface Edge']));
        expect(activeMembers()).toEqual([expect.objectContaining({ server_id: 'home-server', public_key: HOME.identity.public_key }),
            expect.objectContaining({ server_id: 'laptop', public_key: LAPTOP.identity.public_key })]);
        expect(listFleet().map(e => e.server_id).sort()).toEqual(['home-server', 'laptop', 'workstation']);
    });

    it('an answer signed by another key than the one the request was taken by is no answer: the join fails, in words, and nothing changes', async () => {
        const set = await fakeSet({ signer: peer('home-server') });
        await start({ server_id: 'workstation', server_name: 'WORKSTATION', port: portOf(set.url) });
        const asker = await connect(BRETT, 'brett-edge');
        const said = new Promise(r => asker.once('join-decided', r));
        await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { address: set.url } }));
        set.release();
        expect(await said).toMatchObject({ decision: 'failed', error: 'the answer did not come from the server that took the request' });
        expect(activeRecords().map(r => r.key_name)).toEqual(['Brett laptop Edge']);
        expect(activeMembers()).toEqual([]);
    });

    it('by link: joined when the answer is signed by the key the link names; refused, in words, when it is not', async () => {
        await start({ server_id: 'workstation', server_name: 'WORKSTATION' });
        const wrong = await fakeSet({ signer: peer('home-server') });
        onPortOf(wrong);
        const refusedNow = await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { join_link: wrong.joinLink() } }));
        expect(refusedNow.body).toMatchObject({ ok: false, reason: 'wrong-server', error: 'the server that answered is not the one that made the join link' });
        expect(activeMembers()).toEqual([]);
        const set = await fakeSet();
        onPortOf(set);
        expect((await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { join_link: set.joinLink(fingerprint(peer('x').identity.public_key)) } }))).body).toMatchObject({ ok: false, reason: 'wrong-server' });
        const joined = await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { join_link: set.joinLink() } }));
        expect(joined.body).toMatchObject({ ok: true, decision: 'approved', target: { server_id: 'home-server' } });
        expect(activeMembers()[0]).toMatchObject({ server_id: 'home-server', public_key: HOME.identity.public_key });
    });

    it('by link: the link\'s code is never sent - not to the server that answered, nor to one that answers wrongly (review H1)', async () => {
        await start({ server_id: 'workstation', server_name: 'WORKSTATION' });
        const wrong = await fakeSet({ signer: peer('home-server') });
        onPortOf(wrong);
        await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { join_link: wrong.joinLink() } }));
        const set = await fakeSet();
        onPortOf(set);
        await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { join_link: set.joinLink() } }));
        const heard = [...wrong.heardRaw, ...set.heardRaw];
        expect(heard.filter(h => h.includes('/link/collect'))).toHaveLength(2);
        for (const h of heard) expect(h).not.toContain(LINK_CODE);
    });

    it('denied: said to its pages; nothing changes', async () => {
        const set = await fakeSet({ decision: 'denied' });
        await start({ server_id: 'workstation', server_name: 'WORKSTATION', port: portOf(set.url) });
        const asker = await connect(BRETT, 'brett-edge');
        const said = new Promise(r => asker.once('join-decided', r));
        const asked = await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { address: set.url } }));
        set.release();
        expect(await said).toMatchObject({ decision: 'denied', target: { server_name: 'HOME-SERVER' } });
        expect((await json(await req('POST', '/api/fleet/join/result', { body: { collect_secret: asked.body.collect_secret } }))).body).toMatchObject({ decision: 'denied', target: { server_name: 'HOME-SERVER' } });
        expect(activeRecords().map(r => r.key_name)).toEqual(['Brett laptop Edge']);
        expect(activeMembers()).toEqual([]);
    });

    it('not found; already a member - pressed again it does nothing and says so (L5); a server on another machine needs this one to let other devices reach it', async () => {
        const away = await fakeSet({ host: '127.0.0.2' });                            // not this machine's loopback name
        await start({ server_id: 'workstation', server_name: 'WORKSTATION', port: portOf(away.url) });
        joinPeers(LAPTOP);
        expect((await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { address: 'http://127.0.0.1:1' } }))).body).toMatchObject({ ok: false, reason: 'not-found' });
        expect((await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { name: 'laptop' } }))).body).toMatchObject({ ok: false, reason: 'already-member' });
        expect((await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { address: away.url } }))).body).toMatchObject({ ok: false, reason: 'needs-network', target: { server_name: 'HOME-SERVER' } });
        expect(away.seen).toEqual([]);
        expect((await req('POST', '/api/fleet/join', { body: { address: away.url } })).status).toBe(401);
    });

    it('joins only a server on its own port: another port is nothing there, by address and by link, and is never contacted', async () => {
        const otherPort = await fakeSet();                                           // say a dev server on 3008, asked from a test server on 3009
        await start({ server_id: 'workstation', server_name: 'WORKSTATION', port: portOf(otherPort.url) + 1 });
        const byAddress = await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { address: otherPort.url } }));
        expect(byAddress.body).toEqual({ ok: false, reason: 'not-found' });   // as for any address where nothing answers: no name, no port
        expect((await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { join_link: otherPort.joinLink() } }))).body).toEqual({ ok: false, reason: 'not-found' });
        expect(otherPort.asked()).toBe(0);                                           // not even its /health was asked
        expect(activeMembers()).toEqual([]);
    });

    it('by name, a listed server is looked for only at its addresses on the own port of this server', async () => {
        const otherPort = await fakeSet();
        await start({ server_id: 'workstation', server_name: 'WORKSTATION', port: portOf(otherPort.url) + 1 });
        mergeFleet([{ server_id: 'home-server', name: 'home-server', addresses: [otherPort.url], adds: ['a-home'] }]);   // listed, but only on another port
        expect(listFleet().find(e => e.server_id === 'home-server').addresses).toEqual([otherPort.url]);
        const r = await json(await req('POST', '/api/fleet/join', { key: BRETT, body: { name: 'home-server' } }));
        expect(r.body).toMatchObject({ ok: false, reason: 'not-found' });
        expect(otherPort.asked()).toBe(0);
    });
});
