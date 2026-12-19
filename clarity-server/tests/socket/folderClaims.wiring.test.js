/**
 * Every way an agent session starts - Claude's session manager and the one ACP
 * start (Codex, Grok, Copilot), a page's start and the restore after a restart -
 * claims its folder machine-wide (lib/folderClaims.js) and is refused, without
 * spawning anything, when another live Clarity server holds it. The folder is
 * free again when the session ends.
 *
 * "Another server" here is a claim file naming a live process that is not this
 * one (the test runner); a dead one is a server that crashed.
 * (tests/lib/folderClaims.test.js uses a real second process.)
 */

import { jest } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { spawnSync } from 'child_process';

const { initFolderClaims, releaseAllFolders } = await import('../../lib/folderClaims.js');
const { normalizeWorkingDir } = await import('../../lib/siblingGuard.js');
const { sharedStateDir } = await import('../../lib/machineLock.js');
const { attachUnifiedHandlers, resumeAcpSession } = await import('../../lib/socket/unified-handlers.js');
const { projectStore } = await import('../../lib/routes/projects.js');
const { serverIdentity } = await import('../../lib/serverIdentity.js');
const { default: DirectCliSessionManager } = await import('../../src/DirectCliSessionManager.js');
const { default: AcpProviderBase } = await import('../../src/providers/AcpProviderBase.js');

const REFUSED = 'RecipeBook is already running on Clarity production, port 3001. Stop it there first, or use it there.';
let root, dir;

const claimPath = () => path.join(sharedStateDir(root), 'sessions',
    `${crypto.createHash('sha256').update(normalizeWorkingDir(dir)).digest('hex')}.json`);
const claim = () => (fs.existsSync(claimPath()) ? JSON.parse(fs.readFileSync(claimPath(), 'utf8')) : null);
/** Another server's claim on dir: production, port 3001, as process pid. */
function heldBy(pid) {
    fs.mkdirSync(path.dirname(claimPath()), { recursive: true });
    fs.writeFileSync(claimPath(), JSON.stringify({ folder: normalizeWorkingDir(dir), project: 'RecipeBook', port: 3001, role: 'prod', pid, nonce: 'prod' }));
}
const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);

function fakeProc() {
    const proc = new EventEmitter();
    proc.exitCode = null;
    proc.signalCode = null;
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    const exit = (code, signal = null) => {
        if (proc.exitCode !== null || proc.signalCode !== null) return;
        proc.exitCode = code; proc.signalCode = signal; proc.emit('exit', code, signal);
    };
    proc.stdin = { write: () => true, end: () => setImmediate(() => exit(0)), on() {} };
    proc.kill = () => { setImmediate(() => exit(null, 'SIGTERM')); return true; };
    return proc;
}

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-wiring-root-'));
    dir = path.join(root, 'RecipeBook');
    fs.mkdirSync(dir);
    initFolderClaims({ root, port: 3008, role: 'dev', nameOf: () => 'RecipeBook' });
});

afterEach(() => {
    releaseAllFolders();
    initFolderClaims({ root: null });
    delete projectStore['p-acp'];
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    jest.restoreAllMocks();
});

describe('Claude', () => {
    const manager = (spawnFn) => new DirectCliSessionManager({ spawnFn, drainMs: 10, exitWaitMs: 10, sigtermWaitMs: 10, killWaitMs: 10, restartWaitMs: 10 });

    it('refused before anything is spawned when another server runs the folder', async () => {
        heldBy(process.ppid);
        const spawnFn = jest.fn();
        const m = manager(spawnFn);
        await expect(m.startSession(dir, '', 'resume', 'p-claude')).rejects.toThrow(REFUSED);
        expect(spawnFn).not.toHaveBeenCalled();
        expect(Object.keys(m.sessions)).toEqual([]);
        expect(claim().pid).toBe(process.ppid);   // theirs, untouched
    });

    it('a start claims the folder; stopping the session frees it', async () => {
        const m = manager(() => fakeProc());
        const { session_id } = await m.startSession(dir, '', 'resume', 'p-claude');
        expect(claim()).toMatchObject({ pid: process.pid, port: 3008, role: 'dev', project: 'RecipeBook' });
        await m.stopSession(session_id);
        expect(claim()).toBeNull();
    });

    it('the restore after a restart re-claims a folder its crashed run left claimed', async () => {
        heldBy(deadPid());
        const m = manager(() => fakeProc());
        await m.startSession(dir, '', 'resume', 'p-claude');
        expect(claim()).toMatchObject({ pid: process.pid, port: 3008 });
    });
});

