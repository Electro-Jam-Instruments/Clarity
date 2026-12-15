/**
 * Both ways an agent session starts - Claude's session manager and the one ACP
 * start (Codex, Grok, Copilot) - ask the other servers on this machine first,
 * and refuse through the start's own failure answer without spawning anything
 * when the folder runs on one of them.
 */

import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

const { setSelfPorts } = await import('../../lib/instances.js');
const { attachUnifiedHandlers } = await import('../../lib/socket/unified-handlers.js');
const { projectStore } = await import('../../lib/routes/projects.js');
const { serverIdentity } = await import('../../lib/serverIdentity.js');
const { default: DirectCliSessionManager } = await import('../../src/DirectCliSessionManager.js');

// The one sentence (rc20): the project, the Clarity's role and its port - the front door says no role, so production.
const REFUSED = 'Crash Lab is already running on Clarity production, port 3001. Stop it there first, or use it there.';
let dir, savedFetch, savedRole;

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sibling-dir-'));
    setSelfPorts({ port: 3002, https_port: 3402 });
    savedRole = process.env.CLARITY_ROLE;
    process.env.CLARITY_ROLE = 'dev';   // only a non-prod server runs the guard
    savedFetch = global.fetch;
    // The machine's front door (3001) is Clarity, and runs this folder.
    global.fetch = jest.fn(async (url) => {
        if (url === 'http://127.0.0.1:3001/health') return { status: 200, json: async () => ({ service: 'clarity-server' }) };
        expect(url).toBe('http://127.0.0.1:3001/api/projects');
        return { status: 200, json: async () => ({ server_name: 'workstation', projects: [{ project_id: 'crash-lab', name: 'Crash Lab', working_dir: sameFolderOtherCase(dir), running: true }] }) };
    });
});

// The folder as another server may spell it: on Windows, where folder names
// ignore case, in capitals; elsewhere, where case matters, exactly as it is.
function sameFolderOtherCase(folder) {
    return process.platform === 'win32' ? folder.toUpperCase() : folder;
}

afterEach(() => {
    global.fetch = savedFetch;
    if (savedRole === undefined) delete process.env.CLARITY_ROLE; else process.env.CLARITY_ROLE = savedRole;
    setSelfPorts(null);
    delete projectStore['p-acp'];
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
});

it('Claude: refused before anything is spawned', async () => {
    const spawnFn = jest.fn();
    const manager = new DirectCliSessionManager({ spawnFn });
    await expect(manager.startSession(dir, '', 'resume', 'p-claude')).rejects.toThrow(REFUSED);
    expect(spawnFn).not.toHaveBeenCalled();
    expect(Object.keys(manager.sessions)).toEqual([]);
    expect(global.fetch).toHaveBeenCalledTimes(2);   // /health, then the project list
});

it('ACP: the start answers with the refusal, and the agent is never asked', async () => {
    projectStore['p-acp'] = { project_id: 'p-acp', working_dir: dir, session_type: 'codex' };
    const codex = { providerName: 'codex', on() {}, startSession: jest.fn(), hasSession: () => false, getEventBuffer: () => [], findByProject: () => null, sessions: new Map() };
    const handlers = {};
    const socketHandlers = {};
    const io = { of: () => ({ on: (e, h) => { handlers[e] = h; }, to: () => ({ emit() {} }) }) };
    attachUnifiedHandlers(io, { codex });
    const socket = { id: 's', emitted: [], on: (e, h) => { socketHandlers[e] = h; }, emit(e, d) { this.emitted.push({ e, d }); }, join() {} };
    handlers.connection(socket);

    const ack = jest.fn();
    socketHandlers['unified:start-session']({ project_id: `${serverIdentity().server_id}:p-acp`, resume: true }, ack);
    for (let i = 0; i < 20 && !ack.mock.calls.length; i++) await new Promise(r => setImmediate(r));
    // A fact with who, told to this page only - not a startup error, no unified:error (rc20).
    expect(ack).toHaveBeenCalledWith({ session_id: null, error: REFUSED, in_use_elsewhere: { project: 'Crash Lab', role: 'prod', port: 3001, server_name: null } });
    expect(socket.emitted).toEqual([]);
    expect(codex.startSession).not.toHaveBeenCalled();
});
