// clarity-server/tests/lib/inUseElsewhere.test.js
//
// A PROJECT IN USE ON ANOTHER CLARITY SERVER ON THIS MACHINE (rc20, Laptop
// rc19). Two real processes share one PROJECTS_ROOT, as production (3001) and
// a test server (3009) do there: "production" serves the real projects router
// and claims folders as Clarity production on 3001; "test" runs a session in
// RecipeBook's folder (fixtures/sharedServerProcess.js).
//
// While the test server runs it, production's list says so before anyone tries
// (elsewhere: who), the check a page makes before a start says the same, and
// production refuses to change its settings - inside the projects.json lock -
// or to remove or delete it, and never rewrites the file or touches the folder. When the test server's session ends, production
// says it is free (watchFoldersElsewhere: an event, never a poll), and its
// settings save again.

import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import readline from 'readline';
import { fileURLToPath } from 'url';
import { initFolderClaims, releaseAllFolders, watchFoldersElsewhere, heldElsewhere } from '../../lib/folderClaims.js';
import { normalizeWorkingDir } from '../../lib/siblingGuard.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sharedServerProcess.js');
let root, folder, projectsFile;
const children = [];

/** The fixture; its stdout lines, one at a time. */
function serverProcess(args) {
    const child = spawn(process.execPath, [FIXTURE, ...args], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    children.push(child);
    const lines = readline.createInterface({ input: child.stdout });
    const waiting = [];
    lines.on('line', (line) => { for (const w of waiting.splice(0)) w(line); });
    const next = () => new Promise(resolve => waiting.push(resolve));
    return { child, next, say: (cmd) => { const r = next(); child.stdin.write(`${cmd}\n`); return r; } };
}

/** The test server: runs a session in RecipeBook's folder as Clarity test on 3009. */
async function testServerRunsIt() {
    const s = serverProcess(['claim', root, folder, '3009', 'test', 'RecipeBook']);
    expect(await s.next()).toBe('CLAIMED');
    return s;
}

/** Production: the real projects router, claiming as Clarity production on 3001. Its address. */
async function production() {
    const s = serverProcess(['routes', root, '3001', 'prod']);
    const port = /^PORT (\d+)$/.exec(await s.next())?.[1];
    return `http://127.0.0.1:${port}`;
}

const until = async (fn, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 25))) {
        const v = await fn();
        if (v) return v;
    }
    return fn();
};

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-inuse-root-'));
    folder = path.join(root, 'RecipeBook');
    fs.mkdirSync(folder);
    projectsFile = path.join(root, 'projects.json');
    fs.writeFileSync(projectsFile, JSON.stringify({ version: '1.0', projects: [
        { project_id: 'recipebook', name: 'RecipeBook', relative_path: 'RecipeBook', session_type: 'claude', effort: 'medium' }] }, null, 2));
});

afterEach(() => {
    releaseAllFolders();
    initFolderClaims({ root: null });
    for (const c of children.splice(0)) c.kill();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    jest.restoreAllMocks();
});

describe('production and a test server sharing one project list', () => {
    it("production shows a project the test server runs as in use there, refuses its settings without touching the file, and takes them again once it ends", async () => {
        const prod = await production();
        const test = await testServerRunsIt();
        const IN_USE = { project: 'RecipeBook', role: 'test', port: 3009, server_name: null };

        // The rail's state, before anyone tries.
        const listed = (await (await fetch(`${prod}/api/projects`)).json()).projects.find(p => p.project_id === 'recipebook');
        expect(listed.elsewhere).toEqual(IN_USE);
        expect(listed.running).toBe(false);
        // The check a page makes before a send that would start it.
        expect(await (await fetch(`${prod}/api/projects/recipebook/elsewhere`)).json()).toEqual({ success: true, elsewhere: IN_USE });

        // Its settings belong to the server running it.
        const before = fs.readFileSync(projectsFile);
        const patch = () => fetch(`${prod}/api/projects/recipebook`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ effort: 'high' }) });
        const refused = await patch();
        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({ success: false, error: 'in_use_elsewhere', in_use_elsewhere: IN_USE, message: 'Running on test, port 3009: change it there.' });
        expect(fs.readFileSync(projectsFile).equals(before)).toBe(true);

        // nor can it be removed, or deleted with its files, from here.
        for (const query of ['', '?deleteFiles=true']) {
            const gone = await fetch(`${prod}/api/projects/recipebook${query}`, { method: 'DELETE' });
            expect(gone.status).toBe(409);
            expect(await gone.json()).toMatchObject({ success: false, error: 'in_use_elsewhere', in_use_elsewhere: IN_USE, message: 'Running on test, port 3009: change it there.' });
        }
        expect(fs.readFileSync(projectsFile).equals(before)).toBe(true);
        expect(fs.existsSync(folder)).toBe(true);

        // The test server's session ends: free on production, and its settings save.
        expect(await test.say('release')).toBe('RELEASED');
        const after = (await (await fetch(`${prod}/api/projects`)).json()).projects.find(p => p.project_id === 'recipebook');
        expect(after.elsewhere).toBeNull();
        expect(await (await fetch(`${prod}/api/projects/recipebook/elsewhere`)).json()).toEqual({ success: true, elsewhere: null });
        const saved = await patch();
        expect(saved.status).toBe(200);
        expect(JSON.parse(fs.readFileSync(projectsFile, 'utf8')).projects[0].effort).toBe('high');
    // Two Node processes start the server's modules; under a full parallel run
    // or on a CI runner that alone can take most of 30 s.
    }, 90000);

    it('a project its own server runs, and one whose server crashed, are not in use elsewhere', async () => {
        initFolderClaims({ root, port: 3001, role: 'prod' });
        const test = await testServerRunsIt();
        expect(heldElsewhere(folder)).toMatchObject({ role: 'test', port: 3009 });
        await new Promise(resolve => { test.child.on('exit', resolve); test.child.kill(); });   // a crash: its claim is left behind
        expect(heldElsewhere(folder)).toBeNull();
    });
});

describe('every page learns it by an event', () => {
    it('watchFoldersElsewhere says when the test server takes the folder, and when it frees it - one change each', async () => {
        initFolderClaims({ root, port: 3001, role: 'prod' });
        const changes = [];
        const stop = watchFoldersElsewhere((c) => changes.push(...c));
        try {
            const test = await testServerRunsIt();
            await until(() => changes.length >= 1);
            expect(test.child.exitCode).toBeNull();
            expect(changes).toEqual([{ folder: normalizeWorkingDir(folder), before: null, after: { project: 'RecipeBook', role: 'test', port: 3009, server_name: null, claim: expect.any(String) } }]);
            expect(await test.say('release')).toBe('RELEASED');
            await until(() => changes.length >= 2);
            // The same claim that was taken goes: a page hearing it from two servers says it once.
            expect(changes[1]).toEqual({ folder: normalizeWorkingDir(folder), before: changes[0].after, after: null });
            expect(changes).toHaveLength(2);
        } finally {
            stop();
        }
    }, 30000);
});
