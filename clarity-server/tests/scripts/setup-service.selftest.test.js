// clarity-server/tests/scripts/setup-service.selftest.test.js
//
// RUNS THE SERVICE SETUP'S OWN SELF-TEST (scripts/setup-service.ps1 -SelfTest).
//
// ONE SERVICE PER INSTALL (2026-11-21): a machine runs a production Clarity and a
// dev Clarity side by side, each its own Windows service. setup-service.bat used
// to name every service ClarityServer - so setting up a dev install would have
// stopped, removed and replaced production's. What this protects:
//   - the service is the install's own: its role's name, or the one it records;
//   - its files (<name>.exe, <name>.xml, logs) are named for it, and the .env
//     records the name for the updater and start-servers.bat;
//   - a service of that name that runs from ANOTHER install is never stopped,
//     removed or replaced, and nothing is written.
// The self-test stands in for WinSW and the Windows service list, in a scratch
// folder: nothing is registered, started or stopped.

import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { windowsPowerShellEnv } from '../fixtures/windowsPowerShell.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'scripts', 'setup-service.ps1');

const maybe = process.platform === 'win32' ? describe : describe.skip;

function runSelfTest() {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-SelfTest'], { windowsHide: true, env: windowsPowerShellEnv() });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('close', (code) => resolve({ code, out }));
  });
}

maybe('setup-service.ps1 -SelfTest', () => {
  it('passes every check, and keeps the ones that matter', async () => {
    const { code, out } = await runSelfTest();
    expect(out.split(/\r?\n/).filter(l => l.startsWith('FAIL'))).toEqual([]);
    for (const name of [
      'names: prod is ClarityServer, dev ClarityServer-dev, test ClarityServer-test, none ClarityServer',
      // the install root, <root>\current and <root>\versions:
      'root: <root>, <root>\\current and <root>\\versions\\<version> all give the root',
      'root: an install in the old layout (a real folder, or a junction) is refused with the one line',
      'root: setting up an old-layout install writes nothing',
      'names: an install that names none is its role\'s (prod for one from before)',
      'dev: set up as ClarityServer-dev, its files named for it, at the root and not in the version',
      'dev: the definition names the service, runs <root>\\current and logs to <root>\\logs',
      'dev: the .env records the service name and keeps every other line',
      'dev: WinSW is run only on the dev install\'s own file',
      // 2026-12-18 - production did not come back after a reboot (issue #62):
      'start: a service that is not there, starts by hand, or is already delayed is left as it is',
      'start: a service that starts automatically is set to delayed automatic start',
      'start: when Windows refuses, it says so, with the command to run',
      'start: the new service starts after Windows has settled (delayed automatic start)',
      'dev again: its own running service is stopped, removed and set up again, and production is untouched',
      'refused: a service of that name that runs from another install is never stopped, removed or replaced',
      'refused: nothing in the install was written',
      "account: a service set up for another account runs with that account's profile",
      'after a reinstall: its registration is stopped, removed and set up again, though its files had gone',
      // 2026-11-21 - a dev service started on 3001 and killed production:
      'ports: the stand-ins for the port list and for stopping a process are in place',
      'ports: a dev install whose .env says 3008 starts on 3008',
      "ports: a dev install with no port of its own refuses, by its role or its service's name, and never takes 3001",
      'ports: production with no port starts on 3001/3401; a port in the environment wins',
      "ports: a listener from another install's folder is named, refused and never stopped",
      'ports: a listener whose process cannot be seen is refused and never stopped',
      "ports: this install's own earlier server is stopped, so a crashed service recovers",
      'ports: start-servers.bat kills nothing by port',
      // Laptop over a train: the service wrapper's download dropped once:
      'wrapper: a download whose connection dropped carries on from where it stopped, and the setup goes on',
      'wrapper: a download that does not match the pinned SHA-256 is refused, and nothing is registered',
      'wrapper: one that is not there stops the setup at once, and nothing is registered'
    ]) {
      expect(out).toContain(`PASS  ${name}`);
    }
    expect(out).toMatch(/SELFTEST PASS/);
    expect(code).toBe(0);
  }, 180000); // a slow machine or a CI runner can take minutes over it
});
