// scripts/flood-check.mjs
//
// A REAL-CONNECTION FLOOD CHECK, ON THIS MACHINE ONLY (the flood of 2026-11-21:
// four production servers opened thousands of connections to each other).
//
// NOT part of `npm run verify`. Run it by hand, alone:
//     node scripts/flood-check.mjs            the check
//     FLOOD_CHECK_UNCAP_LOAD=1 node scripts/flood-check.mjs
//                                             prove the hard stop: this script's own
//                                             load is uncapped (never the servers'),
//                                             and the run must be stopped
//
// WHAT IT DOES
//   - Four real clarity-server processes on 127.0.0.1, ports 3002 to 3005,
//     LOCKED members of one set (each lists the other three, each pinned to
//     the others' identities), this script holding a program key planted
//     on all four. Scratch project root and profile folders under clarity-devtest-root\flood-check, beside the checkout.
//   - Each is given a list of the others, with DEAD ADDRESSES THAT NEVER LEAVE
//     THIS MACHINE: 127.0.0.1 ports with no listener (they refuse at once) and
//     a local listener that accepts and never answers (they hang). Two listed
//     servers exist at dead addresses only, so every sync and every /health
//     walk meets them, for the whole run.
//   - The triggers, for a fixed number of rounds: socket.io clients connecting
//     and leaving, GET /api/fleet, /api/fleet/status, /api/fleet/probe and
//     /api/security on every server.
//   - Every second: each server process's TCP connections, and its peer_calls.
//
// IT PASSES when, through every round, no process holds more connections than
// CONNECTION_BOUND and no server's peak_in_flight passes IN_FLIGHT_BOUND.
//
// THE FENCES
//   - Refuses ports 3001, 3401, 5001, 5173 and 3008, and any port already in
//     use: it never stops anything it did not start.
//   - scripts\preflight-ports.ps1 -Check before, -Verify after.
//   - HARD STOP: any server process over 200 connections ends all four at
//     once, and the run FAILS.
//   - No address outside 127.0.0.0/8 is given to any server, the servers run as
//     a test run (no look on Tailscale) with no agent programs on their PATH
//     and a dead loopback proxy for anything else, and every connection sampled
//     is checked: one that is not loopback FAILS the run.
//   - Only the PIDs this script started are stopped.

