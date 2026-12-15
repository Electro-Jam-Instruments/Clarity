// clarity-server/tests/lib/activity.test.js
//
// IS IT QUIET? (lib/activity.js, routes/activity.js, 2026-10-28). What this protects:
//   - "quiet" means no session is mid-turn - a Claude session from its input to
//     its result, a Codex/Copilot/Grok session while it is prompting;
//   - a Claude session's turn ends at its 'result' and when its process exits;
//   - what the sessions started (tests, dev servers) is listed, descendants of
//     each session's own process only;
//   - a command or background task a session left running (under a Claude tool
//     shell) keeps it from being quiet even when the session is idle, and so
//     does task output written in the last two minutes; a helper such as an
//     MCP server does not (Server-C incident, 2026-10-31);
//   - reading it needs a key on a locked server.

import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { EventEmitter } from 'events';
import { initActivity, listSessionActivity, descendantsOf, readActivity, recentTaskOutputs, trackClient, listClients, __clearClientsForTests } from '../../lib/activity.js';
import activityRouter from '../../lib/routes/activity.js';
import { unlocked, locked } from '../fixtures/accessState.js';

const claude = (over = {}) => ({ project_id: 'song-sketch', isConnectable: true, turnStartedAt: null, process: { pid: 100 }, ...over });
const acpProvider = (sessions) => ({ sessions: new Map(sessions.map((s, i) => [`s${i}`, s])) });

// Never this machine's own temp folder: its real Claude task files would decide the answer.
const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-empty-'));
beforeEach(() => initActivity({ taskRoot: EMPTY }));
afterEach(() => initActivity({ taskRoot: EMPTY }));

describe('working or idle', () => {
    it('a Claude session is working from its input to its result; an ACP session while prompting', () => {
        const at = new Date('2026-10-28T10:00:00Z');
        initActivity({
            sessionManager: { sessions: { a: claude({ turnStartedAt: at }), b: claude({ project_id: 'site', process: { pid: 200 } }), gone: claude({ isConnectable: false }) } },
            acpProviders: { codex: acpProvider([{ project_id: 'server-a:lab', state: 'prompting', turnStartedAt: at, client: { process: { pid: 300 } } }, { project_id: 'x', state: 'ended' }]),
                copilot: acpProvider([{ project_id: 'server-a:doc', state: 'ready', turnStartedAt: at }]) }
        });
        expect(listSessionActivity()).toEqual([
            { project_id: 'song-sketch', agent: 'claude', state: 'working', since: '2026-10-28T10:00:00.000Z', pid: 100 },
            { project_id: 'site', agent: 'claude', state: 'idle', since: null, pid: 200 },
            { project_id: 'server-a:lab', agent: 'codex', state: 'working', since: '2026-10-28T10:00:00.000Z', pid: 300 },
            { project_id: 'server-a:doc', agent: 'copilot', state: 'idle', since: null, pid: null }
        ]);
    });

    it('quiet only when nothing is working; processes are what the sessions started', async () => {
        initActivity({ taskRoot: EMPTY, sessionManager: { sessions: { a: claude() } }, acpProviders: {} });
        const table = [
            { pid: 100, ppid: 1, name: 'claude.exe' }, { pid: 101, ppid: 100, name: 'cmd.exe', command: 'npm test' },
            { pid: 102, ppid: 101, name: 'node.exe', command: 'jest' }, { pid: 900, ppid: 1, name: 'other.exe' }
        ];
        const r = await readActivity({ listProcesses: async () => table });
        expect(r.quiet).toBe(true);
        expect(r.sessions[0]).not.toHaveProperty('pid');
        expect(r.processes.map(p => [p.pid, p.project_id])).toEqual([[101, 'song-sketch'], [102, 'song-sketch']]);
        initActivity({ taskRoot: EMPTY, sessionManager: { sessions: { a: claude({ turnStartedAt: new Date() }) } } });
        expect((await readActivity({ listProcesses: async () => [] })).quiet).toBe(false);
    });

    it('descendants never loop, and a process belongs to the session that started it', () => {
        const table = [{ pid: 2, ppid: 1, name: 'a' }, { pid: 3, ppid: 2, name: 'b' }, { pid: 2, ppid: 3, name: 'loop' }];
        expect(descendantsOf([{ pid: 1, project_id: 'p', agent: 'claude' }], table).map(p => p.pid)).toEqual([2, 3]);
    });
});

