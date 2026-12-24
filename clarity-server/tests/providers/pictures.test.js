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

test('a resume brings both back: the picture joins the message it was sent with', async () => {
    const session = await start({ load: { session_id: 'old', replay: [
        said('user_message_chunk', 'Draw this'),
        { sessionUpdate: 'user_message_chunk', content: { type: 'image', mimeType: 'image/png', data: DATA } },
        said('agent_message_chunk', 'Saved chart.png'),
        said('user_message_chunk', 'Thanks'),
    ] }, turns: [] }, { resume: true });
    const kept = session.messageHistory.map(m => [m.text_content, m.images?.length || 0]);
    expect(kept).toEqual([['Draw this', 1], ['Saved chart.png', 1], ['Thanks', 0]]);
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
