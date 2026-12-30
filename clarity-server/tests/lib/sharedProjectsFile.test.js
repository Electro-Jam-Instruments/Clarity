// clarity-server/tests/lib/sharedProjectsFile.test.js
//
// TWO CLARITY SERVERS, ONE projects.json (Brett, 2026-12-01). The test and dev
// servers share production's project list. Two real processes serve the real
// projects router over the same PROJECTS_ROOT and save changes at the same
// time: every change must be in the file afterwards - none lost to the other
// server's write - and every save must succeed.
//
// The lock itself (lib/machineLock.js): a holder that is gone (its process
// ended) is cleared at once; a live holder is waited for, and the wait ends
// when it lets go.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import readline from 'readline';
import { fileURLToPath } from 'url';
import { withProjectsFileLock, sharedStateDir } from '../../lib/machineLock.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'sharedServerProcess.js');
let root;
const children = [];

/** Starts the fixture; resolves with it once a line matches. */
function startServerProcess(args, until) {
    const child = spawn(process.execPath, [FIXTURE, ...args], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    children.push(child);
    const lines = readline.createInterface({ input: child.stdout });
    return new Promise((resolve, reject) => {
        child.on('exit', (code) => reject(new Error(`the server process ended (${code}) before it was ready`)));
        lines.on('line', (line) => { const m = until.exec(line); if (m) resolve({ child, m }); });
    });
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-shared-root-'));
});

afterEach(async () => {
    // A server that has not ended still holds the folder: its exit is the sign to delete it.
    await Promise.all(children.splice(0).map((c) => {
        if (c.exitCode !== null || c.signalCode !== null) return null;
        const ended = new Promise((resolve) => c.once('exit', resolve));
        c.kill();
        return ended;
    }));
    fs.rmSync(root, { recursive: true, force: true });
});

describe('two servers saving projects.json at the same time', () => {
    it('loses no change and refuses no save', async () => {
        const N = 100;
        const projects = [{ project_id: 'lead', name: 'Lead', relative_path: 'lead' }];
        for (const s of ['a', 'b']) for (let i = 0; i < N; i++) projects.push({ project_id: `${s}${i}`, name: `${s}${i}`, relative_path: `${s}${i}` });
        for (const p of projects) fs.mkdirSync(path.join(root, p.relative_path));
        fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ version: '1.0', projects }, null, 2));

        const [a, b] = await Promise.all(['a', 'b'].map(() => startServerProcess(['routes', root], /^PORT (\d+)$/)));
        const put = (server, id) => fetch(`http://127.0.0.1:${server.m[1]}/api/projects/${id}/group`, {
            method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: 'lead' })
        }).then(r => r.status);

        // Server A groups the a's, server B the b's - interleaved, all at once.
        const saves = [];
        for (let i = 0; i < N; i++) saves.push(put(a, `a${i}`), put(b, `b${i}`));
        const statuses = await Promise.all(saves);

        expect(statuses.filter(s => s !== 200)).toEqual([]);
        const saved = JSON.parse(fs.readFileSync(path.join(root, 'projects.json'), 'utf8')).projects;
        expect(saved.filter(p => p.group_with !== 'lead').map(p => p.project_id)).toEqual(['lead']);
    }, 60000);
});

describe('a save that cannot take the lock', () => {
    it('answers 500 with the reason, and the server keeps running', async () => {
        fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ version: '1.0', projects: [
            { project_id: 'lead', name: 'Lead', relative_path: 'lead' }, { project_id: 'a', name: 'A', relative_path: 'a' }] }, null, 2));
        fs.writeFileSync(sharedStateDir(root), 'not a folder');   // the lock's folder cannot be made
        const server = await startServerProcess(['routes', root], /^PORT (\d+)$/);
        const url = `http://127.0.0.1:${server.m[1]}/api/projects`;
        const res = await fetch(`${url}/a/group`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: 'lead' }) });
        expect(res.status).toBe(500);
        expect((await res.json()).error).toBe('server_error');
        expect((await fetch(url)).status).toBe(200);
    });
});

describe('the machine-wide lock', () => {
    const lockFile = () => path.join(sharedStateDir(root), 'projects.json.lock');
    const holdAs = (pid) => {
        fs.mkdirSync(sharedStateDir(root), { recursive: true });
        fs.writeFileSync(lockFile(), JSON.stringify({ pid, nonce: 'theirs' }));
    };

    it('clears a lock whose server is gone, and runs at once', async () => {
        const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
        holdAs(Number(gone.stdout));
        await expect(withProjectsFileLock(root, () => 'ran')).resolves.toBe('ran');
        expect(fs.existsSync(lockFile())).toBe(false);   // and lets go after
    });

    it('waits for a live holder, and runs as soon as it lets go', async () => {
        holdAs(process.ppid);   // the test runner: alive, and not this process
        let ran = false;
        const run = withProjectsFileLock(root, () => { ran = true; });
        await new Promise(r => setImmediate(r));
        expect(ran).toBe(false);
        fs.rmSync(lockFile());   // the holder lets go
        await run;
        expect(ran).toBe(true);
    });
});
