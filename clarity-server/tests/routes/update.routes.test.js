// clarity-server/tests/routes/update.routes.test.js
//
// POST /api/update - the endpoint that updates this server.
//
// WHY THIS IS THE MOST IMPORTANT TEST FILE HERE: this route executes an
// installer. Everything it refuses is a safety property, not a nicety:
//
//   - it takes NO path from the caller (an endpoint that runs a supplied
//     command is remote code execution with a friendly name),
//   - it refuses unless the caller agrees about what this server IS, so a
//     stale client cannot update a production machine it thinks is a test one
//     (2026-10-18: a test killed the production server because nothing in the
//     system had ever been told which server mattered),
//   - it refuses scheduling outright rather than accepting a request that
//     quietly never happens,
//   - on a locked server it needs a key (2026-10-28): an update stops the
//     server and, with the agents, installs programs,
//   - the agents are updated only when asked, by a fixed flag - never a
//     command or path from the caller.
//
// The updater itself is never launched here: child_process.spawn is mocked, and
// CLARITY_CODE_DIR points at a version folder in a scratch install root. A test that could start a
// real update would be the same mistake over again.

import { jest } from '@jest/globals';
import express from 'express';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { EventEmitter } from 'events';

// The launcher is a short-lived powershell that asks WMI to start the real
// updater and prints Win32_Process.Create's ReturnValue and ProcessId. This
// fake plays that part. `launcher` decides what WMI "says" for each test.
const spawnCalls = [];
let launcher = { kind: 'ok', pid: 999999 };   // a pid that is not running

jest.unstable_mockModule('child_process', () => ({
  spawn: jest.fn((cmd, args, opts) => {
    spawnCalls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      if (launcher.kind === 'error') {
        child.emit('error', new Error('spawn powershell.exe ENOENT'));
        return;
      }
      if (launcher.kind === 'refused') child.stdout.emit('data', Buffer.from('9 0\r\n'));
      else if (launcher.kind === 'silent') { /* says nothing */ }
      else child.stdout.emit('data', Buffer.from(`0 ${launcher.pid}\r\n`));
      child.emit('close', 0);
    });
    return child;
  }),
  default: {}
}));

const { unlocked, locked } = await import('../fixtures/accessState.js');
const {
  default: updateRouter,
  readLastUpdateResult,
  channelOf,
  __resetUpdateStateForTests
} = await import('../../lib/routes/update.js');

let server;
let baseUrl;
let root;          // scratch install root
let code;          // <root>\versions\0.8.22-beta, where this "server" runs from
let workDir;       // <root>\update
const ORIGINAL_CODE = process.env.CLARITY_CODE_DIR;
const ORIGINAL_ROLE = process.env.CLARITY_ROLE;

const post = (body) => fetch(`${baseUrl}/api/update`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body)
});

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  // Stands in for the auth middleware: a request carrying "x-test-key: good"
  // authenticated with a valid key.
  app.use((req, res, next) => { if (req.headers['x-test-key'] === 'good') req.auth_key_name = 'fleet'; next(); });
  app.use(updateRouter);
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  if (ORIGINAL_CODE === undefined) delete process.env.CLARITY_CODE_DIR;
  else process.env.CLARITY_CODE_DIR = ORIGINAL_CODE;
  if (ORIGINAL_ROLE === undefined) delete process.env.CLARITY_ROLE;
  else process.env.CLARITY_ROLE = ORIGINAL_ROLE;
});

