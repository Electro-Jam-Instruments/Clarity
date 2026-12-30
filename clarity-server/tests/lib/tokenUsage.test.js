// TOKENS USED BETWEEN TWO TIMES (#171): each agent's own records, in the shapes
// read from real ones with every word taken out, through the real route.

import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { loadPlugins, manifestProblem } from '../../lib/plugins.js';
import { projectStore } from '../../lib/routes/projects.js';
import usageRouter from '../../lib/routes/usage.js';
import { locked, unlocked } from '../fixtures/accessState.js';

const HOMES = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', grok: 'GROK_HOME', copilot: 'COPILOT_HOME' };
const before = Object.fromEntries(Object.values(HOMES).map(k => [k, process.env[k]]));
let root, cwd, server, base;
const T = (minute) => `2026-01-31T09:${String(minute).padStart(2, '0')}:00.000Z`;
const write = (file, lines) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')); };
const ask = async (agent, from = T(10), to = T(20), headers = {}) => {
    projectStore['recipe-book'] = { project_id: 'recipe-book', session_type: agent, working_dir: cwd };
    const r = await fetch(`${base}/api/projects/recipe-book/usage?${new URLSearchParams({ from, ...(to ? { to } : {}) })}`, { headers });
    return { status: r.status, body: await r.json() };
};
const row = (model, effort, input, read, written, output) => ({ model, effort, input_tokens: input, cache_read_tokens: read, cache_write_tokens: written, output_tokens: output });

beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-usage-'));
    cwd = path.join(root, 'recipe-book');
    fs.mkdirSync(cwd);
    for (const [agent, key] of Object.entries(HOMES)) process.env[key] = path.join(root, agent);
    unlocked();
    await loadPlugins({ paths: [] });
    const app = express();
    app.use((req, res, next) => { if (req.headers['x-test-key'] === 'good') req.auth_key_name = 'fleet'; next(); });
    app.use(usageRouter);
    server = http.createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
    await new Promise(r => server.close(r));
    delete projectStore['recipe-book'];
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(root, { recursive: true, force: true });
});

test('Claude Code: a reply on several lines counts once, a sub-agent apart, only the time asked for', async () => {
    const reply = (id, minute, output, more = {}, model = 'claude-opus-5-6') => ({ type: 'assistant', timestamp: T(minute), effort: 'high', ...more,
        message: { id, model, usage: { input_tokens: 2, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50, output_tokens: output } } });
    const dir = path.join(root, 'claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    write(path.join(dir, 'c1.jsonl'), [reply('m0', 9, 999), reply('m1', 10, 7), reply('m1', 10, 7), { type: 'user', timestamp: T(11), message: { content: 'an "assistant"' } },
        reply('m2', 12, 5), reply('m3', 13, 4, { effort: 'low' }), reply('m4', 14, 0, {}, '<synthetic>'), reply('m5', 20, 999), '{"type":"assistant","cut off']);
    // Resumed in a new file, which holds the earlier replies too.
    write(path.join(dir, 'c2.jsonl'), [reply('m2', 12, 5), reply('m6', 15, 1)]);
    // A forked sub-agent's file starts with its parent's replies: those stay the parent's.
    write(path.join(dir, 'c3', 'subagents', 'agent-a1.jsonl'), [reply('m1', 10, 7), reply('m2', 12, 5), reply('s1', 11, 30, { isSidechain: true }, 'claude-haiku-5-5')]);
    const { status, body } = await ask('claude');
    expect(status).toBe(200);
    expect(body).toEqual({ success: true, project_id: 'recipe-book', agent: 'claude', from: T(10), to: T(20),
        main: [row('claude-opus-5-6', 'high', 6, 3000, 150, 13), row('claude-opus-5-6', 'low', 2, 1000, 50, 4)],
        sub_agents: [row('claude-haiku-5-5', 'high', 2, 1000, 50, 30)] });
});

test('Codex: calls add up, a repeated total counts once, the effort is the turn\'s, a sub-agent has its own file', async () => {
    const meta = (id, folder, parent) => ({ type: 'session_meta', timestamp: T(1), payload: { id, cwd: folder, ...(parent && { parent_thread_id: parent }) } });
    const turn = (effort) => ({ type: 'turn_context', payload: { model: 'gpt-6.1-sol', effort } });
    const count = (minute, total, input, cached, output) => ({ type: 'event_msg', timestamp: T(minute), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total },
        last_token_usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output } } } });
    const day = path.join(root, 'codex', 'sessions', '2026', '01', '31');
    write(path.join(day, 'rollout-1.jsonl'), [meta('p', cwd), turn('low'), { type: 'event_msg', timestamp: T(2), payload: { type: 'token_count', info: null } }, count(9, 100, 90, 0, 10),
        count(11, 250, 140, 90, 10), count(12, 250, 140, 90, 10), turn('high'), count(13, 460, 200, 150, 10)]);
    write(path.join(day, 'rollout-2.jsonl'), [meta('kid', cwd, 'p'), turn('low'), count(12, 60, 50, 0, 10)]);
    write(path.join(day, 'rollout-3.jsonl'), [meta('other', path.join(root, 'photo-sorter')), turn('low'), count(12, 60, 50, 0, 10)]);
    const { body } = await ask('codex');
    expect(body.main).toEqual([row('gpt-6.1-sol', 'low', 50, 90, 0, 10), row('gpt-6.1-sol', 'high', 50, 150, 0, 10)]);
    expect(body.sub_agents).toEqual([row('gpt-6.1-sol', 'low', 50, 0, 0, 10)]);
});

