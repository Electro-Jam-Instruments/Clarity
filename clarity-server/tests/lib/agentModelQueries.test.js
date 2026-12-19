/**
 * EVERY AGENT'S MODEL LIST COMES FROM THE AGENT INSTALLED ON THIS MACHINE
 * (Brett, 2026-11-21: "assume all models will change over time, and that you
 * don't know when someone will install, or which client or agent they want").
 *
 * Each agent is asked for real here, through the product's own query, against a
 * fake of its CLI: tests/fixtures/fake-claude-cli.mjs (the `initialize` control
 * request), tests/fixtures/fake-acp-agent.mjs (Codex and Copilot: session/new's
 * model option) and a two-line stand-in for `grok models`. For each: installed
 * and answering, not installed, and answering with a changed list.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import {
    queryClaudeModels
} from '../../lib/modelCatalog/liveQuery.js';
import { queryCodexModels } from '../fixtures/codexPlugin.js';
import { queryCopilotModels } from '../fixtures/copilotPlugin.js';
import { queryGrokModels } from '../fixtures/grokPlugin.js';
import {
    buildCatalog, offeredModel, refreshCatalogSources, whenAgentAsked, whenLiveQueriesSettled, __resetCatalogCachesForTests
} from '../../lib/modelCatalog/index.js';
import { resolveLaunchParams } from '../../lib/socket/handlers.js';
import { setLaunchModelResolver, launchModel, modelsReady } from '../../lib/socket/launchModel.js';
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const ENV = ['COPILOT_HOME', 'FAKE_ACP_CWD_FILE', 'CLAUDE_CMD_PATH', 'FAKE_CLI_NO_CONTEXT_USAGE', 'FAKE_CLI_MODELS_FILE', 'FAKE_CLI_SILENT_INIT', 'FAKE_CLI_PID_FILE', 'FAKE_CLI_ORPHAN_PID_FILE', 'FAKE_CLI_REQUESTS_FILE', 'CLAUDE_CODE_DISABLE_1M_CONTEXT', 'FAKE_ACP_SCRIPT', 'FAKE_GROK_OUTPUT', 'PROJECTS_ROOT'];

let dir;
let saved;

/** A launchable command for a node script: a .cmd shim on Windows, as the real agents are. */
function commandFor(script, name) {
    if (process.platform === 'win32') {
        const cmd = path.join(dir, `${name}.cmd`);
        fs.writeFileSync(cmd, `@node "${script}" %*\r\n`);
        return cmd;
    }
    const sh = path.join(dir, name);
    fs.writeFileSync(sh, `#!/bin/sh\nexec node "${script}" "$@"\n`, { mode: 0o755 });
    return sh;
}

const notThere = () => path.join(dir, process.platform === 'win32' ? 'no-such-agent.cmd' : 'no-such-agent');

/** Is this process still running? */
function alive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
}

/**
 * Has this ended within a few seconds - a process (its pid), or anything a
 * function says is still there? A query answers FIRST and cleans up after
 * (review H3, M9), so the cleanup is observed, not assumed.
 */
async function endsSoon(what) {
    const there = typeof what === 'function' ? what : () => alive(what);
    for (let i = 0; i < 50 && there(); i++) await new Promise(r => setTimeout(r, 100));
    return !there();
}

beforeEach(() => {
    saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-agent-models-'));
    // No models.json unless a test writes one.
    process.env.PROJECTS_ROOT = dir;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    __resetCatalogCachesForTests();
});

