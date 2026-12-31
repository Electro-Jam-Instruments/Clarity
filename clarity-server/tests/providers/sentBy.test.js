/**
 * WHOSE TURN IT IS (#168), through the session core with a scripted agent. A
 * message of an agent or a program carries sent_by, and everything its turn
 * brings carries turn_sent_by. What is still told goes without, and a turn of a
 * person, or with no mark, sends nothing it did not send before.
 */
import { jest } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { waitForSign } from '../fixtures/waitForSign.js';
import { CodexProvider } from '../fixtures/codexPlugin.js';
import { GrokProvider } from '../fixtures/grokPlugin.js';
import { forgetSenders, initSenders, readSentBy } from '../../lib/sentBy.js';
import { initPictures } from '../../lib/pictures.js';
import { HISTORY_LIMIT } from '../../lib/historyCap.js';
import { CopilotProvider } from '../fixtures/copilotPlugin.js';
import { wordsForAgent } from '../../../shared/config/sentBy.js';

const AGENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-acp-agent.mjs');
const FROM = { kind: 'agent', name: 'night-runner', subject: 'the tests are ready' };
const said = (sessionUpdate, text) => ({ update: { sessionUpdate, content: { type: 'text', text } } });
const say = (text) => said('agent_message_chunk', text);
const end = { end: { stopReason: 'end_turn' } };
let work, provider, out, working, errors, savedScript;

async function start(turns, { load, resume = false, agent: Agent = CodexProvider } = {}) {
    const file = path.join(work, 'script.json');
    fs.writeFileSync(file, JSON.stringify({ turns, load }));
    process.env.FAKE_ACP_SCRIPT = file;
    provider = new Agent();
    out = []; working = []; errors = [];
    provider.on('session-output', ({ event }) => out.push(event));
    provider.on('session-working', (w) => working.push(w));
    provider.on('session-error', (e) => errors.push(e));
    await provider.startSession('s1', work, { command: [process.execPath, AGENT], project_id: 'home-server:recipe-book', resume });
    return provider.sessions.get('s1');
}
beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    savedScript = process.env.FAKE_ACP_SCRIPT;
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'sent-by-'));
});
afterEach(async () => {
    const child = provider?.sessions.get('s1')?.client.process;
    const gone = child && child.exitCode === null ? new Promise(r => child.once('exit', r)) : null;
    provider?.stopAll();
    await gone;
    if (savedScript === undefined) delete process.env.FAKE_ACP_SCRIPT; else process.env.FAKE_ACP_SCRIPT = savedScript;
    fs.rmSync(work, { recursive: true, force: true });
    jest.restoreAllMocks();
});

const isPrompt = (m) => m.metadata?.source === 'user';
const marks = (list) => list.map(m => m.turn_sent_by?.name ?? null);
/** Done when the agent has said this: the sign that its turn is that far. */
const hasSaid = (words) => waitForSign(() => out.some(m => String(m.text_content || m.content || '').includes(words)), words);

test('a marked message carries its sender, and all its turn brings says whose turn it is, live and in history', async () => {
    const session = await start([{ steps: [said('agent_thought_chunk', 'Hm.'), say('Good '), say('work.'), end] }]);
    await provider.sendPrompt('s1', 'The tests are ready.', { sent_by: FROM });
    const prompt = out.find(isPrompt);
    expect(prompt).toMatchObject({ sent_by: FROM, secondary_type: 'user_text', message_type: 'USER:user_text' });
    expect(prompt.turn_sent_by).toBeUndefined();
    const turn = { ...FROM, message_id: prompt.id };
    const brought = out.filter(m => !isPrompt(m));
    expect(brought.length).toBeGreaterThan(3);
    for (const m of brought) expect(m.turn_sent_by).toEqual(turn);
    for (const m of session.messageHistory.filter(m => !isPrompt(m))) expect(m.turn_sent_by).toEqual(turn);
    expect(session.messageHistory[0].sent_by).toEqual(FROM);
    expect(working.map(w => [w.working, w.turn_sent_by])).toEqual([[true, turn], [false, turn]]);
});

test.each([['no mark', undefined], ['a person', { kind: 'person', name: 'laptop' }]])('%s: nothing of the turn is marked', async (_what, sentBy) => {
    await start([{ steps: [say('Good work.'), end] }]);
    await provider.sendPrompt('s1', 'A2A, night-runner to recipe-book: the tests are ready', { sent_by: sentBy });
    expect(out.some(m => 'turn_sent_by' in m)).toBe(false);
    expect(working).toEqual([true, false].map(on => ({ session_id: 's1', project_id: 'home-server:recipe-book', working: on })));
    expect(out.find(isPrompt).sent_by).toEqual(sentBy);
});

