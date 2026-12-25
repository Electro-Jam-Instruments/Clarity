// #140: a picture without alt text gets some from the conversation's own agent.
import { test, expect, beforeEach, afterEach, describe } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { CodexProvider } from '../fixtures/codexPlugin.js';
import codex from '../../plugins/codex/index.js';
import claude from '../../plugins/claude/index.js';
import copilot from '../../plugins/copilot/index.js';
import grok from '../../plugins/grok/index.js';
import { pluginContext } from '../../lib/plugins.js';
import { claudeArgs } from '../../plugins/claude/cli.js';
import { initDescribePictures, wordsFrom } from '../../lib/describePictures.js';
import { forgetPictures, initPictures, pictureWords } from '../../lib/pictures.js';

const AGENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-acp-agent.mjs');
const DATA = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const WHERE = 'home-server:recipe-book';
const says = (text) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
const done = { end: { stopReason: 'end_turn' } };
const WORDS = 'A plum cake on a blue plate. (automatic description)';
const picture = { type: 'image', name: 'cake.png', source: { type: 'base64', media_type: 'image/png', data: DATA } };
let dir, work, provider, describer, saved, out;

async function start(looking, turns = [{ steps: [says('Nice.'), done] }], extra = {}, options = {}) {
    const file = path.join(work, 'script.json');
    fs.writeFileSync(file, JSON.stringify({ turns: [...turns, ...turns, { match: 'Write alt text', steps: looking }], ...extra }));
    process.env.FAKE_ACP_SCRIPT = file;
    provider = new CodexProvider();
    out = [];
    provider.on('session-picture', (data) => out.push(data));
    describer = initDescribePictures({ providers: { codex: provider }, modelsOf: async () => [{ id: 'gpt-6-luna' }] });
    await provider.startSession('s1', work, { command: [process.execPath, AGENT], project_id: WHERE, ...options });
    return provider.sessions.get('s1');
}
const described = () => new Promise(r => provider.once('session-picture', r));
/** The describer's next line in the log about a picture it could not describe. */
const gaveUp = () => new Promise(resolve => {
    const were = { log: console.log, warn: console.warn };
    const look = (kind) => (...args) => {
        if (/keeps its file name/.test(String(args[0]))) { Object.assign(console, were); resolve(args[0]); }
        were[kind](...args);
    };
    console.log = look('log'); console.warn = look('warn');
});
async function stop() {
    const child = provider?.sessions.get('s1')?.client.process;
    const gone = child && child.exitCode === null ? new Promise(r => child.once('exit', r)) : null;
    describer?.stop();
    await provider?.stopSession('s1');
    await gone;
}
beforeEach(() => {
    saved = process.env.FAKE_ACP_SCRIPT;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'describe-'));
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'describe-project-'));
    fs.writeFileSync(path.join(work, 'chart.png'), Buffer.from(DATA, 'base64'));
    initPictures({ dir });
});
afterEach(async () => {
    await stop();
    if (saved === undefined) delete process.env.FAKE_ACP_SCRIPT; else process.env.FAKE_ACP_SCRIPT = saved;
    for (const d of [dir, work]) fs.rmSync(d, { recursive: true, force: true });
});

test('a picture sent without words has them soon after: every page is told, history has them, and the conversation never sees the asking', async () => {
    const session = await start([says('A plum cake '), says('on a blue plate.'), done]);
    const told = described();
    await provider.sendPrompt('s1', [{ type: 'text', text: 'Look' }, picture]);
    const { id } = session.messageHistory.find(m => m.images).images[0];
    expect(await told).toEqual({ session_id: 's1', project_id: WHERE, picture_id: id, alt: WORDS });
    expect(session.messageHistory.find(m => m.images).images[0].alt).toBe(WORDS);
    expect(provider.sessions.size).toBe(1);
    expect(JSON.stringify(session.messageHistory)).not.toContain('Write alt text');

    // The same picture again has them at once, and nobody is asked again.
    await provider.sendPrompt('s1', [picture]);
    expect(session.messageHistory.filter(m => m.images).map(m => m.images[0].alt)).toEqual([WORDS, WORDS]);
    expect(out).toHaveLength(1);

    // They go with the picture.
    forgetPictures('recipe-book', work);
    expect(pictureWords(WHERE, id)).toBeNull();
    expect(fs.existsSync(path.join(dir, 'recipe-book'))).toBe(false);
});

