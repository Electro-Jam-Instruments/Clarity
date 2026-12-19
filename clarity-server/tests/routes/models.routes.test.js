// clarity-server/tests/routes/models.routes.test.js
//
// GET /api/models — the server-served model catalog (docs/TODOs/017 Phase 1).
//
// WHAT THIS PROTECTS: no build carries a model list (Brett, 2026-11-21), so this
// endpoint IS the picker: each agent's list is what that agent, installed on
// this machine, answers - or what this machine's models.json says - and an agent
// that cannot be asked offers nothing and says why. The agents' own queries are
// exercised against fake CLIs in tests/lib/agentModelQueries.test.js; here the
// queries are stubbed and the rules between the layers are pinned.
//
// Plain http harness + global fetch (supertest is not a dependency of this package).

import { jest } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';

import modelsRouter from '../../lib/routes/models.js';
import {
  buildCatalog,
  onCatalogAsked,
  refreshCatalogSources,
  reportSavedModelsNotOffered,
  __resetCatalogCachesForTests
} from '../../lib/modelCatalog/index.js';
import { LIVE_QUERIES } from '../../lib/modelCatalog/liveQuery.js';
import { SESSION_TYPES } from '../../../shared/config/sessionTypes.js';

let server;
let baseUrl;
let rootDir;
const ORIGINAL_PROJECTS_ROOT = process.env.PROJECTS_ROOT;

// The harness talks to a real local http server, so tests that stub global.fetch
// for the catalog URL must still let those requests through.
const realFetch = globalThis.fetch;

async function api(method, route) {
  const res = await fetch(baseUrl + route, { method });
  return { status: res.status, body: await res.json() };
}

// models.json problems are reported ONLY as warnings — the catalog itself always
// degrades to what the agents answer — so the warning IS the whole user-facing signal
// for a typo. That makes it worth asserting on rather than treating as noise.
let warnSpy;

/** Did any warning mention this? */
function warned(fragment) {
  return warnSpy.mock.calls.some(args => args.join(' ').includes(fragment));
}

/** Write <PROJECTS_ROOT>/models.json and make the server adopt it. */
function writeModelsJson(raw) {
  fs.writeFileSync(
    path.join(rootDir, 'models.json'),
    typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2),
    'utf-8'
  );
  resetSources();
}

/**
 * Reset every layer AND stub the live queries as "nobody answered".
 *
 * The stub is not optional. GET /api/models awaits the first round of live
 * queries, and a real round STARTS every agent — so without this the suite
 * would shell out on every request, take seconds, and pass or fail depending on
 * which agents the machine running it happens to have installed and signed in.
 * Tests that care about the live layer install their own results.
 */
function resetSources(live = {}) {
  // Values in, functions out: every test writes the ANSWER it wants and this
  // wraps it as a query, so a refresh re-runs the stub instead of a real CLI.
  __resetCatalogCachesForTests(
    Object.fromEntries(Object.entries(live).map(([agent, result]) => [agent, async () => result]))
  );
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(modelsRouter);
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-models-route-'));
  process.env.PROJECTS_ROOT = rootDir;
  // Each test starts with no file present and no agent answering. The module
  // caches, so this must be explicit — otherwise one test's models.json would
  // leak into the next and the assertions below would depend on test ORDER.
  resetSources();
});

afterEach(() => {
  if (ORIGINAL_PROJECTS_ROOT === undefined) delete process.env.PROJECTS_ROOT;
  else process.env.PROJECTS_ROOT = ORIGINAL_PROJECTS_ROOT;
  fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  resetSources();
  warnSpy.mockRestore();
});

// What "nobody answered" looks like for one agent: nothing offered, and why.
const NONE = { models: [], default_model: null, source: 'none' };

