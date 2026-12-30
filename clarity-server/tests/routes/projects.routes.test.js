// clarity-server/tests/routes/projects.routes.test.js
// First route-level tests for lib/routes/projects.js (docs/research/007 H2: C-2 + R-1).
//
// Fences, in priority order:
//   1. The DELETE ?deleteFiles=true path-traversal guard — the only destructive
//      filesystem REST endpoint in the server (rm -rf guarded by string compare).
//   2. GET /api/projects response shape.
//   3. Create / delete happy paths + error acks; reload as the update path.
//   4. R-1 bug fix: fatal config errors THROW (ProjectConfigError) instead of
//      process.exit — runtime reload acks a 500 and keeps the old store; only
//      the entry point (lib/server.js auto-start) converts
//      error.exitCode to a process exit code (spawn tests pin code 11 + message).
//
// Plain http harness + global fetch (supertest is not a dependency of this package).

import express from 'express';
import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

import projectsRouter, {
  projectStore,
  loadProjectsFromConfig,
  setProjectSessionStopper,
  ProjectConfigError
} from '../../lib/routes/projects.js';
import { ExitCode } from '../../lib/exitCodes.js';
import { initSessionRecord, recordSessionStarted, recordSessionEnded, stoppedSession } from '../../lib/sessionRecord.js';
import { readPicture, recordPictures, takePictures } from '../../lib/pictures.js';
import { initSenders, recordSentBy } from '../../lib/sentBy.js';
import { loadPlugins, PLUGIN_API_VERSION } from '../../lib/plugins.js';
import { __resetCatalogCachesForTests, whenLiveQueriesSettled } from '../../lib/modelCatalog/index.js';

// WHAT THE AGENTS OFFER, in these tests. No list is built in (2026-11-21): a
// model is one the agent on this machine answered with, so the answer is given
// here rather than asked of whatever the machine running the suite has.
const PLAIN_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const AGENTS_OFFER = {
  claude: async () => ({
    models: ['claude-opus-5', 'claude-sonnet-5-5'],
    default_model: 'claude-opus-5',
    efforts: { 'claude-opus-5': [...PLAIN_EFFORTS, 'ultracode'], 'claude-sonnet-5-5': PLAIN_EFFORTS }
  })
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- harness ----------

let server;
let baseUrl;
let parentDir; // temp parent: holds rootDir + sibling dirs for traversal tests
let rootDir;   // the PROJECTS_ROOT under test
const ORIGINAL_PROJECTS_ROOT = process.env.PROJECTS_ROOT;

function writeProjectsJson(projects, { bom = false, raw = null } = {}) {
  const body = raw !== null ? raw : JSON.stringify({ version: '1.0', projects }, null, 2);
  fs.writeFileSync(path.join(rootDir, 'projects.json'), (bom ? String.fromCharCode(0xFEFF) : '') + body, 'utf-8');
}

function makeProjectDir(name) {
  const dir = path.join(rootDir, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function api(method, route, body) {
  // A FRESH CONNECTION EVERY TIME. fetch keeps one open between requests and the server closes an
  // idle one after a few seconds; this file has slow tests (they start real processes), so the
  // next request could land on a connection already closed - "fetch failed / read ECONNRESET" on
  // whichever test came first after a slow one (seen at 'switches the agent', about half the full runs).
  const res = await fetch(baseUrl + route, {
    method,
    headers: { connection: 'close', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(projectsRouter);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
  parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-projects-route-'));
  rootDir = path.join(parentDir, 'root');
  fs.mkdirSync(rootDir);
  process.env.PROJECTS_ROOT = rootDir;
  __resetCatalogCachesForTests(AGENTS_OFFER);
  await whenLiveQueriesSettled();
});

afterEach(() => {
  if (ORIGINAL_PROJECTS_ROOT === undefined) delete process.env.PROJECTS_ROOT;
  else process.env.PROJECTS_ROOT = ORIGINAL_PROJECTS_ROOT;
  fs.rmSync(parentDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  __resetCatalogCachesForTests();
});

// ---------- 1. DELETE traversal guard (destructive endpoint — test FIRST) ----------

describe('DELETE /api/projects/:id — path traversal guard', () => {
  test('refuses deleteFiles when working_dir escapes PROJECTS_ROOT and leaves the directory intact', async () => {
    const victim = path.join(parentDir, 'victim');
    fs.mkdirSync(victim);
    fs.writeFileSync(path.join(victim, 'keep.txt'), 'do not delete');
    writeProjectsJson([{ project_id: 'escapee', name: 'Escapee', relative_path: '../victim' }]);
    loadProjectsFromConfig();
    // sanity: the loader flags the escape but keeps the entry (with the outside working_dir)
    expect(projectStore.escapee.has_error).toBe(true);

    const { status, body } = await api('DELETE', '/api/projects/escapee?deleteFiles=true');
    expect(status).toBe(400);
    expect(body).toEqual({
      success: false,
      error: 'security_error',
      message: 'Cannot delete: project directory is outside root folder'
    });
    expect(fs.existsSync(path.join(victim, 'keep.txt'))).toBe(true);
  });

  test('refuses deleteFiles when working_dir IS the root folder', async () => {
    writeProjectsJson([{ project_id: 'rooty', name: 'Rooty', relative_path: '.' }]);
    loadProjectsFromConfig();

    const { status, body } = await api('DELETE', '/api/projects/rooty?deleteFiles=true');
    expect(status).toBe(400);
    expect(body.error).toBe('validation_error');
    expect(body.message).toBe('Cannot delete the root directory');
    expect(fs.existsSync(rootDir)).toBe(true);
  });
});

// ---------- 2. GET shape ----------

describe('GET /api/projects', () => {
  test('returns success envelope with server identity and loaded projects', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    const { status, body } = await api('GET', '/api/projects');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(typeof body.server_id).toBe('string');
    expect(body.server_id.length).toBeGreaterThan(0);
    expect(typeof body.server_name).toBe('string');
    expect(Array.isArray(body.projects)).toBe(true);
    expect(new Date(body.timestamp).toString()).not.toBe('Invalid Date');

    const alpha = body.projects.find((p) => p.project_id === 'alpha');
    expect(alpha).toMatchObject({
      project_id: 'alpha',
      name: 'Alpha',
      working_dir: path.normalize(path.join(rootDir, 'alpha')),
      session_type: 'claude',
      relative_path: 'alpha',
      has_error: false,
      error_message: null,
      git_branch: null,
      git_repo: null,
      chrome: false
    });
  });

  test('GET /api/projects/:id returns the project, and a clean 404 ack for unknown ids', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    const ok = await api('GET', '/api/projects/alpha');
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
    expect(ok.body.project.project_id).toBe('alpha');

    const missing = await api('GET', '/api/projects/nope');
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ success: false, error: 'Project nope not found' });
  });

  test('plugin settings stay on the server: the page is never sent them', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha', plugins: { 'some-plugin': { device: 'box-1' } } }]);
    loadProjectsFromConfig();
    expect(projectStore.alpha.plugins).toEqual({ 'some-plugin': { device: 'box-1' } });

    const list = await api('GET', '/api/projects');
    expect(list.body.projects.find(p => p.project_id === 'alpha')).not.toHaveProperty('plugins');
    const one = await api('GET', '/api/projects/alpha');
    expect(one.body.project).not.toHaveProperty('plugins');
    const reloaded = await api('POST', '/api/reload-projects');
    expect(reloaded.body.projects.find(p => p.project_id === 'alpha')).not.toHaveProperty('plugins');
  });

  test("a project whose plugin settings do not fit the plugin's schema gets a launch_error; the page gets capabilities", async () => {
    const pluginDir = path.join(parentDir, 'schema-plugin');
    fs.mkdirSync(pluginDir);
    fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.writeFileSync(path.join(pluginDir, 'index.js'), `export default {
      apiVersion: ${PLUGIN_API_VERSION}, id: 'test-schema', displayName: 'Test schema',
      capabilities: { questions: true },
      projectSettings: { device: { type: 'string', required: true }, mode: { type: 'enum', values: ['a', 'b'], default: 'a' } },
      createConnector(ctx) { return { createClient() { return new ctx.ACPClient(); } }; },
    };`);
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await loadPlugins({ paths: [pluginDir], builtins: [] });
      for (const name of ['good', 'missing', 'wrong']) makeProjectDir(name);
      writeProjectsJson([
        { project_id: 'good', name: 'Good', relative_path: 'good', session_type: 'test-schema', plugins: { 'test-schema': { device: 'box-1' } } },
        { project_id: 'missing', name: 'Missing', relative_path: 'missing', session_type: 'test-schema' },
        { project_id: 'wrong', name: 'Wrong', relative_path: 'wrong', session_type: 'test-schema', plugins: { 'test-schema': { device: 'box-1', mode: 'c' } } },
      ]);
      loadProjectsFromConfig();
      expect(projectStore.good.launch_error).toBeNull();
      expect(projectStore.missing.launch_error).toBe('plugins.test-schema.device is required');
      expect(projectStore.wrong.launch_error).toBe('plugins.test-schema.mode must be one of "a", "b"');

      const { body } = await api('GET', '/api/projects');
      expect(body.session_types).toContainEqual(expect.objectContaining({ id: 'test-schema', capabilities: expect.objectContaining({ questions: true, cancel: true }) }));
      expect(body.session_capabilities['test-schema']).toMatchObject({ questions: true });
      expect(body.session_capabilities.copilot).toMatchObject({ model_change: true });
    } finally {
      await loadPlugins({ paths: [], builtins: [] });
      log.mockRestore();
      warn.mockRestore();
    }
  });

  test("a project whose agent's plugin is not loaded is kept, with a launch_error saying so", async () => {
    makeProjectDir('alpha');
    makeProjectDir('beta');
    writeProjectsJson([
      { project_id: 'alpha', name: 'Alpha', relative_path: 'alpha', session_type: 'example-plugin' },
      { project_id: 'beta', name: 'Beta', relative_path: 'beta', session_type: 'copilot' },
    ]);
    loadProjectsFromConfig();
    expect(projectStore.alpha.launch_error).toBe('needs the "example-plugin" plugin, which is not loaded');
    expect(projectStore.beta.launch_error).toBeNull();

    const list = await api('GET', '/api/projects');
    expect(list.body.projects.find(p => p.project_id === 'alpha')).toMatchObject({
      session_type: 'example-plugin', launch_error: expect.stringContaining('not loaded')
    });
  });
});

