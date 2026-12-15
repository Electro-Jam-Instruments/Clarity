// clarity-server/tests/lib/machineEnv.test.js
//
// THE MACHINE'S SETTINGS FILE (lib/machineEnv.js, 2026-11-21). Production and
// dev side by side read one %ProgramData%\Clarity\machine.env for the
// environment both need. What this protects:
//   - it is read at start BEFORE the server's own .env;
//   - it supplies what the environment lacks, and PATH's entries go first;
//   - a server's own settings (CLARITY_*, SERVER_PORT, SERVER_NAME, BIND_HOST,
//     PROJECTS_ROOT, ...) are refused from it, and the log says so;
//   - two installs reading one file each keep their own identity and port.
// The child processes import the real lib/config.js, with a scratch ProgramData,
// profile and .env: no real machine file, profile or install is read.

import { describe, it, expect } from '@jest/globals';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { applyMachineEnv, machineEnvFile, CLARITY_SETTING } from '../../lib/machineEnv.js';

const LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-env-'));
const programData = path.join(dir, 'ProgramData');
const MACHINE = path.join(programData, 'Clarity', 'machine.env');
fs.mkdirSync(path.dirname(MACHINE), { recursive: true });
fs.writeFileSync(MACHINE, [
    '# the machine settings',
    'PATH=C:\\Tools\\agents;C:\\Program Files\\nodejs',
    'PATHEXT=.COM;.EXE;.BAT;.CMD',
    'RECIPEBOOK_HOME=C:\\recipebook',
    'PYTHONUTF8=1',
    'CLAUDE_CMD_PATH=C:\\Tools\\agents\\claude.cmd',
    // A server's own settings: never taken from here.
    'SERVER_PORT=3001',
    'CLARITY_SERVER_ID=production-id',
    'SERVER_NAME=production',
    'BIND_HOST=0.0.0.0',
    'PROJECTS_ROOT=C:\\elsewhere',
    'CLARITY_ACCESS=unlocked',
    ''
].join('\r\n'));

function install(name, lines) {
    const root = path.join(dir, name);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, '.env'), lines.join('\n') + '\n');
    return path.join(root, '.env');
}

/** A server start, as far as its configuration: a child that imports lib/config.js. */
function startWith(envFile) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !CLARITY_SETTING.test(k) && !/^(PATHEXT|RECIPEBOOK_HOME|PYTHONUTF8|CLAUDE_CMD_PATH)$/i.test(k)));
    Object.assign(env, { ProgramData: programData, CLARITY_ENV_FILE: envFile, USERPROFILE: path.join(dir, 'profile'), HOME: path.join(dir, 'profile') });
    const script = `const c = await import(${JSON.stringify(pathToFileURL(path.join(LIB, 'config.js')).href)});
        const e = process.env;
        console.log('RESULT ' + JSON.stringify({ port: e.SERVER_PORT, id: e.CLARITY_SERVER_ID, name: e.SERVER_NAME, bind: e.BIND_HOST ?? null, root: e.PROJECTS_ROOT,
            recipebook: e.RECIPEBOOK_HOME, python: e.PYTHONUTF8, pathext: e.PATHEXT, path: e.PATH, claude: e.CLAUDE_CMD_PATH, conflicts: c.settingConflicts() }));
        process.exit(0);`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    const line = out.split(/\r?\n/).find(l => l.startsWith('RESULT '));
    return { out, ...JSON.parse(line.slice(7)) };
}

const maybe = process.platform === 'win32' ? describe : describe.skip;

