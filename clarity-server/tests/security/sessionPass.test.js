// clarity-server/tests/security/sessionPass.test.js
//
// CLARITY TO CLARITY CONTROL (TODO 023, 4.5, stage 6).
//
// What this protects:
//   - the switch is OFF by default, and never on after an upgrade ("as
//     before") or a conversion;
//   - a session gets a pass only while it is on, ONLY through an extra pipe:
//     never in its environment or its arguments, and nothing on disk;
//   - a pass may read the project and server lists and watch and control
//     sessions - nothing else: no links, approvals, removals, joins, switches
//     or settings, over HTTP or the socket;
//   - every action with a pass is logged and announced by the session's name;
//   - a joined server's pass is checked with that server, and refused when
//     this server's switch is off or the issuer says it is not valid;
//   - turning it on restarts each running session with resume - one that is
//     working only after its turn ends; turning it off cancels every pass and
//     closes every connection using one.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { spawn } from 'child_process';
import { Server } from 'socket.io';
import { io as connectClient } from 'socket.io-client';
import { createAuthMiddleware, createSocketAuthGuard, bodyReaders } from '../../lib/auth.js';
import { lockedState } from '../../lib/access.js';
import { watchLockedSockets, ownIdentity, activeMembers, requestCount } from '../../lib/authKeys.js';
import { hashKey } from '../../lib/keyStore.js';
import { signRequest, openAnswer } from '../../lib/serverKeys.js';
import { peer, answerAs, joinPeers } from '../fixtures/peers.js';
import { createLockedAuthRouter } from '../../lib/routes/authKeys.js';
import { createSessionControlRouter } from '../../lib/routes/sessionControl.js';
import { initSessionControl, setSwitch, switchOn, noteWorking, resolvePass, sessionControlState } from '../../lib/sessionControl.js';
import { issuePass, deliverPass, checkLocalPass, passesSupported, LAUNCH } from '../../lib/sessionPass.js';
import { initControlLog, __resetControlLogForTests } from '../../lib/controlLog.js';
import { initFleet } from '../../lib/fleet.js';
import { safeOn } from '../../lib/socket/safeOn.js';
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js';
import { spawnAgent } from '../../lib/agentSpawn.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';

const BRETT = 'b'.repeat(43);
const HOME = peer('home-server', { server_name: 'HOME-SERVER', addresses: ['http://home-server:3001'] });
const onWindows = passesSupported();
const itWin = onWindows ? it : it.skip;

let dir, accessFile, httpServer, ioServer, base, heard, sessions, restarted, memberAnswer, answeredBy, sent;
const clients = [];