import { spawn, execFileSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import net from 'net';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { makeIdentity } from '../clarity-server/lib/serverKeys.js';
import { makeSetNode } from '../clarity-server/lib/serverSet.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(process.env.CLARITY_DEVTEST_ROOT || path.resolve(REPO, '..', 'clarity-devtest-root'), 'flood-check');

// --- one scratch server (this script, started again by itself) ---------------------------
// Started this way, not as `node lib/server.js`: that entry also asks the release
// site for a new version, which is a call off this machine.
if (process.argv.includes('--serve')) {
    process.chdir(path.join(REPO, 'clarity-server'));
    const { loadConfig } = await import('../clarity-server/lib/config.js');
    const { startServer } = await import('../clarity-server/lib/server.js');
    await startServer(await loadConfig());
    await new Promise(() => {});   // until this script's parent stops it, by PID
}

const SERVERS = [
    { id: 'home-server', port: 3002 },
    { id: 'laptop', port: 3003 },
    { id: 'workstation', port: 3004 },
    { id: 'office-server', port: 3005 }
];
const REFUSING = [3012, 3013];     // 127.0.0.1 ports with no listener
const HANGING = 3014;              // this script's listener: accepts, never answers
const NEVER = [3001, 3401, 5001, 5173, 3008];

const ROUNDS = 12;
const CLIENTS = 10;                // socket.io clients per server per round
const LOAD = 8;                    // this script's HTTP requests in flight per server
const HARD_STOP = 200;             // connections in one server process: stop everything
// What one server may hold, by the design: 8 sockets out (lib/peerTransport.js),
// 2 in from each of 3 peers, this script's clients (CLIENTS), its requests (LOAD)
// and its once-a-second /health read. Doubled, for sockets on their way closed.
const CONNECTION_BOUND = 2 * (8 + 3 * 2 + CLIENTS + LOAD + 1);
// Calls to other servers in flight at once, by the design: one /health walk per
// listed server (5: three peers and the two dead ones), and one sync pass, which
// asks one address at a time - or, first, the 3 addresses others listed for it.
const IN_FLIGHT_BOUND = 5 + 3;
const UNCAPPED = process.env.FLOOD_CHECK_UNCAP_LOAD === '1';

// Made up for this run: this script's own key, planted on every server as a
// program's record, each server's identity, and one join id per pair.
const KEY = crypto.randomBytes(32).toString('base64url');
for (const s of SERVERS) s.identity = makeIdentity();
const STARTED = new Date().toISOString();
const KEY_RECORD = {
    key_id: 'k-' + [...crypto.randomBytes(10)].map(b => (b % 36).toString(36)).join(''), key_name: 'flood-check',
    key_hash: 'sha256:' + crypto.createHash('sha256').update(`clarity-device-key:${KEY}`, 'utf8').digest('base64url'),
    key_kind: 'program', paired_how: 'command', paired_by: 'command'
};
// THE SET, made as joins make it (identity step 2, lib/serverSet.js): home-server pairs this
// script's key and approves the other three; each takes the set's state. Each server's access
// file then holds its own node's state - one set, the same on all four, before any starts.
const setStateOf = (() => {
    const held = {};
    const nodeOf = (s) => makeSetNode({ identity: { server_id: s.id, server_name: s.id, ...s.identity }, store: { load: () => held[s.id] || null, save: (x) => { held[s.id] = JSON.parse(JSON.stringify(x)); } }, send: async () => null });
    const [first, ...rest] = SERVERS;
    const home = nodeOf(first);
    home.pair(KEY_RECORD);
    for (const o of rest) {
        const node = nodeOf(o);
        const browser = node.signOwnPair({ key_id: 'k-' + [...crypto.randomBytes(10)].map(b => (b % 36).toString(36)).join(''), key_name: `Browser on ${o.id}`,
            key_hash: 'sha256:' + crypto.randomBytes(32).toString('base64url'), key_kind: 'browser', paired_how: 'join', paired_by: null });
        const answer = home.approveJoin({ server_id: o.id, server_name: o.id, public_key: o.identity.public_key, addresses: [`http://127.0.0.1:${o.port}`], role: 'dev', browser });
        node.adoptJoin(JSON.parse(JSON.stringify(answer)), { browser });
    }
    return (id) => held[id];
})();
// Each server's list, in its fleet file before it starts: the others, each with
// dead addresses first, and two servers that exist at dead addresses only. (Only
// a member's signed exchange may change a running server's list.)
const dead = (port) => `http://127.0.0.1:${port}`;
const gone = [
    { server_id: 'server-4', name: 'server-4', addresses: [dead(REFUSING[0]), dead(HANGING)], adds: ['a-server-4'] },
    { server_id: 'server-5', name: 'server-5', addresses: [dead(HANGING), dead(REFUSING[1])], adds: ['a-server-5'] }
];
const listFor = (s) => [...SERVERS.filter(o => o !== s).map(o => ({ server_id: o.id, name: o.id, addresses: [dead(REFUSING[0]), dead(HANGING), `http://127.0.0.1:${o.port}`], adds: [`a-${o.id}`] })), ...gone];
const owned = [];                  // { name, proc }: everything this script started
const say = (m) => console.log(m);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const base = (s) => `http://127.0.0.1:${s.port}`;

function refuse(why) {
    say(`FLOOD-CHECK REFUSED: ${why}`);
    process.exit(4);
}

function preflight(args) {
    try {
        execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'scripts', 'preflight-ports.ps1'), ...args], { windowsHide: true, stdio: 'pipe' });
        return true;
    } catch (e) {
        say(`  preflight ${args[0]} failed: ${String(e.stdout || '').trim().split('\n').pop() || e.message}`);
        return false;
    }
}

const listening = (port) => new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
});