describe('background tasks are work (Server-C, 2026-10-31)', () => {
    // RecipeBook's session: idle, but the KiCad gate it started in the
    // background was running - claude -> bash -> python -> kicad python.
    const table = [
        { pid: 100, ppid: 1, name: 'claude.exe' },
        { pid: 110, ppid: 100, name: 'node.exe', command: 'node C:/mcp/github-server/index.js' },
        { pid: 120, ppid: 100, name: 'bash.exe', command: '"C:/Program Files/Git/bin/bash.exe" -c "source /c/Users/x/.claude/shell-snapshots/snapshot-bash-1.sh && python -m runner.cli gate-baseline"' },
        { pid: 121, ppid: 120, name: 'python.exe', command: 'python -m runner.cli gate-baseline' },
        { pid: 122, ppid: 121, name: 'python.exe', command: 'C:/KiCad/bin/python.exe gate.py' }
    ];

    it('a task left running under an idle session is not quiet; an MCP server alone is', async () => {
        initActivity({ taskRoot: EMPTY, sessionManager: { sessions: { a: claude({ project_id: 'recipebook' }) } } });
        const r = await readActivity({ listProcesses: async () => table });
        expect(r.sessions[0].state).toBe('idle');
        expect(r.quiet).toBe(false);
        expect(r.processes.map(p => [p.pid, p.reason])).toEqual(expect.arrayContaining([[110, 'helper'], [120, 'task'], [121, 'task'], [122, 'task']]));
        const helperOnly = await readActivity({ listProcesses: async () => table.slice(0, 2) });
        expect(helperOnly.quiet).toBe(true);
        expect(helperOnly.processes).toEqual([expect.objectContaining({ pid: 110, reason: 'helper' })]);
    });

    it('the PowerShell tool shell counts as a task too', () => {
        const ps = [{ pid: 130, ppid: 100, name: 'cmd.exe', command: 'cmd /c launcher' },
            { pid: 131, ppid: 130, name: 'powershell.exe', command: 'powershell.exe -Command "$__claudeCodeScript = $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT; Invoke-Expression $__claudeCodeScript"' },
            { pid: 132, ppid: 131, name: 'ninja.exe', command: 'ninja' }]
        expect(descendantsOf([{ pid: 100, project_id: 'p', agent: 'claude' }], ps).map(p => [p.pid, p.reason])).toEqual([[130, 'helper'], [131, 'task'], [132, 'task']]);
    });

    it('task output written in the last two minutes is not quiet; older output is', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-tasks-'));
        // Per session, as Claude Code writes it: <project>/<session>/tasks.
        const dir = path.join(root, 'C--Projects-RecipeBook', '6ddd3de7-session', 'tasks');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'b1.output'), 'still going');
        fs.writeFileSync(path.join(dir, 'old.output'), 'done');
        const tenMinutesAgo = (Date.now() - 10 * 60 * 1000) / 1000;
        fs.utimesSync(path.join(dir, 'old.output'), tenMinutesAgo, tenMinutesAgo);
        fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a task');
        const own = new Set(['6ddd3de7-session']);
        expect(recentTaskOutputs({ root, own }).map(t => [t.project, t.task])).toEqual([['C--Projects-RecipeBook', 'b1']]);
        // This server runs that session (its Claude Code session id names the folder).
        initActivity({ taskRoot: root, sessionManager: { sessions: { s1: { claude_session_id: '6ddd3de7-session' } } } });
        const r = await readActivity({ listProcesses: async () => [] });
        expect(r.quiet).toBe(false);
        expect(r.task_outputs).toEqual([expect.objectContaining({ task: 'b1', bytes: 11 })]);
        expect(recentTaskOutputs({ root: path.join(root, 'missing') })).toEqual([]);
    });
});

// A Claude turn's start and end are checked against the fake CLI in
// tests/directcli/DirectCliSessionManager.test.js ('marks a turn from its input to its result').

describe('GET /api/activity', () => {
    let server, base;
    beforeAll(async () => {
        const app = express();
        app.use((req, res, next) => { if (req.headers['x-test-key'] === 'good') req.auth_key_name = 'fleet'; next(); });
        app.use(activityRouter);
        server = http.createServer(app);
        await new Promise(r => server.listen(0, '127.0.0.1', r));
        base = `http://127.0.0.1:${server.address().port}`;
    });
    afterAll(() => new Promise(r => server.close(r)));

    it('on a locked server, needs a key; answers with one', async () => {
        locked({ access: { keys: [] } });
        expect((await fetch(`${base}/api/activity`)).status).toBe(401);
        const ok = await fetch(`${base}/api/activity`, { headers: { 'x-test-key': 'good' } });
        expect(ok.status).toBe(200);
        expect(await ok.json()).toMatchObject({ ok: true, quiet: true, sessions: [], processes: [] });
        unlocked();
    });
});

describe('the apps connected (2026-10-28)', () => {
    const sock = (id, device, origin) => Object.assign(new EventEmitter(), { id, handshake: { auth: { device_id: device, device_name: `${device}-name` }, headers: { origin } } });
    afterEach(() => __clearClientsForTests());

    it('one row per open app, visible when its window is; gone when it disconnects', async () => {
        const a = sock('s1', 'laptop', 'http://localhost:3001'); trackClient(a);
        const b = sock('s2', 'laptop', 'http://localhost:3001'); trackClient(b);   // the same app's second connection
        const c = sock('s3', 'phone', 'https://app.example.com'); trackClient(c);
        a.emit('client-presence', { visible: true });
        c.emit('client-presence', { visible: false });
        const rows = listClients();
        expect(rows).toHaveLength(2);
        expect(rows.find(r => r.device_id === 'laptop')).toMatchObject({ visible: true, device_name: 'laptop-name' });
        expect((await readActivity({ listProcesses: async () => [] })).app_in_use).toBe(true);
        a.emit('disconnect');
        expect(listClients().find(r => r.device_id === 'laptop').visible).toBeNull();
        c.emit('disconnect'); b.emit('disconnect');
        expect((await readActivity({ listProcesses: async () => [] })).app_in_use).toBe(false);
    });

    // 2026-11-21: every server on a machine shares the account's temp folder. A
    // dev server counted production's and the admin agent's task files and was
    // never quiet. Only folders named after this server's own sessions count.
    it("another server's or agent's task output does not count; only this server's own sessions'", async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-own-'));
        const theirs = path.join(root, 'C--Projects-PhotoSorter', 'someone-elses-session', 'tasks');
        const loose = path.join(root, 'C--Projects-PhotoSorter', 'tasks');
        fs.mkdirSync(theirs, { recursive: true });
        fs.mkdirSync(loose, { recursive: true });
        fs.writeFileSync(path.join(theirs, 'x.output'), 'busy elsewhere');
        fs.writeFileSync(path.join(loose, 'y.output'), 'not tied to a session');
        initActivity({ taskRoot: root, sessionManager: { sessions: {} } });
        const r = await readActivity({ listProcesses: async () => [] });
        expect(r.task_outputs).toEqual([]);
        expect(r.quiet).toBe(true);
    });
});