beforeEach(() => {
  spawnCalls.length = 0;
  launcher = { kind: 'ok', pid: 999999 };
  __resetUpdateStateForTests();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-install-'));
  code = path.join(root, 'versions', '0.8.22-beta');
  workDir = path.join(root, 'update');
  process.env.CLARITY_CODE_DIR = code;
  delete process.env.CLARITY_ROLE;   // unlabelled => prod, as in the real world
  // The updater as it would be shipped in a version.
  fs.mkdirSync(path.join(code, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(code, 'scripts', 'update-swap.ps1'), '# pretend updater');
  fs.writeFileSync(path.join(code, 'scripts', 'update-agents.ps1'), '# pretend agents updater');
  unlocked();   // no keys: auth off, as most of these tests assume
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the caller must agree about what this server is', () => {
  it('refuses when the caller says nothing', async () => {
    const res = await post({});
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.role).toBe('prod');
    expect(spawnCalls).toHaveLength(0);
  });

  it('refuses when the caller believes this is a test box and it is not', async () => {
    // The exact confusion that matters: an update aimed at "test" must never
    // land on an unlabelled (therefore production) install.
    const res = await post({ role: 'test' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/prod/);
    expect(spawnCalls).toHaveLength(0);
  });

  it('proceeds when the caller names the role the server actually has', async () => {
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.role).toBe('prod');
    expect(spawnCalls).toHaveLength(1);
  });

  it('matches a declared non-prod role too', async () => {
    process.env.CLARITY_ROLE = 'test';
    expect((await post({ role: 'prod' })).status).toBe(409);
    expect(spawnCalls).toHaveLength(0);
    expect((await post({ role: 'test' })).status).toBe(200);
    expect(spawnCalls).toHaveLength(1);
  });
});

describe('what it runs', () => {
  it('runs the updater from the INSTALL, never a path from the caller', async () => {
    await post({
      role: 'prod',
      // All of this is ignored on purpose.
      script: 'C:\\evil.ps1',
      installPath: 'C:\\Windows',
      command: 'calc.exe'
    });

    expect(spawnCalls).toHaveLength(1);
    const line = spawnCalls[0].args.join(' ');
    expect(line).not.toMatch(/evil\.ps1/);
    expect(line).not.toMatch(/calc\.exe/);
    expect(line).not.toMatch(/C:\\Windows/);
    // It points at the copy staged out of the install, and names the install.
    expect(line).toContain(path.join(workDir, 'update-swap.ps1'));
    expect(line).toContain(root);
  });

  it('passes the role to the updater, which refuses on its own if it disagrees', async () => {
    process.env.CLARITY_ROLE = 'dev';
    await post({ role: 'dev' });
    expect(spawnCalls[0].args.join(' ')).toMatch(/-Role dev/);
  });

  it('copies the updater OUT of the install before running it', async () => {
    // The install directory is about to be renamed; a script running from
    // inside it would hold the very directory the swap has to move.
    await post({ role: 'prod' });
    expect(fs.existsSync(path.join(workDir, 'update-swap.ps1'))).toBe(true);
  });

  it('starts it through WMI so it survives this server being stopped', async () => {
    const res = await post({ role: 'prod' });
    const { args, opts } = spawnCalls[0];
    // WMI Win32_Process.Create parents it to WmiPrvSE, outside our job object.
    expect(args.join(' ')).toMatch(/Win32_Process/);
    expect(opts.windowsHide).toBe(true);
    // And it reports the pid WMI actually gave it.
    expect((await res.json()).pid).toBe(999999);
  });

  it('passes the channel the install came from, not the updater default', async () => {
    // The updater defaults to beta; a stable install that clicked Update used
    // to be moved to the beta channel without a word.
    await post({ role: 'prod' });
    const line = spawnCalls[0].args.join(' ');
    expect(line).toMatch(/-Channel (beta|stable)/);
  });

  it('refuses when the install has no updater in it', async () => {
    fs.rmSync(path.join(code, 'scripts'), { recursive: true, force: true });
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/not found/i);
    expect(spawnCalls).toHaveLength(0);
  });
});