function startServer(s) {
    const profile = path.join(ROOT, `profile-${s.id}`);
    const projects = path.join(ROOT, `projects-${s.id}`);
    fs.rmSync(profile, { recursive: true, force: true });
    fs.mkdirSync(path.join(profile, '.clarity-server'), { recursive: true });
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, 'projects.json'), '{}\n');
    // Its access file as step 2 writes it: identity, counter, and its state of the one set.
    fs.writeFileSync(path.join(profile, '.clarity-server', `access-${s.port}.json`),
        JSON.stringify({ step: 2, server_id: s.id, identity: s.identity, counter: 0, set: setStateOf(s.id), upgraded: false, session_control: false, listen: 'this-computer' }, null, 2));
    fs.writeFileSync(path.join(profile, '.clarity-server', `fleet-${s.id}.json`), JSON.stringify({ entries: listFor(s) }, null, 2));
    const envFile = path.join(profile, 'scratch.env');
    fs.writeFileSync(envFile, `# flood-check scratch env\nCLARITY_SERVER_ID=${s.id}\nCLARITY_ACCESS=locked\n`);
    const env = {
        ...process.env,
        SERVER_PORT: String(s.port), HTTPS_PORT: String(s.port + 400),   // no certificates in a scratch profile: HTTPS never starts
        PROJECTS_ROOT: projects, SERVER_NAME: s.id, CORS_ORIGINS: '', CLARITY_ENV_FILE: envFile,
        USERPROFILE: profile, HOME: profile, APPDATA: path.join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(profile, 'AppData', 'Local'),
        CLARITY_TEST_RUN: '1',     // a test run never looks for servers on Tailscale
        CLARITY_ROLE: 'dev',
        // Nothing but Windows and node on the PATH: no agent program to start.
        PATH: [path.dirname(process.execPath), 'C:\\Windows\\System32', 'C:\\Windows'].join(';'),
        // Anything that would still call out is sent to a dead port on this machine.
        NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost'
    };
    for (const k of ['CLAUDECODE', 'SERVER_ID', 'CLARITY_SERVER_ID', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS', 'BIND_HOST', 'CLARITY_ALLOW_INSECURE_BIND', 'CLARITY_LABEL', 'CLARITY_VERIFY_ONLY', 'Path']) delete env[k];
    const out = fs.openSync(path.join(ROOT, `${s.id}.log`), 'w');
    const proc = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve'], { windowsHide: true, shell: false, stdio: ['ignore', out, out], env });
    owned.push({ name: s.id, proc });
    s.pid = proc.pid;
    say(`  started ${s.id} on 127.0.0.1:${s.port} (pid ${proc.pid}, hidden)`);
}

/** End every process this script started, at once, by PID. */
function stopAll() {
    const live = owned.filter(o => o.proc.exitCode === null && o.proc.pid);
    if (live.length) {
        try { execFileSync('taskkill', [...live.flatMap(o => ['/PID', String(o.proc.pid)]), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* gone already */ }
    }
    owned.length = 0;
}

async function ask(s, pathname, { method = 'GET', body, ms = 30000 } = {}) {
    try {
        const r = await fetch(base(s) + pathname, {
            method, signal: AbortSignal.timeout(ms),
            headers: { Authorization: `Bearer ${KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined
        });
        return { status: r.status, data: await r.json().catch(() => null) };
    } catch { return { status: 0, data: null }; }
}

/** Run the jobs, at most `limit` at once (no limit when the load is uncapped). */
async function pooled(jobs, limit) {
    if (UNCAPPED) return Promise.all(jobs.map(j => j()));
    let next = 0;
    await Promise.all(Array.from({ length: limit }, async () => { while (next < jobs.length) await jobs[next++](); }));
}

// --- the once-a-second sample --------------------------------------------------------------
// One hidden PowerShell for the whole run: each second, one line per sample -
// "S pid=count,pid=count|remote addresses that are not this machine".
function startSampler(pids) {
    const script = `$ids=@(${pids.join(',')}); while($true){ $c=@(Get-NetTCPConnection -OwningProcess $ids -ErrorAction SilentlyContinue | Where-Object { $_.State -ne 'Listen' });` +
        ` $n=($ids | ForEach-Object { $i=$_; "$i=" + @($c | Where-Object { $_.OwningProcess -eq $i }).Count }) -join ',';` +
        ` $far=(@($c | Where-Object { $_.RemoteAddress -notlike '127.*' -and $_.RemoteAddress -ne '::1' -and $_.RemoteAddress -ne '0.0.0.0' -and $_.RemoteAddress -ne '::' } | ForEach-Object { $_.RemoteAddress } | Select-Object -Unique) -join ',');` +
        ` [Console]::Out.WriteLine("S $n|$far"); Start-Sleep -Seconds 1 }`;
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    owned.push({ name: 'sampler', proc });
    return proc;
}

async function main() {
    say(`FLOOD-CHECK${UNCAPPED ? ' (PROVING THE HARD STOP: this script\'s own load is uncapped)' : ''}`);
    const using = [...SERVERS.flatMap(s => [s.port, s.port + 400]), ...REFUSING, HANGING];
    const bad = using.filter(p => NEVER.includes(p));
    if (bad.length) refuse(`it would use port ${bad.join(', ')}, which belongs to a real server`);
    if (!preflight(['-Check', '-UsingPorts', SERVERS.map(s => s.port).join(',')])) refuse('scripts\\preflight-ports.ps1 -Check did not pass');
    for (const p of using) if (await listening(p)) refuse(`something is already listening on 127.0.0.1:${p}; this check stops nothing it did not start`);

    fs.mkdirSync(ROOT, { recursive: true });
    const { io } = createRequire(path.join(REPO, 'clarity-server', 'package.json'))('socket.io-client');

    // The address that hangs: it accepts, and never answers.
    const hung = new Set();
    let hungPeak = 0;
    const hanging = net.createServer((c) => { hung.add(c); hungPeak = Math.max(hungPeak, hung.size); c.resume(); c.on('error', () => {}); c.on('close', () => hung.delete(c)); });
    await new Promise((resolve, reject) => { hanging.once('error', reject); hanging.listen(HANGING, '127.0.0.1', resolve); });

    const peak = Object.fromEntries(SERVERS.map(s => [s.id, { connections: 0, in_flight: 0, made: 0, failed: 0 }]));
    const far = new Set();
    let stopped = null;            // why the hard stop fired
    let samples = 0;
    let result = 'FAIL';
    const clients = [];
    try {
        for (const s of SERVERS) startServer(s);
        for (const s of SERVERS) {
            let up = false;
            for (let i = 0; i < 80 && !up; i++) { up = (await ask(s, '/health', { ms: 2000 })).status === 200; if (!up) await sleep(500); }
            if (!up) throw new Error(`${s.id} did not start; see ${path.join(ROOT, `${s.id}.log`)}`);
        }
        say('  all four answer /health');

        const sampler = startSampler(SERVERS.map(s => s.pid));
        let buffered = '';
        sampler.stdout.on('data', (chunk) => {
            buffered += chunk;
            for (let at; (at = buffered.indexOf('\n')) >= 0; buffered = buffered.slice(at + 1)) {
                const line = buffered.slice(0, at).trim();
                if (!line.startsWith('S ')) continue;
                samples++;
                const [counts, remote] = line.slice(2).split('|');
                for (const a of (remote || '').split(',').filter(Boolean)) far.add(a);
                for (const pair of counts.split(',')) {
                    const [pid, n] = pair.split('=').map(Number);
                    const s = SERVERS.find(x => x.pid === pid);
                    if (!s) continue;
                    peak[s.id].connections = Math.max(peak[s.id].connections, n);
                    if (n > HARD_STOP && !stopped) {
                        // THE HARD STOP: all four, at once, before anything else.
                        stopped = `${s.id} (pid ${pid}) held ${n} connections, over ${HARD_STOP}`;
                        stopAll();
                    }
                }
            }
        });
        const readPeerCalls = async () => {
            for (const s of SERVERS) {
                const calls = (await ask(s, '/health', { ms: 3000 })).data?.peer_calls;
                if (!calls) continue;
                peak[s.id].in_flight = Math.max(peak[s.id].in_flight, calls.peak_in_flight);
                peak[s.id].made = calls.made;
                peak[s.id].failed = calls.failed;
            }
        };
        let reading = true;
        const reader = (async () => { while (reading && !stopped) { await readPeerCalls(); await sleep(1000); } })();

        say('  each server lists the other three, and two servers at dead addresses (its fleet file, written before it started)');

        const others = (s) => [...SERVERS.filter(o => o !== s).map(o => o.id), ...gone.map(g => g.server_id)];
        for (let round = 1; round <= ROUNDS && !stopped; round++) {
            await Promise.all(SERVERS.map(async (s) => {
                // Clients arrive (each one is a sync moment) ...
                const mine = Array.from({ length: UNCAPPED ? 400 : CLIENTS }, () => io(base(s), { transports: ['websocket'], auth: { token: KEY }, reconnection: false, forceNew: true }));
                clients.push(...mine);
                await Promise.all(mine.map(c => new Promise(r => { c.once('connect', r); c.once('connect_error', r); })));
                // ... the pages' reads and an admin's checks land ...
                const jobs = [
                    ...Array.from({ length: 6 }, () => () => ask(s, '/api/fleet')),
                    ...Array.from({ length: 6 }, () => () => ask(s, '/api/fleet/status')),
                    ...Array.from({ length: 2 }, () => others(s)).flat().map(id => () => ask(s, `/api/fleet/probe?server_id=${encodeURIComponent(id)}`)),
                    ...Array.from({ length: 4 }, () => () => ask(s, '/api/security'))
                ];
                await pooled(jobs, LOAD);
                // ... and the clients leave. (Uncapped, they stay: that is the fault.)
                if (!UNCAPPED) for (const c of mine) c.close();
            }));
            const now = SERVERS.map(s => `${s.id} ${peak[s.id].connections}`).join(', ');
            say(`  round ${round} of ${ROUNDS} done; peak connections so far: ${now}`);
        }
        // Let the last walks and syncs end, still sampled.
        for (let i = 0; i < 12 && !stopped; i++) await sleep(1000);
        reading = false;
        await reader;
        if (!stopped) await readPeerCalls();

        const alive = SERVERS.filter(s => owned.some(o => o.proc.pid === s.pid && o.proc.exitCode === null));
        if (stopped) {
            await sleep(3000);
            const left = [];
            for (const s of SERVERS) if (await listening(s.port)) left.push(s.id);
            say(`  HARD STOP: ${stopped}. All four ended at once; still listening afterwards: ${left.length ? left.join(', ') : 'none'}`);
            result = UNCAPPED && !left.length ? 'HARD STOP PROVEN' : 'FAIL';
        } else if (UNCAPPED) {
            say('  the hard stop did NOT fire with the load uncapped');
        } else {
            const overConnections = SERVERS.filter(s => peak[s.id].connections > CONNECTION_BOUND);
            const overInFlight = SERVERS.filter(s => peak[s.id].in_flight > IN_FLIGHT_BOUND);
            const unread = SERVERS.filter(s => !peak[s.id].made);
            if (alive.length !== SERVERS.length) say(`  a server ended by itself: only ${alive.map(s => s.id).join(', ') || 'none'} still run`);
            if (samples < ROUNDS) say(`  only ${samples} samples were taken`);
            if (unread.length) say(`  peer_calls was never read from: ${unread.map(s => s.id).join(', ')}`);
            if (far.size) say(`  CONNECTIONS OFF THIS MACHINE: ${[...far].join(', ')}`);
            if (!overConnections.length && !overInFlight.length && !unread.length && !far.size && alive.length === SERVERS.length && samples >= ROUNDS) result = 'PASS';
        }
    } catch (e) {
        say(`  ${e.message}`);
    } finally {
        for (const c of clients) { try { c.close(); } catch { /* closed */ } }
        stopAll();
        hanging.close();
        for (const c of hung) c.destroy();
    }

    say(`  samples: ${samples}; bounds: ${CONNECTION_BOUND} connections per process, ${IN_FLIGHT_BOUND} calls in flight; hard stop at ${HARD_STOP}`);
    for (const s of SERVERS) say(`  ${s.id}: peak connections ${peak[s.id].connections}, peak_in_flight ${peak[s.id].in_flight}, peer calls made ${peak[s.id].made}, failed ${peak[s.id].failed}`);
    say(`  the address that hangs: at most ${hungPeak} connections held at once, from all four servers`);
    const verified = preflight(['-Verify']);
    say(`  preflight -Verify: ${verified ? 'the production listeners are unchanged' : 'FAILED'}`);
    if (!verified) result = 'FAIL';
    say(`FLOOD-CHECK RESULT: ${result}`);
    process.exit(result === 'PASS' ? 0 : result === 'HARD STOP PROVEN' ? 3 : 1);
}

main();