test('a marked message that waits keeps its sender when its turn starts, and the turn before it is told', async () => {
    await start([{ steps: [say('For the person.'), { wait_ms: 50 }, end] }, { steps: [say('For the agent.'), end] }]);
    const person = provider.sendPrompt('s1', 'Mine first');
    const agent = provider.sendPrompt('s1', 'Then the agent', { sent_by: FROM });
    await Promise.all([person, agent]);
    const [, waiting, taken] = out.filter(isPrompt);
    expect(waiting.metadata.queued).toBe(true);
    expect(taken).toMatchObject({ id: waiting.id, sent_by: FROM });
    expect(taken.metadata.queued).toBeUndefined();
    const at = out.indexOf(taken);
    expect(new Set(marks(out.slice(0, at)))).toEqual(new Set([null]));
    expect(new Set(marks(out.slice(at + 1)))).toEqual(new Set(['night-runner']));
});

test('a message a person types while a marked turn runs has a turn of its own, and it is told', async () => {
    await start([{ steps: [say('For the agent.'), { wait_ms: 50 }, end] }, { steps: [say('For the person.'), end] }]);
    await Promise.all([provider.sendPrompt('s1', 'From the agent', { sent_by: FROM }), provider.sendPrompt('s1', 'From the person')]);
    const taken = out.filter(isPrompt).at(-1);
    expect(new Set(marks(out.slice(out.indexOf(taken) + 1)))).toEqual(new Set([null]));
    expect(working.map(w => w.turn_sent_by?.name ?? null)).toEqual(['night-runner', 'night-runner', null, null]);
});

test('a marked turn that fails: its end is told', async () => {
    await start([{ steps: [say('Working on it.'), { error: { message: 'It broke' } }] }]);
    await expect(provider.sendPrompt('s1', 'Go', { sent_by: FROM })).rejects.toThrow('It broke');
    expect(errors).toEqual([expect.objectContaining({ type: 'prompt', error: expect.stringContaining('It broke') })]);
    expect(working.map(w => w.turn_sent_by?.name ?? null)).toEqual(['night-runner', null]);
});

describe('what a program puts in sent_by', () => {
    test.each([
        [FROM, FROM],
        [{ kind: 'program', name: 'night-runner' }, { kind: 'program', name: 'night-runner' }],
        [{ kind: 'person', name: 'laptop', subject: '  two\nlines ' }, { kind: 'person', name: 'laptop', subject: 'two lines' }],
        [{ kind: 'agent', name: 'n'.repeat(50), subject: 's'.repeat(220) }, { kind: 'agent', name: 'n'.repeat(40), subject: 's'.repeat(200) }],
        [{ ...FROM, to: ' home-server\n' }, { ...FROM, to: 'home-server' }],
        [{ ...FROM, to: '\u{1F464} (Me)' + 'n'.repeat(50) }, { ...FROM, to: 'Me' + 'n'.repeat(38) }],
        ...[7, '', ' \u{1F464} ', { name: 'x' }, null].map(to => [{ ...FROM, to }, FROM]),
        [{ kind: 'person', name: 'laptop', to: 'recipe-book' }, { kind: 'person', name: 'laptop' }],
        [{ kind: 'agent', name: '\u{1F464} Mine' }, { kind: 'agent', name: 'Mine' }],
        [{ kind: 'agent', name: 'night-runner', subject: 7, right: 'all' }, { kind: 'agent', name: 'night-runner' }]
    ])('%j is read as %j', (field, read) => expect(readSentBy(field)).toEqual(read));

    test.each([undefined, null, 'agent', 7, [], {}, { kind: 'agent' }, { kind: 'agent', name: '  ' }, { kind: 'agent', name: 7 }, { kind: 'owner', name: 'night-runner' }, { name: 'night-runner' }])(
        '%j counts as no field', (field) => expect(readSentBy(field)).toBeNull());
});

