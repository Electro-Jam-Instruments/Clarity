// clarity-server/lib/routes/update.js
//
// START AN UPDATE OF THIS SERVER, from the app.
//
// The work itself is done by scripts/update-swap.ps1, which builds the new
// version in <root>\versions, proves it answers /health on a scratch port, and
// only then stops the service and points <root>\current at it. This route is
// the trigger, and three things about it matter more than the triggering:
//
// 1. IT RUNS THE UPDATER DETACHED. The updater outlives this process on
//    purpose - it is going to stop it. Spawned as a normal child it would be
//    killed along with the server mid-swap, so it goes through WMI
//    Win32_Process.Create, which parents it to WmiPrvSE and puts it outside
//    this process's job object. (Same technique as scripts/start-dev.ps1.)
//
// 2. IT TAKES NO PATHS FROM THE CALLER. The installer path, the script and the
//    channel are all derived here. An endpoint that executes a caller-supplied
//    command is remote code execution with a friendly name.
//
// 3. THE CALLER MUST AGREE ABOUT WHAT THIS SERVER IS. The client sends the role
//    it last read from /health; if that disagrees with what this server
//    actually is, the update is refused. A stale or confused client cannot
//    update a production machine it believes is a test one. (2026-10-18: a test
//    killed the production server because nothing in the system had ever been
//    told which server mattered.)
//
// 4. IT NEEDS A VALID KEY, EVEN IN WARN MODE (Brett, 2026-10-28). An update
//    stops the server and - with the agents - downloads and installs programs.
//    Warn mode let anyone who could reach the server start one. A server with
//    no keys at all (auth off) checks nothing, as everywhere.
//
// 5. THE AGENTS, WHEN ASKED (scripts/update-agents.ps1): agents: 'update' also
//    updates the agents Clarity runs, while it is stopped; agents: 'only' does
//    just that, on the same version. Off unless asked.

import express from 'express';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { randomBytes } from 'crypto';

import { getServerRole, getServerLabel } from '../../src/serverRole.js';
import { getCurrentVersion, channelOf } from '../update-checker.js';
import { isTrueLoopbackRequest } from '../localTrust.js';
import { requireKey } from '../auth.js';
import { recordControl, callerFromRequest } from '../controlLog.js';
import { installLayout, codeDir, oldLayoutLine } from '../installLayout.js';

const router = express.Router();

/** This server's own HTTP port (set by start-servers.bat / startServer). */
function ownPort() {
    const p = parseInt(String(process.env.SERVER_PORT || '').trim(), 10);
    return Number.isInteger(p) && p > 0 ? p : null;
}

/**
 * Where the updater is staged and where it writes its result: <root>\update
 * (lib/installLayout.js), or null when this server is not in an install. Worked
 * out from this server's own folder, never from anything a caller sends.
 */
function workPaths(layout = installLayout()) {
    if (!layout) return null;
    const { work } = layout;
    return {
        work,
        script: path.join(work, 'update-swap.ps1'),
        agentsScript: path.join(work, 'update-agents.ps1'),
        result: path.join(work, 'last-result.json')
    };
}

/** The updater as shipped with this version. */
function shippedScript() {
    return path.join(codeDir(), 'scripts', 'update-swap.ps1');
}

/** The agents' updater, shipped beside it (0.7.47+). */
function shippedAgentsScript() {
    return path.join(codeDir(), 'scripts', 'update-agents.ps1');
}

const AGENT_FLAGS = { update: ' -UpdateAgents', only: ' -AgentsOnly' };

/** Can this install update its agents? (In /health: the app offers it only then.) */
export function canUpdateAgents() {
    try { return fs.existsSync(shippedAgentsScript()); } catch { return false; }
}

/**
 * The result of the LAST update, if one ran. Read from disk because the server
 * that started it no longer exists - this process is its replacement, and this
 * file is the only thing that crossed the gap.
 */