describe('ACP (Codex, Grok, Copilot)', () => {
    const codexWith = (startSession) => ({ providerName: 'codex', on() {}, startSession, hasSession: () => false, getEventBuffer: () => [], findByProject: () => null, sessions: new Map() });
    beforeEach(() => {
        projectStore['p-acp'] = { project_id: 'p-acp', name: 'RecipeBook', working_dir: dir, session_type: 'codex' };
    });

    it("a page's start answers with the refusal, and the agent is never asked", async () => {
        heldBy(process.ppid);
        const codex = codexWith(jest.fn());
        const handlers = {};
        const socketHandlers = {};
        const io = { of: () => ({ on: (e, h) => { handlers[e] = h; }, to: () => ({ emit() {} }) }) };
        attachUnifiedHandlers(io, { codex });
        const socket = { id: 's', emitted: [], on: (e, h) => { socketHandlers[e] = h; }, emit(e, d) { this.emitted.push({ e, d }); }, join() {} };
        handlers.connection(socket);
        const ack = jest.fn();
        socketHandlers['unified:start-session']({ project_id: `${serverIdentity().server_id}:p-acp`, resume: true }, ack);
        for (let i = 0; i < 20 && !ack.mock.calls.length; i++) await new Promise(r => setImmediate(r));
        // In use elsewhere is a fact with who, not a startup error (rc20): no unified:error either.
        expect(ack).toHaveBeenCalledWith({ session_id: null, error: REFUSED, in_use_elsewhere: expect.objectContaining({ port: 3001 }) });
        expect(socket.emitted.filter(x => x.e === 'unified:error')).toEqual([]);
        expect(codex.startSession).not.toHaveBeenCalled();
    });

    it('the restore re-claims its folder; a start that fails frees it', async () => {
        heldBy(deadPid());
        await resumeAcpSession({ codex: codexWith(async () => ({})) }, { project_id: `${serverIdentity().server_id}:p-acp` });
        expect(claim()).toMatchObject({ pid: process.pid, port: 3008 });
        releaseAllFolders();

        await expect(resumeAcpSession({ codex: codexWith(async () => { throw new Error('no agent'); }) }, { project_id: `${serverIdentity().server_id}:p-acp` })).rejects.toThrow('no agent');
        expect(claim()).toBeNull();
    });

    it('a plugin agent gets its own project settings (projects.json plugins.<id>) as options.plugin', async () => {
        projectStore['p-acp'].plugins = { codex: { device: 'box-1' }, other: { secret: 'not yours' } };
        const startSession = jest.fn(async () => ({}));
        await resumeAcpSession({ codex: codexWith(startSession) }, { project_id: `${serverIdentity().server_id}:p-acp` });
        expect(startSession.mock.calls[0][2].plugin).toEqual({ device: 'box-1' });
    });

    it("the session's end (every road into ended) frees the folder", async () => {
        const { session_id } = await resumeAcpSession({ codex: codexWith(async () => ({})) }, { project_id: `${serverIdentity().server_id}:p-acp` });
        expect(claim()).not.toBeNull();
        const provider = { sessions: new Map(), _sweepTerminals() {}, emit() {}, _log() {} };
        AcpProviderBase.prototype._endSession.call(provider, { id: session_id, client: { destroy() {} } }, {});
        expect(claim()).toBeNull();
    });
});
