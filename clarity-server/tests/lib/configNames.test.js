// clarity-server/tests/lib/configNames.test.js
//
// THE OLD CONFIGURATION NAMES ARE RENAMED BY THE SERVER ITSELF (code review,
// 2026-11-18). An update runs the INSTALLED version's updater script, and
// 0.8.21's has no rename, so after 0.8.21 -> this version a .env kept
// ROOT_FOLDER and projects.json kept "session_type": "cli" - names this server
// no longer reads. Now the server renames them once at startup. Shared files
// are left alone while an older Clarity server on this machine still reads them.

import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    renameEnvFile, migrateSharedConfigNames, projectsTextToRead, modelsTextToRead
} from '../../lib/configNames.js';
import { olderSiblingRunning } from '../../lib/siblingGuard.js';

const OLD_ENV = '# machine\r\nROOT_FOLDER=C:\\MyProjects\r\nCLARITY_ROLE=test\r\n';
const OLD_PROJECTS = '{\n  "version": "1.0",\n  "projects": [\n    { "project_id": "a", "session_type": "cli", "name": "caf\u00e9" },\n    { "project_id": "b", "session_type": "grok", "copilot_args": ["--x"] }\n  ]\n}';
const NEW_PROJECTS = OLD_PROJECTS.replace('"session_type": "cli"', '"session_type": "claude"').replace('"copilot_args"', '"agent_args"');
const OLD_MODELS = '{\r\n  "agents": {\r\n    "cli": { "defaultModel": "claude-sonnet-5" },\r\n    "grok": { "models": ["cli", "grok-4.5"] }\r\n  }\r\n}\r\n';
const NEW_MODELS = OLD_MODELS.replace('"cli": {', '"claude": {');
const BOM = Buffer.from([0xEF, 0xBB, 0xBF]);

let dir;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-names-'));
    fs.writeFileSync(path.join(dir, 'projects.json'), Buffer.concat([BOM, Buffer.from(OLD_PROJECTS, 'utf8')]));
    fs.writeFileSync(path.join(dir, 'models.json'), OLD_MODELS);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const backups = (name) => fs.readdirSync(dir).filter(f => f.startsWith(`${name}.before-rename-`));
const read = (name) => fs.readFileSync(path.join(dir, name));

/** A /health that answers like the given server on every port. */
const healthSays = (body) => async () => ({ json: async () => body });
const siblings = [{ name: 'main', port: 3001 }];

describe('the .env rename', () => {
    it('renames ROOT_FOLDER to PROJECTS_ROOT, keeps a backup of the old file beside it, and changes nothing else', () => {
        const envPath = path.join(dir, '.env');
        fs.writeFileSync(envPath, OLD_ENV);
        const env = {};
        const backup = renameEnvFile(envPath, { env });
        expect(fs.readFileSync(envPath, 'utf8')).toBe(OLD_ENV.replace('ROOT_FOLDER=', 'PROJECTS_ROOT='));
        expect(backups('.env')).toEqual([path.basename(backup)]);
        expect(fs.readFileSync(backup, 'utf8')).toBe(OLD_ENV);
        expect(renameEnvFile(envPath, { env })).toBeNull();
        expect(backups('.env')).toHaveLength(1);
    });

    it('the renamed root wins over the guess start-servers.bat made without it', () => {
        const envPath = path.join(dir, '.env');
        fs.writeFileSync(envPath, OLD_ENV);
        const env = { PROJECTS_ROOT: 'C:\\Clarity\\..\\Projects' };
        renameEnvFile(envPath, { env });
        expect(env.PROJECTS_ROOT).toBe('C:\\MyProjects');
    });

    it('a .env that already has PROJECTS_ROOT, or a temporary run, is left alone', () => {
        const envPath = path.join(dir, '.env');
        fs.writeFileSync(envPath, 'PROJECTS_ROOT=C:\\new\r\nROOT_FOLDER=C:\\old\r\n');
        expect(renameEnvFile(envPath, { env: {} })).toBeNull();
        fs.writeFileSync(envPath, OLD_ENV);
        expect(renameEnvFile(envPath, { temporary: true, env: {} })).toBeNull();
        expect(fs.readFileSync(envPath, 'utf8')).toBe(OLD_ENV);
        expect(backups('.env')).toHaveLength(0);
    });
});

describe('the shared files', () => {
    it('with no older server running: cli becomes claude, copilot_args agent_args, with backups, formatting and BOM kept', async () => {
        const olderSibling = await olderSiblingRunning(siblings, { fetchFn: healthSays({ service: 'clarity-server', version: '0.9.0', wire_version: 2 }) });
        expect(olderSibling).toBeNull();
        const written = await migrateSharedConfigNames(dir, { olderSibling, temporary: false });
        expect(written).toHaveLength(2);
        expect(read('projects.json')).toEqual(Buffer.concat([BOM, Buffer.from(NEW_PROJECTS, 'utf8')]));
        expect(read('models.json').toString('utf8')).toBe(NEW_MODELS);
        expect(read(backups('projects.json')[0])).toEqual(Buffer.concat([BOM, Buffer.from(OLD_PROJECTS, 'utf8')]));
        expect(read(backups('models.json')[0]).toString('utf8')).toBe(OLD_MODELS);
        // Read as written: nothing more to convert.
        expect(projectsTextToRead(NEW_PROJECTS)).toBe(NEW_PROJECTS);
    });

    it('with an older Clarity server running (no wire_version): rewrites nothing, but reads the current names in memory', async () => {
        const olderSibling = await olderSiblingRunning(siblings, { fetchFn: healthSays({ service: 'clarity-server', version: '0.8.21-beta' }) });
        expect(olderSibling).toMatch(/older Clarity server \(0\.8\.21-beta\) is running on localhost:3001/);
        expect(await migrateSharedConfigNames(dir, { olderSibling, temporary: false })).toEqual([]);
        expect(read('projects.json')).toEqual(Buffer.concat([BOM, Buffer.from(OLD_PROJECTS, 'utf8')]));
        expect(read('models.json').toString('utf8')).toBe(OLD_MODELS);
        expect(backups('projects.json')).toHaveLength(0);
        expect(JSON.parse(projectsTextToRead(OLD_PROJECTS)).projects.map(p => p.session_type)).toEqual(['claude', 'grok']);
        expect(JSON.parse(projectsTextToRead(OLD_PROJECTS)).projects[1].agent_args).toEqual(['--x']);
        expect(Object.keys(JSON.parse(modelsTextToRead(OLD_MODELS)).agents)).toEqual(['claude', 'grok']);
    });

    it('something that is not Clarity on the port is no older server; one that cannot be asked might be', async () => {
        expect(await olderSiblingRunning(siblings, { fetchFn: healthSays({ hello: 'vite' }) })).toBeNull();
        const refused = Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
        expect(await olderSiblingRunning(siblings, { fetchFn: async () => { throw refused; } })).toBeNull();
        expect(await olderSiblingRunning(siblings, { fetchFn: async () => { throw new Error('socket hang up'); } })).toMatch(/could not ask localhost:3001/);
    });

    it('is idempotent: a second run changes nothing and backs up nothing', async () => {
        await migrateSharedConfigNames(dir, { olderSibling: null, temporary: false });
        expect(await migrateSharedConfigNames(dir, { olderSibling: null, temporary: false })).toEqual([]);
        expect(backups('projects.json')).toHaveLength(1);
        expect(backups('models.json')).toHaveLength(1);
        expect(read('models.json').toString('utf8')).toBe(NEW_MODELS);
    });
});