// ---------- 3a. Create ----------

describe('stop_after_idle_minutes (#108)', () => {
  test('read from projects.json, set and cleared through PATCH, and refused when not a number', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha', stop_after_idle_minutes: 30 }]);
    loadProjectsFromConfig();
    const idleOf = async () => (await api('GET', '/api/projects')).body.projects.find(p => p.project_id === 'alpha').stop_after_idle_minutes;
    expect(await idleOf()).toBe(30);

    expect((await api('PATCH', '/api/projects/alpha', { stop_after_idle_minutes: 0 })).status).toBe(200);
    expect(await idleOf()).toBe(0);
    expect((await api('PATCH', '/api/projects/alpha', { stop_after_idle_minutes: null })).status).toBe(200);
    expect(await idleOf()).toBe(null);
    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8')).projects[0];
    expect('stop_after_idle_minutes' in onDisk).toBe(false);

    const bad = await api('PATCH', '/api/projects/alpha', { stop_after_idle_minutes: 'soon' });
    expect(bad.status).toBe(400);
  });
});

describe('archive and restore (#110)', () => {
  test('archive keeps folder and settings off the list; restore brings it back as it was; found by name', async () => {
    makeProjectDir('recipe-book');
    makeProjectDir('photo-sorter');
    fs.writeFileSync(path.join(rootDir, 'photo-sorter', 'notes.txt'), 'kept');
    writeProjectsJson([
      { project_id: 'recipe-book', name: 'Recipe Book', relative_path: 'recipe-book' },
      { project_id: 'photo-sorter', name: 'Photo Sorter', relative_path: 'photo-sorter', model: 'claude-sonnet-5-5', effort: 'high', group_with: 'recipe-book' }
    ]);
    loadProjectsFromConfig();
    const listed = async () => (await api('GET', '/api/projects')).body.projects.map(p => p.project_id).sort();

    // A lead with its group stays: its projects first.
    expect((await api('POST', '/api/projects/recipe-book/archive')).status).toBe(409);

    expect((await api('POST', '/api/projects/photo-sorter/archive')).status).toBe(200);
    expect(await listed()).toEqual(['recipe-book']);
    expect(fs.readFileSync(path.join(rootDir, 'photo-sorter', 'notes.txt'), 'utf-8')).toBe('kept');
    const found = await api('GET', '/api/archived-projects?name=photo');
    expect(found.body.projects.map(p => [p.project_id, p.model, p.effort, p.group_with])).toEqual([['photo-sorter', 'claude-sonnet-5-5', 'high', 'recipe-book']]);
    expect((await api('GET', '/api/archived-projects?name=garden')).body.projects).toEqual([]);

    const back = await api('POST', '/api/projects/photo-sorter/restore');
    expect(back.status).toBe(200);
    expect(back.body.project).toMatchObject({ project_id: 'photo-sorter', model: 'claude-sonnet-5-5', effort: 'high', group_with: 'recipe-book' });
    expect(await listed()).toEqual(['photo-sorter', 'recipe-book']);
    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.archived).toBeUndefined();
    expect('archived_at' in onDisk.projects.find(p => p.project_id === 'photo-sorter')).toBe(false);

    expect((await api('POST', '/api/projects/photo-sorter/restore')).status).toBe(409);   // on the list already
    expect((await api('POST', '/api/projects/no-such/restore')).status).toBe(404);
  });

  // Review 2026-12-23: two projects may share a folder. Archiving one must not
  // stop the other's session, so archive stops by project, not by folder.
  test('archive stops only its own session, not another project in the same folder', async () => {
    makeProjectDir('shared');
    writeProjectsJson([
      { project_id: 'recipe-book', name: 'Recipe Book', relative_path: 'shared' },
      { project_id: 'photo-sorter', name: 'Photo Sorter', relative_path: 'shared', continue: false }
    ]);
    loadProjectsFromConfig();
    const asked = [];
    setProjectSessionStopper((match) => { asked.push(match); return 1; });
    try {
      expect((await api('POST', '/api/projects/photo-sorter/archive')).status).toBe(200);
    } finally { setProjectSessionStopper(null); }
    expect(asked).toEqual([{ project_id: 'photo-sorter' }]);
  });

  // Review 2026-12-23: a removed project's stopped session is forgotten, so the
  // record does not grow forever; an archived one is kept, so it can come back.
  test('remove forgets the project\'s stopped session; archive keeps it', async () => {
    makeProjectDir('recipe-book');
    makeProjectDir('photo-sorter');
    writeProjectsJson([
      { project_id: 'recipe-book', name: 'Recipe Book', relative_path: 'recipe-book' },
      { project_id: 'photo-sorter', name: 'Photo Sorter', relative_path: 'photo-sorter' }
    ]);
    loadProjectsFromConfig();
    initSessionRecord({ file: null });
    for (const [p, id] of [['recipe-book', 'r1'], ['photo-sorter', 'p1']]) {
      recordSessionStarted({ project_id: `home-server:${p}`, agent: 'copilot', session_id: id });
      recordSessionEnded({ session_id: id });
    }
    await api('POST', '/api/projects/photo-sorter/archive');
    await api('DELETE', '/api/projects/recipe-book');
    expect(stoppedSession('r1')).toBe(null);
    expect(stoppedSession('p1')).toMatchObject({ project_id: 'home-server:photo-sorter' });
    initSessionRecord({ file: null });
  });

  // Review 2026-12-23: restore checked the name but not the folder, so two
  // projects could resume one conversation.
  test('restore refuses when another project now uses its folder', async () => {
    makeProjectDir('photo-sorter');
    writeProjectsJson([{ project_id: 'photo-sorter', name: 'Photo Sorter', relative_path: 'photo-sorter' }]);
    loadProjectsFromConfig();
    await api('POST', '/api/projects/photo-sorter/archive');
    const cfg = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    cfg.projects = [{ project_id: 'garden-app', name: 'Garden App', relative_path: 'Photo-Sorter/' }];
    fs.writeFileSync(path.join(rootDir, 'projects.json'), JSON.stringify(cfg));
    loadProjectsFromConfig();
    const back = await api('POST', '/api/projects/photo-sorter/restore');
    expect([back.status, back.body.error]).toEqual([409, 'folder_in_use']);
  });

  test('an id like "constructor" is not a project to copy from or group with', async () => {
    makeProjectDir('recipe-book');
    writeProjectsJson([{ project_id: 'recipe-book', name: 'Recipe Book', relative_path: 'recipe-book' }]);
    loadProjectsFromConfig();
    for (const id of ['constructor', '__proto__', 'toString']) {
      expect((await api('PUT', '/api/projects/recipe-book/group', { group_with: id })).status).toBe(400);
    }
    expect((await api('POST', '/api/projects/constructor/archive')).status).toBe(404);
  });

  test('restore refuses when its folder is gone, and drops a group whose lead is gone', async () => {
    makeProjectDir('recipe-book');
    makeProjectDir('photo-sorter');
    writeProjectsJson([
      { project_id: 'recipe-book', name: 'Recipe Book', relative_path: 'recipe-book' },
      { project_id: 'photo-sorter', name: 'Photo Sorter', relative_path: 'photo-sorter', group_with: 'recipe-book' }
    ]);
    loadProjectsFromConfig();
    await api('POST', '/api/projects/photo-sorter/archive');
    await api('DELETE', '/api/projects/recipe-book');
    const back = await api('POST', '/api/projects/photo-sorter/restore');
    expect(back.status).toBe(200);
    expect(back.body.project.group_with).toBe(null);

    await api('POST', '/api/projects/photo-sorter/archive');
    fs.rmSync(path.join(rootDir, 'photo-sorter'), { recursive: true });
    const gone = await api('POST', '/api/projects/photo-sorter/restore');
    expect([gone.status, gone.body.error]).toEqual([409, 'folder_missing']);
  });
});