async function start({ session_control = false, members = [] } = {}) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pass-'));
    accessFile = path.join(dir, 'access-3001.json');
    heard = [];
    restarted = [];
    const broadcast = (event, payload) => heard.push({ event, payload });
    locked({ access: { keys: [record(BRETT, { key_name: 'Brett laptop' })], session_control }, file: accessFile, broadcast, server_id: 'workstation', server_name: 'WORKSTATION' });
    joinPeers(...members);
    memberAnswer = { valid: false };
    answeredBy = HOME;   // who signs the member's answer; null: unsigned
    sent = [];
    initFleet({ selfId: 'workstation', selfName: 'WORKSTATION', inSet: () => true, identity: ownIdentity, requestCount, members: activeMembers,
        fetchFn: async (url, init) => {
            sent.push({ url, body: init.body || '' });
            return answeredBy ? answerAs(answeredBy, init, 200, memberAnswer) : { status: 200, json: async () => memberAnswer };
        } });
    initControlLog({ file: path.join(dir, 'control-log-3001.jsonl'), server_id: 'workstation', broadcast, project_name: (id) => ({ photosorter: 'PhotoSorter' })[id] || null });
    const app = express();
    app.use(createAuthMiddleware());
    app.use(bodyReaders());
    app.use(createLockedAuthRouter({ port: 3001, bindHost: '127.0.0.1' }));
    app.use(createSessionControlRouter());
    // Routes a pass must never reach: the key check refuses it before any router.
    for (const [m, p] of [['put', '/api/security/listen'], ['post', '/api/fleet/join'], ['patch', '/api/projects/photosorter'], ['post', '/api/update']]) {
        app[m](p, (req, res) => res.json({ ok: true, reached: true }));
    }
    app.get('/api/projects', (req, res) => res.json({ ok: true, projects: [] }));
    app.get('/api/fleet', (req, res) => res.json({ ok: true, servers: [] }));
    httpServer = http.createServer(app);
    ioServer = new Server(httpServer);
    ioServer.use(createSocketAuthGuard());
    watchLockedSockets(ioServer);
    ioServer.on('connection', (socket) => {
        safeOn(socket, 'stop-session', (data, ack) => ack({ success: true }));
        safeOn(socket, 'start-session', (data, ack) => ack({ success: true }));
        safeOn(socket, 'open-folder', (data, ack) => ack({ success: true, opened: true }));
        safeOn(socket, 'clear-session-history', (data, ack) => ack({ success: true }));
    });
    sessions = [];
    initSessionControl({ io: ioServer, broadcast, server_id: 'workstation', server_name: 'WORKSTATION', address: () => 'http://127.0.0.1:3001',
        nameOf: (id) => ({ gardenapp: 'GardenApp', photosorter: 'PhotoSorter' })[id] || id, sessions: () => sessions });
    await new Promise(r => httpServer.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${httpServer.address().port}`;
}

const req = (method, p, { key, body } = {}) => fetch(`${base}${p}`, {
    method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => null) });

function connect(token) {
    const socket = connectClient(base, { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token } });
    clients.push(socket);
    return new Promise((resolve) => {
        socket.once('connect', () => resolve({ socket, refused: null }));
        socket.once('connect_error', (e) => resolve({ socket, refused: e.message }));
    });
}
const ask = (socket, event, data) => new Promise(r => socket.emit(event, data, r));

/** A pass, as the session's pipe carries it. */
const passFor = (project_id, session_id = `s-${project_id}`) => issuePass({ session_id, project_id }).token;

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    if (ioServer) await new Promise(r => ioServer.close(() => r()));
    ioServer = null;
    unlocked();
    __resetControlLogForTests();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
});

describe('the switch is off by default', () => {
    it('an unlocked server has no switch and makes no pass', () => {
        unlocked();
        initSessionControl({ server_id: 'workstation', server_name: 'WORKSTATION', address: () => null });
        expect(switchOn()).toBe(false);
        expect(issuePass({ session_id: 's1', project_id: 'gardenapp' })).toBeNull();
    });

    it('a locked server whose access file says nothing about it is off', async () => {
        await start();
        expect(lockedState().session_control).toBe(false);
        expect(switchOn()).toBe(false);
        expect(issuePass({ session_id: 's1', project_id: 'gardenapp' })).toBeNull();
    });

    // Conversion writes it off: tests/security/conversion.test.js (session_control: false).

    it('turning it on is saved in the access file; it is a device key\'s to change, never a pass\'s', async () => {
        await start();
        const r = await json(await req('PUT', '/api/security/session-control', { key: BRETT, body: { session_control: true } }));
        expect(r.status).toBe(200);
        expect(JSON.parse(fs.readFileSync(accessFile, 'utf8')).session_control).toBe(true);
        expect(heard.find(h => h.event === 'session-control-changed')?.payload).toMatchObject({ server_id: 'workstation', session_control: true });
        // Not "control by unknown" as well: one notice per change.
        expect(heard.filter(h => h.event === 'control-by-unknown')).toHaveLength(0);
    });
});

describe('a pass is given only through a pipe', () => {
    itWin('with the switch on, the pass arrives on stdio 3 - not in the environment, the arguments or any file', async () => {
        await start({ session_control: true });
        const issued = issuePass({ session_id: 's-pipe', project_id: 'gardenapp' });
        const child = spawn(process.execPath, ['-e', `
            const fs = require('fs'); const b = Buffer.alloc(4096); const n = fs.readSync(3, b, 0, 4096, null);
            process.stdout.write(JSON.stringify({ pipe: b.slice(0, n).toString(), env: JSON.stringify(process.env), argv: process.argv.join(' ') }));`],
        { stdio: ['ignore', 'pipe', 'ignore', 'pipe'], windowsHide: true });
        expect(deliverPass(child, issued)).toBe(true);
        let out = '';
        child.stdout.on('data', d => { out += d; });
        await new Promise(r => child.on('close', r));
        const seen = JSON.parse(out);
        expect(seen.pipe.startsWith('CLARITY-PASS1 ')).toBe(true);
        expect(JSON.parse(seen.pipe.slice('CLARITY-PASS1 '.length)).pass).toBe(issued.token);
        expect(seen.env).not.toContain(issued.token);
        expect(seen.argv).not.toContain(issued.token);
        // Nothing on disk holds it: the access file and the control log.
        for (const f of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toContain(issued.token.split('.').pop());
        // It ends with the process.
        expect(checkLocalPass(issued.token)).toBeNull();
    });

    itWin('every agent is started one way (spawnAgent): with a pass, a fourth pipe it is written to, never the environment or the arguments; without one, no fourth pipe', async () => {
        await start({ session_control: true });
        // A script file, as an agent is a program: a cmd.exe stands in front of a process given a pass.
        const reader = path.join(dir, 'pass-reader.cjs');
        fs.writeFileSync(reader, "const fs = require('fs'); let pipe = null; try { const b = Buffer.alloc(4096); const n = fs.readSync(3, b, 0, 4096, null); pipe = b.slice(0, n).toString(); } catch {} process.stdout.write(JSON.stringify({ pipe, env: JSON.stringify(process.env), argv: process.argv.join(' ') }));");
        const shim = path.join(dir, 'agent.cmd');   // as claude.cmd is started
        fs.writeFileSync(shim, `@node "${reader}" %*\r\n`);
        const run = async (pass) => {
            const child = spawnAgent(shim, [], { cwd: os.tmpdir(), pass });
            let out = '';
            child.stdout.on('data', d => { out += d; });
            await new Promise(r => child.on('close', r));
            return { child, seen: JSON.parse(out) };
        };
        const issued = issuePass({ session_id: 's-agent', project_id: 'gardenapp' });
        const withPass = await run(issued);
        expect(withPass.child.stdio).toHaveLength(4);
        expect(issued.record.process_id).toBe(withPass.child.pid);   // written to its pipe (deliverPass)
        expect(withPass.seen.env).not.toContain(issued.token);
        expect(withPass.seen.argv).not.toContain(issued.token);
        expect(JSON.parse(withPass.seen.env).CLAUDECODE).toBeUndefined();
        const without = await run(null);
        expect(without.child.stdio).toHaveLength(3);
    });

    itWin('a Claude session started with the switch on gets the pipe and a cmd.exe in front; with it off, neither', async () => {
        await start({ session_control: true });
        const launches = [];
        const manager = new DirectCliSessionManager({
            restartWaitMs: 10,
            spawnFn: (cmd, args, options) => {
                const p = new EventEmitter();
                p.exitCode = null; p.signalCode = null; p.pid = 4242;
                p.stdout = new PassThrough(); p.stderr = new PassThrough();
                p.stdin = { write: () => true, on: () => {} };
                const pipe = new PassThrough();
                p.stdio = [p.stdin, p.stdout, p.stderr, ...(options.stdio.length > 3 ? [pipe] : [])];
                launches.push({ options, pipe });
                return p;
            }
        });
        await manager.startSession(os.tmpdir(), '', 'resume', 'gardenapp');
        expect(launches[0].options.stdio).toHaveLength(4);
        expect(launches[0].options.forceShell).toBe(LAUNCH.forceShell);
        expect(String(launches[0].pipe.read())).toMatch(/^CLARITY-PASS1 /);
        expect(JSON.stringify(launches[0].options.env)).not.toMatch(/cp1\./);
        setSwitch(false);
        await manager.startSession(os.tmpdir(), '', 'resume', 'photosorter');
        expect(launches[1].options.stdio).toHaveLength(3);
        expect(launches[1].options.forceShell).toBeUndefined();
    });
});

describe('what a pass may do', () => {
    itWin('it reads the project and server lists, and nothing else over HTTP', async () => {
        await start({ session_control: true });
        const pass = passFor('gardenapp');
        expect((await req('GET', '/api/projects', { key: pass })).status).toBe(200);
        expect((await req('GET', '/api/fleet', { key: pass })).status).toBe(200);
        const refused = [
            ['POST', '/api/auth/pair', { label: 'x', address: 'http://workstation:3001' }],   // a pairing link
            ['GET', '/api/auth/keys'],                                                   // the devices
            ['DELETE', '/api/auth/keys/k-0000000001'],                                   // a removal
            ['POST', '/api/auth/pair-requests/r1/approve'],                              // an approval
            ['POST', '/api/fleet/join', { name: 'home-server' }],                               // a join
            ['PUT', '/api/security/session-control', { session_control: false }],        // the switch
            ['PUT', '/api/security/listen', { listen: 'network' }],                      // the other switch
            ['PATCH', '/api/projects/photosorter', { effort: 'high' }],                    // a setting
            ['POST', '/api/update', {}]                                                  // an update
        ];
        for (const [m, p, body] of refused) {
            const r = await json(await req(m, p, { key: pass, body }));
            expect([m, p, r.status, r.body?.error]).toEqual([m, p, 403, "A session pass can't do that"]);
        }
        expect(switchOn()).toBe(true);   // the switch it tried to turn off is still on
    });

    itWin('on a socket it controls sessions, logged and announced by name - and is refused anything else', async () => {
        await start({ session_control: true });
        const { socket, refused } = await connect(passFor('gardenapp'));
        expect(refused).toBeNull();
        expect(await ask(socket, 'stop-session', { session_id: 'x', project_id: 'photosorter' })).toEqual({ success: true });
        expect(heard.filter(h => h.event === 'control-by-session')).toHaveLength(0);   // the batch is still open
        expect(heard.filter(h => h.event === 'control-by-unknown')).toHaveLength(0);
        const logged = fs.readFileSync(path.join(dir, 'control-log-3001.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        expect(logged.at(-1)).toMatchObject({ action: 'stop-session', caller: { session_pass: { session_name: 'GardenApp', server_id: 'workstation' } } });
        expect((await ask(socket, 'open-folder', { project_id: 'photosorter' })).error).toBe("A session pass can't do that");
        expect((await ask(socket, 'clear-session-history', { session_id: 'x' })).error).toBe("A session pass can't do that");
        expect(sessionControlState().passes[0]).toMatchObject({ session_name: 'GardenApp', last_action: { words: 'stopped PhotoSorter' } });
    });

    itWin('pages hear what one connection did ONCE, when it closes - the real batch, no timer (5.9)', async () => {
        await start({ session_control: true });
        const { socket } = await connect(passFor('gardenapp'));
        await ask(socket, 'stop-session', { session_id: 'x', project_id: 'photosorter' });
        await ask(socket, 'start-session', { project_id: 'photosorter' });
        expect(heard.filter(h => h.event === 'control-by-session')).toHaveLength(0);
        const push = heard.push.bind(heard);
        const told = new Promise(r => { heard.push = (h) => { const n = push(h); if (h.event === 'control-by-session') r(); return n; }; });
        socket.close();
        await told;
        const notices = heard.filter(h => h.event === 'control-by-session').map(h => h.payload);
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({ server_id: 'workstation', session_name: 'GardenApp', from_server_id: 'workstation', from_server_name: 'WORKSTATION' });
        expect(notices[0].actions.map(a => [a.action, a.words, a.project_name])).toEqual([['stop-session', 'stopped', 'PhotoSorter'], ['start-session', 'started', 'PhotoSorter']]);
        // Each action is still its own control-log line, written at once.
        const lines = fs.readFileSync(path.join(dir, 'control-log-3001.jsonl'), 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l));
        expect(lines.map(e => e.action)).toEqual(['stop-session', 'start-session']);
    });

    itWin('a made-up pass, or one whose session ended, is refused', async () => {
        await start({ session_control: true });
        expect((await req('GET', '/api/projects', { key: 'cp1.workstation.' + 'x'.repeat(43) })).status).toBe(403);
        const issued = issuePass({ session_id: 's-gone', project_id: 'gardenapp' });
        const proc = Object.assign(new EventEmitter(), { stdio: [null, null, null, new PassThrough()], pid: 1 });
        deliverPass(proc, issued);
        proc.emit('exit', 0);
        expect((await connect(issued.token)).refused).toMatch(/doesn't accept that session pass/);
    });
});

describe('a pass from a joined server is checked with that server', () => {
    const homeServer = HOME;
    const theirs = 'cp1.home-server.' + 'y'.repeat(43);

    itWin('valid when the issuer says so; refused when it says not', async () => {
        await start({ session_control: true, members: [homeServer] });
        memberAnswer = { ok: true, valid: true, session_name: 'Admin agent', server_id: 'home-server' };
        expect(await resolvePass(theirs)).toMatchObject({ ok: true, pass: { session_name: 'Admin agent', server_id: 'home-server', server_name: 'HOME-SERVER' } });
        // the issuer is asked by the pass's HASH; the pass itself never travels.
        expect(sent.map(c => [c.url, JSON.parse(c.body)])).toEqual([['http://home-server:3001/api/fleet/check-pass', { pass_hash: hashKey(theirs) }]]);
        expect(sent.every(c => !c.body.includes('y'.repeat(43)))).toBe(true);
        memberAnswer = { ok: true, valid: false };
        expect(await resolvePass('cp1.home-server.' + 'y'.repeat(43))).toMatchObject({ ok: false, reason: 'pass-not-valid' });
        // A server that is not a member is never asked.
        memberAnswer = { ok: true, valid: true, session_name: 'Intruder' };
        expect(await resolvePass('cp1.laptop.' + 'y'.repeat(43))).toMatchObject({ ok: false, reason: 'pass-not-valid' });
    });

    // an answer unsigned, or signed by another key, is no answer.
    itWin('"valid" unsigned, or signed by another machine at the issuer\'s address, is refused', async () => {
        await start({ session_control: true, members: [homeServer] });
        memberAnswer = { ok: true, valid: true, session_name: 'Intruder', server_id: 'home-server' };
        answeredBy = null;
        expect(await resolvePass(theirs)).toMatchObject({ ok: false, reason: 'pass-not-valid' });
        answeredBy = { ...peer('home-server'), server_id: 'home-server' };
        expect(await resolvePass(theirs)).toMatchObject({ ok: false, reason: 'pass-not-valid' });
    });

    itWin('refused while THIS server\'s switch is off, even when the issuer says valid', async () => {
        await start({ session_control: false, members: [homeServer] });
        memberAnswer = { ok: true, valid: true, session_name: 'Admin agent', server_id: 'home-server' };
        const r = await json(await req('GET', '/api/projects', { key: 'cp1.home-server.' + 'y'.repeat(43) }));
        expect(r).toMatchObject({ status: 403, body: { reason: 'session-control-off', error: 'Clarity to Clarity control is off on WORKSTATION' } });
    });

    itWin('check-pass answers a member - signed, by the pass\'s hash - only valid-for-whom or not valid, and not valid while off', async () => {
        await start({ session_control: true, members: [homeServer] });
        const pass = passFor('gardenapp');
        const ask = async (body, as = HOME) => {
            const text = JSON.stringify(body);
            const { headers, nonce } = signRequest({ identity: as.identity, from: 'home-server', to: 'workstation', method: 'POST', path: '/api/fleet/check-pass', count: as.count(), body: text });
            const r = await fetch(`${base}/api/fleet/check-pass`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: text });
            return { status: r.status, body: openAnswer({ envelope: await r.json().catch(() => null), public_key: ownIdentity().public_key, asker: 'home-server', answerer: 'workstation', nonce, status: r.status }) ?? null };
        };
        expect((await ask({ pass_hash: hashKey(pass) })).body).toEqual({ ok: true, valid: true, session_name: 'GardenApp', server_id: 'workstation' });
        expect((await ask({ pass })).body).toEqual({ ok: true, valid: false });                         // the pass itself is not what is asked
        expect((await ask({ pass_hash: hashKey(pass) }, { ...peer('home-server'), server_id: 'home-server' })).status).toBe(401);   // another key
        expect((await req('POST', '/api/fleet/check-pass', { key: BRETT, body: { pass_hash: hashKey(pass) } })).status).toBe(401);  // a device key is no member
        expect((await req('POST', '/api/fleet/check-pass', { key: BRETT.replace(/b/g, 'z'), body: { pass } })).status).toBe(401);
        setSwitch(false);
        expect((await ask({ pass_hash: hashKey(pass) })).body).toEqual({ ok: true, valid: false });
    });
});

describe('turning it on restarts running sessions between turns; off cancels every pass', () => {
    const session = (id, working) => ({ session_id: id, project_id: id, session_name: id, working, restart: async () => { restarted.push(id); } });

    // Passes exist on Windows only (lib/sessionPass.js passesSupported): elsewhere nothing restarts.
    itWin('an idle session restarts at once; a working one only when its turn ends', async () => {
        await start();
        sessions = [session('PhotoSorter', false), session('RecipeBook', true)];
        const r = setSwitch(true);
        expect(r.restarts_waiting).toEqual(['PhotoSorter', 'RecipeBook']);
        await new Promise(res => setImmediate(res));
        expect(restarted).toEqual(['PhotoSorter']);
        noteWorking({ session_id: 'RecipeBook', working: true });     // another turn starting is not the end
        await new Promise(res => setImmediate(res));
        expect(restarted).toEqual(['PhotoSorter']);
        noteWorking({ session_id: 'RecipeBook', working: false });    // the turn-end signal
        await new Promise(res => setImmediate(res));
        expect(restarted).toEqual(['PhotoSorter', 'RecipeBook']);
        const done = heard.filter(h => h.event === 'session-restarted-for-pass').map(h => h.payload);
        expect(done.map(d => [d.session_name, d.restarts_waiting])).toEqual([['PhotoSorter', 1], ['RecipeBook', 0]]);
        // The last one carries the whole batch, so a page says it from that one event.
        expect(done.at(-1)).toMatchObject({ restarted: ['PhotoSorter', 'RecipeBook'], failed: [] });
    });

    itWin('off cancels every pass at once and closes their connections; waiting restarts are dropped', async () => {
        await start();
        sessions = [session('RecipeBook', true)];
        setSwitch(true);                                   // RecipeBook is working: it waits
        const pass = passFor('gardenapp');
        const { socket } = await connect(pass);
        const closed = new Promise(r => socket.once('disconnect', r));
        const r = setSwitch(false);
        expect(r).toMatchObject({ session_control: false, passes_cancelled: 1 });
        await closed;
        expect(checkLocalPass(pass)).toBeNull();
        noteWorking({ session_id: 'RecipeBook', working: false });
        await new Promise(res => setImmediate(res));
        expect(restarted).toEqual([]);
        expect(heard.find(h => h.event === 'session-control-changed' && h.payload.session_control === false)?.payload.passes_cancelled).toBe(1);
    });
});