export function readLastUpdateResult() {
    try {
        const result = workPaths()?.result;
        if (!result || !fs.existsSync(result)) return null;
        // Strip a UTF-8 BOM before parsing. The updater no longer writes one,
        // but any PowerShell that touches this file with Set-Content would,
        // and JSON.parse treats a BOM as a syntax error - turning "the update
        // failed" into "no update ever ran", which is the worse of the two.
        const raw = fs.readFileSync(result, 'utf-8').replace(/^\uFEFF/, '');
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/**
 * What the log says at start about the last update, or null when none ran.
 * THE FIRST START AFTER A SWITCH (decision 19) comes while the updater is
 * still checking it: its result says ok: null ("The update is running") until
 * it ends. That is an update still finishing - never a failed one.
 */
export function lastUpdateLine(last) {
    if (!last) return null;
    const what = `${last.message || ''} (${last.fromVersion || '?'} -> ${last.toVersion || '?'})`;
    if (last.ok === null || last.ok === undefined) return `[UPDATE] an update is still finishing; its result is written when it ends (${last.phase || 'running'})`;
    const how = last.ok ? 'SUCCEEDED' : (last.rolledBack ? 'FAILED and ROLLED BACK' : 'FAILED');
    return `[UPDATE] last update ${how}: ${what}`;
}

router.get('/api/update/last', (req, res) => {
    res.json({ result: readLastUpdateResult() });
});

// Which channel this install came from is decided by the version suffix, the
// same rule release.yml publishes by - see channelOf in update-checker.js. It
// is passed to the updater explicitly because the updater defaults to beta,
// and a stable install that clicked Update would otherwise have been moved to
// the beta channel without a word (code review, 2026-10-18).
export { channelOf };

// ONE UPDATE AT A TIME.
//
// Two requests (two clients, or a double click before the menu closed) used to
// launch two updaters against the same staging and work directories: one
// deleting the tree the other was running npm install in, both stopping the
// service and renaming the live install (code review, 2026-10-18).
//
// An update is in flight while the updater process WMI reported is still
// alive and has not yet written a result newer than its launch. No timer: the
// evidence that an update ended is the process going away or the file it
// leaves, and a successful update restarts this server, which resets this.
let inFlight = null; // { pid, launchedAt }

function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        // EPERM means it exists but belongs to someone else - still alive.
        return err.code === 'EPERM';
    }
}

function updateInFlight() {
    if (!inFlight) return false;
    const last = readLastUpdateResult();
    const finished = last?.finishedAt && Date.parse(last.finishedAt) >= inFlight.launchedAt;
    if (finished || !processAlive(inFlight.pid)) {
        inFlight = null;
        return false;
    }
    return true;
}

// WHAT EVERY CLIENT IS TOLD ABOUT AN UPDATE. A rail that showed
// nothing for the 90 seconds of an update, then a server silently gone, is
// what this replaces. The state is broadcast to every connected client as it
// changes, and reported in /health for a client that connects mid-update.
// Phases: starting (launched from here), staging, verifying, switching (the
// updater is about to stop this server), failed (the update stopped before
// the switch - this server keeps running). The updater reports its phases to
// POST /api/update/progress; the result after a switch is /api/update/last.
let updateState = null;   // { phase, from, to, message, started_at, at }
let broadcast = () => {};

/** server.js wires this to Socket.IO's global-broadcast room. */
export function setUpdateBroadcaster(fn) { broadcast = typeof fn === 'function' ? fn : () => {}; }

// Each real step of the updater (scripts/update-swap.ps1), in order, plus the two
// ways a run ends without switching.
const PHASES = ['starting', 'downloading', 'installing', 'building', 'verifying', 'switching', 'agents', 'failed', 'staged'];

export function setUpdatePhase(phase, { to = null, message = null } = {}) {
    const now = new Date().toISOString();
    updateState = {
        phase,
        from: updateState?.from || getCurrentVersion() || null,
        to: to || updateState?.to || null,
        message: message || null,
        started_at: updateState?.started_at || now,
        at: now
    };
    console.log(`[UPDATE] phase ${phase}${to ? ` -> ${to}` : ''}${message ? `: ${message}` : ''}`);
    try { broadcast('server-update-state', updateState); } catch { /* a broadcast must never fail an update */ }
    if (phase === 'failed' || phase === 'staged') updateState = null;
}

