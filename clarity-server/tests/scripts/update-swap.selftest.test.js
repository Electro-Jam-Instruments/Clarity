// clarity-server/tests/scripts/update-swap.selftest.test.js
//
// RUNS THE UPDATER'S OWN SELF-TEST, so `npm run verify` covers the PowerShell.
//
// WHY (code review, 2026-10-18): the side-by-side updater is PowerShell, and
// nothing in this suite ran it. Verify was green while the script:
//   - matched C:\Clarity-test as part of C:\Clarity (a lost backslash),
//     so updating one install could stop a sibling's service;
//   - picked the LOWEST listening port in the server's process tree, so an
//     agent's dev server on 3000 would be health-checked instead of the server
//     and a good update rolled back;
//   - read CLARITY_ROLE="test" as an unknown value, because it did not strip
//     quotes the way dotenv does;
//   - gave every failed attempt at a version the same name, so the second
//     failure broke the rollback halfway;
//   - must never delete through a junction. Older PowerShell
//     builds deleted a junction's TARGET through Remove-Item -Recurse; Server-A's
//     5.1.26100 does not, but the scripts run on whatever Windows a machine has.
// `update-swap.ps1 -SelfTest` checks each of those, touching nothing, and this
// runs it. The port probe is also run for real, against a decoy and a
// clarity-server-shaped listener this test stands up.

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { windowsPowerShellEnv } from '../fixtures/windowsPowerShell.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'scripts', 'update-swap.ps1');
const INSTALLER = path.resolve(__dirname, '..', '..', '..', 'install.ps1');

// PowerShell only exists on Windows. Everywhere else this is skipped, loudly.
const onWindows = process.platform === 'win32';
const maybe = onWindows ? describe : describe.skip;

function runSelfTest(extraArgs = []) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-SelfTest', ...extraArgs],
      { windowsHide: true, env: windowsPowerShellEnv() });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('close', (code) => resolve({ code, out }));
  });
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// The self-test runs ONCE per file - with the real port probe's listeners
// standing - and each test reads its result. A slow machine or a CI runner can
// take minutes over it, so it has 180 s.
const SELFTEST_LIMIT_MS = 180000;