describe('GET /api/models', () => {
  test('answers 200 with a catalog covering every session type', async () => {
    const res = await fetch(`${baseUrl}/api/models`);
    expect(res.status).toBe(200);

    const body = await res.json();
    // No `version` field. Nothing ever read it, and a number nobody branches on
    // that LOOKS like a contract is worse than no field at all.
    expect(body.version).toBeUndefined();
    // Compared against the SHARED list rather than a literal: what is worth
    // pinning is that the route serves EVERY declared session type.
    expect(Object.keys(body.agents).sort()).toEqual([...SESSION_TYPES].sort());
    expect(SESSION_TYPES).toContain('codex');
  });

  test('NOTHING IS BUILT IN: with no agent answering and no file, every agent offers no models and says why', async () => {
    const { status, body } = await api('GET', '/api/models');

    expect(status).toBe(200);
    for (const sessionType of SESSION_TYPES) {
      expect(body.agents[sessionType]).toEqual({ ...NONE, reason: 'This agent has not been asked for its models' });
    }
  });

  test('the reason an agent gives for having no list is passed on, per agent', async () => {
    resetSources({
      claude: { models: [], reason: 'Claude Code is not installed' },
      codex: { models: [], reason: 'Codex is not installed' },
      grok: { models: ['grok-4.6'], default_model: 'grok-4.6' }
    });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.claude).toEqual({ ...NONE, reason: 'Claude Code is not installed' });
    expect(body.agents.codex).toEqual({ ...NONE, reason: 'Codex is not installed' });
    // One agent, of any kind, is enough: it is offered in full on its own.
    expect(body.agents.grok).toMatchObject({ source: 'live-query', default_model: 'grok-4.6' });
    expect(body.agents.grok.reason).toBeUndefined();
  });

  test('a live query that throws offers nothing for that agent, says so, and stops no other', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    __resetCatalogCachesForTests({
      claude: async () => { throw new Error('boom'); },
      grok: async () => ({ models: ['grok-4.6'], default_model: 'grok-4.6' })
    });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.claude).toEqual({ ...NONE, reason: 'Asking it failed: boom' });
    expect(body.agents.grok.source).toBe('live-query');
  });

  test('every model offered carries what the picker renders', async () => {
    resetSources({ grok: { models: ['grok-4.6', 'grok-4.5'], default_model: 'grok-4.6' } });

    const { body } = await api('GET', '/api/models');

    for (const model of body.agents.grok.models) {
      expect(typeof model.id).toBe('string');
      expect(model.name.length).toBeGreaterThan(0);
      expect(model.short_name.length).toBeGreaterThan(0);
    }
  });
});

describe('buildCatalog()', () => {
  test('is pure — repeated calls produce equal catalogs', () => {
    expect(buildCatalog()).toEqual(buildCatalog());
  });
});

// ---------------------------------------------------------------------------
// EVERY AGENT IS ASKED (Brett, 2026-11-21) - Claude Code included
// ---------------------------------------------------------------------------

describe('every agent has a live query', () => {
  test('Claude Code, Codex, Copilot and Grok are all asked', async () => {
    // Codex's query is its plugin's (plugins/codex), added when plugins load at start.
    const { loadPlugins } = await import('../../lib/plugins.js');
    await loadPlugins({ paths: [] });
    expect(Object.keys(LIVE_QUERIES).sort()).toEqual([...SESSION_TYPES].sort());
  });
});

// ---------------------------------------------------------------------------
// models.json — this machine's own list (docs/TODOs/017 Phase 4)
// ---------------------------------------------------------------------------
//
// THE POINT: "I have way more at work" (Brett). The work box lists the models
// its paid Copilot plan actually exposes in a file beside projects.json, and the
// home box is untouched. No rebuild, no release, no version bump.
//
// The whole layer is optional, so the dominant risk is not that it does the
// wrong thing — it is that it SILENTLY does nothing. Both directions are covered.