afterEach(() => {
    // A process a test left outside the query's tree on purpose (FAKE_CLI_ORPHAN_PID_FILE).
    const orphan = path.join(dir, 'orphan.pid');
    if (fs.existsSync(orphan)) { try { process.kill(Number(fs.readFileSync(orphan, 'utf8'))); } catch { /* gone */ } }
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    jest.restoreAllMocks();
    __resetCatalogCachesForTests();
    setLaunchModelResolver(null);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

// The shape Claude Code 2.1.329 answered with (2026-11-21), cut to four entries.
// fake_context_window is what the fake says get_context_usage is for that model
// (measured the same day: Opus 5.5 1M, the older two 200K); it is not sent.
const CLAUDE_ANSWER = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], fake_context_window: 1000000 },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], fake_context_window: 1000000 },
    { value: 'claude-sonnet-4-6', resolvedModel: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
    { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' }
];
// What the catalog offers for it: each size Claude Code confirmed.
const CLAUDE_CHOICES = ['default', 'default[200k]', 'opus', 'opus[200k]', 'claude-sonnet-4-6', 'claude-haiku-4-5-20251001'];

/** Point the fake Claude Code at a model list; returns the command that starts it. */
function fakeClaude(models = CLAUDE_ANSWER) {
    const file = path.join(dir, 'claude-models.json');
    fs.writeFileSync(file, JSON.stringify(models));
    process.env.FAKE_CLI_MODELS_FILE = file;
    return commandFor(path.join(FIXTURES, 'fake-claude-cli.mjs'), 'fake-claude');
}

describe('Claude Code is asked for its models over its own control channel', () => {
    test('installed and answering: the list is parsed and mapped, with each model\'s own efforts', async () => {
        const answer = await queryClaudeModels({ command: fakeClaude() });

        expect(answer.reason).toBeUndefined();
        expect(answer.models).toEqual(CLAUDE_CHOICES);
        expect(answer.meta.opus).toEqual({ name: 'Opus 5.5, 1M context', short_name: 'Opus 5.5, 1M context', model_name: 'Opus 5.5', resolved_model: 'claude-opus-5-5', context_window: 1000000 });
        // Ultracode is a Claude Code setting on top of xhigh, so it follows xhigh.
        expect(answer.efforts.opus).toEqual(['low', 'medium', 'high', 'xhigh', 'max', 'ultracode']);
        expect(answer.efforts['claude-sonnet-4-6']).toEqual(['low', 'medium', 'high', 'max']);
        // A model that lists no levels is given none.
        expect(answer.efforts['claude-haiku-4-5-20251001']).toBeUndefined();
    });

    test('`default` is the default, and claims no model: Claude Code chooses it, and it moves', async () => {
        const answer = await queryClaudeModels({ command: fakeClaude() });

        expect(answer.default_model).toBe('default');
        // Claude Code describes it as Opus 5.5 (resolvedModel), but answered with
        // Sonnet 5.5 for weeks: the page names the model from the session's own events.
        expect(answer.meta.default).toEqual({ name: 'Default (Claude Code chooses), 1M context', short_name: 'Default (Claude Code chooses), 1M context', model_name: 'Default', resolved_model: 'claude-opus-5-5', context_window: 1000000 });
        expect(answer.meta.default.name).not.toMatch(/Opus/);
    });

    test('it is the program a session starts (CLAUDE_CMD_PATH), and no prompt is sent', async () => {
        process.env.CLAUDE_CMD_PATH = fakeClaude();

        const answer = await queryClaudeModels();

        // The fake answers a prompt with a `received_input` line and a result; the
        // query reads only the control response, so a list back is all that came.
        expect(answer.models).toEqual(CLAUDE_CHOICES);
    });

    test('not installed: no Claude models, and the reason', async () => {
        expect(await queryClaudeModels({ command: notThere() })).toEqual({ models: [], reason: 'Claude Code is not installed' });
    });

    test('a Claude Code that never answers ends at the request timeout, with the reason, and leaves no process behind', async () => {
        const command = fakeClaude();
        process.env.FAKE_CLI_SILENT_INIT = '1';
        process.env.FAKE_CLI_PID_FILE = path.join(dir, 'claude.pid');

        const answer = await queryClaudeModels({ command, timeoutMs: 3000 });

        expect(answer).toEqual({ models: [], reason: 'Claude Code did not answer in 3 seconds' });
        const pid = Number(fs.readFileSync(process.env.FAKE_CLI_PID_FILE, 'utf8'));
        expect(pid).toBeGreaterThan(0);
        expect(await endsSoon(pid)).toBe(true);
    });

    test('a Claude Code whose output stays open after the kill still ends at the request timeout (review H3)', async () => {
        const command = fakeClaude();
        process.env.FAKE_CLI_SILENT_INIT = '1';
        // A process outside the tree holds the output open, so 'close' never comes.
        process.env.FAKE_CLI_ORPHAN_PID_FILE = path.join(dir, 'orphan.pid');
        const started = Date.now();

        const answer = await queryClaudeModels({ command, timeoutMs: 2000 });

        expect(answer).toEqual({ models: [], reason: 'Claude Code did not answer in 2 seconds' });
        // Bounded, not exact: a slow machine or a CI runner gets room (3x).
        expect(Date.now() - started).toBeLessThan(24000);
        expect(alive(Number(fs.readFileSync(process.env.FAKE_CLI_ORPHAN_PID_FILE, 'utf8')))).toBe(true);
    }, 60000);

    test('an answered query leaves no process behind either', async () => {
        const command = fakeClaude();
        process.env.FAKE_CLI_PID_FILE = path.join(dir, 'claude.pid');

        await queryClaudeModels({ command });

        expect(await endsSoon(Number(fs.readFileSync(process.env.FAKE_CLI_PID_FILE, 'utf8')))).toBe(true);
    });

    test('reload asks again: a changed list is the new list', async () => {
        const command = fakeClaude();
        __resetCatalogCachesForTests({ claude: () => queryClaudeModels({ command }) });
        await whenLiveQueriesSettled();
        expect(buildCatalog().agents.claude).toMatchObject({ source: 'live-query', default_model: 'default' });
        expect(buildCatalog().agents.claude.models.map(m => m.id)).toEqual(CLAUDE_CHOICES);

        fakeClaude([{ value: 'default', resolvedModel: 'claude-opus-6', displayName: 'Default (recommended)' }, { value: 'opus', resolvedModel: 'claude-opus-6', displayName: 'Opus 6' }]);
        await refreshCatalogSources();

        expect(buildCatalog().agents.claude.models.map(m => m.short_name)).toEqual(['Default (Claude Code chooses), 200K context', 'Opus 6, 200K context']);
    });
});

describe('each Claude model at each context size Claude Code confirms, asked with no prompt (H1)', () => {
    test('both sizes of a 1M model are offered and named; a 200K model is offered once', async () => {
        const answer = await queryClaudeModels({ command: fakeClaude() });

        expect(answer.models).toEqual(CLAUDE_CHOICES);
        expect(answer.meta['opus[200k]']).toEqual({ name: 'Opus 5.5, 200K context', short_name: 'Opus 5.5, 200K context', model_name: 'Opus 5.5', resolved_model: 'claude-opus-5-5', context_window: 200000 });
        expect(answer.meta['default[200k]'].name).toBe('Default (Claude Code chooses), 200K context');
        expect(answer.meta['claude-sonnet-4-6']).toMatchObject({ name: 'Sonnet 4.6, 200K context', context_window: 200000 });
        // The same model, so the same efforts at either size.
        expect(answer.efforts['opus[200k]']).toEqual(answer.efforts.opus);
    });

    test('no prompt, no set_model, no token counting: only initialize, apply_flag_settings and a summary get_context_usage', async () => {
        const command = fakeClaude();
        process.env.FAKE_CLI_REQUESTS_FILE = path.join(dir, 'requests.txt');

        await queryClaudeModels({ command });

        const asked = fs.readFileSync(process.env.FAKE_CLI_REQUESTS_FILE, 'utf8').trim().split(/\r?\n/);
        expect(new Set(asked)).toEqual(new Set(['initialize', 'apply_flag_settings', 'get_context_usage summary']));
        // One process: each model twice (own size, then with 1M off), plus the one switch of environment.
        expect(asked.filter(a => a === 'get_context_usage summary')).toHaveLength(2 * CLAUDE_ANSWER.length);
        expect(asked.filter(a => a === 'apply_flag_settings')).toHaveLength(2 * CLAUDE_ANSWER.length + 1);
    });

    test('a 1M entry Claude Code lists beside the plain model is that model\'s 1M choice; nothing more is added', async () => {
        const answer = await queryClaudeModels({ command: fakeClaude([
            { value: 'claude-sonnet-4-6', resolvedModel: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6' },
            { value: 'claude-sonnet-4-6[1m]', resolvedModel: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6 (1M context)' }
        ]) });

        expect(answer.models).toEqual(['claude-sonnet-4-6', 'claude-sonnet-4-6[1m]']);
        expect(answer.models.map(id => answer.meta[id].name)).toEqual(['Sonnet 4.6, 200K context', 'Sonnet 4.6, 1M context']);
        // Its name without the size, for "Default, now Sonnet 4.6, 1M context".
        expect(answer.models.map(id => answer.meta[id].model_name)).toEqual(['Sonnet 4.6', 'Sonnet 4.6']);
    });

    test('with the 1M window already off for this server, every model is one 200K choice', async () => {
        const command = fakeClaude();
        process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT = '1';

        const answer = await queryClaudeModels({ command });

        expect(answer.models).toEqual(CLAUDE_ANSWER.map(m => m.value));
        expect(answer.models.every(id => answer.meta[id].context_window === 200000)).toBe(true);
    });

    test('a Claude Code that cannot say its sizes: the list stands, and nothing is said about size', async () => {
        const command = fakeClaude();
        process.env.FAKE_CLI_NO_CONTEXT_USAGE = '1';

        const answer = await queryClaudeModels({ command });

        expect(answer.models).toEqual(CLAUDE_ANSWER.map(m => m.value));
        expect(answer.meta.opus).toEqual({ name: 'Opus 5.5', short_name: 'Opus 5.5', model_name: 'Opus 5.5', resolved_model: 'claude-opus-5-5' });
    });
});

// ---------------------------------------------------------------------------
// The catalog: no built-in list for any agent
// ---------------------------------------------------------------------------

describe('with no Claude Code, the catalog offers no Claude models and says why', () => {
    test('source none, the reason, no default', async () => {
        __resetCatalogCachesForTests({ claude: () => queryClaudeModels({ command: notThere() }) });
        await whenLiveQueriesSettled();

        expect(buildCatalog().agents.claude).toEqual({ models: [], default_model: null, source: 'none', reason: 'Claude Code is not installed' });
    });

    test('an old models.json list for Claude never stands in for what Claude Code answers (2026-12-01)', async () => {
        // The laptop's case: a hand-written list with an older Opus at its top
        // made that Opus the default, so a project left on Default (or on a
        // model the file did not name) was started on it.
        fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ agents: { claude: { models: ['claude-opus-5[1m]', 'opus'] } } }));
        const command = fakeClaude();
        __resetCatalogCachesForTests({ claude: () => queryClaudeModels({ command }) });
        await whenLiveQueriesSettled();
        setLaunchModelResolver(offeredModel);

        const claude = buildCatalog().agents.claude;
        expect(claude.source).toBe('live-query');
        expect(claude.default_model).toBe('default');
        expect(claude.models.map(m => m.id)).not.toContain('claude-opus-5[1m]');
        const project = (model) => () => ({ working_dir: dir, model });
        expect(resolveLaunchParams(project(null), 'p').effectiveModel).toBe('default');
        expect(resolveLaunchParams(project('sonnet'), 'p').effectiveModel).toBe('default');
        expect(resolveLaunchParams(project('claude-sonnet-4-6'), 'p').effectiveModel).toBe('claude-sonnet-4-6');
    });

    test('a Claude Code that lists no `default` gives no default; a project with none, or one it does not offer, is started with no model (2026-12-01)', async () => {
        const command = fakeClaude([
            { value: 'claude-opus-5[1m]', resolvedModel: 'claude-opus-5', displayName: 'Opus 5 (1M context)' },
            { value: 'claude-sonnet-4-6', resolvedModel: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6' }
        ]);
        __resetCatalogCachesForTests({ claude: () => queryClaudeModels({ command }) });
        await whenLiveQueriesSettled();
        setLaunchModelResolver(offeredModel);

        expect(buildCatalog().agents.claude.default_model).toBeNull();
        const project = (model) => () => ({ working_dir: dir, model });
        expect(resolveLaunchParams(project(null), 'p').effectiveModel).toBeNull();
        expect(resolveLaunchParams(project('sonnet'), 'p').effectiveModel).toBeNull();
        expect(resolveLaunchParams(project('default'), 'p').effectiveModel).toBeNull();
    });

    test('a models.json list stands when Claude Code is not installed at all', async () => {
        fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ agents: { claude: { models: ['claude-opus-5'] } } }));
        __resetCatalogCachesForTests({ claude: () => queryClaudeModels({ command: notThere() }) });
        await whenLiveQueriesSettled();

        expect(buildCatalog().agents.claude).toMatchObject({ source: 'local-file', default_model: 'claude-opus-5' });
    });
});