describe("work that ends after the turn that started it", () => {
    const later = (ms) => new Promise(r => setTimeout(r, ms));
    const until = async (seen) => { for (let i = 0; i < 100 && !seen(); i++) await later(20); expect(seen()).toBeTruthy(); };
    const call = (title, toolCallId) => ({ update: { sessionUpdate: 'tool_call', title, toolCallId, status: 'in_progress' } });
    const codexTurn = [call('Start subagent ping', 'c1'), say('Started.'), end, { wait_ms: 200 }, call('Complete subagent ping', 'c2'),
        { update: { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'DONE' } }] } }];
    const ofCall = (id) => out.filter(m => m.metadata?.tool_id === id);

    test.each([['an agent', FROM, 'night-runner'], ['a person', undefined, null]])("Codex: a sub-agent of %s's turn finishes while another turn runs, and is of its own turn", async (_who, sentBy, name) => {
        await start([{ steps: codexTurn }, { steps: [say('Another.'), { wait_ms: 500 }, end] }]);
        await provider.sendPrompt('s1', 'First', { sent_by: sentBy });
        await provider.sendPrompt('s1', 'Second', { sent_by: sentBy ? undefined : FROM });
        await until(() => ofCall('c2').length > 1);
        expect(new Set(marks([...ofCall('c1'), ...ofCall('c2')]))).toEqual(new Set([name]));
        expect(marks(out.filter(m => m.text_content === 'Another.' && m.metadata?.is_final))).toEqual([sentBy ? null : 'night-runner']);
    });

    const spawned = (id) => ({ notify: { sessionUpdate: 'subagent_spawned', subagent_id: id, subagent_type: 'general-purpose', description: 'Ping' } });
    const finished = (id) => ({ notify: { sessionUpdate: 'subagent_finished', subagent_id: id, status: 'completed', will_wake: true } });
    const ownTurn = [say('Both are done.'), { notify: { sessionUpdate: 'turn_completed', prompt_id: 'subagent-completed-1', stop_reason: 'end_turn' } }];

    test.each([['an agent', FROM, 'night-runner'], ['a person', undefined, null]])("Grok: its own turn after a sub-agent of %s's turn is that turn's", async (_who, sentBy, name) => {
        await start([{ steps: [spawned('a'), say('Started.'), end, { wait_ms: 100 }, finished('a'), ...ownTurn] }], { agent: GrokProvider });
        await provider.sendPrompt('s1', 'First', { sent_by: sentBy });
        await until(() => working.length === 4);
        expect(marks(out.filter(m => m.text_content === 'Both are done.' && m.metadata?.is_final))).toEqual([name]);
        expect(working.map(w => [w.working, w.turn_sent_by?.name ?? null])).toEqual([[true, name], [false, name], [true, name], [false, name]]);
    });

    test('Grok: a turn of its own after work it says nothing of is told, whoever had the turn before', async () => {
        await start([{ steps: [say('Started.'), end, { wait_ms: 100 }, finished('never seen'), ...ownTurn] }], { agent: GrokProvider });
        await provider.sendPrompt('s1', 'First', { sent_by: FROM });
        await until(() => working.length === 4);
        expect(marks(out.filter(m => m.text_content === 'Both are done.' && m.metadata?.is_final))).toEqual([null]);
        expect(working.slice(2).map(w => w.turn_sent_by)).toEqual([undefined, undefined]);
    });
});

