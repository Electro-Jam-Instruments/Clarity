// #139 through the session core, with a scripted agent: live, history and a resume.
import { test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { CodexProvider } from '../fixtures/codexPlugin.js';

const AGENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'fake-acp-agent.mjs');
const DATA = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const said = (sessionUpdate, text) => ({ sessionUpdate, content: { type: 'text', text } });
let work, provider, out, saved;

async function start(script, options = {}) {
    const file = path.join(work, 'script.json');
    fs.writeFileSync(file, JSON.stringify(script));
    process.env.FAKE_ACP_SCRIPT = file;
    provider = new CodexProvider();
    out = [];
    provider.on('session-output', ({ event }) => out.push(event));
    await provider.startSession('s1', work, { command: [process.execPath, AGENT], project_id: 'home-server:recipe-book', ...options });
    return provider.sessions.get('s1');
}
beforeEach(() => {
    saved = process.env.FAKE_ACP_SCRIPT;
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-core-'));
    fs.writeFileSync(path.join(work, 'chart.png'), Buffer.from(DATA, 'base64'));
});
afterEach(async () => {
    const child = provider?.sessions.get('s1')?.client.process;
    const gone = child && child.exitCode === null ? new Promise(r => child.once('exit', r)) : null;
    await provider?.stopSession('s1');
    await gone;
    if (saved === undefined) delete process.env.FAKE_ACP_SCRIPT; else process.env.FAKE_ACP_SCRIPT = saved;
    fs.rmSync(work, { recursive: true, force: true });
});

test('a picture sent and one the agent names have an address, live and in history, and no bytes', async () => {
    const session = await start({ turns: [{ steps: [{ update: said('agent_message_chunk', 'Saved ') }, { update: said('agent_message_chunk', 'chart.png') }, { end: { stopReason: 'end_turn' } }] }] });
    await provider.sendPrompt('s1', [{ type: 'text', text: 'Draw this' }, { type: 'image', name: 'sketch.png', source: { type: 'base64', media_type: 'image/png', data: DATA } }]);
    const sent = out.find(m => m.type === 'user');
    const reply = out.find(m => m.metadata?.is_final && m.content === 'Saved chart.png');
    expect(sent.images).toEqual([expect.objectContaining({ name: 'sketch.png', url: expect.stringContaining('/api/projects/recipe-book/images/') })]);
    expect(reply.images).toHaveLength(1);
    expect(session.messageHistory.find(m => m.id === sent.id).images).toEqual(sent.images);
    expect(session.messageHistory.find(m => m.id === reply.id).images).toEqual(reply.images);
    expect(JSON.stringify([out, session.messageHistory])).not.toContain(DATA);
});

test('a conversation Clarity has no record of: a picture the agent replays is kept, and none is guessed for a reply', async () => {
    const session = await start({ load: { session_id: 'old', replay: [
        { ...said('user_message_chunk', 'Draw this'), messageId: 'm1' },
        { sessionUpdate: 'user_message_chunk', messageId: 'm1', content: { type: 'image', mimeType: 'image/png', data: DATA } },
        said('agent_message_chunk', 'Saved chart.png'),
        said('user_message_chunk', 'Thanks'),
    ] }, turns: [] }, { resume: true });
    const kept = session.messageHistory.map(m => [m.text_content, m.images?.length || 0]);
    expect(kept).toEqual([['Draw this', 1], ['Saved chart.png', 0], ['Thanks', 0]]);
    expect(JSON.stringify(session.messageHistory)).not.toContain(DATA);
    expect(out).toEqual([]);
});

test('a Claude Code conversation read back from its transcript has addresses, not the pictures themselves', async () => {
    const session = await start({ turns: [] });
    const { messagesOf } = await import('../../plugins/claude/translate.js');
    session.client.replaying = true;
    session.client.emit('messages', messagesOf({
        type: 'user', is_history: true, parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: 'Draw this' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: DATA } }] }
    }));
    session.client.replaying = false;
    const [kept] = session.messageHistory;
    expect(kept).toMatchObject({ text_content: 'Draw this', is_history: true, images: [{ mime: 'image/png', url: expect.any(String) }] });
    expect(JSON.stringify(kept)).not.toContain(DATA);
});

const picture = (name = undefined) => ({ type: 'image', ...(name ? { name } : {}), source: { type: 'base64', media_type: 'image/png', data: DATA } });
const words = (text) => ({ type: 'text', text });
const reply = (text) => ({ steps: [{ update: said('agent_message_chunk', text) }, { end: { stopReason: 'end_turn' } }] });
async function stop() {
    const child = provider.sessions.get('s1').client.process;
    const gone = new Promise(r => child.once('exit', r));
    await provider.stopSession('s1');
    await gone;
}
const shown = (session) => session.messageHistory.filter(m => m.type !== 'session_result' && m.secondary_type !== 'session_result')
    .map(m => [m.text_content, (m.images || []).map(i => i.name)]);

test('an agent that replays only the words (Copilot): the message has its pictures back, where they were', async () => {
    let session = await start({ turns: [reply('A plum.')] });
    const conversation = session.acp_session_id;
    await provider.sendPrompt('s1', 'What is this?');
    await provider.sendPrompt('s1', [words('What is'), picture('plum-47.png'), words('this?')]);
    const sent = session.messageHistory.filter(m => m.type === 'user')[1];
    await stop();
    session = await start({ load: { session_id: conversation, replay: [
        said('user_message_chunk', 'What is this?'), said('agent_message_chunk', 'A plum.'),
        said('user_message_chunk', 'What is this?'), said('agent_message_chunk', 'A plum.')
    ] }, turns: [] }, { resume: true });
    expect(shown(session)).toEqual([['What is this?', []], ['A plum.', []], ['What is\nthis?', ['plum-47.png']], ['A plum.', []]]);
    expect(session.messageHistory[2]).toMatchObject({ content: sent.content, images: sent.images });
});

