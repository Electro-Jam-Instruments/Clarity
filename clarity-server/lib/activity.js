// clarity-server/lib/activity.js
//
// IS IT QUIET? (Brett + the admin agent brief, 2026-10-28.) A read-only answer for the
// app and for outside schedulers (the admin agent's machine kit) deciding WHEN to
// update this machine. Clarity itself never waits or schedules on it.
//
//   quiet      no session is in the middle of a turn, no command or background
//              task a session started is still running, and no task is writing
//              output
//   sessions   every live session: project, agent, working or idle, and since when
//   processes  what the sessions started that is still running - tests, dev
//              servers, builds - so a caller can see what an update would stop.
//              Each has a reason: 'task' (a command a session ran, or one it
//              left running in the background) keeps it from being quiet;
//              'helper' (anything else the agent started, such as an MCP server
//              that lives as long as the session) is listed but does not block
//   task_outputs  background-task output files written in the last two minutes
//
// BACKGROUND TASKS ARE WORK (the admin agent / GardenApp incident, Server-C 2026-10-31
// 11:12): a Claude session that starts a background task goes idle at once
// while the task runs on as ordinary child processes. This said quiet, the
// updater restarted Clarity, and a 30-40 minute KiCad gate run (claude -> bash
// -> python -> kicad python) was running the whole time.
//
// "Working" comes from each manager's own record of a turn: a Claude session from
// its input until the turn's 'result' (or the process exiting); a Codex, Copilot
// or Grok session while its state machine says 'prompting'.

import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// A Claude Code TOOL SHELL - what runs a command, in the foreground or left in
// the background - is marked in its command line: the Bash tool sources a
// shell snapshot, the PowerShell tool runs a launcher script from its
// environment. An MCP server or other helper carries neither.
const TOOL_SHELL = /shell-snapshots[\\/]snapshot-|CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT/;
// A task's output written this recently means the task is still going.
const TASK_OUTPUT_RECENT_MS = 2 * 60 * 1000;

let source = { sessionManager: null, acpProviders: {}, taskRoot: null };

// THE APPS CONNECTED (2026-10-28): each open copy of the app, from its main
// connection - which device, from which page, whether its window is visible.
const clients = new Map();   // socket.id -> { device_id, device_name, origin, connected_at, visible, visible_at }

/** server.js: every main-namespace connection. */
export function trackClient(socket) {
    const a = socket.handshake?.auth || {};
    const now = new Date().toISOString();
    clients.set(socket.id, {
        device_id: typeof a.device_id === 'string' ? a.device_id.slice(0, 80) : null,
        device_name: typeof a.device_name === 'string' ? a.device_name.slice(0, 80) : null,
        origin: String(socket.handshake?.headers?.origin || '').slice(0, 200) || null,
        connected_at: now, visible: null, visible_at: null
    });
    socket.on('client-presence', (p) => {
        const c = clients.get(socket.id);
        if (!c) return;
        c.visible = !!p?.visible;
        if (c.visible) c.visible_at = new Date().toISOString();
    });
    socket.on('disconnect', () => clients.delete(socket.id));
}

/** One row per open app (device and page), the most recent connection's. */
export function listClients() {
    const byApp = new Map();
    for (const c of clients.values()) {
        const k = `${c.device_id || '?'}|${c.origin || '?'}`;
        const prev = byApp.get(k);
        // A visible one wins; otherwise the latest connection.
        const rank = (x) => (x.visible ? 1 : 0);
        if (!prev || rank(c) > rank(prev) || (rank(c) === rank(prev) && c.connected_at >= prev.connected_at)) byApp.set(k, c);
    }
    return [...byApp.values()];
}

/** Tests only. */
export function __clearClientsForTests() { clients.clear(); }

/** server.js hands over where the sessions live (and tests where task output is). */
export function initActivity({ sessionManager = null, acpProviders = {}, taskRoot = null } = {}) {
    source = { sessionManager, acpProviders, taskRoot };
}

const iso = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null);

/** Every live session, working or idle, with the process it runs as. */
export function listSessionActivity() {
    const out = [];
    for (const s of Object.values(source.sessionManager?.sessions || {})) {
        if (!s?.isConnectable) continue;
        out.push({
            project_id: s.project_id || null,
            agent: 'claude',
            state: s.turnStartedAt ? 'working' : 'idle',
            since: iso(s.turnStartedAt),
            pid: s.process?.pid || null
        });
    }
    for (const [agent, provider] of Object.entries(source.acpProviders || {})) {
        for (const s of provider?.sessions?.values?.() || []) {
            if (!s || s.state === 'ended') continue;
            const working = s.state === 'prompting';
            out.push({
                project_id: s.project_id || null,
                agent,
                state: working ? 'working' : 'idle',
                since: working ? iso(s.turnStartedAt) : null,
                pid: s.client?.process?.pid || null
            });
        }
    }
    return out;
}