describe('POST /api/projects (create)', () => {
  test('creates the directory + projects.json entry and returns 201 with the loaded project', async () => {
    writeProjectsJson([]);
    loadProjectsFromConfig();

    const { status, body } = await api('POST', '/api/projects', {
      name: 'My New Thing',
      directory: 'my-new-thing'
    });
    expect(status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.project.project_id).toBe('my-new-thing');
    expect(body.project.name).toBe('My New Thing');
    expect(fs.existsSync(path.join(rootDir, 'my-new-thing'))).toBe(true);

    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.projects).toEqual([
      { project_id: 'my-new-thing', name: 'My New Thing', relative_path: 'my-new-thing', chrome: false }
    ]);
    expect(projectStore['my-new-thing']).toBeDefined();
  });

  // ONE CALL MAKES A READY PROJECT (#109): effort, group and idle time with the
  // rest, or settings copied from another project - all checked before anything
  // is made, so a refusal leaves no folder and no entry behind.
  test('effort, group and idle time in one call, or copied from another project; a refusal makes nothing', async () => {
    makeProjectDir('recipe-book');
    writeProjectsJson([{ project_id: 'recipe-book', name: 'Recipe Book', relative_path: 'recipe-book', model: 'claude-sonnet-5-5', effort: 'high', chrome: true, stop_after_idle_minutes: 30 }]);
    loadProjectsFromConfig();
    const entry = (id) => JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8')).projects.find(p => p.project_id === id);

    const own = await api('POST', '/api/projects', { name: 'Photo Sorter', directory: 'photo-sorter', model: 'claude-opus-5', effort: 'ultracode', group_with: 'recipe-book', stop_after_idle_minutes: 10 });
    expect(own.status).toBe(201);
    expect(entry('photo-sorter')).toMatchObject({ model: 'claude-opus-5', effort: 'ultracode', group_with: 'recipe-book', stop_after_idle_minutes: 10 });

    // #111: a project in a group may lead one, so a new project can join it.
    const nested = await api('POST', '/api/projects', { name: 'Budget Tracker', directory: 'budget-tracker', group_with: 'photo-sorter' });
    expect([nested.status, entry('budget-tracker')?.group_with]).toEqual([201, 'photo-sorter']);

    const copied = await api('POST', '/api/projects', { name: 'Song Sketch', directory: 'song-sketch', copy_from: 'recipe-book', group_with: 'recipe-book', effort: 'low' });
    expect(copied.status).toBe(201);
    expect(entry('song-sketch')).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low', chrome: true, stop_after_idle_minutes: 30, group_with: 'recipe-book' });

    for (const [body, said] of [
      [{ name: 'Garden App', directory: 'garden-app', model: 'claude-sonnet-5-5', effort: 'ultracode' }, /ultracode is not an effort/],
      [{ name: 'Garden App', directory: 'garden-app', group_with: 'no-such' }, /No project with id 'no-such'/],
      [{ name: 'Garden App', directory: 'garden-app', copy_from: 'no-such' }, /to copy settings from/],
      [{ name: 'Garden App', directory: 'garden-app', stop_after_idle_minutes: 'soon' }, /stop_after_idle_minutes/],
    ]) {
      const refused = await api('POST', '/api/projects', body);
      expect([refused.status, said.test(refused.body.message)]).toEqual([400, true]);
    }
    expect(fs.existsSync(path.join(rootDir, 'garden-app'))).toBe(false);
    expect(entry('garden-app')).toBeUndefined();
  });

  // Go-public review M2 (2026-11-21): create wrote projects.json outside the one
  // write queue, so two quick changes could each read the old file and one be lost.
  test('five projects created at once are all kept', async () => {
    writeProjectsJson([]);
    loadProjectsFromConfig();
    const names = ['recipe-book', 'photo-sorter', 'song-sketch', 'garden-app', 'notes'];
    const answers = await Promise.all(names.map(n => api('POST', '/api/projects', { name: n, directory: n })));
    expect(answers.map(a => a.status)).toEqual(names.map(() => 201));
    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.projects.map(p => p.project_id).sort()).toEqual([...names].sort());
  });

  // The rail's "Add project" (2026-11-12): a name and a model, one call.
  test('saves the model it is asked to start on, and refuses one the server does not offer BEFORE making anything', async () => {
    writeProjectsJson([]);
    loadProjectsFromConfig();

    const ok = await api('POST', '/api/projects', { name: 'On Sonnet', directory: 'on-sonnet', model: 'claude-sonnet-5-5' });
    expect(ok.status).toBe(201);
    expect(ok.body.project.model).toBe('claude-sonnet-5-5');
    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.projects.find(p => p.project_id === 'on-sonnet').model).toBe('claude-sonnet-5-5');

    const bad = await api('POST', '/api/projects', { name: 'On Nothing', directory: 'on-nothing', model: 'not-a-model' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('validation_error');
    expect(bad.body.message).toMatch(/not a model this server offers/);
    expect(fs.existsSync(path.join(rootDir, 'on-nothing'))).toBe(false);          // nothing was made
    expect(projectStore['on-nothing']).toBeUndefined();
  });

  test('acks validation errors: missing name, traversal directory name', async () => {
    writeProjectsJson([]);
    loadProjectsFromConfig();

    const noName = await api('POST', '/api/projects', { directory: 'x' });
    expect(noName.status).toBe(400);
    expect(noName.body.error).toBe('validation_error');

    const traversal = await api('POST', '/api/projects', { name: 'Evil', directory: '../evil' });
    expect(traversal.status).toBe(400);
    expect(traversal.body.error).toBe('validation_error');
    expect(fs.existsSync(path.join(parentDir, 'evil'))).toBe(false);
  });

  test('acks conflicts: duplicate name (409) and existing directory (409)', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    const dupName = await api('POST', '/api/projects', { name: 'alpha', directory: 'other' });
    expect(dupName.status).toBe(409);
    expect(dupName.body.error).toBe('project_exists');

    makeProjectDir('taken');
    const dirExists = await api('POST', '/api/projects', { name: 'Taken', directory: 'taken' });
    expect(dirExists.status).toBe(409);
    expect(dirExists.body.error).toBe('directory_exists');
  });
});