maybe('a server start with the machine settings file', () => {
    const prodEnv = install('Clarity', ['SERVER_PORT=3001', 'SERVER_NAME=workstation', 'CLARITY_SERVER_ID=workstation-ab2c', 'PROJECTS_ROOT=C:\\Clarity\\Projects']);
    const devEnv = install('Clarity-dev', ['SERVER_PORT=3008', 'SERVER_NAME=workstation', 'CLARITY_SERVER_ID=workstation-dev-zz9q', 'CLARITY_ROLE=dev', 'PROJECTS_ROOT=C:\\Clarity\\Projects', 'CLAUDE_CMD_PATH=C:\\old\\claude.cmd']);

    it('reads the machine file first, then its own .env', () => {
        const { out } = startWith(devEnv);
        const machineAt = out.indexOf(`[CONFIG] Machine settings from ${MACHINE}`);
        const envAt = out.indexOf('[CONFIG] Loading .env from:');
        expect(machineAt).toBeGreaterThan(-1);
        expect(envAt).toBeGreaterThan(machineAt);
    });

    it('supplies the environment the server lacks, PATH first', () => {
        const s = startWith(devEnv);
        expect(s.recipebook).toBe('C:\\recipebook');
        expect(s.python).toBe('1');
        expect(s.pathext).toBe('.COM;.EXE;.BAT;.CMD');
        expect(s.path.startsWith('C:\\Tools\\agents;C:\\Program Files\\nodejs;')).toBe(true);
        // The machine's CLAUDE_CMD_PATH is what runs; the .env's other one is reported.
        expect(s.claude).toBe('C:\\Tools\\agents\\claude.cmd');
        expect(s.conflicts).toEqual([{ name: 'CLAUDE_CMD_PATH', used: 'C:\\Tools\\agents\\claude.cmd', used_from: `the machine settings (${MACHINE})`, ignored: 'C:\\old\\claude.cmd', ignored_from: devEnv }]);
    });

    it('refuses a server\'s own settings from the machine file, and says so', () => {
        const s = startWith(devEnv);
        expect(s.out).toContain(`[CONFIG] Refused from the machine settings in ${MACHINE}: SERVER_PORT, CLARITY_SERVER_ID, SERVER_NAME, BIND_HOST, PROJECTS_ROOT, CLARITY_ACCESS. A server's own settings come from its own .env only.`);
        expect(s.bind).toBeNull();
    });

    it('two installs reading one file each keep their own identity and port', () => {
        const prod = startWith(prodEnv);
        const dev = startWith(devEnv);
        expect([prod.port, prod.id]).toEqual(['3001', 'workstation-ab2c']);
        expect([dev.port, dev.id]).toEqual(['3008', 'workstation-dev-zz9q']);
        for (const s of [prod, dev]) {
            expect(s.recipebook).toBe('C:\\recipebook');
            expect(s.root).toBe('C:\\Clarity\\Projects');
            expect(s.id).not.toBe('production-id');
        }
    });
});

describe('applyMachineEnv', () => {
    const quiet = () => {};

    it('fills in what is missing and leaves what is there', () => {
        const env = { USERPROFILE: 'C:\\Users\\scratch', Path: 'C:\\Windows' };
        const file = path.join(dir, 'fill.env');
        fs.writeFileSync(file, 'USERPROFILE=C:\\Users\\someone\nAPPDATA=C:\\Users\\someone\\AppData\\Roaming\n');
        const r = applyMachineEnv(file, env, quiet);
        expect(env).toEqual({ USERPROFILE: 'C:\\Users\\scratch', Path: 'C:\\Windows', APPDATA: 'C:\\Users\\someone\\AppData\\Roaming' });
        expect(r.applied).toEqual(['APPDATA']);
    });

    it('puts PATH\'s entries first, once each, under the name the environment uses', () => {
        const env = { Path: 'C:\\Windows;c:\\tools\\agents;C:\\Git' };
        const file = path.join(dir, 'path.env');
        fs.writeFileSync(file, 'PATH=C:\\Tools\\agents;C:\\node\n');
        applyMachineEnv(file, env, quiet);
        expect(env).toEqual({ Path: 'C:\\Tools\\agents;C:\\node;C:\\Windows;C:\\Git' });
    });

    it('refuses every one of a server\'s own settings', () => {
        const names = ['CLARITY_SERVER_ID', 'CLARITY_ACCESS', 'CLARITY_ENV_FILE', 'SERVER_PORT', 'HTTPS_PORT', 'SERVER_NAME', 'SERVER_ID', 'BIND_HOST', 'PROJECTS_ROOT', 'CORS_ORIGINS'];
        const file = path.join(dir, 'refused.env');
        fs.writeFileSync(file, names.map(n => `${n}=x`).join('\n'));
        const env = {};
        const said = [];
        const r = applyMachineEnv(file, env, (l) => said.push(l));
        expect(env).toEqual({});
        expect(r.refused).toEqual(names);
        expect(said[0]).toBe(`[CONFIG] Refused from the machine settings in ${file}: ${names.join(', ')}. A server's own settings come from its own .env only.`);
    });

    it('reads back a value the installer quoted for its # (install.ps1 ConvertTo-EnvLine)', () => {
        const file = path.join(dir, 'quoted.env');
        fs.writeFileSync(file, "RECIPEBOOK_HOME='C:\\track #1'\r\n");
        const env = {};
        applyMachineEnv(file, env, quiet);
        expect(env).toEqual({ RECIPEBOOK_HOME: 'C:\\track #1' });
    });

    it('no file is nothing, and nothing said', () => {
        const said = [];
        expect(applyMachineEnv(path.join(dir, 'none.env'), {}, (l) => said.push(l))).toEqual({ file: path.join(dir, 'none.env'), applied: [], refused: [] });
        expect(said).toEqual([]);
    });

    it('lives in ProgramData, outside every install', () => {
        expect(machineEnvFile({ ProgramData: 'C:\\ProgramData' })).toBe(path.join('C:\\ProgramData', 'Clarity', 'machine.env'));
        expect(machineEnvFile({})).toBeNull();
    });
});