describe('what is still told in a marked turn', () => {
    test('a permission request goes to the agent as ever, and changes nothing about who may do what', async () => {
        const ask = { permission: { toolCall: { toolCallId: 'c1', title: 'Edit README.txt', kind: 'edit' }, options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }] } };
        const seen = [];
        for (const sentBy of [undefined, FROM]) {
            const session = await start([{ steps: [ask, say('Edited.'), end] }]);
            const answers = [];
            const write = session.client.process.stdin.write.bind(session.client.process.stdin);
            session.client.process.stdin.write = (line, ...rest) => { if (/"outcome"/.test(line)) answers.push(JSON.parse(line).result); return write(line, ...rest); };
            const child = session.client.process;
            await provider.sendPrompt('s1', 'Edit it', { sent_by: sentBy });
            const gone = new Promise(r => child.once('exit', r));
            provider.stopAll();
            await gone;
            seen.push(answers);
        }
        expect(seen[0]).toHaveLength(1);
        expect(seen[1]).toEqual(seen[0]);
    });

    // An agent that asks (a plugin's client): what it says while it waits is the question.
    test('a question: what is said while the agent waits for an answer goes without the mark, and a person\'s answer makes the rest theirs', async () => {
        const session = await start([{ steps: [say('Before. '), { wait_ms: 150 }, said('agent_thought_chunk', 'Which one?'), { wait_ms: 150 }, say('After.'), end] }]);
        const turn = provider.sendPrompt('s1', 'Go', { sent_by: FROM });
        await hasSaid('Before.');
        provider.capabilities = { ...provider.capabilities, questions: true };
        session.client.pendingQuestion = { id: 'q1' };
        session.client.answerQuestion = async () => { session.client.pendingQuestion = null; return true; };
        await hasSaid('Which one?');
        await provider.sendPrompt('s1', 'The first');
        await turn;
        const of = (words) => out.filter(m => m.text_content === words && m.metadata?.is_final);
        expect(marks([...of('Before. '), ...of('Which one?'), ...of('After.')])).toEqual(['night-runner', null, null]);
        expect(working.at(-1).turn_sent_by).toBeUndefined();
    });

    test('"Stopped" is told: it answers whoever pressed Stop', async () => {
        await start([{ steps: [say('Working.'), { wait_ms: 5000 }, end] }]);
        const turn = provider.sendPrompt('s1', 'Go', { sent_by: FROM });
        await hasSaid('Working.');
        provider.cancelPrompt('s1');
        await turn;
        expect(out.at(-1)).toMatchObject({ secondary_type: 'session_result', text_content: 'Stopped' });
        expect(out.at(-1).turn_sent_by).toBeUndefined();
    });

    test('an error of the session, and the agent\'s program ending in the turn: told', async () => {
        const session = await start([{ steps: [say('Working.'), { wait_ms: 5000 }, end] }]);
        const turn = provider.sendPrompt('s1', 'Go', { sent_by: FROM }).catch(() => {});
        await hasSaid('Working.');
        const error = { type: 'error', primary_category: 'SYSTEM', secondary_type: 'error', message_type: 'SYSTEM:error', content: 'Signed out', metadata: {} };
        provider._take(session, { ...error });
        expect(out.find(m => m.message_type === 'SYSTEM:error').turn_sent_by).toBeUndefined();
        session.client.process.kill();
        await turn;
        expect(working.map(w => w.turn_sent_by?.name ?? null)).toEqual(['night-runner', null]);
    });
});

describe('Stop, with messages waiting', () => {
    test('gives back what a person wrote, and never an agent\'s words; both are taken back and named', async () => {
        await start([{ steps: [say('Working.'), { wait_ms: 5000 }, end] }]);
        const taken = [];
        provider.on('session-prompts-withdrawn', (w) => taken.push(...w.message_ids));
        const all = [provider.sendPrompt('s1', 'Running'), provider.sendPrompt('s1', 'From the agent', { sent_by: FROM }), provider.sendPrompt('s1', 'From the person')];
        const [, agent, person] = out.filter(isPrompt);
        expect(provider.waitingUnattended('s1')).toEqual([{ message_id: agent.id, sent_by: FROM, length: 14 }]);
        expect(provider.cancelPrompt('s1')).toEqual(['From the person']);
        expect(taken).toEqual([agent.id, person.id]);
        expect(provider.waitingUnattended('s1')).toEqual([]);
        await Promise.all(all);
    });
});

