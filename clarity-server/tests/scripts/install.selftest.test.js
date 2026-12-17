// clarity-server/tests/scripts/install.selftest.test.js
//
// RUNS install.ps1's OWN SELF-TEST, so `npm run verify` covers the installer.
//
// WHY: an install is one root folder, with each version in
// <root>\versions and <root>\current a junction to the one in use. The installer
// has to build that layout on a fresh install, refuse an install in the old
// layout, and point <root>\current at a version only once that version is whole.
// The installer runs on whatever Windows a machine has, so this is checked on
// real junctions. An install already there is updated: there is no reinstall.

import { describe, it, expect, beforeAll } from '@jest/globals';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { windowsPowerShellEnv } from '../fixtures/windowsPowerShell.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '..', '..', '..', 'install.ps1');

const maybe = process.platform === 'win32' ? describe : describe.skip;

function runSelfTest() {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-SelfTest'],
      { windowsHide: true, env: windowsPowerShellEnv() });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    child.on('close', (code) => resolve({ code, out }));
  });
}

// The self-test runs ONCE per file and each test reads its result. A slow
// machine or a CI runner can take minutes over it, so it has 180 s.
const SELFTEST_LIMIT_MS = 180000;

maybe('install.ps1 -SelfTest', () => {
  let code;
  let out;
  beforeAll(async () => {
    ({ code, out } = await runSelfTest());
  }, SELFTEST_LIMIT_MS);

  it('passes every check of the install layout and removal logic', () => {
    expect(out.split(/\r?\n/).filter(l => l.startsWith('FAIL'))).toEqual([]);
    expect(out).toMatch(/SELFTEST PASS/);
    expect(code).toBe(0);
  });

  it('keeps the checks that matter', () => {
    for (const name of [
      'root: a new folder, <root>\\current and <root>\\versions\\<version> all give the root',
      'root: an old-layout install (a real folder, its junction, its version folder) is refused with the one line',
      'root: a drive, a versions folder or a projects folder cannot be a root',
      'root: updating an old-layout install is refused, and nothing in it is written',
      'a fresh install: <root>\\current is a junction to <root>\\versions\\<version>',
      'an installed root is found from current and from its version folder',
      'pointing current at another version replaces only the link',
      // a package is installed only if it is the one published:
      'fingerprint: a download that matches its published fingerprint is installed',
      'fingerprint: a mismatch refuses, deletes the zip and leaves the install untouched',
      'fingerprint: a download with no published fingerprint is refused and deleted',
      'fingerprint: a local package with a wrong -PackageSha256 is refused',
      'fingerprint: a local package with no -PackageSha256 is installed as given',
      // 2026-12-06 - install.ps1 -Update -Port 3001 never told the updater the port:
      'update: a -Port given is passed to the updater',
      "update: no -Port given, none is passed - its default is not this install's port",
      "service: an .env already there that says dev records dev's service, unless -ServiceName names one",
      // 2026-11-21 - machine.env can hold a token (review H2):
      'machine settings: in a folder that was already there, the file itself is readable only by this account, administrators and SYSTEM',
      'machine settings: the stand-in for a failing icacls is in place',
      'machine settings: when who can read it cannot be limited, it is deleted, nothing is written, and it says so',
      // 2026-11-21 - a dev service killed production on 3001:
      'start-servers.bat kills nothing by port: only its own earlier server, through scripts\\server-ports.ps1',
      // 2026-11-21 - the first run is the install's own, not the shell's:
      'name: with -Role dev the default is still the computer\'s name: the page adds the role',
      'id: a new id is made from the name',
      'id: two installs with one name get different ids',
      'first run: the port is written, whatever the port',
      'first run: the id is new, never the shell\'s',
      'first run: an .env already there keeps its id; locked replaces its access line; the rest is added',
      'first run: the server is started with none of the shell\'s Clarity settings',
      'first run: the shell gets its own settings back',
      // review H3 - a fresh install is a new server:
      'access file: an install given the id the file belongs to keeps it, and says so',
      "access file: a new id moves an earlier server's keys and members aside, and says where",
      'access file: the new server starts locked, with no devices, under its own id',
      "access file: any earlier server's file is moved aside, even one with no devices",
      'access file: one that names no server is not kept, even for a -ServerId',
      // A laptop, rc30 (2026-12-06) - the test server's step 2 file was overwritten, not moved aside:
      "access file: a server's step 2 file (devices in its set, no keys) is moved aside whole, never overwritten, and where it went is in the install log",
      'access file: one that cannot be read is moved aside too, never lost',
      'access file: the move aside goes to the install log only - the installer says only [*] lines',
      // 2026-11-21 - one service per install, named in its .env:
      "service: a fresh install records its role's service name",
      "service: -ServiceName is recorded as given",
      "service: a -ServiceName Windows would not take is refused",
      "service: an .env that already names its service keeps it",
      // 2026-11-21 - the machine's settings file:
      "machine settings: it lives in ProgramData, outside every install",
      "machine settings: made from the current service's environment, this install's first",
      "machine settings: the environment is in it, a # value quoted to read back whole",
      "machine settings: a server's own settings are never written to it",
      "machine settings: its folder is readable only by this account, administrators and SYSTEM",
      "machine settings: one already there is kept exactly as it is",
      "machine settings: with no service, an empty file that says what goes in it",
      // 2026-11-21 - an .env already at the root, and its server's access file:
      ".env already there: a port that is not the .env's is refused, before anything changes",
      ".env already there: the server keeps its id, port, name, access line and settings; its service is added",
      ".env already there: its access file stays - the lock, its paired devices and its set",
      ".env already there: a server that was unlocked, with its own access file, stays unlocked",
      ".env already there: started on another port than its .env's, the first run refuses and writes nothing",
      // Laptop over a train: a dropped download, then pairing steps for a server not running:
      'download: a dropped connection carries on from where it stopped (HTTP Range), and the file is whole',
      'download: a finished file that matches is used as it is: nothing is downloaded again',
      'download: from a server without Range it starts again, and still finishes',
      'download: one that keeps dropping fails after its tries, says why, and keeps what it saved',
      'download: the next run carries on from what the last one kept',
      // 2026-12-13 - the Root Session ran Claude Code on installs without it:
      'root session: one agent - no question, and that agent is written',
      'root session: several with -Yes - the default, the first of claude, codex, copilot, grok, without asking',
      'root session: several - asked one agent at a time as a yes or no, and Enter is yes',
      'root session: no to all but the last picks the last, without asking about it',
      'root session: what was chosen is said, and that it can be changed later',
      'root session: -RootAgent picks it, without asking',
      'root session: -RootAgent this install does not have is refused in one line, before anything changes',
      'root session: a projects.json already there is left as it is, and nothing is asked',
      'root session: no agents (-InstallAgents none, -NoSetup) - nothing is asked or written',
      'download: an answer that it is not there is final: asked once, not tried again',
      'not finished: a service setup that failed says how to carry on, in an administrator terminal',
      'not finished: nothing about running or pairing is said after it',
      'not finished: one line - it did not finish, the exact command, and downloads are kept',
      'not finished: the installer again is the same file with the same options',
      'not finished: run through irm | iex, the installer again is the one-line install',
      'not finished: the installer stops at that line - the page and the closing lines come only after a finished first run',
      // A laptop, rc30 (2026-12-06) - -NoSetup, the sign-in check, and <root>\update:
      '-NoSetup: the .env and the access file are written, and nothing is started (no process, no service)',
      "-NoSetup: the first run's settings come before it stops, and the page after",
      // the sign-ins first, then the page:
      'first page: the sign-ins first, then the page, with its pairing link made then',
      'first page: a sign-in that fails never ends the installer - that agent is named as still to sign in',
      'agents: none installed - none found, and the sign-in check says yes without running anything',
      'agents: Claude in ~\\.local\\bin, not on PATH, is found by its full path, as update-agents.ps1 finds it',
      'agents: Grok in ~\\.grok\\bin and an npm agent in %APPDATA%\\npm are found by their full paths',
      'agents: CLAUDE_CMD_PATH comes first, as for Clarity',
      'agents: a program that will not run - the sign-in check says yes, and never ends the installer',
      'agents: every agent is run by the path found, never by name',
      "update folder: made by whatever first uses it - the installer's agents and updates, and update-swap.ps1",
      // Brett, 2026-12-01 - a fresh install asks about the Kokoro voice, default yes:
      'kokoro: the notice first, then the question, and Enter is yes',
      'kokoro: the notice is the approved wording',
      'kokoro: n is no',
      'kokoro: a run that cannot ask takes yes, and shows the notice',
      'kokoro: -NoKokoro is no, without asking',
      'kokoro: -WithKokoro is yes, without asking, and shows the notice',
      'kokoro: an update never asks - asked only on the fresh-install path, after an install already here has gone its own way',
      // the questions first, the quiet run, the agents, the update list, the closing lines:
      'questions: asked first, in order, then the quiet run in its stages',
      'questions: Enter is the default, n is no, yes is yes, anything else is no; Default is yes or Default is no says the default',
      'questions: a run that cannot ask (-Yes, no console) takes each default without asking',
      'agents: those installed are named in one line and not asked',
      "agents: one question each, naming its maker's terms, default no",
      "agents: a run that cannot ask (-Yes) takes the default, no, and still says each maker's terms",
      // Brett, 2026-12-15 - nothing he didn't pick, and never no agent at all:
      'agents: none picked says so and asks the questions again, until one is picked',
      'agents: one already installed is enough - none picked is fine, and nothing is asked again',
      'agents: a run that cannot ask, with none picked, gets nothing to install (the installer stops)',
      'agents: with none picked, the install stops before anything changes',
      'agents: -NoSetup and -InstallAgents none add no agents, and the install goes on',
      'agents: none picked and no one to ask stops the install',
      'agents: one already installed and none picked goes on, even with no one to ask',
      // A new Windows computer, and the one-line install (irm | iex):
      "packages: the package carries the server's packages - the install runs no npm",
      'node: a winget that could not install Node.js says so, not "not on PATH yet"',
      'irm | iex: a run that stops says why, keeps the window open, and leaves its settings as they were',
      'irm | iex: the whole installer runs in a block of its own, and nothing outside Stop-Installer exits',
      'success: a finished install ends with a party popper and Success! Clarity is installed.',
      // Brett, 2026-12-15 - the page opens only when the Root Session can answer:
      'root agent: signed in already - ready, nothing asked',
      'root agent: not signed in - not ready, and its sign-in is not offered again (it was offered once, with the others)',
      'sign-in: in its own window, said first, with how to skip it',
      'sign-in: Escape or Ctrl+C here ends it, by the id it was started as, and it is not offered again',
      'sign-in: its window closed without signing in - nothing to end, named as still to sign in, not offered again',
      'sign-in: finished in its window - signed in, nothing skipped',
      'sign-in: a window that closes ends the wait; ending one ends what it started too',
      'root agent: no one to ask - not signed in, nothing asked or run',
      'root agent: its program is not installed - not installed, nothing asked',
      'root agent: not signed in says which agent, its sign-in command, and how to open Clarity after',
      'root agent: the one this install wrote, else the one projects.json names for root-session, else none',
      'root agent: checked after the sign-ins and before the page; when it cannot answer, no page and no success line',
      // Issue #57 - start and stop at the top of the install, in the background:
      "top of the install: start-clarity.bat and stop-clarity.bat run current's start-servers.bat, to start and to stop",
      'top of the install: written when current is pointed at a version, and the installer names start-clarity.bat',
      'start-servers.bat: started by a person it runs in the background (start-background.ps1); stop stops it through server-ports.ps1 -Stop',
      'top of the install: an update writes them too, after current points at the new version',
      "success: the last line of a finished install, after the closing lines and after -NoSetup's line",
      'agents: Codex is the bridge Clarity runs and the CLI that signs in; each signs in with its own command',
      // An install review: a headless fresh install names its agents and never opens a browser:
      'agents: -InstallAgents names them - those not yet installed are installed, none is asked, each still says its terms',
      'agents: -InstallAgents none (with -Yes) installs none, and says nothing about them',
      'agents: -InstallAgents takes the update-agents names too, a list or spaces, any case',
      'agents: -InstallAgents with any other name is refused, before anything changes',
      'agents: -InstallAgents is read on the fresh-install path only, before the first question',
      'first page: no desktop means session 0 or not UserInteractive',
      'first page: no one to see it (no desktop, ssh, a service) - the link is printed, no browser opened',
      'first page: on a desktop someone sees it is opened, and -PrintLink still prints',
      'update: lists Clarity from -> to, each installed agent and Git, and asks once',
      'update: yes to all updates Git, then Clarity with the chosen agents',
      'update: No asks each one, and only the ones said yes to are updated',
      'update: nothing chosen changes nothing, and says so',
      'closing: the three lines, as approved',
      'closing: the agents still to sign in, then how to start at sign-in',
      'sign-in: no window (conhost --headless), the version in use, as the service starts it',
      'sign-in: no administrator needed - a task for this account at its sign-in',
      'found: an install in the new layout is found from the places looked in',
      'found: one in the old layout is refused with the one line',
      'found: none in an empty folder',
      'found: an install that never finished (no .env) is not one to update - it is installed again, where it is',
      'found: -Update on an install that never finished runs the install there, asking nothing - not the updater',
      // Brett, 2026-12-06 - where the installer looks, a new server warned about, no -Reinstall:
      'found: -InstallPath given is the one place looked in',
      'found: run from <root>\\current\\install.ps1, the place is <root>',
      'found: otherwise C:\\Clarity - run through irm | iex, or from a folder that is not an install',
      "replace: an earlier server's access file on the port is a new server; none, or the server's own (its .env's id or -ServerId), is not",
      'replace: asked in the approved words, Default is no, and Enter is No',
      'replace: y goes on with a new server',
      "replace: -Yes goes on without asking, and says the warning's first two sentences as one line",
      'replace: a run that cannot ask says the question and stops',
      'replace: asked before anything changes - No says Nothing was changed and stops',
      'no -Reinstall: an install already here is updated, and an update repairs it',
    ]) {
      expect(out).toContain(`PASS  ${name}`);
    }
  });
});