/** For /health: the update in progress, or null. */
export function currentUpdateState() {
    // The updater ended without saying so (killed, crashed): nothing is running.
    if (updateState && inFlight && !updateInFlight()) updateState = null;
    return updateState;
}

/** Tests only. */
export function __resetUpdateStateForTests() {
    inFlight = null;
    updateState = null;
}

/**
 * Launch the updater through WMI and report what WMI said.
 *
 * The launcher is a short-lived ordinary child that asks Win32_Process.Create
 * to start the real updater - parented to WmiPrvSE, outside this process's job
 * object, so it survives this server being stopped. We WAIT for the launcher
 * and read back Create's ReturnValue and ProcessId, because the first version
 * fired it off and answered ok:true regardless: a failed launch told the user
 * an update had started, and a spawn error - delivered asynchronously, which
 * no try/catch can catch - had no listener and would have crashed the server.
 */
function launchDetached(commandLine, cwd) {
    return new Promise((resolve) => {
        const ps = [
            `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create`,
            `-Arguments @{ CommandLine = '${commandLine.replace(/'/g, "''")}'; CurrentDirectory = '${cwd.replace(/'/g, "''")}' };`,
            `Write-Output ("{0} {1}" -f $r.ReturnValue, $r.ProcessId)`
        ].join(' ');

        let out = '';
        let child;
        try {
            child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe']
            });
        } catch (err) {
            resolve({ ok: false, error: `Could not run the launcher: ${err.message}` });
            return;
        }
        child.on('error', (err) => resolve({ ok: false, error: `Could not run the launcher: ${err.message}` }));
        child.stdout?.on('data', (chunk) => { out += chunk.toString(); });
        child.on('close', () => {
            const m = out.trim().match(/^(\d+)\s+(\d+)/m);
            if (!m) {
                resolve({ ok: false, error: `The launcher gave no answer${out.trim() ? `: ${out.trim()}` : ''}` });
                return;
            }
            const returnValue = Number(m[1]);
            const pid = Number(m[2]);
            if (returnValue !== 0) {
                resolve({ ok: false, error: `Windows refused to start the updater (Win32_Process.Create returned ${returnValue})` });
                return;
            }
            resolve({ ok: true, pid });
        });
    });
}

