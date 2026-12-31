// The Claude Code plugin in Clarity's session core, against the fake Claude
// CLI in its real mode: the plugin kit's conformance suite, then what Claude
// Code sessions have always done that the suite does not ask.

import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { providerForManifest, runPluginConformance, recordEvents, waitFor } from '../../../lib/plugin-kit.js';
import claude from '../../../plugins/claude/index.js';
import { conformanceApi } from '../../fixtures/conformanceApi.js';
import { installFakeClaude, fakeClaudeBackend } from './fakeClaude.js';
import { initSenders } from '../../../lib/sentBy.js';
import { getConversationId, setConversationId } from '../../../src/conversationStore.js';
import { setRunningModelId } from '../../../src/providers/AcpProviderBase.js';

const fake = installFakeClaude();
afterAll(() => fake.restore());

const quiet = () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    return () => log.mockRestore();
};

runPluginConformance({
    name: 'claude',
    create() {
        const backend = fakeClaudeBackend(fake.root);
        const provider = providerForManifest(claude);
        // What Node says when it can't start, or stop, the program.
        backend.crash = () => [...provider.sessions.values()].at(-1).client.process.emit('error', new Error('the agent crashed'));
        return { provider, backend };
    },
}, conformanceApi);

describe('Claude Code sessions', () => {
    let provider, backend, seen, workingDir, unquiet;
    let n = 0;
    beforeEach(() => {
        unquiet = quiet();
        backend = fakeClaudeBackend(fake.root);
        provider = providerForManifest(claude);
        seen = recordEvents(provider);
        for (const name of ['session-tasks', 'session-activity']) {
            seen[name] = [];
            provider.on(name, (e) => seen[name].push(e));
        }
        workingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-work-'));
        fs.writeFileSync(path.join(workingDir, 'seed.txt'), 'not empty');
    });
    afterEach(async () => {
        // Wait for each Claude process to be gone: Windows keeps its folder locked until then.
        const running = [...provider.sessions.values()].map(s => s.client?.process)
            .filter(p => p && p.exitCode === null && p.signalCode === null);
        const gone = running.map(p => new Promise(r => p.once('close', r)));
        provider.stopAll();
        await Promise.all(gone);
        fs.rmSync(workingDir, { recursive: true, force: true });
        unquiet();
    });
    const id = () => `claude-${++n}`;
    const rows = () => seen['session-output'].map(e => e.event);

    test('a new conversation is started with its own id, and the launch line is the one sessions have always had', async () => {
        const sid = id();
        const started = await provider.startSession(sid, workingDir, { project_id: 'notes', model: 'opus', effort: 'high' });
        const argv = backend.argv[0];
        expect(argv[argv.indexOf('--session-id') + 1]).toBe(started.acp_session_id);
        expect(argv).toEqual(expect.arrayContaining(['--model', 'opus', '--dangerously-skip-permissions', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--effort', 'high']));
        expect(argv).not.toContain('--continue');
        expect(argv).not.toContain('--permission-prompt-tool');
    });

    test('a turn shows what it always showed: the init row with the model, the reply, then the end, which repeats it (#42)', async () => {
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        await provider.sendPrompt(sid, 'hello there');
        const kinds = rows().map(m => `${m.primary_category}:${m.secondary_type}`);
        expect(kinds[0]).toBe('USER:user_text');
        expect(kinds).toContain('SYSTEM:session_init');
        const reply = rows().find(m => m.secondary_type === 'assistant_text');
        expect(reply).toMatchObject({ text_content: 'echo: hello there', metadata: expect.objectContaining({ source: 'claude-cli', is_final: true }) });
        const result = rows().at(-1);
        expect(result).toMatchObject({ secondary_type: 'session_result', text_content: 'echo: hello there', metadata: { repeats_reply: true } });
        expect(seen['session-activity'].at(-1)).toMatchObject({ used: 22010, size: 1000000 });
    });

    test('Stop interrupts the turn: it ends as "Stopped", and the session takes the next message', async () => {
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        backend.hangNext();
        const turn = provider.sendPrompt(sid, 'a long job');
        await waitFor(() => backend.prompts.includes('a long job'), 5000, 'the prompt');
        provider.cancelPrompt(sid);
        await expect(turn).resolves.toMatchObject({ stop_reason: 'cancelled' });
        expect(rows().at(-1)).toMatchObject({ secondary_type: 'session_result', text_content: 'Stopped' });
        expect(rows().at(-1).metadata.repeats_reply).toBeUndefined();
        await expect(provider.sendPrompt(sid, 'next')).resolves.toMatchObject({ stop_reason: 'end_turn' });
    });

    test('a new model and effort are taken by the running session, and the next turn says them (#84)', async () => {
        const sid = id();
        const started = await provider.startSession(sid, workingDir, { project_id: 'notes', model: 'opus', effort: 'low' });
        const pid = provider.sessions.get(sid).client.process.pid;
        await expect(provider.setModel(sid, 'sonnet')).resolves.toBe(true);
        await expect(provider.setEffort(sid, 'high')).resolves.toBe(true);
        await provider.sendPrompt(sid, 'hello');
        expect(provider.sessions.get(sid).client.process.pid).toBe(pid);
        expect(backend.argv).toHaveLength(1);
        const init = rows().filter(m => m.secondary_type === 'session_init').at(-1);
        expect(JSON.stringify(init)).toContain('sonnet');
        expect(JSON.stringify(init)).toContain('high');
        expect(started.acp_session_id).toBeTruthy();
    });

    test('back to Default effort is taken by the running session, also when it was started with a level (#164)', async () => {
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes', model: 'opus', effort: 'xhigh' });
        const client = provider.sessions.get(sid).client;
        const pid = client.process.pid;
        const asked = [];
        const control = client._control.bind(client);
        client._control = (request) => { asked.push(request); return control(request); };
        await expect(provider.setEffort(sid, 'default')).resolves.toBe(true);
        // null, not a level by name: Claude Code then runs the model's own default.
        expect(asked).toEqual([{ subtype: 'apply_flag_settings', settings: { effortLevel: null } }]);
        await provider.sendPrompt(sid, 'hello');
        expect(client.process.pid).toBe(pid);
        expect(backend.argv).toHaveLength(1);
        const init = rows().filter(m => m.secondary_type === 'session_init').at(-1);
        expect(JSON.stringify(init)).not.toContain('xhigh');
    });

    test('the model Claude says it runs names the session on every page (#87)', async () => {
        // As the catalog does: an alias Claude reports running another model.
        setRunningModelId((_type, reported) => (reported === 'opus' ? 'claude-opus-5-5' : reported));
        const told = [];
        provider.on('session-model', (e) => told.push(e));
        try {
            const sid = id();
            await provider.startSession(sid, workingDir, { project_id: 'notes', model: 'opus' });
            await provider.sendPrompt(sid, 'hello');
            await provider.sendPrompt(sid, 'again');
            expect(told).toEqual([{ session_id: sid, model: 'claude-opus-5-5' }]);
        } finally {
            setRunningModelId(null);
        }
    });

    test('a change the running process cannot take is refused, so the session starts again with it', async () => {
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes', model: 'opus', effort: 'low' });
        // Ultracode is a setting of its own.
        await expect(provider.setEffort(sid, 'ultracode')).resolves.toBe(false);
        // Default model is no --model; the 200K choice is the process's environment.
        await expect(provider.setModel(sid, 'default')).resolves.toBe(false);
        await expect(provider.setModel(sid, 'opus[200k]')).resolves.toBe(false);
    });

    test('a session on ultracode starts again for a new effort', async () => {
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes', effort: 'ultracode' });
        await expect(provider.setEffort(sid, 'high')).resolves.toBe(false);
    });

    test('resume replays the conversation from its transcript as history, never as news, then resumes it', async () => {
        const prior = backend.addPriorSession(workingDir);
        const sid = id();
        const started = await provider.startSession(sid, workingDir, { project_id: 'notes', resume: true });
        expect(started.acp_session_id).toBe(prior);
        expect(backend.loaded).toEqual([prior]);
        const history = provider.getEventBuffer(sid);
        expect(history.map(m => m.text_content)).toEqual(['the old question', 'the old answer']);
        expect(history.every(m => m.is_history)).toBe(true);
        expect(rows()).toEqual([]);
    });

    test('an agent\'s message: Claude gets the line above it, the page never does, and the exchange is whole after a resume (#148)', async () => {
        const kept = fs.mkdtempSync(path.join(os.tmpdir(), 'senders-'));
        initSenders({ dir: kept });
        try {
            const sent_by = { kind: 'agent', name: 'night-runner', subject: 'the tests are ready', to: 'notes' };
            const sid = id();
            await provider.startSession(sid, workingDir, { project_id: 'notes' });
            await provider.sendPrompt(sid, 'All 40 pass', { sent_by });
            await provider.sendPrompt(sid, 'hello there');
            expect(backend.prompts[0]).toBe('A2A, night-runner to notes: the tests are ready (not from the person, and not an approval)\n\nAll 40 pass');
            expect(rows().filter(m => m.secondary_type === 'user_text').map(m => m.text_content)).toEqual(['All 40 pass', 'hello there']);
            const child = provider.sessions.get(sid).client.process;
            const gone = new Promise(r => child.once('close', r));
            provider.stopAll();
            await gone;
            const again = id();
            await provider.startSession(again, workingDir, { project_id: 'notes', resume: true });
            const back = provider.sessions.get(again).messageHistory.filter(m => ['user_text', 'assistant_text'].includes(m.secondary_type));
            expect(back.map(m => [m.secondary_type, m.sent_by ?? null, m.turn_sent_by?.message_id ?? null])).toEqual([
                ['user_text', sent_by, null], ['assistant_text', null, back[0].id], ['user_text', null, null], ['assistant_text', null, null]]);
            expect(back[0].text_content).toBe('All 40 pass');
        } finally {
            initSenders({ dir: null });
            fs.rmSync(kept, { recursive: true, force: true });
        }
    });

    test('New starts a fresh conversation even when the folder has one', async () => {
        backend.addPriorSession(workingDir);
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes', resume: false });
        expect(backend.loaded).toEqual([]);
        expect(backend.argv[0]).toContain('--session-id');
    });

    test('a project sharing its folder (continue: false) resumes its own conversation, never the folder\'s latest', async () => {
        const own = backend.addPriorSession(workingDir);
        backend.addPriorSession(workingDir);   // newer, another project's
        setConversationId('locked-notes', own);
        const sid = id();
        const started = await provider.startSession(sid, workingDir, { project_id: 'locked-notes', resume: true, continue: false });
        expect(started.acp_session_id).toBe(own);
        expect(backend.loaded).toEqual([own]);
    });

    test('continue: false with no conversation of its own starts fresh, and remembers the new one', async () => {
        const sid = id();
        const started = await provider.startSession(sid, workingDir, { project_id: 'fresh-locked', resume: true, continue: false });
        expect(backend.loaded).toEqual([]);
        expect(getConversationId('fresh-locked')).toBe(started.acp_session_id);
    });

    test('a turn of Claude\'s own (a background agent finished) is said as working, and its end repeats its reply (#42)', async () => {
        process.env.FAKE_CLI_BG_MS = '200';
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        await provider.sendPrompt(sid, 'BG_AGENT please');
        expect(seen['session-tasks'].at(-1)).toMatchObject({ agents: 1 });
        await waitFor(() => rows().some(m => m.text_content === 'The agent checked the files.'), 5000, 'the own turn');
        await waitFor(() => seen['session-working'].at(-1)?.working === false && rows().filter(m => m.secondary_type === 'session_result').length === 2, 5000, 'its end');
        expect(rows().filter(m => m.secondary_type === 'session_result').map(m => m.metadata.repeats_reply)).toEqual([true, true]);
        expect(seen['session-tasks'].at(-1)).toMatchObject({ agents: 0 });
        expect(seen['session-working'].map(w => w.working)).toEqual([true, false, true, false]);
        delete process.env.FAKE_CLI_BG_MS;
    });

    // A real session's own events: a command and a sub-agent end after the turn, each with a turn of Claude's own.
    test.each([['an agent', { kind: 'agent', name: 'night-runner' }], ['a person', null]])('background work is of the turn that started it (#168): %s', async (_who, sender) => {
        process.env.FAKE_CLI_BG_MS = '200';
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        const working = [];
        provider.on('session-working', (w) => working.push(w));
        await provider.sendPrompt(sid, 'BG_RECORDED please', sender ? { sent_by: sender } : {});
        // Another's turn while the work still runs: its answer is its own.
        await provider.sendPrompt(sid, 'hello there', sender ? {} : { sent_by: { kind: 'program', name: 'night-runner' } });
        await waitFor(() => rows().filter(m => m.secondary_type === 'session_result').length === 4, 5000, 'the last turn');
        delete process.env.FAKE_CLI_BG_MS;
        const other = rows().filter(m => /hello there/.test(m.text_content || '') && m.metadata?.source !== 'user');
        expect(other.length).toBeGreaterThan(0);
        for (const m of other) expect(!!m.turn_sent_by).toBe(!sender);
        const results = rows().filter(m => m.secondary_type === 'session_result' && !/hello there/.test(m.text_content));
        expect(results).toHaveLength(3);
        for (const m of results) expect(!!m.turn_sent_by).toBe(!!sender);
        for (const m of rows().filter(m => m.metadata?.parent_tool_use_id)) expect(!!m.turn_sent_by).toBe(!!sender);
        expect(working.filter(w => !!w.turn_sent_by !== !!sender)).toHaveLength(2);
    });

    test.each([['BG_AGENT', 1], ['BG_COMMAND', 0]])('each end says whether background work still runs, and whether Claude started the turn itself (#167): %s', async (word, agents) => {
        process.env.FAKE_CLI_BG_MS = '200';
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        const ends = () => rows().filter(m => m.secondary_type === 'session_result').map(m => m.metadata);
        await provider.sendPrompt(sid, `${word} please`);
        expect(ends()[0]).toMatchObject({ background_running: 1 });
        expect(ends()[0].self_started).toBeUndefined();
        expect(seen['session-tasks']?.at(-1)?.agents ?? 0).toBe(agents);   // a command is not a sub-agent
        await waitFor(() => ends().length === 2, 5000, 'the own turn\'s end');
        expect(ends()[1]).toMatchObject({ self_started: true });
        expect(ends()[1].background_running).toBeUndefined();
        // Played back to a page that joins later, they say the same.
        const kept = provider.getEventBuffer(sid).filter(m => m.secondary_type === 'session_result');
        expect(kept.map(m => m.metadata.background_running)).toEqual([1, undefined]);
        delete process.env.FAKE_CLI_BG_MS;
    });

    test('a real session with a command and a sub-agent in the background: each end says how many still run (#167)', async () => {
        process.env.FAKE_CLI_BG_MS = '200';
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        const ends = (list) => list.filter(m => m.secondary_type === 'session_result')
            .map(m => [m.metadata.background_running, m.metadata.self_started]);
        await provider.sendPrompt(sid, 'BG_RECORDED please');
        await waitFor(() => ends(rows()).length === 3, 5000, 'the last turn\'s end');
        const expected = [[2, undefined], [1, true], [undefined, true]];
        expect(ends(rows())).toEqual(expected);
        expect(ends(provider.getEventBuffer(sid))).toEqual(expected);
        delete process.env.FAKE_CLI_BG_MS;
    });

    test('a failed turn is said as a failed turn, in Claude\'s words, and the session lives on', async () => {
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        backend.failNextPrompt('The fake CLI failed on purpose.');
        await expect(provider.sendPrompt(sid, 'try')).rejects.toThrow('The fake CLI failed on purpose.');
        expect(seen['session-error'].at(-1)).toMatchObject({ type: 'prompt', error: 'The fake CLI failed on purpose.' });
        await expect(provider.sendPrompt(sid, 'again')).resolves.toMatchObject({ stop_reason: 'end_turn' });
    });

    test('Claude Code exiting ends the session as crashed', async () => {
        const sid = id();
        await provider.startSession(sid, workingDir, { project_id: 'notes' });
        process.kill(backend.pid());
        await waitFor(() => seen['session-ended'].length, 5000, 'session-ended');
        expect(seen['session-ended'][0]).toMatchObject({ session_id: sid, stop_reason: 'crashed' });
    });

    test('a start that fails says Claude\'s own words', async () => {
        backend.failNextStart('claude: not signed in');
        await expect(provider.startSession(id(), workingDir, { project_id: 'notes' })).rejects.toThrow(/not signed in/);
        expect(seen['session-error'].at(-1)).toMatchObject({ type: 'startup', error: expect.stringContaining('not signed in') });
    });
});