// ---------- 3b. Delete happy paths + error acks ----------

describe('DELETE /api/projects/:id (remove / delete)', () => {
  // create and delete each read projects.json and wrote it back outside the
  // one write queue, so a removal could bring back nothing it should and a quick
  // create could vanish. Every change lands, whatever else is in flight.
  test('creates and removals at the same time all land', async () => {
    const old = ['old-a', 'old-b', 'old-c'];
    old.forEach(makeProjectDir);
    writeProjectsJson(old.map(id => ({ project_id: id, name: id, relative_path: id })));
    loadProjectsFromConfig();

    const fresh = ['new-a', 'new-b', 'new-c'];
    const answers = await Promise.all([
      ...old.map(id => api('DELETE', `/api/projects/${id}`)),
      ...fresh.map(n => api('POST', '/api/projects', { name: n, directory: n }))
    ]);
    expect(answers.map(a => a.status)).toEqual([200, 200, 200, 201, 201, 201]);
    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.projects.map(p => p.project_id).sort()).toEqual(fresh);
  });

  test('removes from projects.json but preserves files without deleteFiles', async () => {
    const dir = makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    const { status, body } = await api('DELETE', '/api/projects/alpha');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.files_deleted).toBe(false);
    expect(fs.existsSync(dir)).toBe(true);

    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.projects).toEqual([]);
    expect(projectStore.alpha).toBeUndefined();
  });

  test('deletes the directory with deleteFiles=true', async () => {
    const dir = makeProjectDir('alpha');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    const { status, body } = await api('DELETE', '/api/projects/alpha?deleteFiles=true');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.files_deleted).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
  });

  test("its conversation's pictures go when it is deleted, and stay when it is only removed (#139)", async () => {
    const addProject = () => {
      const folder = makeProjectDir('alpha');
      writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
      loadProjectsFromConfig();
      return folder;
    };
    const where = { project_id: 'home-server:alpha', conversation_id: 'c1', folder: addProject() };
    const taken = takePictures([{ type: 'image', data: 'iVBORw0KGgo=' }], where);
    recordPictures({ id: 'u1', secondary_type: 'user_text', text_content: '', ...taken }, [], where);
    const { id } = taken.images[0];

    await api('DELETE', '/api/projects/alpha');
    expect(readPicture('alpha', id)).not.toBeNull();
    addProject();
    await api('DELETE', '/api/projects/alpha?deleteFiles=true');
    expect(readPicture('alpha', id)).toBeNull();
  });

  test("who sent its messages goes when it is deleted, and stays when it is only removed (#168)", async () => {
    const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'senders-'));
    initSenders({ dir: kept });
    const addProject = () => {
      const folder = makeProjectDir('alpha');
      writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
      loadProjectsFromConfig();
      return folder;
    };
    const message = { id: 'u1', secondary_type: 'user_text', text_content: 'Ready', sent_by: { kind: 'agent', name: 'night-runner' } };
    recordSentBy(message, [message], undefined, { project_id: 'home-server:alpha', conversation_id: 'c1', folder: addProject() });
    const file = path.join(kept, 'alpha', 'c1.jsonl');
    expect(fs.existsSync(file)).toBe(true);

    await api('DELETE', '/api/projects/alpha');
    expect(fs.existsSync(file)).toBe(true);
    addProject();
    await api('DELETE', '/api/projects/alpha?deleteFiles=true');
    expect(fs.existsSync(file)).toBe(false);
    initSenders({ dir: null });
    fs.rmSync(kept, { recursive: true, force: true });
  });

  test('acks 404 for unknown project and 400 for the root project', async () => {
    writeProjectsJson([]); // no valid projects → root-session default
    loadProjectsFromConfig();

    const missing = await api('DELETE', '/api/projects/nope');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('not_found');

    const root = await api('DELETE', '/api/projects/root-session');
    expect(root.status).toBe(400);
    expect(root.body.error).toBe('validation_error');
    expect(root.body.message).toBe('Cannot remove or delete the root project');
  });
});

// ---------- 4. Reload (the update path) + R-1: no runtime process.exit ----------

describe('POST /api/reload-projects (runtime reload)', () => {
  test('reloads projects.json changes into the store', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    makeProjectDir('beta');
    writeProjectsJson([
      { project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' },
      { project_id: 'beta', name: 'Beta', relative_path: 'beta' }
    ]);

    const { status, body } = await api('POST', '/api/reload-projects');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.projects.map((p) => p.project_id).sort()).toEqual(['alpha', 'beta']);
  });

  test('acks a 500 error (does NOT exit the process) when PROJECTS_ROOT disappears at runtime, keeping the previous store', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    // Simulate the drive/network mount dropping mid-run (007 R-1)
    process.env.PROJECTS_ROOT = path.join(parentDir, 'gone');

    const { status, body } = await api('POST', '/api/reload-projects');
    expect(status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain('PROJECTS_ROOT path does not exist');

    // Previous store untouched — running sessions keep resolving their projects
    const after = await api('GET', '/api/projects');
    expect(after.body.projects.map((p) => p.project_id)).toEqual(['alpha']);
  });
});