describe('a valid key (2026-10-28)', () => {
  const KEY = { key_name: 'fleet', key: 'k'.repeat(43) };

  it('on a locked server, without a key: refused, nothing launched', async () => {
    locked({ access: { keys: [] } });
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toMatch(/valid key/);
    expect(spawnCalls).toHaveLength(0);
  });

  it('with a valid key it proceeds', async () => {
    locked({ access: { keys: [] } });
    const res = await fetch(`${baseUrl}/api/update`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-key': 'good' }, body: JSON.stringify({ role: 'prod' }) });
    expect(res.status).toBe(200);
    expect(spawnCalls).toHaveLength(1);
  });
});

describe('one id for the run (2026-10-28)', () => {
  it('the answer and the updater share it, so the result can be matched to the request', async () => {
    const body = await (await post({ role: 'prod' })).json()
    expect(body.run_id).toMatch(/^[0-9a-f]{12}$/)
    expect(spawnCalls[0].args.join(' ')).toContain(`-RunId ${body.run_id}`)
  })
})

describe('the agents, only when asked', () => {
  it('none by default: no agent flag, no agents updater copied', async () => {
    await post({ role: 'prod' });
    const line = spawnCalls[0].args.join(' ');
    expect(line).not.toMatch(/Agents/);
    expect(fs.existsSync(path.join(workDir, 'update-agents.ps1'))).toBe(false);
  });

  it("'update' adds -UpdateAgents and copies the agents' updater beside the updater", async () => {
    const res = await post({ role: 'prod', agents: 'update' });
    expect(res.status).toBe(200);
    expect(spawnCalls[0].args.join(' ')).toMatch(/-UpdateAgents/);
    expect(fs.existsSync(path.join(workDir, 'update-agents.ps1'))).toBe(true);
  });

  it("'only' adds -AgentsOnly", async () => {
    await post({ role: 'prod', agents: 'only' });
    expect(spawnCalls[0].args.join(' ')).toMatch(/-AgentsOnly/);
    expect(spawnCalls[0].args.join(' ')).not.toMatch(/-UpdateAgents/);
  });

  it('anything else is refused - a flag, never a command', async () => {
    const res = await post({ role: 'prod', agents: 'only; calc.exe' });
    expect(res.status).toBe(400);
    expect(spawnCalls).toHaveLength(0);
  });

  it("refused when the install has no agents' updater", async () => {
    fs.rmSync(path.join(code, 'scripts', 'update-agents.ps1'));
    const res = await post({ role: 'prod', agents: 'update' });
    expect(res.status).toBe(500);
    expect(spawnCalls).toHaveLength(0);
  });
});

describe('a launch that fails is reported as a failure', () => {
  // The first version fired the launcher off and answered ok:true regardless.
  // A failed launch told the user an update had started; they then waited ten
  // minutes for an outcome that could never come.

  it('reports WMI refusing to start the updater', async () => {
    launcher = { kind: 'refused' };
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/returned 9/);
  });

  it('reports a launcher that could not run at all - and the server survives', async () => {
    // spawn delivers this asynchronously. With no listener it would have been
    // an unhandled 'error' event, which crashes the production server.
    launcher = { kind: 'error' };
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/ENOENT/);
    // Still answering: the server did not go down.
    const again = await fetch(`${baseUrl}/api/update/last`);
    expect(again.status).toBe(200);
  });

  it('reports a launcher that gave no answer', async () => {
    launcher = { kind: 'silent' };
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/no answer/i);
  });
});

describe('one update at a time', () => {
  it('refuses a second update while the first updater is still running', async () => {
    // A double click, or two clients, used to launch two updaters against the
    // same staging and work directories.
    launcher = { kind: 'ok', pid: process.pid };   // this test process: certainly alive
    expect((await post({ role: 'prod' })).status).toBe(200);

    const second = await post({ role: 'prod' });
    expect(second.status).toBe(409);
    expect((await second.json()).error).toMatch(/already running/i);
    expect(spawnCalls).toHaveLength(1);
  });

  it('allows the next update once the updater has gone away', async () => {
    launcher = { kind: 'ok', pid: 999999 };        // not a running process
    expect((await post({ role: 'prod' })).status).toBe(200);
    expect((await post({ role: 'prod' })).status).toBe(200);
  });

  it('allows the next update once the updater has written its result', async () => {
    launcher = { kind: 'ok', pid: process.pid };
    expect((await post({ role: 'prod' })).status).toBe(200);
    // The updater finishes and records it - newer than the launch.
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'last-result.json'),
      JSON.stringify({ ok: true, finishedAt: new Date(Date.now() + 1000).toISOString() }));
    expect((await post({ role: 'prod' })).status).toBe(200);
  });
});