test('a name belongs to its message: the same picture under another name later changes nothing before it', async () => {
    fs.writeFileSync(path.join(work, 'made.png'), Buffer.from(DATA, 'base64'));
    let session = await start({ turns: [reply('Saved made.png')] });
    const conversation = session.acp_session_id;
    await provider.sendPrompt('s1', [words('Look'), picture('plum-47.png')]);
    await provider.sendPrompt('s1', [words('And'), picture()]);
    const live = shown(session);
    expect(live).toEqual([['Look', ['plum-47.png']], ['Saved made.png', ['made.png']], ['And', [null]], ['Saved made.png', ['made.png']]]);
    await stop();
    const chunk = (part, content) => ({ sessionUpdate: 'user_message_chunk', messageId: part, content });
    const image = { type: 'image', mimeType: 'image/png', data: DATA };
    session = await start({ load: { session_id: conversation, replay: [
        chunk('a', words('Look')), chunk('a', image), said('agent_message_chunk', 'Saved made.png'),
        chunk('b', words('And')), chunk('b', image), said('agent_message_chunk', 'Saved made.png')
    ] }, turns: [] }, { resume: true });
    expect(shown(session)).toEqual(live);
});

test('a reply keeps the picture it had when the file has changed since', async () => {
    let session = await start({ turns: [reply('Saved chart.png')] });
    const conversation = session.acp_session_id;
    await provider.sendPrompt('s1', 'Draw');
    const before = session.messageHistory.find(m => m.images).images;
    await stop();
    fs.writeFileSync(path.join(work, 'chart.png'), Buffer.concat([Buffer.from(DATA, 'base64'), Buffer.from('changed')]));
    session = await start({ load: { session_id: conversation, replay: [said('user_message_chunk', 'Draw'), said('agent_message_chunk', 'Saved chart.png')] }, turns: [] }, { resume: true });
    expect(session.messageHistory.find(m => m.images).images).toEqual(before);
});

test.each([
    ['Codex', (part) => ({ messageId: `m${part}` })],
    ['Grok', (part) => ({ _meta: { promptIndex: part } })]
])('%s replays a message a piece at a time: it is one message, and the next one is its own', async (_name, mark) => {
    const piece = (part, content) => ({ sessionUpdate: 'user_message_chunk', content, ...mark(part) });
    const image = { type: 'image', mimeType: 'image/png', data: DATA };
    const session = await start({ load: { session_id: 'old', replay: [
        piece(0, words('one')), piece(0, image), piece(0, words('two')), piece(0, image), piece(0, words('three')),
        piece(1, words('next'))
    ] }, turns: [] }, { resume: true });
    expect(shown(session)).toEqual([['one\ntwo\nthree', [null, null]], ['next', []]]);
    expect(session.messageHistory[0].content.map(b => b.text)).toEqual(['one', '[Image]', 'two', '[Image]', 'three']);
    expect(session.messageHistory[1].content).toBe('next');
});

test('an agent that leaves out a message that was only a picture (Copilot): it is back in its place, and the answers around it are two', async () => {
    let session = await start({ turns: [reply('First answer.'), reply('A plum.'), reply('A plum.'), reply('Bye.')] });
    const conversation = session.acp_session_id;
    await provider.sendPrompt('s1', 'Hello');
    await Promise.all([provider.sendPrompt('s1', [picture('one.png')]), provider.sendPrompt('s1', [picture()])]);   // the second waits its turn
    await provider.sendPrompt('s1', 'Thanks');
    const conversationWas = [['Hello', []], ['First answer.', []], ['', ['one.png']], ['A plum.', []], ['', [null]], ['A plum.', []], ['Thanks', []], ['Bye.', []]];
    await stop();
    const said1 = ['First ', 'answer.', 'A plum.', 'A plum.'].map(t => said('agent_message_chunk', t));
    session = await start({ load: { session_id: conversation, replay: [
        said('user_message_chunk', 'Hello'), ...said1, said('user_message_chunk', 'Thanks'), said('agent_message_chunk', 'Bye.')
    ] }, turns: [reply('Again.')] }, { resume: true });
    expect(shown(session)).toEqual(conversationWas);
    expect(session.messageHistory.map(m => m.id)).toEqual([...new Set(session.messageHistory.map(m => m.id))]);

    // And once more, after a message in the resumed conversation.
    await provider.sendPrompt('s1', [picture('two.png')]);
    await stop();
    session = await start({ load: { session_id: conversation, replay: [
        said('user_message_chunk', 'Hello'), ...said1, said('user_message_chunk', 'Thanks'), said('agent_message_chunk', 'Bye.'), said('agent_message_chunk', 'Again.')
    ] }, turns: [] }, { resume: true });
    expect(shown(session)).toEqual([...conversationWas, ['', ['two.png']], ['Again.', []]]);
});

test('a conversation its agent shortened: a picture whose place is gone is not put somewhere else', async () => {
    let session = await start({ turns: [reply('One.'), reply('Two.')] });
    const conversation = session.acp_session_id;
    await provider.sendPrompt('s1', 'Hello');
    await provider.sendPrompt('s1', [picture('one.png')]);
    await stop();
    session = await start({ load: { session_id: conversation, replay: [said('user_message_chunk', 'Later'), said('agent_message_chunk', 'Yes.')] }, turns: [] }, { resume: true });
    expect(shown(session)).toEqual([['Later', []], ['Yes.', []]]);
});