describe('loadProjectsFromConfig — fatal errors throw typed errors (never process.exit)', () => {
  test('throws ProjectConfigError with exit code 10 when PROJECTS_ROOT is unset', () => {
    delete process.env.PROJECTS_ROOT;
    let err;
    try { loadProjectsFromConfig(); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ProjectConfigError);
    expect(err.exitCode).toBe(ExitCode.ERR_PROJECTS_ROOT_NOT_SET);
  });

  test('throws ProjectConfigError with exit code 11 when PROJECTS_ROOT does not exist, leaving the store intact', () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    process.env.PROJECTS_ROOT = path.join(parentDir, 'nope');
    let err;
    try { loadProjectsFromConfig(); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ProjectConfigError);
    expect(err.exitCode).toBe(ExitCode.ERR_PROJECTS_ROOT_NOT_FOUND);
    expect(projectStore.alpha).toBeDefined(); // throw happens before the store is cleared
  });

  test('parses projects.json written with a UTF-8 BOM', () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }], { bom: true });
    loadProjectsFromConfig();
    expect(projectStore.alpha).toBeDefined();
  });

  test('falls back to the root-session default on invalid JSON (no throw)', () => {
    writeProjectsJson(null, { raw: '{ not json' });
    expect(() => loadProjectsFromConfig()).not.toThrow();
    expect(Object.keys(projectStore)).toEqual(['root-session']);
    expect(projectStore['root-session'].working_dir).toBe(rootDir);
  });
});

// ---------- 5. Startup exit-code contract (launcher semantics preserved) ----------
// Only the entry point converts ProjectConfigError.exitCode to a process exit
// code. PROJECTS_ROOT is set to a guaranteed-nonexistent path so the child throws
// BEFORE binding any port or spawning any CLI child (deterministic on every
// machine regardless of .env contents; code 10 is unit-tested above because a
// machine's .env PROJECTS_ROOT would make the unset case non-deterministic).

describe('startup exit-code contract', () => {
  const NODE = process.execPath;
  const SERVER_JS = path.resolve(__dirname, '../../lib/server.js');

  function runExpectingExit(file, args, env) {
    try {
      execFileSync(NODE, [file, ...args], {
        encoding: 'utf-8',
        timeout: 30000,
        env: { ...process.env, ...env }
      });
      return { exit_code: 0, stderr: '' };
    } catch (error) {
      return { exit_code: error.status, stderr: String(error.stderr || '') };
    }
  }

  test('node lib/server.js (auto-start) exits with shared code 11 on a bad PROJECTS_ROOT', () => {
    const bad = path.join(parentDir, 'startup-gone');
    const { exit_code: exitCode, stderr } = runExpectingExit(SERVER_JS, [], { PROJECTS_ROOT: bad });
    expect(exitCode).toBe(ExitCode.ERR_PROJECTS_ROOT_NOT_FOUND);
    expect(stderr).toContain(`[CONFIG] EXIT CODE ${ExitCode.ERR_PROJECTS_ROOT_NOT_FOUND}`);
  }, 30000);

  // proposal C4: an install still in the old layout runs its OWN old
  // updater, which stages this version beside itself and starts it with
  // CLARITY_VERIFY_ONLY. Not in <root>\versions (this repo checkout is not), the
  // trial start says the one line and fails, so that updater keeps the old version.
  test('an updater trial start (CLARITY_VERIFY_ONLY) outside <root>\\versions exits with code 14 and the one line', () => {
    const { exit_code: exitCode, stderr } = runExpectingExit(SERVER_JS, [], { CLARITY_VERIFY_ONLY: '1', SERVER_PORT: '39071' });
    expect(exitCode).toBe(ExitCode.ERR_NOT_IN_LAYOUT);
    expect(exitCode).toBe(14);
    expect(stderr).toContain(`${path.resolve(__dirname, '../../..')} is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.`);
  }, 30000);
});

// ---------- 5. PATCH session_type — switching a project's AGENT (017) ----------
//
// WHAT THIS PROTECTS: this endpoint is what replaced hand-editing projects.json
// from the brain menu, and it WRITES A HAND-MAINTAINED FILE. The failure that
// matters is not a bad response code — it is silently destroying the rest of
// someone's config while returning 200.

