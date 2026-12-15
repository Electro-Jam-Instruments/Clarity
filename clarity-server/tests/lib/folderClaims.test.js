// clarity-server/tests/lib/folderClaims.test.js
//
// ONE LIVE AGENT SESSION PER PROJECT FOLDER PER MACHINE (Brett, 2026-12-01).
// "Server A" is a separate process with the same PROJECTS_ROOT
// (fixtures/sharedServerProcess.js); "server B" is this one. A holds folder F:
// B is refused with the sentence; A stops its session - B can start; A's
// process dies without letting go (a crash) - B can start.

import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import readline from 'readline';
import { fileURLToPath } from 'url';
import { initFolderClaims, claimFolder, releaseFolder, releaseAllFolders, alreadyRunningMessage } from '../../lib/folderClaims.js';
import { sharedStateDir } from '../../lib/machineLock.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sharedServerProcess.js');
const REFUSAL = 'RecipeBook is already running on Clarity production, port 3001. Stop it there first, or use it there.';
let root, folder;
const children = [];

/** Server A: claims folder as Clarity <role> on <port>, as project <name>. */
function serverA(dir, { port = 3001, role = 'prod', name = 'RecipeBook' } = {}) {
    const child = spawn(process.execPath, [FIXTURE, 'claim', root, dir, String(port), role, name], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    children.push(child);
    const lines = readline.createInterface({ input: child.stdout });
    const waiters = [];
    lines.on('line', (line) => { for (const w of waiters.splice(0)) w(line); });
    const next = () => new Promise(resolve => waiters.push(resolve));
    return {
        child,
        said: next(),
        release: () => { const r = next(); child.stdin.write('release\n'); return r; },
        crash: () => new Promise(resolve => { child.on('exit', resolve); child.kill(); })
    };
}

const claimsHere = () => {
    const dir = path.join(sharedStateDir(root), 'sessions');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')) : [];
};

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-claims-root-'));
    folder = path.join(root, 'RecipeBook');
    fs.mkdirSync(folder);
    initFolderClaims({ root, port: 3008, role: 'dev', nameOf: () => 'RecipeBook' });
});

afterEach(() => {
    releaseAllFolders();
    initFolderClaims({ root: null });
    for (const c of children.splice(0)) c.kill();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    jest.restoreAllMocks();
});

it('the sentence, word for word', () => {
    expect(alreadyRunningMessage({ project: 'RecipeBook', role: 'prod', port: 3001 })).toBe(REFUSAL);
    expect(alreadyRunningMessage({ project: 'RecipeBook', role: 'test', port: 3009 }))
        .toBe('RecipeBook is already running on Clarity test, port 3009. Stop it there first, or use it there.');
});

it('server A runs a session in the folder: server B is refused, with the sentence', async () => {
    const a = serverA(folder);
    expect(await a.said).toBe('CLAIMED');
    expect(() => claimFolder(folder, { session_id: 'b1' })).toThrow(REFUSAL);
    // The same folder written another way is the same folder.
    if (process.platform === 'win32') {
        expect(() => claimFolder(`${folder.toUpperCase().replace(/\\/g, '/')}/`, { session_id: 'b2' })).toThrow(REFUSAL);
    }
});

it('and the other way round: B holds it, A is refused, naming B', async () => {
    claimFolder(folder, { session_id: 'b1' });
    const a = serverA(folder);
    expect(await a.said).toBe('REFUSED RecipeBook is already running on Clarity dev, port 3008. Stop it there first, or use it there.');
});

it("A's session stops: B can start", async () => {
    const a = serverA(folder);
    expect(await a.said).toBe('CLAIMED');
    expect(await a.release()).toBe('RELEASED');
    expect(claimsHere()).toEqual([]);
    expect(() => claimFolder(folder, { session_id: 'b1' })).not.toThrow();
});

it("A's process dies without letting go: B clears it and can start", async () => {
    const a = serverA(folder);
    expect(await a.said).toBe('CLAIMED');
    await a.crash();
    expect(claimsHere()).toHaveLength(1);   // left behind
    expect(() => claimFolder(folder, { session_id: 'b1' })).not.toThrow();
    const [file] = claimsHere();
    expect(JSON.parse(fs.readFileSync(path.join(sharedStateDir(root), 'sessions', file), 'utf8')))
        .toMatchObject({ pid: process.pid, port: 3008, role: 'dev', project: 'RecipeBook' });
});

it('another folder is not held', async () => {
    const a = serverA(folder);
    expect(await a.said).toBe('CLAIMED');
    const other = path.join(root, 'Other');
    fs.mkdirSync(other);
    expect(() => claimFolder(other, { session_id: 'b1' })).not.toThrow();
});

it('on one server: a second session in its own folder is not refused here, and the folder is free when the last one ends', () => {
    claimFolder(folder, { session_id: 's1' });
    claimFolder(folder, { session_id: 's2' });   // a Restart: the new one starts before the old one is gone
    releaseFolder('s1');
    expect(claimsHere()).toHaveLength(1);
    releaseFolder('s2');
    expect(claimsHere()).toEqual([]);
    releaseFolder('s2');   // ending twice is harmless
});

it('a folder that cannot be claimed is not started, and says why', () => {
    fs.writeFileSync(sharedStateDir(root), 'not a folder');
    expect(() => claimFolder(folder, { session_id: 's1' })).toThrow(/^Not started: could not claim RecipeBook's folder for this server \(/);
});

it('with no projects root (a test or temporary run) nothing is claimed', () => {
    initFolderClaims({ root: null });
    expect(() => claimFolder(folder, { session_id: 's1' })).not.toThrow();
    expect(fs.existsSync(sharedStateDir(root))).toBe(false);
});