/**
 * Every process on the machine as { pid, ppid, name, command } - one query.
 * Windows only (the fleet); elsewhere none are listed.
 */
function listWindowsProcesses() {
    if (process.platform !== 'win32') return Promise.resolve([]);
    const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress';
    return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
            { windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
                if (err) { resolve([]); return; }
                try {
                    const rows = JSON.parse(stdout || '[]');
                    resolve((Array.isArray(rows) ? rows : [rows]).map(r => ({
                        pid: r.ProcessId, ppid: r.ParentProcessId, name: r.Name || '', command: r.CommandLine || ''
                    })));
                } catch { resolve([]); }
            });
    });
}

/**
 * What each session started, still running: every descendant of the session's
 * own process, with its reason - 'task' at or under a Claude tool shell,
 * 'helper' otherwise. Pure, so it can be tested with a made-up process table.
 */
export function descendantsOf(sessions, processes) {
    const children = new Map();
    for (const p of processes) {
        if (!children.has(p.ppid)) children.set(p.ppid, []);
        children.get(p.ppid).push(p);
    }
    const out = [];
    const seen = new Set();
    for (const s of sessions) {
        if (!s.pid) continue;
        const stack = (children.get(s.pid) || []).map(p => [p, false]);
        while (stack.length) {
            const [p, underTool] = stack.pop();
            if (seen.has(p.pid)) continue;
            seen.add(p.pid);
            const task = underTool || TOOL_SHELL.test(String(p.command || ''));
            out.push({ pid: p.pid, name: p.name, command: String(p.command || '').slice(0, 300), project_id: s.project_id, agent: s.agent, reason: task ? 'task' : 'helper' });
            stack.push(...(children.get(p.pid) || []).map(c => [c, task]));
        }
    }
    return out;
}

/** The Claude Code session ids of the Claude sessions THIS server runs. */
function ownClaudeSessionIds() {
    return new Set(Object.values(source.sessionManager?.sessions || {}).map(s => s?.claude_session_id).filter(Boolean));
}

/**
 * Background-task output files written in the last two minutes, of THIS
 * server's own sessions. Claude Code writes a running task's output under the
 * account's temp folder, per session: <temp>/claude/<project>/<session>/tasks/
 * <task>.output (checked on Server-A, 2026-10-31). This catches a task whose
 * processes were not found under its session (one that detached).
 *
 * ONLY ITS OWN (2026-11-21): every Clarity server on a machine runs as the same
 * account and shares that temp folder, and so does any other agent there. A
 * dev server counted production's and the admin agent's task files as its own
 * and could never read as quiet. A folder is counted only when it is named
 * after a session this server runs.
 */
export function recentTaskOutputs({ root = source.taskRoot || path.join(os.tmpdir(), 'claude'), now = Date.now(), own = ownClaudeSessionIds() } = {}) {
    const out = [];
    const dirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) } catch { return [] } };
    for (const project of dirs(root)) {
        const folders = dirs(path.join(root, project)).filter(s => own.has(s)).map(s => path.join(root, project, s, 'tasks'));
        for (const dir of folders) {
            let files = [];
            try { files = fs.readdirSync(dir) } catch { continue }
            for (const f of files) {
                if (!f.endsWith('.output')) continue;
                try {
                    const st = fs.statSync(path.join(dir, f));
                    if (now - st.mtimeMs <= TASK_OUTPUT_RECENT_MS) {
                        out.push({ project, task: f.replace(/\.output$/, ''), modified_at: new Date(st.mtimeMs).toISOString(), bytes: st.size });
                    }
                } catch { /* gone meanwhile */ }
            }
        }
    }
    return out;
}

/** The whole answer. */
export async function readActivity({ listProcesses = listWindowsProcesses, taskOutputs = () => recentTaskOutputs() } = {}) {
    const sessions = listSessionActivity();
    const processes = sessions.some(s => s.pid) ? descendantsOf(sessions, await listProcesses()) : [];
    const task_outputs = taskOutputs();
    const apps = listClients();
    return {
        quiet: !sessions.some(s => s.state === 'working') && !processes.some(p => p.reason === 'task') && task_outputs.length === 0,
        // Someone has the app open and in view right now.
        app_in_use: apps.some(c => c.visible === true),
        clients: apps,
        checked_at: new Date().toISOString(),
        sessions: sessions.map(({ pid, ...rest }) => rest),
        processes,
        task_outputs
    };
}