describe('models.json — this machine\'s list for an agent that gives none, and its default', () => {
  test('replaces that agent\'s list, and leaves every other agent alone', async () => {
    writeModelsJson({ agents: { copilot: { models: ['work-only-model'] } } });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.copilot.models.map(m => m.id)).toEqual(['work-only-model']);
    expect(body.agents.copilot.source).toBe('local-file');
    expect(body.agents.claude.source).toBe('none');
    expect(body.agents.grok.source).toBe('none');
  });

  test('what the agent itself answers wins over the file\'s list for the SAME agent (2026-12-01)', async () => {
    // A list written months ago must not stand in for what the agent offers
    // today: a project then starts on whatever is at the top of the old list.
    writeModelsJson({ agents: { grok: { models: ['from-the-file'] } } });
    __resetCatalogCachesForTests({ grok: async () => ({ models: ['from-the-agent'], default_model: 'from-the-agent' }) });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.models.map(m => m.id)).toEqual(['from-the-agent']);
    expect(body.agents.grok.default_model).toBe('from-the-agent');
    expect(body.agents.grok.source).toBe('live-query');
    expect(warned('the "grok" list is not used')).toBe(true);
  });

  test('an id is named readably from itself, never blank', async () => {
    // short_name is what the toolbar's aria-label reads out, so it can never be
    // empty - and since 2026-11-01 it is readable ("Grok 5 Preview"), not the
    // raw id (Brett: a Grok status bar read "grok-4.7").
    writeModelsJson({ agents: { grok: { models: ['grok-5-preview'] } } });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.models[0]).toEqual({
      id: 'grok-5-preview', name: 'Grok 5 Preview', short_name: 'Grok 5 Preview'
    });
  });

  test('a model written as an OBJECT is refused — a model is an id', async () => {
    writeModelsJson({ agents: { grok: { models: [{ id: 'grok-4.6' }] } } });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.source).toBe('none');
    expect(body.agents.grok.models).toEqual([]);
  });

  test('_-prefixed keys are notes; any other unknown key is reported', async () => {
    // A typo like "modles" would otherwise do nothing at all, with no error
    // anywhere — indistinguishable from the feature being broken.
    writeModelsJson({
      _doc: 'work box, updated 2026-09',
      agents: { _note: 'ignore me', grok: { models: ['grok-4.6'], modles: ['typo'] } }
    });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.models.map(m => m.id)).toEqual(['grok-4.6']);
    expect(warned('modles')).toBe(true);
    expect(warned('_doc')).toBe(false);
    expect(warned('_note')).toBe(false);
  });

  test('defaultModel alone sets the default and KEEPS the agent\'s own list', async () => {
    writeModelsJson({ agents: { grok: { defaultModel: 'grok-4.5' } } });
    __resetCatalogCachesForTests({ grok: async () => ({ models: ['grok-4.6', 'grok-4.5'], default_model: 'grok-4.6' }) });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.default_model).toBe('grok-4.5');
    expect(body.agents.grok.models.map(m => m.id)).toEqual(['grok-4.6', 'grok-4.5']);
    // Only the list — not the default — makes an agent 'local-file'.
    expect(body.agents.grok.source).toBe('live-query');
  });

  test('a defaultModel that is not in the list is refused, and the agent\'s own default stands', async () => {
    // The picker checks one of its own rows: a default that is not in the list
    // would show one model while the session ran another.
    writeModelsJson({ agents: { grok: { defaultModel: 'model-that-does-not-exist' } } });
    __resetCatalogCachesForTests({ grok: async () => ({ models: ['grok-4.6', 'grok-4.5'], default_model: 'grok-4.5' }) });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.default_model).toBe('grok-4.5');
    expect(warned('model-that-does-not-exist')).toBe(true);
  });

  test('a list with no default picks the first FROM that list', async () => {
    writeModelsJson({ agents: { copilot: { models: ['gpt-5.6-sol', 'gpt-5.5'] } } });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.copilot.default_model).toBe('gpt-5.6-sol');
  });

  test('tolerates a UTF-8 BOM', async () => {
    // PowerShell and Notepad both write one. The file looks perfect in an editor
    // and JSON.parse throws — and this file is meant to be hand-edited.
    writeModelsJson(
      String.fromCharCode(0xFEFF) +
      JSON.stringify({ agents: { grok: { models: ['grok-bom-ok'] } } })
    );

    const { body } = await api('GET', '/api/models');
    expect(body.agents.grok.models.map(m => m.id)).toEqual(['grok-bom-ok']);
  });

  test.each([
    ['invalid JSON', '{ not json at all'],
    ['no agents key', JSON.stringify({ _doc: 'a note and nothing else' })],
    ['agents is not an object', JSON.stringify({ agents: 'nope' })],
    ['an empty list after filtering', JSON.stringify({ agents: { grok: { models: ['', null, 42] } } })],
    ['an unknown agent name', JSON.stringify({ agents: { gemini: { models: ['gemini-3'] } } })]
  ])('%s → the agents\' own answers stand, and nothing throws', async (_label, raw) => {
    fs.writeFileSync(path.join(rootDir, 'models.json'), raw, 'utf-8');
    resetSources({ grok: { models: ['grok-4.6'], default_model: 'grok-4.6' } });

    const { status, body } = await api('GET', '/api/models');

    expect(status).toBe(200);
    expect(body.agents.grok).toMatchObject({ source: 'live-query', default_model: 'grok-4.6' });
    expect(body.agents.claude.source).toBe('none');
  });

  test('no PROJECTS_ROOT at all is normal, not an error', async () => {
    delete process.env.PROJECTS_ROOT;
    resetSources({ grok: { models: ['grok-4.6'], default_model: 'grok-4.6' } });

    const { status, body } = await api('GET', '/api/models');

    expect(status).toBe(200);
    expect(body.agents.grok.source).toBe('live-query');
  });

  test('a default, where there is one, is always in its own list', async () => {
    writeModelsJson({
      agents: {
        claude: { models: ['only-one'], defaultModel: 'something-else' },
        copilot: { models: ['a', 'b'] },
        grok: { defaultModel: 'nonsense' }
      }
    });

    const { body } = await api('GET', '/api/models');

    for (const entry of Object.values(body.agents)) {
      if (entry.models.length === 0) expect(entry.default_model).toBeNull();
      else expect(entry.models.some(m => m.id === entry.default_model)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// POST /api/reload-models
// ---------------------------------------------------------------------------

describe('POST /api/reload-models', () => {
  test('picks up an edited models.json with NO server restart', async () => {
    // Without this the file would only apply at boot, and "edit the file, see
    // the picker change" would mean a restart — which drops every running session.
    const before = await api('GET', '/api/models');
    expect(before.body.agents.grok.source).toBe('none');

    // Write it WITHOUT the test helper's reload, so the endpoint is what adopts it.
    fs.writeFileSync(
      path.join(rootDir, 'models.json'),
      JSON.stringify({ agents: { grok: { models: ['grok-brand-new'] } } }),
      'utf-8'
    );

    // A GET still serves the cached answer — proving the reload is doing the work.
    const stale = await api('GET', '/api/models');
    expect(stale.body.agents.grok.source).toBe('none');

    const reload = await api('POST', '/api/reload-models');
    expect(reload.status).toBe(200);
    expect(reload.body.success).toBe(true);
    // The response carries the new catalog, so a client needs one round trip.
    expect(reload.body.catalog.agents.grok.models.map(m => m.id)).toEqual(['grok-brand-new']);

    const after = await api('GET', '/api/models');
    expect(after.body.agents.grok.models.map(m => m.id)).toEqual(['grok-brand-new']);
    expect(after.body.agents.grok.source).toBe('local-file');
  });

  test('a file DELETED between reloads goes back to what the agent answers', async () => {
    fs.writeFileSync(path.join(rootDir, 'models.json'), JSON.stringify({ agents: { grok: { models: ['temporary'] } } }), 'utf-8');
    let answer = { models: [], reason: 'Grok did not answer' };
    __resetCatalogCachesForTests({ grok: async () => answer });
    expect((await api('GET', '/api/models')).body.agents.grok.source).toBe('local-file');

    answer = { models: ['grok-4.6'], default_model: 'grok-4.6' };

    fs.rmSync(path.join(rootDir, 'models.json'));
    await api('POST', '/api/reload-models');

    const { body } = await api('GET', '/api/models');
    expect(body.agents.grok.models.map(m => m.id)).toEqual(['grok-4.6']);
    expect(body.agents.grok.source).toBe('live-query');
  });

  test('reloading onto a BROKEN file keeps serving a usable catalog', async () => {
    writeModelsJson({ agents: { grok: { models: ['was-fine'] } } });

    fs.writeFileSync(path.join(rootDir, 'models.json'), '{ broken', 'utf-8');
    const reload = await api('POST', '/api/reload-models');

    // Reporting success is correct: the reload ran. The file was rejected, which
    // is logged, and the stale list is not kept.
    expect(reload.status).toBe(200);
    expect(reload.body.catalog.agents.grok.models).toEqual([]);
    expect(warned('Ignoring models.json')).toBe(true);
  });

  test('asks the agents again, so a newly installed or signed-in agent shows its models', async () => {
    let answer = { models: [], reason: 'Grok is not installed' };
    __resetCatalogCachesForTests({ grok: async () => answer });
    expect((await api('GET', '/api/models')).body.agents.grok).toEqual({ ...NONE, reason: 'Grok is not installed' });

    answer = { models: ['grok-after'], default_model: 'grok-after' };
    const reload = await api('POST', '/api/reload-models');

    expect(reload.body.catalog.agents.grok.models.map(m => m.id)).toEqual(['grok-after']);
    expect(reload.body.catalog.agents.grok.source).toBe('live-query');
  });

  test('is idempotent — reloading twice changes nothing', async () => {
    writeModelsJson({ agents: { copilot: { models: ['x', 'y'] } } });

    const first = await api('POST', '/api/reload-models');
    const second = await api('POST', '/api/reload-models');

    expect(second.body.catalog).toEqual(first.body.catalog);
  });
});

// ---------------------------------------------------------------------------
// What the agent itself answers
// ---------------------------------------------------------------------------

describe('the live query', () => {
  test('a live answer is the list, with the agent\'s own default, and says so in `source`', async () => {
    resetSources({ grok: { models: ['grok-4.6', 'grok-9-unreleased'], default_model: 'grok-9-unreleased' } });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.models.map(m => m.id)).toEqual(['grok-4.6', 'grok-9-unreleased']);
    expect(body.agents.grok.default_model).toBe('grok-9-unreleased');
    expect(body.agents.grok.source).toBe('live-query');
    // Only the agent that answered is affected.
    expect(body.agents.claude.source).toBe('none');
  });

  test('the agent\'s own name and efforts for a model are carried', async () => {
    resetSources({
      codex: {
        models: ['gpt-6-astra'], default_model: 'gpt-6-astra',
        efforts: { 'gpt-6-astra': ['low', 'ultra'] }
      }
    });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.codex.models).toEqual([
      { id: 'gpt-6-astra', name: 'GPT 6 Astra', short_name: 'GPT 6 Astra', efforts: ['low', 'ultra'] }
    ]);
  });

  test('a default the agent names outside its list is no default: none is guessed (2026-12-01)', async () => {
    // A guessed first entry would start a project on a model nobody chose.
    // With none, the agent is started with no model and runs its own.
    resetSources({ grok: { models: ['only-this-one'], default_model: 'something-else' } });

    const { body } = await api('GET', '/api/models');

    expect(body.agents.grok.default_model).toBeNull();
  });
});

describe('every round of asking ends in an event, and a check of the saved models (2026-12-01)', () => {
  test('a listener hears the end of the first round and of every reload, with the new lists in place', async () => {
    let answer = { models: ['grok-old'], default_model: 'grok-old' };
    __resetCatalogCachesForTests({ grok: async () => answer });
    const heard = [];
    onCatalogAsked(() => heard.push(buildCatalog().agents.grok.models.map(m => m.id)));

    await api('GET', '/api/models');
    answer = { models: ['grok-new'], default_model: 'grok-new' };
    await refreshCatalogSources();

    expect(heard).toEqual([['grok-old'], ['grok-new']]);
  });

  test('each project saved on a model its agent no longer offers is said once; the same model under another id is not', async () => {
    resetSources({
      claude: {
        models: ['default', 'opus', 'sonnet'], default_model: 'default',
        meta: { opus: { resolved_model: 'claude-opus-5-5' }, default: { resolved_model: 'claude-sonnet-5-5' } }
      }
    });
    await api('GET', '/api/models');
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    const lines = reportSavedModelsNotOffered({
      photosorter: { model: 'claude-opus-5[1m]', session_type: 'claude' },
      kept: { model: 'claude-opus-5-5' },
      plain: { model: 'sonnet', session_type: 'claude' },
      none: {},
      nothingAsked: { model: 'grok-4', session_type: 'grok' }
    });
    logSpy.mockRestore();

    expect(lines).toEqual([
      `[MODELS] Project 'photosorter' is saved on "claude-opus-5[1m]", which claude does not offer here now - it starts on the default until a model is chosen.`
    ]);
  });
});

describe('refreshCatalogSources()', () => {
  test('re-reads the file layer without a restart', async () => {
    // Read FIRST, so the file layer is cached as "there is no file". Skipping
    // this would prove nothing: the cache is lazy, so a first read after the
    // write would pick the file up on its own and the refresh would be untested.
    expect((await api('GET', '/api/models')).body.agents.copilot.source).toBe('none');

    fs.writeFileSync(
      path.join(rootDir, 'models.json'),
      JSON.stringify({ agents: { copilot: { models: ['appeared-later'] } } }),
      'utf-8'
    );

    // Still stale — a GET must not be a disk read.
    expect((await api('GET', '/api/models')).body.agents.copilot.source).toBe('none');

    // No re-stub needed afterwards: the seam replaces the QUERIES, so a refresh
    // re-runs the same stubs rather than re-arming the real CLI-spawning ones.
    await refreshCatalogSources();

    expect((await api('GET', '/api/models')).body.agents.copilot.models.map(m => m.id))
      .toEqual(['appeared-later']);
  });
});