maybe('update-swap.ps1 -SelfTest', () => {
  let code;
  let out;
  let decoy;
  let real;
  let decoyPort;
  let realPort;
  const answer = (service) => (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(service === 'clarity-server'
      ? { status: 'ok', service, version: '9.9.9-beta' }
      : { status: 'ok', service }));
  };

  beforeAll(async () => {
    // A dev server an agent might be running, answering /health with something
    // that is not Clarity - and the actual server. The decoy must be the LOWER
    // port, which is the trap; whichever port is lower gets the decoy's answer.
    const a = await listen();
    const b = await listen();
    [decoy, real] = a.address().port < b.address().port ? [a, b] : [b, a];
    decoy.on('request', answer('vite-dev-server'));
    real.on('request', answer('clarity-server'));
    decoyPort = decoy.address().port;
    realPort = real.address().port;
    ({ code, out } = await runSelfTest(['-SelfTestProbePorts', `${decoyPort},${realPort}`]));
  }, SELFTEST_LIMIT_MS);

  afterAll(async () => {
    if (decoy) await new Promise(r => decoy.close(r));
    if (real) await new Promise(r => real.close(r));
  });

  it('passes every check of its own logic', () => {
    const failures = out.split(/\r?\n/).filter(l => l.startsWith('FAIL'));
    expect(failures).toEqual([]);
    expect(out).toMatch(/SELFTEST PASS/);
    expect(code).toBe(0);
  });

  it('covers each bug the review found', () => {
    // If someone deletes a check, this notices.
    for (const name of [
      'sibling Clarity-test is NOT inside',
      'picks the port that answers as clarity-server, not the lowest',
      'double-quoted role',
      'service definition wins over .env',
      'two unique names in a row differ',
      // the junction layout, on real junctions:
      'removing a junction leaves the folder it pointed at intact',
      'switching versions succeeds while a process sits inside the install',
      'deleting an old version does not follow a junction inside it',
      'cleanup never removes the current version',
      // the install layout: <root>\\current and <root>\\versions, and the old one refused:
      'layout: the root is the install',
      'layout: <root>\\current means the root',
      'layout: <root>\\versions\\<version> means the root',
      'layout: the versions folder alone is refused',
      'layout: a drive root is refused',
      'layout: an old-layout junction is refused with the line',
      'layout: an old-layout real folder (the code directly in it) is refused with the line',
      'refusal: an old-layout junction - the run says exactly one line, exits 1 and writes nothing',
      'refusal: an old-layout real folder - the run says exactly one line, exits 1 and writes nothing',
      'refusal: a root with no install in it - the run says exactly one line, exits 1 and writes nothing',
      'paths: the work folder, result, staged record and log are in <root>\\update',
      'staging: a new version is built in <root>\\versions\\<version>',
      'staging: the running version again gets a name of its own in versions',
      'staging: an earlier attempt held open gets a unique name, and is left as it is',
      "cleanup: in <root>\\versions, current, the newest other and a service's folder are kept; the rest go",
      'cleanup: a sibling root with its own versions is never touched',
      'no carry-over: a new version gets nothing from the old but its Kokoro request',
      'restart policy: the switch updates <root>\\<service>.xml',
      'start: the switch sets each service to delayed automatic start, after restoring its restart-on-failure',
      'start: the switch sets them just before the start',
      'start: a service never delayed is set, though the value is not there',
      'start: a service setting that fails never stops the start, and the rest are still set',
      // The restart policy of an existing install (the flood of 2026-11-21): an
      // update changes the onfailure and resetfailure lines of the generated
      // service definition, and nothing else in it - secrets included.
      'restart policy: only the onfailure and resetfailure lines of a generated file change',
      'restart policy: the secrets, account and PATH in the file are as they were',
      'restart policy: Windows is then told 10 seconds, 1 minute, 5 minutes, reset after an hour',
      'restart policy: a file already on this policy comes back the same',
      'restart policy: a file with no restart lines is left alone',
      'restart policy: restart lines not on lines of their own are left alone',
      'restart policy: on the file, every byte outside the policy lines is kept (byte-order mark and a non-ASCII name too)',
      'restart policy: a second update changes nothing in the file',
      'restart policy: a file it cannot change safely is not written at all',
      // a package is installed only if it is the one published:
      'fingerprint: a download that matches its published fingerprint is installed',
      'fingerprint: a mismatch refuses, deletes the zip and leaves the install untouched',
      'fingerprint: a download with no published fingerprint is refused and deleted',
      'fingerprint: a local package with a wrong -PackageSha256 is refused',
      'fingerprint: a local package with no -PackageSha256 is installed as given',
      // 2026-11-21 - one service per install: updating one never reaches another's:
      "services: the self-test's stand-ins for Windows are in place",
      "services: dev finds its own service, and only it",
      "services: dev's service files are named for its service",
      "services: updating dev stops, starts and tells Windows about dev's service only",
      "services: production's service is never touched while dev updates",
      "services: an install from before the name was recorded is production's ClarityServer",
      "services: a recorded name that is another install's service is never acted on: the install's own is found by what it runs",
      // review H4: a dev install whose service an older build named ClarityServer
      "services: a dev install whose service is still named ClarityServer is found and stopped, and its files are named for it",
      "services: two services from this install, neither the one it names, are refused before anything is asked",
      "services: of two from this install, the one it names is the one",
      "services: a recorded name that is not a service name is refused",
      // 2026-12-06 - a laptop's production (SERVER_PORT=3001 in its .env only) refused "Pass -Port":
      "port: SERVER_PORT in the .env, none in the definition, nothing observed - the .env's port",
      "port: the service definition's port is the one - the launcher reads it first",
      'port: given on the command line, nothing declared or observed - the one given',
      'port: nothing given, declared or observed - refused',
      'port: given one port, the install declares another - refused, naming both',
      'port: declared one port, answering on another - refused',
      "port: observed, the known port in the tree is the one - not a lower clarity-server of an agent's",
      // an install with no service (the installer's default) is restarted on the new version:
      "plain: the self-test's stand-ins for Windows are in place",
      "plain: an install's own server with no service is stopped by id, started again on the new version and health-checked on its port",
      'plain: it is started as the installer starts it, in clarity-server, hidden, with its log folder made',
      "plain: a server on the port that is not this install's is never stopped, and nothing is started",
      'plain: a failed health check rolls back - the new server stopped, the old version started again and checked',
      "plain: agents only stops this install's server and starts the same version again",
      // an update keeps the Kokoro voice:
      'kokoro: an update from an install with the add-on asks the new version for it',
      'kokoro: an update from an install with a request pending carries the request',
      'kokoro: an update from a version with Kokoro built in asks the new version for it',
      'kokoro: an update from an install with neither asks for nothing',
      'kokoro: decided while the new folder is built, from the install being updated',
    ]) {
      expect(out).toContain(`PASS  ${name}`);
    }
  }, 60000);

  it('the REAL probe skips a decoy on a lower port and finds the clarity-server', () => {
    expect(out).toMatch(new RegExp(`SELECTED ${realPort}\\b`));
    expect(out).not.toMatch(new RegExp(`SELECTED ${decoyPort}\\b`));
  });
});