test('a resumed conversation has the words', async () => {
    let session = await start([says('A plum cake on a blue plate.'), done]);
    const conversation = session.acp_session_id;
    const told = described();
    await provider.sendPrompt('s1', [{ type: 'text', text: 'Look' }, picture]);
    await told;
    await stop();
    session = await start([], [], { load: { session_id: conversation, replay: [
        { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Look' } }, says('Nice.').update
    ] } }, { resume: true });
    expect(session.messageHistory.find(m => m.images).images[0]).toMatchObject({ name: 'cake.png', alt: WORDS });
});

test('alt text the reply gave is kept, and the picture is not looked at', async () => {
    const session = await start([says('Something else.'), done], [{ steps: [says('![Sales by month](chart.png)'), done] }]);
    const asked = [];
    provider.on('pictures-without-words', (x) => asked.push(x));
    await provider.sendPrompt('s1', 'Draw');
    expect(session.messageHistory.find(m => m.images).images[0].alt).toBe('Sales by month');
    expect(asked).toEqual([]);
});

test.each([
    ['fails', [{ error: { message: 'Authentication required' } }]],
    ['was given no picture', [says('CANNOT SEE'), done]],
])('when the agent %s, the picture keeps its file name', async (_what, looking) => {
    const session = await start(looking);
    const over = gaveUp();
    await provider.sendPrompt('s1', [picture]);
    await over;
    expect(session.messageHistory.find(m => m.images).images[0]).not.toHaveProperty('alt');
    expect(out).toEqual([]);
});

test('a session that only looks is refused whatever it asks to do', async () => {
    await start([], [{ steps: [{ permission: { toolCall: { name: 'write' }, options: [{ optionId: 'allow_always', kind: 'allow_always' }] } }, done] }], {}, { look_only: true });
    const { client } = provider.sessions.get('s1');
    const answers = [];
    const { respondWithError } = client;
    client.respondWithError = (...a) => { answers.push(a[1]); return respondWithError.apply(client, a); };
    client.respondToPermission = () => answers.push('allowed');
    await provider.sendPrompt('s1', 'Do it');
    expect(answers).toEqual([-32000]);
});

test('an answer as alt text: one line, marked, and not too long', () => {
    expect(wordsFrom('"A cake.\nIt says "Plum"."')).toBe('A cake. It says "Plum". (automatic description)');
    expect(wordsFrom('word '.repeat(200)).length).toBeLessThan(430);
    expect(wordsFrom('  ')).toBeNull();
});

describe('each agent looks with its own lower-cost model', () => {
    const optionsOf = (plugin, ids) => plugin.createConnector(pluginContext(plugin.id)).pictureOptions(ids.map(id => (typeof id === 'string' ? { id } : id)));

    test('Claude Code: Haiku, with no tools and nothing of the person\'s own', () => {
        const options = optionsOf(claude, [{ id: 'opus', resolved_model: 'claude-opus-9' }, { id: 'haiku', resolved_model: 'claude-haiku-9', efforts: ['low'] }]);
        expect(options).toMatchObject({ model: 'haiku', effort: 'low' });
        const { args } = claudeArgs(options, { conversationId: 'c1' });
        expect(args.slice(-4)).toEqual(['--safe-mode', '--strict-mcp-config', '--tools', '']);
        expect(args).not.toContain('--dangerously-skip-permissions');
    });
    test('Codex: the newest Luna', () => expect(optionsOf(codex, ['gpt-9-astra', 'gpt-9-luna', 'gpt-8-luna']).model).toBe('gpt-9-luna'));
    test('Copilot: a small model of its list, never by part of another name', () => {
        expect(optionsOf(copilot, ['gemini-9-pro', 'gpt-9', 'claude-haiku-9']).model).toBe('claude-haiku-9');
        expect(optionsOf(copilot, ['gemini-9-pro']).model).toBeNull();
    });
    test('Grok has none: its own default, at low effort', () => expect(optionsOf(grok, ['grok-9', 'grok-9-fast'])).toMatchObject({ model: null, effort: 'low' }));
});