router.post('/api/update', async (req, res) => {
    const { role: claimedRole, when = 'now', agents = null } = req.body || {};
    const actualRole = getServerRole();
    // Recorded before anything can refuse it: a refused update is news too.
    recordControl('update', callerFromRequest(req), { when: String(when), agents });

    if (!requireKey(req, res, { ok: false, error: 'Updating this server needs a valid key', role: actualRole })) return;

    if (agents !== null && !Object.hasOwn(AGENT_FLAGS, agents)) {
        res.status(400).json({ ok: false, error: "agents must be 'update', 'only' or left out", role: actualRole });
        return;
    }

    if (claimedRole !== actualRole) {
        res.status(409).json({
            ok: false,
            error: `This server is '${actualRole}', but the request said '${claimedRole || 'nothing'}'. Refusing.`,
            role: actualRole
        });
        return;
    }

    if (when !== 'now') {
        // Deliberately not pretended: a scheduled restart needs to survive this
        // process, be visible to every client, and be cancellable. Saying "not
        // yet" is better than accepting a request that quietly never happens.
        res.status(501).json({ ok: false, error: `Scheduling ('${when}') is not implemented yet; only 'now' is.`, role: actualRole });
        return;
    }

    if (updateInFlight()) {
        res.status(409).json({
            ok: false,
            error: 'An update is already running on this server.',
            role: actualRole,
            pid: inFlight.pid
        });
        return;
    }

    // NOT IN THE LAYOUT: an install still in the old layout is moved by
    // the migration runbook first. Nothing is launched for it.
    const layout = installLayout();
    if (!layout) {
        res.status(409).json({ ok: false, error: oldLayoutLine(codeDir()), role: actualRole });
        return;
    }

    const src = shippedScript();
    if (!fs.existsSync(src)) {
        res.status(500).json({ ok: false, error: `Updater not found at ${src}` });
        return;
    }

    const { work, script, agentsScript, result } = workPaths(layout);
    // One id for this run, in the answer and in the result file - so a caller
    // can tell this run's result from an earlier one's.
    const runId = randomBytes(6).toString('hex');
    try {
        fs.mkdirSync(work, { recursive: true });
        // Copy it OUT of the version folder: the updater removes old versions,
        // and a script running from one would hold it open.
        fs.copyFileSync(src, script);
        if (agents) {
            if (!fs.existsSync(shippedAgentsScript())) throw new Error(`the agents' updater is not in this install (${shippedAgentsScript()})`);
            fs.copyFileSync(shippedAgentsScript(), agentsScript);
        }
        // A RESULT FROM THE FIRST MOMENT (2026-10-28: server-d's
        // network-started update left no last-result.json at all). The earlier
        // run's result is replaced - never just deleted - by one saying this run
        // has started; the updater rewrites it as it runs and when it ends. A run
        // that dies part-way leaves a file that says so, with its id.
        fs.writeFileSync(result, JSON.stringify({ runId, ok: null, phase: 'starting', message: 'The update has started; this is replaced by its result when it ends.', startedAt: new Date().toISOString() }));
    } catch (err) {
        res.status(500).json({ ok: false, error: `Could not stage the updater: ${err.message}` });
        return;
    }

    const from = getCurrentVersion();
    const channel = channelOf(from);
    const commandLine =
        `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${script}" ` +
        `-InstallPath "${layout.root}" -Role ${actualRole} -Channel ${channel}` +
        // Our own port: the updater reports its progress here, and checks health on it.
        (ownPort() ? ` -Port ${ownPort()}` : '') +
        (agents ? AGENT_FLAGS[agents] : '') +
        ` -RunId ${runId}`;

    const launched = await launchDetached(commandLine, work);
    if (!launched.ok) {
        console.log(`[UPDATE] launch FAILED for ${layout.root}: ${launched.error}`);
        res.status(500).json({ ok: false, error: launched.error, role: actualRole });
        return;
    }

    inFlight = { pid: launched.pid, launchedAt: Date.now() };
    updateState = null;
    setUpdatePhase('starting');
    console.log(`[UPDATE] launched updater pid ${launched.pid} for ${layout.root} (role ${actualRole}, channel ${channel}, from ${from}${agents ? `, agents: ${agents}` : ''})`);

    // Answer BEFORE the server goes down. The client has to know the request
    // was accepted, because the next thing it sees is the socket closing.
    res.json({
        ok: true,
        started: true,
        role: actualRole,
        label: getServerLabel(),
        channel,
        from,
        pid: launched.pid,
        run_id: runId,
        agents,
        note: agents === 'only'
            ? 'The server will stop while the agents update, then come back. Sessions will end.'
            : 'The server will stop while it swaps, then come back. Sessions will end.'
    });
});

// THE UPDATER REPORTS ITS PROGRESS HERE. Local scripts only (lib/localTrust.js):
// it runs on this machine; nothing else may claim an update is happening.
router.post('/api/update/progress', (req, res) => {
    if (!isTrueLoopbackRequest(req, { browser: false })) {
        res.status(403).json({ ok: false, error: 'Only the updater on this machine may report progress' });
        return;
    }
    const { phase, to = null, message = null } = req.body || {};
    if (!PHASES.includes(phase)) {
        res.status(400).json({ ok: false, error: `phase must be one of ${PHASES.join(', ')}` });
        return;
    }
    setUpdatePhase(phase, { to: typeof to === 'string' ? to.slice(0, 40) : null, message: typeof message === 'string' ? message.slice(0, 300) : null });
    res.json({ ok: true });
});

export default router;
