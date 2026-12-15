// clarity-server/tests/scripts/startDevPorts.test.js
//
// scripts/start-dev.ps1 -Port (2026-11-19). It hard-coded 3002 / 3402 / 5174,
// so a set of dev servers on 3008 could not be started with it. -Port sets the
// HTTP port, HTTPS is -Port + 400. The script stops whatever listens on its
// ports before it starts, so a production port is refused before anything runs.
// Only the refusal is run here: nothing is started or stopped.

import { describe, it, expect } from '@jest/globals';
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { windowsPowerShellEnv } from '../fixtures/windowsPowerShell.js';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'start-dev.ps1');
const run = (...args) => spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000, env: windowsPowerShellEnv() });
const onWindows = process.platform === 'win32' ? describe : describe.skip;

onWindows('start-dev.ps1 -Port', () => {
    it.each([['3001'], ['3002', '-FrontendPort', '5173']])('refuses a production port before anything runs (%s)', (...args) => {
        const r = run('-Port', ...args, '-Stop');
        expect(`${r.stdout}${r.stderr}`).toMatch(/is production's; refusing/);
        expect(`${r.stdout}`).not.toMatch(/Stopping DEV stack/);
    });

    it('HTTPS is -Port + 400, and refused when that lands on production (2601 -> 3001)', () => {
        const r = run('-Port', '2601', '-Stop');
        expect(`${r.stdout}${r.stderr}`).toMatch(/Port 3001 is production's/);
    });
});