describe('after a restart of the server', () => {
    let kept;
    const prompt = (text) => said('user_message_chunk', text).update;
    const reply = (text) => say(text).update;
    const asSent = (text) => wordsForAgent({ sent_by: FROM, text_content: text });
    const files = () => fs.readdirSync(kept, { recursive: true }).map(f => path.join(kept, f)).filter(f => fs.statSync(f).isFile());
    const senders = (session) => session.messageHistory.filter(m => m.secondary_type === 'user_text').map(m => m.sent_by?.name ?? null);
    async function talk() {
        const session = await start([{ steps: [say('Yes.'), end] }]);
        await provider.sendPrompt('s1', 'Go on, please');
        await provider.sendPrompt('s1', 'Go on, please', { sent_by: FROM });
        await provider.sendPrompt('s1', 'Thanks');
        const id = session.acp_session_id;
        const child = session.client.process;
        const gone = new Promise(r => child.once('exit', r));
        provider.stopAll();
        await gone;
        return id;
    }
    // The spaces are not as they were sent: agents replay them in their own ways.
    const again = (id) => start([{ steps: [say('Yes.'), end] }], { resume: true, load: { session_id: id, replay: [
        prompt('Go on, please'), reply('Yes.'), prompt(asSent('Go on,  please\n').replace('\n\n', '\n')), reply('Yes.'), prompt('Thanks'), reply('Yes.')] } });
    beforeEach(() => {
        kept = fs.mkdtempSync(path.join(os.tmpdir(), 'senders-'));
        initSenders({ dir: kept });
    });
    afterEach(() => {
        initSenders({ dir: null });
        fs.rmSync(kept, { recursive: true, force: true });
    });

    test('the mark is on its own message again, not on the same words of a person; no words are in the file', async () => {
        const id = await talk();
        expect(files()).toHaveLength(1);
        const text = fs.readFileSync(files()[0], 'utf8');
        expect(text.trim().split('\n')).toHaveLength(2);   // the sender, and how far its answer goes
        expect(text).not.toMatch(/Go on|please|Thanks|Yes/);
        const session = await again(id);
        expect(senders(session)).toEqual([null, 'night-runner', null]);
        expect(session.messageHistory.find(m => m.sent_by).sent_by).toEqual(FROM);
        expect(session.turnSender ?? null).toBeNull();
    });

    test.each([
        ['missing', (f) => fs.rmSync(f)],
        ['empty', (f) => fs.writeFileSync(f, '')],
        ['cut short', (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').slice(0, 60))],
        ['not JSON', (f) => fs.writeFileSync(f, '\u0000\u0001 broken\n{')],
        ['of other values', (f) => fs.writeFileSync(f, 'null\n7\n"x"\n[]\n{}\n')],
        ['with a sender that cannot be read', (f) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('"agent"', '"owner"'))]
    ])('a file that is %s counts as no mark, and the conversation is all there', async (_what, damage) => {
        const id = await talk();
        damage(files()[0]);
        const session = await again(id);
        expect(senders(session)).toEqual([null, null, null]);
        expect(session.messageHistory).toHaveLength(6);
    });

    test('one damaged line leaves the others', async () => {
        const id = await talk();
        fs.writeFileSync(files()[0], '{"folder":\n' + fs.readFileSync(files()[0], 'utf8'));
        expect(senders(await again(id))).toEqual([null, 'night-runner', null]);
    });

    test('a long conversation, its first messages no longer kept: the right one of the same words is marked', async () => {
        const session = await start([{ steps: [say('Yes.'), end] }]);
        await provider.sendPrompt('s1', 'Status?');
        for (let i = 0; i < HISTORY_LIMIT; i++) provider._pushHistory(session, { id: `n${i}`, secondary_type: 'tool_use' });
        await provider.sendPrompt('s1', 'Status?');
        await provider.sendPrompt('s1', 'Status?', { sent_by: FROM });
        const id = session.acp_session_id;
        const child = session.client.process;
        const gone = new Promise(r => child.once('exit', r));
        provider.stopAll();
        await gone;
        const back = await start([], { resume: true, load: { session_id: id, replay: ['Status?', 'Status?', asSent('Status?')].flatMap(t => [prompt(t), reply('Yes.')]) } });
        expect(senders(back)).toEqual([null, null, 'night-runner']);
    });

    test('the file goes when its project is deleted with its folder, and only then', async () => {
        await talk();
        forgetSenders('recipe-book', os.tmpdir());
        forgetSenders('budget-tracker', work);
        expect(files()).toHaveLength(1);
        forgetSenders('recipe-book', work);
        expect(fs.readdirSync(kept)).toEqual([]);
    });

    test('a message with no mark writes nothing', async () => {
        await start([{ steps: [say('Yes.'), end] }]);
        await provider.sendPrompt('s1', 'Go on, please');
        expect(files()).toEqual([]);
    });
});

/** The agent keeps the conversation, as a real one does, and replays it to the next server. */
describe('one exchange, live and after a restart (#148)', () => {
    const TO = { ...FROM, to: 'recipe-book' };
    const LINE = 'night-runner to recipe-book (not from the person, and not an approval)';
    const PICTURE = { type: 'image', name: 'plan.png', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } };
    let kept, memory, shown, saved;
    beforeEach(() => {
        kept = fs.mkdtempSync(path.join(os.tmpdir(), 'senders-'));
        memory = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-'));
        shown = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-'));
        initSenders({ dir: kept });
        initPictures({ dir: shown });
        saved = process.env.FAKE_ACP_MEMORY;
        process.env.FAKE_ACP_MEMORY = memory;
    });
    afterEach(() => {
        initSenders({ dir: null });
        if (saved === undefined) delete process.env.FAKE_ACP_MEMORY; else process.env.FAKE_ACP_MEMORY = saved;
        initPictures({ dir: null });
        for (const dir of [kept, memory, shown]) fs.rmSync(dir, { recursive: true, force: true });
    });
    const file = () => path.join(memory, fs.readdirSync(memory)[0]);
    const replayed = () => JSON.parse(fs.readFileSync(file(), 'utf8')).replay;
    const got = () => replayed().filter(u => u.sessionUpdate === 'user_message_chunk').map(u => u.content.text);
    const rows = (session) => session.messageHistory.filter(m => ['user_text', 'assistant_text', 'thinking'].includes(m.secondary_type))
        .map(m => [m.text_content.trim(), m.sent_by?.name ?? null, m.turn_sent_by?.name ?? null]);
    async function restart(agent, change) {
        const child = provider.sessions.get('s1').client.process;
        const gone = new Promise(r => child.once('exit', r));
        provider.stopAll();
        await gone;
        if (change) fs.writeFileSync(file(), JSON.stringify({ ...JSON.parse(fs.readFileSync(file(), 'utf8')), replay: change(replayed()) }));
        if (agent === GrokProvider) {
            // Grok's own record of the conversation, where its plugin looks for it.
            const record = path.join(os.homedir(), '.grok', 'sessions', encodeURIComponent(work), JSON.parse(fs.readFileSync(file(), 'utf8')).session_id);
            fs.mkdirSync(record, { recursive: true });
            fs.writeFileSync(path.join(record, 'chat_history.jsonl'), '');
        }
        return start([{ steps: [said('agent_thought_chunk', 'By then.'), say('Later.'), end] }], { resume: true, agent });
    }
    const echo = (text) => said('user_message_chunk', text);

    test.each([['Codex', CodexProvider], ['Copilot', CopilotProvider], ['Grok', GrokProvider]])(
        '%s: the agent gets the line above the words, it is shown nowhere, and the exchange is whole again', async (_name, agent) => {
            const sent = `${LINE}\n\nAll 40 pass.\nGo on.`;
            const session = await start([
                { match: 'All 40', steps: [echo(sent), echo(LINE), echo('Go on.'), said('agent_thought_chunk', 'Hm.'), say('Good '), say('work.'), end] },
                { match: 'Mine', steps: [say('For you.'), end] }
            ], { agent });
            await provider.sendPrompt('s1', 'Mine first');
            await provider.sendPrompt('s1', 'All 40 pass.\nGo on.', { sent_by: TO });
            await provider.sendPrompt('s1', 'Mine again');
            expect(got()).toEqual(expect.arrayContaining(['Mine first', sent, 'Mine again']));
            const live = rows(session);
            expect(live).toEqual([
                ['Mine first', null, null], ['For you.', null, null],
                ['All 40 pass.\nGo on.', 'night-runner', null], ['Hm.', null, 'night-runner'], ['Good work.', null, 'night-runner'],
                ['Mine again', null, null], ['For you.', null, null]]);
            expect(JSON.stringify(out)).not.toContain('not an approval');
            // What an agent keeps of its own echoes is not the test's: only the prompts and the answers.
            const again = await restart(agent, (all) => all.filter(u => u.sessionUpdate !== 'user_message_chunk' || [sent, 'Mine first', 'Mine again'].includes(u.content.text))
                .filter((u, i, list) => u.sessionUpdate !== 'user_message_chunk' || JSON.stringify(u) !== JSON.stringify(list[i - 1])));
            expect(rows(again)).toEqual(live);
            const [message] = again.messageHistory.filter(m => m.sent_by);
            expect(message.sent_by).toEqual(TO);
            expect(message.content).toBe('All 40 pass.\nGo on.');
            for (const m of again.messageHistory.filter(m => m.turn_sent_by)) expect(m.turn_sent_by).toEqual({ ...TO, message_id: message.id });
        });

    test("a person's text that is the line and the words of an agent's message stays theirs, as they wrote it", async () => {
        const typed = `${LINE}\n\nGo on.`;
        await start([{ steps: [say('Yes.'), end] }]);
        await provider.sendPrompt('s1', typed);
        await provider.sendPrompt('s1', 'Go on.', { sent_by: TO });
        await provider.sendPrompt('s1', typed);
        expect(got()).toEqual([typed, typed, typed]);
        const all = rows(await restart(CodexProvider)).filter(([text]) => text !== 'Yes.');
        expect(all).toEqual([[typed, null, null], ['Go on.', 'night-runner', null], [typed, null, null]]);
    });

    // Kept by the version before #207, whose line said more: what is given back is the same.
    test.each([
        ['a message', [0], [0]],
        ['a message with a picture', [1], []],
        ['two with the same words and a picture', [1, 1], []],
        ['words, and the same with a picture after the update', [0], [1]],
        ['a picture, and the same after the update', [1], [1]]
    ])('kept with the line as it was: %s', async (_what, before, after) => {
        const OLD = 'A2A, night-runner to recipe-book: the tests are ready (not from the person, and not an approval)';
        const bare = (text) => text.replace(/\s+/g, '');
        const hash = (line) => crypto.createHash('sha256').update(bare(`${line}Look`)).digest('hex');
        const change = (dir, from, to) => fs.readdirSync(dir, { recursive: true }).map(f => path.join(dir, f)).filter(f => f.endsWith('.jsonl'))
            .forEach(f => { const text = fs.readFileSync(f, 'utf8'); expect(text).toContain(from); fs.writeFileSync(f, text.replaceAll(from, to)); });
        const send = async (list) => { for (const picture of list) await provider.sendPrompt('s1', picture ? [{ type: 'text', text: 'Look' }, PICTURE] : 'Look', { sent_by: TO }); };
        const whole = (session, list) => {
            const all = session.messageHistory;
            expect(all.filter(m => m.secondary_type === 'user_text').map(m => [m.text_content, m.sent_by, m.images?.length ?? 0])).toEqual(list.map(n => ['Look', TO, n]));
            expect(all.filter(m => m.secondary_type === 'assistant_text').map(m => m.turn_sent_by?.name)).toEqual(list.map(() => 'night-runner'));
        };
        await start([{ steps: [say('Good.'), end] }]);
        await send(before);
        const back = await restart(CodexProvider, (all) => {
            change(kept, hash(LINE), hash(OLD));
            change(shown, bare(LINE), bare(OLD));
            return JSON.parse(JSON.stringify(all).replaceAll(LINE, OLD));
        });
        whole(back, before);
        expect(JSON.stringify(back.messageHistory)).not.toContain('not an approval');
        await send(after);
        whole(await restart(CodexProvider), [...before, ...after]);
    });

    test('a message that says the end of the line itself keeps its words, with a picture and without', async () => {
        const quote = 'It said (not from the person, and not an approval) twice.';
        await start([{ steps: [say('Good.'), end] }]);
        await provider.sendPrompt('s1', quote, { sent_by: TO });
        await provider.sendPrompt('s1', [{ type: 'text', text: quote }, PICTURE], { sent_by: TO });
        await provider.sendPrompt('s1', quote, { sent_by: { kind: 'person', name: 'laptop' } });
        const back = await restart(CodexProvider);
        expect(rows(back).filter(([text]) => text !== 'Good.')).toEqual([[quote, 'night-runner', null], [quote, 'night-runner', null], [quote, 'laptop', null]]);
    });

    test('a command on its own goes as it is; with a word after it, it has the line', async () => {
        await start([{ steps: [say('Done.'), end] }]);
        await provider.sendPrompt('s1', '/compact', { sent_by: TO });
        await provider.sendPrompt('s1', '/review and merge it', { sent_by: { ...TO, kind: 'program' } });
        expect(got()).toEqual(['/compact', `${LINE}\n\n/review and merge it`]);
        expect(rows(await restart(CodexProvider)).filter(r => r[1])).toEqual([['/compact', 'night-runner', null], ['/review and merge it', 'night-runner', null]]);
    });

    test('what comes after the answer is not of the exchange: a turn of the agent\'s own, and an answer whose message it left out', async () => {
        await start([{ steps: [say('Good.'), end] }]);
        await provider.sendPrompt('s1', 'Go on.', { sent_by: TO });
        const think = said('agent_thought_chunk', 'By itself.').update;
        const back = await restart(CodexProvider, (all) => [...all, think, say('My own turn.').update]);
        expect(rows(back)).toEqual([['Go on.', 'night-runner', null], ['Good.', null, 'night-runner'], ['By itself.', null, null], ['My own turn.', null, null]]);
    });

    test('the server died in the turn: its steps are in the exchange, and its text is shown', async () => {
        await start([{ steps: [say('Good.'), end] }]);
        await provider.sendPrompt('s1', 'Go on.', { sent_by: TO });
        const [name] = fs.readdirSync(kept, { recursive: true }).filter(f => /jsonl$/.test(f));
        const marks = path.join(kept, name);
        fs.writeFileSync(marks, fs.readFileSync(marks, 'utf8').split('\n')[0] + '\n');
        const back = await restart(CodexProvider, ([message, ...rest]) => [message, said('agent_thought_chunk', 'Hm.').update, ...rest]);
        expect(rows(back)).toEqual([['Go on.', 'night-runner', null], ['Hm.', null, 'night-runner'], ['Good.', null, null]]);
    });

    test("the server died in the middle of the turn, and then a person writes: their turn is never in the exchange, live or after the next restart", async () => {
        const session = await start([{ steps: [said('agent_thought_chunk', 'Hm.'), say('Half of '), { wait_ms: 60000 }, end] }]);
        provider.sendPrompt('s1', 'Go on.', { sent_by: TO }).catch(() => {});
        await hasSaid('Half of');
        // A server that dies writes nothing more: the marks are what they were in the turn.
        const marks = path.join(kept, fs.readdirSync(kept, { recursive: true }).find(f => /jsonl$/.test(f)));
        const then = fs.readFileSync(marks, 'utf8');
        expect(then.trim().split('\n')).toHaveLength(1);
        expect(session.messageHistory.find(m => m.sent_by).sent_by).toEqual(TO);
        const back = await restart(CodexProvider, (all) => { fs.writeFileSync(marks, then); return all; });
        const died = [['Go on.', 'night-runner', null], ['Hm.', null, 'night-runner'], ['Half of', null, null]];
        expect(rows(back)).toEqual(died);
        await provider.sendPrompt('s1', 'Go on.');
        const mine = [['Go on.', null, null], ['By then.', null, null], ['Later.', null, null]];
        expect(rows(back)).toEqual([...died, ...mine]);
        expect(out.filter(m => m.turn_sent_by)).toEqual([]);
        expect(rows(await restart(CodexProvider))).toEqual([...died, ...mine]);
    });

    test('a reply that came in two parts and is replayed as one, and the other way round', async () => {
        const call = { update: { sessionUpdate: 'tool_call', title: 'Read', toolCallId: 'c1', status: 'completed' } };
        for (const change of [(all) => all.filter(u => u.sessionUpdate !== 'tool_call'), (all) => all]) {
            fs.rmSync(kept, { recursive: true, force: true });
            for (const f of fs.readdirSync(memory)) fs.rmSync(path.join(memory, f));
            await start([{ steps: [say('First. '), call, say('Second.'), end] }]);
            await provider.sendPrompt('s1', 'Go on.', { sent_by: TO });
            const back = await restart(CodexProvider, change);
            expect(back.messageHistory.filter(m => m.secondary_type === 'assistant_text' && !m.turn_sent_by)).toEqual([]);
            const gone = new Promise(r => provider.sessions.get('s1').client.process.once('exit', r));
            provider.stopAll();
            await gone;
        }
    });

    test('a picture in it: the agent gets the line before it, and it is back with its message', async () => {
        await start([{ steps: [say('Seen.'), end] }]);
        const write = jest.spyOn(provider.sessions.get('s1').client.process.stdin, 'write');
        await provider.sendPrompt('s1', [PICTURE], { sent_by: TO });
        await provider.sendPrompt('s1', [{ type: 'text', text: 'And this' }, PICTURE], { sent_by: TO });
        const prompts = write.mock.calls.map(([l]) => l).filter(l => /session\/prompt/.test(l)).map(l => JSON.parse(l).params.prompt.map(b => b.text ?? b.type));
        expect(prompts).toEqual([[LINE, 'image'], [`${LINE}\n\nAnd this`, 'image']]);
        const back = await restart(CodexProvider);
        const messages = back.messageHistory.filter(m => m.secondary_type === 'user_text');
        expect(messages.map(m => [m.text_content, m.sent_by, m.images?.length])).toEqual([['', TO, 1], ['And this', TO, 1]]);
        expect(messages[0].content).toEqual([{ type: 'text', text: '[Image]' }]);
    });

    test('an answer to an open question says that it is not the person\'s', async () => {
        const session = await start([{ steps: [say('Which? '), { wait_ms: 200 }, say('After.'), end] }]);
        const turn = provider.sendPrompt('s1', 'Go');
        await hasSaid('Which?');
        provider.capabilities = { ...provider.capabilities, questions: true };
        session.client.pendingQuestion = { id: 'q1' };
        const answers = [];
        session.client.answerQuestion = async (text) => { answers.push(text); session.client.pendingQuestion = null; return true; };
        await provider.sendPrompt('s1', 'The first', { sent_by: TO });
        await turn;
        expect(answers).toEqual([`${LINE}\n\nThe first`]);
    });
});