test('Codex: each turn counts for the folder it ran in, also when the project moved after its session began (#180)', async () => {
    const old = path.join(root, 'old-place', 'recipe-book');
    const meta = (id, parent) => ({ type: 'session_meta', timestamp: T(1), payload: { id, cwd: old, ...(parent && { parent_thread_id: parent }) } });
    const turn = (folder) => ({ type: 'turn_context', payload: { model: 'gpt-6.1-moved', effort: 'low', cwd: folder } });
    const count = (minute, total, output) => ({ type: 'event_msg', timestamp: T(minute), payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total },
        last_token_usage: { input_tokens: 50, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: output } } } });
    const day = path.join(root, 'codex', 'sessions', '2026', '01', '30');
    write(path.join(day, 'rollout-4.jsonl'), [meta('m'), turn(old), count(31, 60, 900), turn(cwd), count(32, 120, 10)]);
    write(path.join(day, 'rollout-5.jsonl'), [meta('k', 'm'), turn(old), count(31, 60, 900), turn(cwd), count(33, 120, 3)]);
    const { body } = await ask('codex', T(30), T(40));
    expect(body.main).toEqual([row('gpt-6.1-moved', 'low', 50, 0, 0, 10)]);
    expect(body.sub_agents).toEqual([row('gpt-6.1-moved', 'low', 50, 0, 0, 3)]);
});

test('Grok: a turn counts whole by when it ended, a sub-agent is the session its parent names', async () => {
    const turn = (minute, output) => ({ endedAt: T(minute), modelUsage: { 'grok-4.7-build': { inputTokens: 100, cachedReadTokens: 60, cacheCreationTokens: 0, outputTokens: output } } });
    const dir = path.join(root, 'grok', 'sessions', encodeURIComponent(cwd));
    write(path.join(dir, 'g1', 'usage.json'), [{ turns: [turn(9, 999), turn(11, 5), turn(12, 6)] }]);
    write(path.join(dir, 'g1', 'summary.json'), [{ reasoning_effort: 'high' }]);
    write(path.join(dir, 'g1', 'subagents', 'k1', 'meta.json'), [{ child_session_id: 'k1' }]);
    write(path.join(dir, 'k1', 'usage.json'), [{ turns: [turn(11, 3)] }]);
    const { body } = await ask('grok');
    expect(body.main).toEqual([row('grok-4.7-build', 'high', 80, 120, 0, 11)]);
    expect(body.sub_agents).toEqual([row('grok-4.7-build', null, 40, 60, 0, 3)]);
});

test('Copilot: usage records in full; an older session has output only, the rest not known and never 0', async () => {
    const start = { type: 'session.start', timestamp: T(1), data: { context: { cwd } } };
    const said = (minute, output, model = 'gpt-6-mini') => ({ type: 'assistant.message', timestamp: T(minute), data: { model, outputTokens: output } });
    const dir = path.join(root, 'copilot', 'session-state');
    write(path.join(dir, 'new', 'events.jsonl'), [start, said(11, 8, 'mai-code'), { type: 'session.usage_record', timestamp: T(11),
        data: { usage: { model: 'mai-code', reasoningEffort: 'medium', inputTokens: 100, cacheReadTokens: 30, cacheWriteTokens: 0, outputTokens: 8 } } }]);
    write(path.join(dir, 'old', 'events.jsonl'), [start, said(9, 999), said(12, 4), said(13, 5)]);
    const { body } = await ask('copilot');
    expect(body.main).toHaveLength(2);
    expect(body.main).toEqual(expect.arrayContaining([row('mai-code', 'medium', 70, 30, 0, 8), row('gpt-6-mini', null, null, null, null, 9)]));
    expect(body.sub_agents).toEqual([]);
});

test('nothing recorded is an empty list; an agent that cannot say is not known', async () => {
    expect((await ask('claude', T(40), T(50))).body).toMatchObject({ main: [], sub_agents: [] });
    expect((await ask('no-such-agent')).body).toMatchObject({ success: true, main: null, sub_agents: null });
});

test('wrong times, an unknown project and a locked server without a key are refused', async () => {
    expect((await ask('claude', 'yesterday')).status).toBe(400);
    expect((await ask('claude', T(20), T(10))).status).toBe(400);
    expect((await ask('claude', T(10), null)).status).toBe(200);   // until now
    expect((await fetch(`${base}/api/projects/constructor/usage?from=${T(1)}`)).status).toBe(404);
    locked({ access: { keys: [] } });
    expect((await ask('claude')).status).toBe(401);
    expect((await ask('claude', T(10), T(20), { 'x-test-key': 'good' })).status).toBe(200);
    unlocked();
});

test('a plugin whose usage is not a function is refused', () => {
    expect(manifestProblem({ apiVersion: 2, id: 'example', displayName: 'Example', createConnector() {}, usage: 5 })).toBe('usage is not a function');
});