// THE FINGERPRINT CHECK IS ONE FUNCTION IN TWO FILES. The installer runs
// on its own (irm | iex), so it cannot load the updater's copy; the two must
// stay the same, comment and all - with the package's download beside it.
describe('Assert-PackageFingerprint', () => {
  const copyIn = (file) => {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const m = text.match(/# --- the package's fingerprint -[\s\S]*?\nfunction Save-ChannelPackage \{[\s\S]*?\n\}\n/);
    return m ? m[0] : null;
  };
  it('is the same in install.ps1 and update-swap.ps1, with the package download beside it', () => {
    const inUpdater = copyIn(SCRIPT);
    expect(inUpdater).not.toBeNull();
    expect(inUpdater).toContain('function Assert-PackageFingerprint {');
    expect(copyIn(INSTALLER)).toBe(inUpdater);
  });
});

// EVERY DOWNLOAD SURVIVES A DROPPED CONNECTION: one function, in each
// script that downloads - the installer, the service setup and the updater each
// run on their own, so they cannot share a file. The copies must stay the same.
describe('Save-Download', () => {
  const SETUP = path.resolve(__dirname, '..', '..', '..', 'scripts', 'setup-service.ps1');
  const copyIn = (file) => {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const m = text.match(/# --- downloads that survive a dropped connection -[\s\S]*?\nfunction Save-Download \{[\s\S]*?\n\}\n/);
    return m ? m[0] : null;
  };
  it('is the same in install.ps1, setup-service.ps1 and update-swap.ps1', () => {
    const inUpdater = copyIn(SCRIPT);
    expect(inUpdater).not.toBeNull();
    expect(copyIn(INSTALLER)).toBe(inUpdater);
    expect(copyIn(SETUP)).toBe(inUpdater);
  });
});

// THE KOKORO REQUEST IS ONE FUNCTION IN TWO FILES: the installer's
// -WithKokoro and the updater both leave addons\kokoro.wanted, the same way.
describe('Request-KokoroVoice', () => {
  const copyIn = (file) => {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const m = text.match(/# --- the Kokoro voice is asked for -[\s\S]*?\nfunction Request-KokoroVoice \{[\s\S]*?\n\}\n/);
    return m ? m[0] : null;
  };
  it('is the same in install.ps1 and update-swap.ps1', () => {
    const inUpdater = copyIn(SCRIPT);
    expect(inUpdater).not.toBeNull();
    expect(copyIn(INSTALLER)).toBe(inUpdater);
  });
});