describe('the model a project is started on', () => {
    const project = (model) => () => ({ working_dir: dir, model });

    beforeEach(async () => {
        const command = fakeClaude();
        __resetCatalogCachesForTests({ claude: () => queryClaudeModels({ command }) });
        await whenLiveQueriesSettled();
        setLaunchModelResolver(offeredModel);
    });

    test('a saved model the list has is kept', () => {
        expect(resolveLaunchParams(project('claude-sonnet-4-6'), 'p').effectiveModel).toBe('claude-sonnet-4-6');
    });

    test('a saved full id starts on the entry that runs it, at its own size', () => {
        expect(resolveLaunchParams(project('claude-opus-5-5'), 'p').effectiveModel).toBe('opus');
    });

    test('a saved [1m] model keeps its 1M window: the entry Claude Code says is 1M (review H1)', () => {
        expect(resolveLaunchParams(project('opus[1m]'), 'p').effectiveModel).toBe('opus');
        expect(resolveLaunchParams(project('claude-opus-5-5[1m]'), 'p').effectiveModel).toBe('opus');
    });

    test('a saved 200K choice is kept; a [1m] Claude Code does not confirm starts on the model at its own size', () => {
        expect(resolveLaunchParams(project('opus[200k]'), 'p').effectiveModel).toBe('opus[200k]');
        expect(resolveLaunchParams(project('claude-sonnet-4-6[1m]'), 'p').effectiveModel).toBe('claude-sonnet-4-6');
    });

    test('a 200K choice is started as the model with the 1M window off in its environment; a [1m] id goes as it is', () => {
        const manager = new DirectCliSessionManager();

        const off = manager._buildCliArgs(dir, 'fresh', 'opus[200k]', false, null);
        expect(off.args[off.args.indexOf('--model') + 1]).toBe('opus');
        expect(off.env).toEqual({ CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' });
        const offDefault = manager._buildCliArgs(dir, 'fresh', 'default[200k]', false, null);
        expect(offDefault.args).not.toContain('--model');
        expect(offDefault.env).toEqual({ CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' });
        const on = manager._buildCliArgs(dir, 'fresh', 'claude-sonnet-4-6[1m]', false, null);
        expect(on.args[on.args.indexOf('--model') + 1]).toBe('claude-sonnet-4-6[1m]');
        expect(on.env).toEqual({});
    });

    test('a project saved on a model the list does not have starts on the default, and does not fail', () => {
        const launch = resolveLaunchParams(project('claude-opus-4-1[1m]'), 'p');

        expect(launch.ok).toBe(true);
        expect(launch.effectiveModel).toBe('default');
    });

    test('no saved model starts on the default', () => {
        expect(resolveLaunchParams(project(null), 'p').effectiveModel).toBe('default');
    });

    test('`default` is run by giving Claude Code no --model at all; a named model is passed', () => {
        const manager = new DirectCliSessionManager();

        expect(manager._buildCliArgs(dir, 'fresh', 'default', false, null).args).not.toContain('--model');
        const named = manager._buildCliArgs(dir, 'fresh', 'opus', false, null).args;
        expect(named[named.indexOf('--model') + 1]).toBe('opus');
    });

    test('an agent with no list starts on the saved model as it is, or with none saved, on its own', () => {
        expect(offeredModel('copilot', 'gpt-5.5')).toBe('gpt-5.5');
        expect(offeredModel('copilot')).toBeNull();
    });
});

describe('a session start waits for its own agent only, and never longer than that query (review H3, M1)', () => {
    /** A query that answers only when the test says. */
    function held(answer) {
        let release;
        const query = () => new Promise((resolve) => { release = () => resolve(answer); });
        return { query, release: () => release() };
    }
    const settledNow = async (promise) => Promise.race([promise.then(() => true), new Promise(r => setTimeout(() => r(false), 50))]);

    test('a Codex start does not wait for Claude Code', async () => {
        const claude = held({ models: ['opus'], default_model: 'opus' });
        __resetCatalogCachesForTests({ claude: claude.query, codex: async () => ({ models: ['gpt-5.5'], default_model: 'gpt-5.5' }) });
        setLaunchModelResolver(offeredModel, whenAgentAsked);

        expect(await settledNow(modelsReady('codex'))).toBe(true);
        expect(launchModel('codex', null)).toBe('gpt-5.5');
        expect(await settledNow(modelsReady('claude'))).toBe(false);

        claude.release();
        await whenLiveQueriesSettled();
        expect(launchModel('claude', null)).toBe('opus');
    });

    test('a start during a reload does not wait for the reload', async () => {
        let ask = 0;
        let release;
        __resetCatalogCachesForTests({ claude: () => (++ask === 1 ? Promise.resolve({ models: ['opus'], default_model: 'opus' }) : new Promise(r => { release = () => r({ models: ['opus'] }); })) });
        setLaunchModelResolver(offeredModel, whenAgentAsked);
        await whenLiveQueriesSettled();

        const reload = refreshCatalogSources();
        expect(await settledNow(modelsReady('claude'))).toBe(true);

        release();
        await reload;
    });

    test('a Claude Code that never answers: the start goes ahead at the query timeout, on the saved model or on none', async () => {
        const command = fakeClaude();
        process.env.FAKE_CLI_SILENT_INIT = '1';
        __resetCatalogCachesForTests({ claude: () => queryClaudeModels({ command, timeoutMs: 1500 }) });
        setLaunchModelResolver(offeredModel, whenAgentAsked);
        const started = Date.now();

        await modelsReady('claude');

        // Bounded, not exact: a slow machine or a CI runner gets room (3x).
        expect(Date.now() - started).toBeLessThan(18000);
        expect(launchModel('claude', 'claude-opus-5-5')).toBe('claude-opus-5-5');
        expect(launchModel('claude', null)).toBeNull();
    }, 60000);
});

describe('reload is bounded: one round at a time, and the newest answer stands (review H4)', () => {
    const delay = (ms) => new Promise(r => setTimeout(r, ms));

    test('ten reloads during a round start one more round, not ten', async () => {
        let asks = 0;
        const pending = [];
        __resetCatalogCachesForTests({ claude: () => { asks++; return new Promise(r => pending.push(r)); } });

        const first = whenLiveQueriesSettled();
        const reloads = Array.from({ length: 10 }, () => refreshCatalogSources());
        expect(asks).toBe(1);

        pending.shift()({ models: ['opus'] });
        await first;
        await delay(10);
        // The one round queued behind the first, shared by all ten.
        expect(asks).toBe(2);

        pending.shift()({ models: ['opus'] });
        await Promise.all(reloads);
        expect(asks).toBe(2);
    });

    test('a slow round that started first never overwrites the answer of the round after it', async () => {
        let asks = 0;
        // The first round answers late with the old list; the next answers at once with the new one.
        __resetCatalogCachesForTests({ claude: () => (++asks === 1 ? delay(300).then(() => ({ models: ['old'] })) : Promise.resolve({ models: ['new'] })) });

        await Promise.all([refreshCatalogSources(), refreshCatalogSources()]);

        expect(buildCatalog().agents.claude.models.map(m => m.id)).toEqual(['new']);
    });
});

// ---------------------------------------------------------------------------
// Grok
// ---------------------------------------------------------------------------

/** A stand-in for `grok models`: prints what FAKE_GROK_OUTPUT holds. */
function fakeGrok(output) {
    const out = path.join(dir, 'grok-output.txt');
    fs.writeFileSync(out, output);
    process.env.FAKE_GROK_OUTPUT = out;
    const script = path.join(dir, 'fake-grok.mjs');
    fs.writeFileSync(script, "import fs from 'fs'\nprocess.stdout.write(fs.readFileSync(process.env.FAKE_GROK_OUTPUT, 'utf8'))\n");
    return commandFor(script, 'fake-grok');
}

describe('Grok is asked with `grok models`', () => {
    test('installed and answering: its list, its own default, and the levels its effort flag takes', async () => {
        const answer = await queryGrokModels({ command: fakeGrok('Default model: grok-4.6\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n') });

        expect(answer).toEqual({
            models: ['grok-4.6', 'grok-4.5'],
            default_model: 'grok-4.6',
            efforts: { 'grok-4.6': ['low', 'medium', 'high'], 'grok-4.5': ['low', 'medium', 'high'] }
        });
    });

    test('not installed: no Grok models, and the reason', async () => {
        expect(await queryGrokModels({ command: notThere() })).toEqual({ models: [], reason: 'Grok is not installed' });
    });

    test('a changed list is the new list, default and all', async () => {
        const command = fakeGrok('Default model: grok-4.6\nAvailable models:\n  * grok-4.6 (default)\n');
        __resetCatalogCachesForTests({ grok: () => queryGrokModels({ command }) });
        await whenLiveQueriesSettled();
        expect(buildCatalog().agents.grok.models.map(m => m.id)).toEqual(['grok-4.6']);

        fakeGrok('Default model: grok-5\nAvailable models:\n  * grok-5 (default)\n  - grok-5-fast\n');
        await refreshCatalogSources();

        const grok = buildCatalog().agents.grok;
        expect(grok.models.map(m => m.id)).toEqual(['grok-5', 'grok-5-fast']);
        expect(grok.models.map(m => m.short_name)).toEqual(['Grok 5', 'Grok 5 Fast']);
        expect(grok.default_model).toBe('grok-5');
    });

    test('it ran and listed nothing: no models, and the reason', async () => {
        const answer = await queryGrokModels({ command: fakeGrok('Please sign in.\n') });

        expect(answer).toEqual({ models: [], reason: 'Grok ran but listed no models (it may be signed out)' });
    });
});

// ---------------------------------------------------------------------------
// Codex and Copilot (ACP)
// ---------------------------------------------------------------------------

/** Point the fake ACP agent at a model option (or none); returns the command that starts it. */
function fakeAcp(models, current) {
    const script = path.join(dir, 'acp-script.json');
    fs.writeFileSync(script, JSON.stringify({
        turns: [],
        session_new: models
            ? { configOptions: [{ id: 'model', category: 'model', currentValue: current, options: models.map(value => ({ value, name: value })) }] }
            : { configOptions: [{ id: 'mode', category: 'mode', currentValue: 'agent', options: [{ value: 'agent', name: 'Agent' }] }] }
    }));
    process.env.FAKE_ACP_SCRIPT = script;
    return commandFor(path.join(FIXTURES, 'fake-acp-agent.mjs'), 'fake-acp');
}

describe.each([
    ['codex', 'Codex', queryCodexModels],
    ['copilot', 'Copilot', queryCopilotModels]
])('%s is asked over ACP', (type, label, query) => {
    test('installed and answering: its list, and the model it has current is the default', async () => {
        const answer = await query({ command: fakeAcp(['gpt-6-astra', 'gpt-5.5'], 'gpt-5.5'), commandArgs: [] });

        expect(answer).toEqual({ models: ['gpt-6-astra', 'gpt-5.5'], default_model: 'gpt-5.5', efforts: {} });
    });

    test('not installed: no models, and the reason', async () => {
        expect(await query({ command: notThere(), commandArgs: [] })).toEqual({ models: [], reason: `${label} is not installed` });
    });

    test('it leaves nothing behind: its working folder and the session record it opened are removed once it has gone (review M9)', async () => {
        process.env.COPILOT_HOME = path.join(dir, 'copilot-home');
        process.env.FAKE_ACP_CWD_FILE = path.join(dir, 'acp-cwd.txt');
        // Someone else's session record, for a folder that is not the query's: never touched.
        const theirs = path.join(process.env.COPILOT_HOME, 'session-state', 'a-real-session');
        fs.mkdirSync(theirs, { recursive: true });
        fs.writeFileSync(path.join(theirs, 'workspace.yaml'), `id: a-real-session\ncwd: ${dir}\n`);

        const answer = await query({ command: fakeAcp(['gpt-5.5'], 'gpt-5.5'), commandArgs: [] });

        expect(answer.models).toEqual(['gpt-5.5']);
        const workingDir = fs.readFileSync(process.env.FAKE_ACP_CWD_FILE, 'utf8').trim();
        expect(path.basename(workingDir)).toMatch(/^clarity-models-/);
        expect(await endsSoon(() => fs.existsSync(workingDir))).toBe(true);
        const records = () => fs.readdirSync(path.join(process.env.COPILOT_HOME, 'session-state'));
        // Copilot's own record of the query's session goes; Codex keeps none to remove.
        if (type === 'copilot') expect(await endsSoon(() => records().length !== 1)).toBe(true);
        expect(records()).toContain('a-real-session');
    });

    test('signed out: no models, and the reason in the page\'s words (review H2)', async () => {
        const script = path.join(dir, 'acp-script.json');
        fs.writeFileSync(script, JSON.stringify({ turns: [], session_new_error: 'Authentication required' }));
        process.env.FAKE_ACP_SCRIPT = script;

        const answer = await query({ command: commandFor(path.join(FIXTURES, 'fake-acp-agent.mjs'), 'fake-acp'), commandArgs: [] });

        expect(answer).toEqual({ models: [], reason: `${label} is not signed in` });
    });

    test('a changed list is the new list', async () => {
        const command = fakeAcp(['gpt-6-astra'], 'gpt-6-astra');
        __resetCatalogCachesForTests({ [type]: () => query({ command, commandArgs: [] }) });
        await whenLiveQueriesSettled();
        expect(buildCatalog().agents[type].models.map(m => m.id)).toEqual(['gpt-6-astra']);

        fakeAcp(['gpt-7-nova', 'gpt-7-mini'], 'gpt-7-mini');
        await refreshCatalogSources();

        expect(buildCatalog().agents[type]).toMatchObject({ source: 'live-query', default_model: 'gpt-7-mini' });
        expect(buildCatalog().agents[type].models.map(m => m.short_name)).toEqual(['GPT 7 Nova', 'GPT 7 Mini']);
    });

    test('an account with no choice of model: no list, the reason, and it is started with no model', async () => {
        const command = fakeAcp(null);
        __resetCatalogCachesForTests({ [type]: () => query({ command, commandArgs: [] }) });
        await whenLiveQueriesSettled();

        expect(buildCatalog().agents[type]).toEqual({
            models: [], default_model: null, source: 'none',
            reason: `${label} offers no choice of model on this account; it runs its own default`
        });
        expect(offeredModel(type, null)).toBeNull();
    });
});