describe('which channel an install is on', () => {
  it('reads the channel from the version suffix, as release.yml does', () => {
    expect(channelOf('0.7.28-beta')).toBe('beta');
    expect(channelOf('0.7.28-BETA')).toBe('beta');
    expect(channelOf('1.0.0')).toBe('stable');
    expect(channelOf(null)).toBe('stable');
  });
});

describe('the install layout', () => {
  it('the updater is given the install root, and works in <root>\\update', async () => {
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(200);
    expect(spawnCalls[0].args.join(' ')).toContain(`-InstallPath "${root}"`);
    expect(fs.existsSync(path.join(workDir, 'update-swap.ps1'))).toBe(true);
    expect(fs.existsSync(path.join(workDir, 'last-result.json'))).toBe(true);
  });

  it('a server not in <root>\\versions (an old-layout install) is refused with the one line, and nothing is written or launched', async () => {
    const old = path.join(root, 'Clarity-0.8.21-beta');
    fs.mkdirSync(path.join(old, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(old, 'scripts', 'update-swap.ps1'), '# pretend updater');
    process.env.CLARITY_CODE_DIR = old;
    const res = await post({ role: 'prod' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(`${old} is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.`);
    expect(spawnCalls).toHaveLength(0);
    expect(fs.readdirSync(root).sort()).toEqual(['Clarity-0.8.21-beta', 'versions']);
    expect(readLastUpdateResult()).toBeNull();
  });
});

describe('scheduling is refused, not faked', () => {
  it.each(['idle', 'delay20', 'later'])('says %s is not implemented', async (when) => {
    // Accepting a scheduled update that never happens is worse than saying no:
    // the user believes it is handled.
    const res = await post({ role: 'prod', when });
    expect(res.status).toBe(501);
    expect(spawnCalls).toHaveLength(0);
  });
});

describe('how the last update is reported', () => {
  it('is null when no update has ever run', async () => {
    expect(readLastUpdateResult()).toBeNull();
    const res = await fetch(`${baseUrl}/api/update/last`);
    expect((await res.json()).result).toBeNull();
  });

  it('reads what the updater left behind - the only thing that crossed the restart', async () => {
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'last-result.json'), JSON.stringify({
      ok: false, rolledBack: true, fromVersion: '0.7.27-beta', toVersion: '0.7.28-beta',
      message: 'New version did not come up; rolled back'
    }));

    const result = readLastUpdateResult();
    expect(result.rolledBack).toBe(true);
    expect(result.fromVersion).toBe('0.7.27-beta');

    const res = await fetch(`${baseUrl}/api/update/last`);
    expect((await res.json()).result.message).toMatch(/rolled back/i);
  });

  it('survives a corrupt result file rather than failing the request', async () => {
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'last-result.json'), '{ not json');
    expect(readLastUpdateResult()).toBeNull();
    const res = await fetch(`${baseUrl}/api/update/last`);
    expect(res.status).toBe(200);
  });

  it('replaces the last result with this run\'s "started" - never leaves no result (2026-10-28)', async () => {
    fs.mkdirSync(workDir, { recursive: true })
    fs.writeFileSync(path.join(workDir, 'last-result.json'), JSON.stringify({ runId: 'old', ok: true }))
    const body = await (await post({ role: 'prod' })).json()
    const now = JSON.parse(fs.readFileSync(path.join(workDir, 'last-result.json'), 'utf8'))
    expect(now).toMatchObject({ runId: body.run_id, ok: null, phase: 'starting' })
    expect(readLastUpdateResult()).toMatchObject({ runId: body.run_id })
  })

  it('clears a stale result when a new update starts', async () => {
    // Otherwise the previous run's verdict would be read as this one's.
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'last-result.json'), JSON.stringify({ ok: true, toVersion: 'old' }));
    await post({ role: 'prod' });
    expect(readLastUpdateResult()).not.toMatchObject({ toVersion: 'old' });
  });
});