describe('PATCH /api/projects/:project_id — change the agent', () => {
  function seedProject(sessionType) {
    makeProjectDir('alpha');
    writeProjectsJson([
      { project_id: 'alpha', name: 'Alpha', relative_path: 'alpha', session_type: sessionType },
      { project_id: 'beta', name: 'Beta', relative_path: 'beta' }
    ]);
    loadProjectsFromConfig();
  }

  function readConfig() {
    return JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
  }

  test('switches the agent and reloads the store, without a restart', async () => {
    seedProject('copilot');

    const { status, body } = await api('PATCH', '/api/projects/alpha', { session_type: 'codex' });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.changed).toBe(true);
    expect(body.previous_session_type).toBe('copilot');
    // On disk...
    expect(readConfig().projects.find(p => p.project_id === 'alpha').session_type).toBe('codex');
    // ...AND in the live store, so the very next GET /api/projects agrees. A
    // write that needed a restart to take effect would look like it did nothing.
    expect(projectStore.alpha.session_type).toBe('codex');
  });

  test('leaves every OTHER project and every other field untouched', async () => {
    seedProject('grok');
    const before = readConfig();

    await api('PATCH', '/api/projects/alpha', { session_type: 'claude' });
    const after = readConfig();

    // The sibling entry survives verbatim — a rewrite that dropped it would be
    // silent data loss in a file people maintain by hand.
    expect(after.projects.find(p => p.project_id === 'beta'))
      .toEqual(before.projects.find(p => p.project_id === 'beta'));
    // And the edited entry keeps its identity fields.
    const alpha = after.projects.find(p => p.project_id === 'alpha');
    expect(alpha.name).toBe('Alpha');
    expect(alpha.relative_path).toBe('alpha');
    expect(after.version).toBe(before.version);
  });

  test('preserves unknown top-level keys, including a hand-written _doc block', async () => {
    // projects.json is self-documenting and hand-edited. Losing someone's notes
    // to a menu click is the kind of damage you only notice much later.
    makeProjectDir('alpha');
    writeProjectsJson(null, {
      raw: JSON.stringify({
        _doc: { note: 'keep me' },
        _mine: 'also keep me',
        version: '1.0',
        projects: [{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]
      }, null, 2)
    });
    loadProjectsFromConfig();

    await api('PATCH', '/api/projects/alpha', { session_type: 'grok' });

    const after = readConfig();
    expect(after._doc).toEqual({ note: 'keep me' });
    expect(after._mine).toBe('also keep me');
    expect(after.projects[0].session_type).toBe('grok');
  });

  test('a project with no session_type reports its previous value as claude', async () => {
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha' }]);
    loadProjectsFromConfig();

    const { body } = await api('PATCH', '/api/projects/alpha', { session_type: 'codex' });
    expect(body.previous_session_type).toBe('claude');
  });

  test('switching to the SAME agent is a no-op that still succeeds', async () => {
    seedProject('grok');
    const before = fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8');

    const { status, body } = await api('PATCH', '/api/projects/alpha', { session_type: 'grok' });

    expect(status).toBe(200);
    expect(body.changed).toBe(false);
    // Byte-identical: no pointless rewrite, so no file-watcher churn and no
    // reload storm across every connected client for a change nobody made.
    expect(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8')).toBe(before);
  });

  test('rejects a session_type that is not a real agent, and does not touch the file', async () => {
    seedProject('copilot');
    const before = fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8');

    const { status, body } = await api('PATCH', '/api/projects/alpha', { session_type: 'gpt5' });

    expect(status).toBe(400);
    expect(body.error).toBe('validation_error');
    expect(body.message).toMatch(/codex/); // names what IS allowed
    expect(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8')).toBe(before);
    expect(projectStore.alpha.session_type).toBe('copilot');
  });

  test('rejects a missing session_type rather than defaulting to anything', async () => {
    seedProject('copilot');
    const { status, body } = await api('PATCH', '/api/projects/alpha', {});
    expect(status).toBe(400);
    expect(body.error).toBe('validation_error');
  });

  test('404s for a project that does not exist', async () => {
    seedProject('copilot');
    const { status, body } = await api('PATCH', '/api/projects/ghost', { session_type: 'grok' });
    expect(status).toBe(404);
    expect(body.error).toBe('not_found');
  });

  test.each([['skip_permissions'], ['continue']])('refuses to change the agent of a project with %s: false, and leaves it as it was', async (key) => {
    // Another agent would run the same folder without the restriction.
    makeProjectDir('alpha');
    writeProjectsJson([{ project_id: 'alpha', name: 'Alpha', relative_path: 'alpha', [key]: false }]);
    loadProjectsFromConfig();
    const before = fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8');

    const { status, body } = await api('PATCH', '/api/projects/alpha', { session_type: 'grok' });

    expect(status).toBe(409);
    expect(body.error).toBe('restricted');
    expect(body.message).toContain(`${key}: false`);
    expect(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8')).toBe(before);
    expect(projectStore.alpha.session_type || 'claude').toBe('claude');
    // Its model and effort can still be changed: only the agent is held.
    expect((await api('PATCH', '/api/projects/alpha', { effort: 'low' })).status).toBe(200);
  });

  test('refuses a project that is not an entry in projects.json', async () => {
    // In the store but not in the file — a synthesised project. Appending a
    // second entry for the same id would corrupt the config; say so instead.
    seedProject('copilot');
    projectStore.synthetic = { project_id: 'synthetic', name: 'Synthetic', session_type: 'claude' };

    const { status, body } = await api('PATCH', '/api/projects/synthetic', { session_type: 'grok' });

    expect(status).toBe(409);
    expect(body.error).toBe('not_in_config');
    expect(readConfig().projects).toHaveLength(2);
    delete projectStore.synthetic;
  });
});

// ---------- 6. The agent change ENDS the session, server-side ----------
//
// WHY IT IS THE SERVER'S JOB (measured 2026-09-07): the browser used to stop
// the session, on a socket the config change was about to tear down — so the
// stop could be lost outright, and it raced the reload: the new view asked
// "what is running here?" while the old session was still dying, attached to
// it, and stalled. It was also simply wrong for a session another machine held.

describe('PATCH /api/projects/:project_id — ends the running session', () => {
  function seed(sessionType = 'codex') {
    makeProjectDir('alpha');
    writeProjectsJson([
      { project_id: 'alpha', name: 'Alpha', relative_path: 'alpha', session_type: sessionType }
    ]);
    loadProjectsFromConfig();
  }

  afterEach(() => {
    setProjectSessionStopper(null);
  });

  test('stops sessions in the project WORKING DIRECTORY, not by project id', async () => {
    // The identifiers do not meet: a session records the COMPOSITE key its
    // client sent ("serverId:projectId"), while this route knows the plain
    // project_id. The directory is what both ends agree on, so matching on
    // anything else would silently stop nothing.
    seed('codex');
    const calls = [];
    setProjectSessionStopper(({ working_dir }) => { calls.push(working_dir); return 1; });

    const { status } = await api('PATCH', '/api/projects/alpha', { session_type: 'grok' });

    expect(status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe(projectStore.alpha.working_dir);
  });

  test('does NOT stop anything when the agent did not actually change', async () => {
    // A no-op write must not kill a live conversation.
    seed('grok');
    const calls = [];
    setProjectSessionStopper(({ working_dir }) => { calls.push(working_dir); return 1; });

    const { body } = await api('PATCH', '/api/projects/alpha', { session_type: 'grok' });

    expect(body.changed).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test('does NOT stop anything when the write was rejected', async () => {
    // Order matters: an invalid value must leave both the file AND the running
    // session untouched.
    seed('codex');
    const calls = [];
    setProjectSessionStopper(({ working_dir }) => { calls.push(working_dir); return 1; });

    const { status } = await api('PATCH', '/api/projects/alpha', { session_type: 'nonsense' });

    expect(status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test('still writes the change when no stopper is registered', async () => {
    // The route is loaded by the API layer, which must not depend on the
    // providers existing — a server without them degrades to "write the config
    // and change nothing else" rather than throwing.
    seed('codex');
    setProjectSessionStopper(null);

    const { status, body } = await api('PATCH', '/api/projects/alpha', { session_type: 'grok' });

    expect(status).toBe(200);
    expect(body.changed).toBe(true);
    expect(projectStore.alpha.session_type).toBe('grok');
  });
});

// ---------- 7. MODEL AND EFFORT are the project's, saved here (2026-10-29) ----------
//
// WHAT THIS PROTECTS (Brett: "set it from server-b, restart it from Server-C"): the
// one saved copy every device reads, and the server starts sessions on. A model
// or effort this server cannot run must never be saved.

describe('PATCH /api/projects/:project_id — model and effort', () => {
  function seed(extra = {}) {
    makeProjectDir('alpha');
    writeProjectsJson([
      { project_id: 'alpha', name: 'Alpha', relative_path: 'alpha', ...extra },
      { project_id: 'beta', name: 'Beta', relative_path: 'beta' }
    ]);
    loadProjectsFromConfig();
  }
  const alphaOnDisk = () => JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8')).projects.find(p => p.project_id === 'alpha');

  afterEach(() => setProjectSessionStopper(null));

  test('saves both on disk and in the live store, and ends no session', async () => {
    seed();
    const calls = [];
    setProjectSessionStopper(({ working_dir }) => { calls.push(working_dir); return 1; });
    const { status, body } = await api('PATCH', '/api/projects/alpha', { model: 'claude-sonnet-5-5', effort: 'low' });
    expect(status).toBe(200);
    expect(body.changed).toBe(true);
    expect(alphaOnDisk()).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' });
    expect(projectStore.alpha).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' });
    expect(calls).toHaveLength(0);
  });

  test('null or "default" clears one back to the agent default - the key goes', async () => {
    seed({ model: 'claude-sonnet-5-5', effort: 'low' });
    await api('PATCH', '/api/projects/alpha', { effort: 'default' });
    expect('effort' in alphaOnDisk()).toBe(false);
    await api('PATCH', '/api/projects/alpha', { model: null });
    expect('model' in alphaOnDisk()).toBe(false);
  });

  test('a model this server does not offer is refused, and nothing is written', async () => {
    seed({ model: 'claude-sonnet-5-5' });
    const { status, body } = await api('PATCH', '/api/projects/alpha', { model: 'not-a-model' });
    expect(status).toBe(400);
    expect(body.message).toMatch(/not-a-model is not a model this server offers/);
    expect(alphaOnDisk().model).toBe('claude-sonnet-5-5');
  });

  test('an effort the model does not offer is refused', async () => {
    seed({ model: 'claude-sonnet-5-5' });
    const { status, body } = await api('PATCH', '/api/projects/alpha', { effort: 'ultracode' });
    expect(status).toBe(400);
    expect(body.message).toMatch(/ultracode is not an effort claude-sonnet-5-5 offers/);
  });

  test('a new model without the saved effort puts the effort back to default, and says so', async () => {
    seed({ model: 'claude-opus-5', effort: 'ultracode' });
    const { status, body } = await api('PATCH', '/api/projects/alpha', { model: 'claude-sonnet-5-5' });
    expect(status).toBe(200);
    expect(body.effort_cleared).toBe(true);
    expect(alphaOnDisk().model).toBe('claude-sonnet-5-5');
    expect('effort' in alphaOnDisk()).toBe(false);
  });

  test('a new agent starts clean, unless the same request chose its model', async () => {
    seed({ model: 'claude-opus-5', effort: 'high' });
    await api('PATCH', '/api/projects/alpha', { session_type: 'codex' });
    expect(alphaOnDisk()).toMatchObject({ session_type: 'codex' });
    expect('model' in alphaOnDisk() || 'effort' in alphaOnDisk()).toBe(false);
    await api('PATCH', '/api/projects/alpha', { session_type: 'claude', model: 'claude-sonnet-5-5' });
    expect(alphaOnDisk()).toMatchObject({ session_type: 'claude', model: 'claude-sonnet-5-5' });
  });

  test('two quick saves both land: one write at a time', async () => {
    seed();
    await Promise.all([
      api('PATCH', '/api/projects/alpha', { model: 'claude-sonnet-5-5' }),
      api('PATCH', '/api/projects/alpha', { effort: 'low' })
    ]);
    expect(alphaOnDisk()).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' });
  });

  // A save is the FIRST thing to need the agents' lists (a second device after a
  // restart, a remote caller): it waits for their answer; it is not refused for a
  // list nobody had asked for yet (found by the browser `settings` check, 2026-11-21).
  test('a save before anyone has asked the agents for their models waits for the answer', async () => {
    seed();
    __resetCatalogCachesForTests(AGENTS_OFFER);   // installed, not yet asked
    const { status, body } = await api('PATCH', '/api/projects/alpha', { model: 'claude-sonnet-5-5', effort: 'low' });
    expect(body.message).toBeUndefined();
    expect(status).toBe(200);
    expect(alphaOnDisk()).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' });

    __resetCatalogCachesForTests(AGENTS_OFFER);
    const made = await api('POST', '/api/projects', { name: 'Early', directory: 'early', model: 'claude-sonnet-5-5' });
    expect(made.body.message).toBeUndefined();
    expect(made.status).toBe(201);
  });

  test('nothing to change is refused', async () => {
    seed();
    const { status } = await api('PATCH', '/api/projects/alpha', {});
    expect(status).toBe(400);
  });
});

// ---------- CREATE A PROJECT HERE ----------
// Every lockdown rule refuses; git is a stand-in, so nothing touches GitHub.
import { parseRepo, __setGitRunnerForTests, __resetProjectCreateForTests, takeCreateSlot } from '../../lib/projectCreate.js';
import { unlocked, locked } from '../fixtures/accessState.js';
import { __setAgentsForTests } from '../../lib/agents/index.js';

describe('create a project here', () => {
  const ORIGINAL_OWNERS = process.env.CLARITY_REPO_OWNERS;
  let gitCalls;
  const fakeGit = ({ readable = true, clones = true } = {}) => {
    gitCalls = [];
    __setGitRunnerForTests(async (args) => {
      gitCalls.push(args.filter(a => !a.startsWith('protocol.') && a !== '-c').join(' '));
      if (args.includes('ls-remote')) return { ok: readable, stdout: '', stderr: '' };
      if (args.includes('clone')) {
        if (!clones) return { ok: false, stderr: 'fatal: early EOF\n' };
        const dest = args[args.length - 1];
        fs.mkdirSync(dest, { recursive: true });
        fs.writeFileSync(path.join(dest, 'README.md'), '# cloned');
        return { ok: true, stdout: '', stderr: '' };
      }
      return { ok: false, stderr: 'unexpected' };
    });
  };

  beforeEach(() => {
    __resetProjectCreateForTests();
    process.env.CLARITY_REPO_OWNERS = 'Electro-Jam-Instruments, Electro-Jam';
    writeProjectsJson([]);
    loadProjectsFromConfig();
    fakeGit();
  });
  afterEach(() => {
    if (ORIGINAL_OWNERS === undefined) delete process.env.CLARITY_REPO_OWNERS; else process.env.CLARITY_REPO_OWNERS = ORIGINAL_OWNERS;
    unlocked();
    __setAgentsForTests(null);
  });

  test('parses owner/name and github URLs; refuses any other scheme, path or shape', () => {
    expect(parseRepo('Electro-Jam-Instruments/Clarity')).toEqual({ owner: 'Electro-Jam-Instruments', name: 'Clarity' });
    expect(parseRepo('https://github.com/Electro-Jam/tool.git')).toEqual({ owner: 'Electro-Jam', name: 'tool' });
    for (const bad of ['file:///C:/x', 'ext::sh -c evil', 'C:\\repos\\x', 'git@github.com:a/b.git', 'https://evil.com/a/b', 'a/b/c', 'a/..', '../x', '']) {
      expect(parseRepo(bad)).toBeNull();
    }
  });

  test('clones an allowed repo, with this server\'s sign-in, and the project is listed at once with its agent', async () => {
    __setAgentsForTests({ claude: { state: 'ready' }, grok: { state: 'ready' }, copilot: { state: 'ready' }, codex: { state: 'missing' } });
    const { status, body } = await api('POST', '/api/projects', { repo: 'Electro-Jam-Instruments/recipe-site', session_type: 'grok' });
    expect(status).toBe(201);
    expect(body.project.project_id).toBe('recipe-site');
    expect(fs.existsSync(path.join(rootDir, 'recipe-site', 'README.md'))).toBe(true);
    expect(gitCalls[0]).toMatch(/^ls-remote --heads https:\/\/github\.com\/Electro-Jam-Instruments\/recipe-site\.git$/);
    expect(gitCalls[1]).toMatch(/^clone -- https:\/\/github\.com\/Electro-Jam-Instruments\/recipe-site\.git /);
    expect(projectStore['recipe-site']).toBeDefined();
    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.projects[0]).toMatchObject({ project_id: 'recipe-site', session_type: 'grok' });
  });

  test('refuses an owner not on the allowlist - and every clone when no owners are set', async () => {
    const other = await api('POST', '/api/projects', { repo: 'someone-else/payload' });
    expect(other.status).toBe(403);
    expect(other.body.message).toMatch(/Electro-Jam-Instruments, Electro-Jam/);
    delete process.env.CLARITY_REPO_OWNERS;
    const none = await api('POST', '/api/projects', { repo: 'Electro-Jam/tool' });
    expect(none.status).toBe(403);
    expect(none.body.message).toMatch(/CLARITY_REPO_OWNERS is not set/);
    expect(gitCalls).toEqual([]);
    expect(fs.readdirSync(rootDir)).toEqual(['projects.json']);
  });

  test('a repo GitHub will not let this server read is refused before anything is made', async () => {
    fakeGit({ readable: false });
    const r = await api('POST', '/api/projects', { repo: 'Electro-Jam/private-thing' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('repo_unreadable');
    expect(fs.existsSync(path.join(rootDir, 'private-thing'))).toBe(false);
  });

  test('a failed clone leaves no folder behind', async () => {
    fakeGit({ clones: false });
    const r = await api('POST', '/api/projects', { repo: 'Electro-Jam/big' });
    expect(r.status).toBe(502);
    expect(r.body.message).toMatch(/early EOF/);
    expect(fs.existsSync(path.join(rootDir, 'big'))).toBe(false);
  });

  test('a retry with the same request_id gets the first answer, without cloning twice', async () => {
    const first = await api('POST', '/api/projects', { repo: 'Electro-Jam/tool', request_id: 'jig-123' });
    const second = await api('POST', '/api/projects', { repo: 'Electro-Jam/tool', request_id: 'jig-123' });
    expect(first.status).toBe(201);
    expect(second).toEqual(first);
    expect(gitCalls.filter(c => c.startsWith('clone')).length).toBe(1);
  });

  test('refuses an agent this server cannot run, and an unknown agent', async () => {
    __setAgentsForTests({ claude: { state: 'ready' }, grok: { state: 'missing' }, copilot: { state: 'ready' }, codex: { state: 'missing' } });
    const missing = await api('POST', '/api/projects', { name: 'G', directory: 'g', session_type: 'grok' });
    expect(missing.status).toBe(409);
    expect(missing.body.message).toMatch(/cannot run grok\. It can run: claude, copilot/);
    const unknown = await api('POST', '/api/projects', { name: 'X', directory: 'x', session_type: 'skynet' });
    expect(unknown.status).toBe(400);
  });

  test('on a locked server, needs a key', async () => {
    locked({ access: { keys: [] } });
    const r = await api('POST', '/api/projects', { name: 'Nope', directory: 'nope' });
    expect(r.status).toBe(401);
    expect(fs.existsSync(path.join(rootDir, 'nope'))).toBe(false);
  });

  test('one key can create at most 20 projects an hour', () => {
    for (let i = 0; i < 20; i++) expect(takeCreateSlot('remote-tool')).toBe(true);
    expect(takeCreateSlot('remote-tool')).toBe(false);
    expect(takeCreateSlot('someone-else')).toBe(true);
  });
});

// ---------- PROJECTS ARE CONTROL ACTIONS (Brett, 2026-11-01) ----------
// A project named "no-prior-memory-for-this-session-i-m-sta" appeared on Server-C
// and nothing said who made it. Creating, changing, removing and deleting a
// project are recorded with the caller (controlLog.js), and a caller that is
// not the app is announced to every page.
describe('project changes are recorded with who made them', () => {
  test('create, change and delete each write one entry naming the caller; a program is announced', async () => {
    const { initControlLog, __resetControlLogForTests } = await import('../../lib/controlLog.js');
    const file = path.join(parentDir, 'control.jsonl');
    const told = [];
    initControlLog({ file, broadcast: (event, data) => told.push({ event, ...data }), project_name: (id) => projectStore[id]?.name || null });
    try {
      writeProjectsJson([]);
      loadProjectsFromConfig();
      expect((await api('POST', '/api/projects', { name: 'no-prior-memory-for-this-session-i-m-sta', directory: 'no-prior-memory-for-this-session-i-m-sta' })).status).toBe(201);
      expect((await api('PATCH', '/api/projects/no-prior-memory-for-this-session-i-m-sta', { effort: 'high' })).status).toBe(200);
      expect((await api('DELETE', '/api/projects/no-prior-memory-for-this-session-i-m-sta?deleteFiles=true')).status).toBe(200);
      const entries = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map(l => JSON.parse(l))
      expect(entries.map(e => e.action)).toEqual(['project-create', 'project-change', 'project-delete'])
      for (const e of entries) {
        expect(e.project_name).toBe('no-prior-memory-for-this-session-i-m-sta')
        expect(e.caller).toMatchObject({ app: false })   // a plain program: no Origin, no device id
      }
      expect(entries[1].fields).toEqual(['effort'])
      expect(told.map(t => t.action)).toEqual(['project-create', 'project-change', 'project-delete'])
    } finally {
      __resetControlLogForTests()
    }
  });
});

// A project leaves the list before its notice is made, so its name is taken
// first (issue #132: an archive was said as the project's internal id).
describe('a project that leaves the list is still named', () => {
  test.each([
    ['project-archive', 'POST', '/api/projects/recipe-site/archive'],
    ['project-remove', 'DELETE', '/api/projects/recipe-site'],
    ['project-delete', 'DELETE', '/api/projects/recipe-site?deleteFiles=true']
  ])('%s: the notice and the control log carry its name', async (action, method, route) => {
    const { initControlLog, __resetControlLogForTests } = await import('../../lib/controlLog.js');
    const file = path.join(parentDir, `control-${action}.jsonl`);
    const told = [];
    initControlLog({ file, broadcast: (event, data) => told.push(data), project_name: (id) => projectStore[id]?.name || null });
    try {
      makeProjectDir('recipe-site');
      writeProjectsJson([{ project_id: 'recipe-site', name: 'Recipe Site', relative_path: 'recipe-site' }]);
      loadProjectsFromConfig();
      expect((await api(method, route)).status).toBe(200);
      expect(told).toEqual([expect.objectContaining({ action, project_name: 'Recipe Site' })]);
      expect(JSON.parse(fs.readFileSync(file, 'utf8').trim())).toMatchObject({ action, project_name: 'Recipe Site' });
    } finally {
      __resetControlLogForTests();
    }
  });
});

// ---------- AGENT GROUPS (Brett, 2026-11-01; docs/research/024) ----------
describe('PUT /api/projects/:id/group', () => {
  const setup = () => {
    for (const d of ['coach', 'star', 'keeper', 'loner']) makeProjectDir(d);
    writeProjectsJson([
      { project_id: 'gardenapp', name: 'GardenApp', relative_path: 'coach' },
      { project_id: 'sample-app', name: 'SampleApp', relative_path: 'star' },
      { project_id: 'recipebook', name: 'RecipeBook', relative_path: 'keeper' },
      { project_id: 'loner', name: 'Loner', relative_path: 'loner' }
    ]);
    loadProjectsFromConfig();
  };
  const group = (id, lead) => api('PUT', `/api/projects/${id}/group`, { group_with: lead });

  test('a member joins a lead: saved in projects.json, served, and taken out again', async () => {
    setup();
    const r = await group('sample-app', 'gardenapp');
    expect(r.status).toBe(200);
    expect(r.body.project.group_with).toBe('gardenapp');
    const onDisk = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(onDisk.projects.find(p => p.project_id === 'sample-app').group_with).toBe('gardenapp');
    expect((await api('GET', '/api/projects')).body.projects.find(p => p.project_id === 'sample-app').group_with).toBe('gardenapp');
    expect((await group('sample-app', null)).body.project.group_with).toBeNull();
    const after = JSON.parse(fs.readFileSync(path.join(rootDir, 'projects.json'), 'utf-8'));
    expect(after.projects.find(p => p.project_id === 'sample-app')).not.toHaveProperty('group_with');
  });

  // #111 (Brett, 2026-12-23): groups inside groups. The one rule left: no
  // project ends up inside its own group.
  test('groups inside groups: a member may lead, a lead may join, but never its own group', async () => {
    setup();
    expect((await group('sample-app', 'gardenapp')).status).toBe(200);
    expect((await group('recipebook', 'sample-app')).status).toBe(200);   // a member leads its own group
    expect((await group('gardenapp', 'loner')).status).toBe(200);         // a lead joins a group
    const loop = await group('loner', 'recipebook');                      // loner > gardenapp > sample-app > recipebook
    expect(loop.status).toBe(400);
    expect(loop.body.message).toMatch(/inside the group of/);
    expect((await group('gardenapp', 'recipebook')).status).toBe(400);    // its own member's member
    expect((await group('loner', 'loner')).status).toBe(400);             // not itself
    expect((await group('loner', 'nowhere')).status).toBe(400);           // unknown lead
    expect((await group('loner', 'constructor')).status).toBe(400);       // not a project
    expect((await group('nowhere', 'gardenapp')).status).toBe(404);
  });
});
