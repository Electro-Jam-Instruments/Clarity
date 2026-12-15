// clarity-server/tests/scripts/update-agents.selftest.test.js
//
// RUNS THE AGENTS' UPDATER SELF-TEST (scripts/update-agents.ps1), so
// `npm run verify` covers it like the side-by-side updater. It checks the parts
// that decide what gets updated and how, touching nothing:
//   - each program's version is read from its own words (Copilot's full stop,
//     gh's date, Grok's build hash are not versions);
//   - Clarity's own search order for Claude, and how each copy was installed;
//   - the account rule: ".\ClarityService" and "Server-A\ClarityService" are one;
//   - a download is used only when its SHA-256 matches GitHub's digest;
//   - Grok's copy into .grok\bin is redone when the program Clarity runs is not
//     the version the package holds (Server-A, 2026-10-28: 1.0.62 vs 1.0.50);
//   - the service's PATH gains the agents' folders once;
//   - the list names every agent Clarity supports, each with what it needs.

import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { windowsPowerShellEnv } from '../fixtures/windowsPowerShell.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'scripts', 'update-agents.ps1');

const onWindows = process.platform === 'win32';
const maybe = onWindows ? describe : describe.skip;

maybe('update-agents.ps1 -SelfTest', () => {
  it('passes every check of its own logic', async () => {
    const { code, out } = await new Promise((resolve) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-SelfTest'], { windowsHide: true, env: windowsPowerShellEnv() });
      let text = '';
      child.stdout.on('data', (d) => { text += d.toString(); });
      child.stderr.on('data', (d) => { text += d.toString(); });
      child.on('close', (c) => resolve({ code: c, out: text }));
    });
    expect(out.split(/\r?\n/).filter(l => l.startsWith('FAIL'))).toEqual([]);
    expect(out).toMatch(/SELFTEST PASS/);
    expect(code).toBe(0);
  }, 180000); // a slow machine or a CI runner can take minutes over it
});
