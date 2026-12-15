/**
 * "THE GROK RELOAD IS REALLY SCREWED, I GET WORDS AT A TIME" (Brett, 2026-11-19).
 *
 * WHAT HAPPENED. Grok spoke without being asked - a background server it had
 * started was stopped - so its reply streamed while no turn was running. A
 * chunk outside a turn is sent as a whole message (nothing would close a
 * stream), and each one was ALSO kept in the replay history as its own entry:
 * photo-sorter's history held this reply as 50 one-word messages, so a reload drew
 * it a few words per row, and filled the 2000-entry history with tokens.
 *
 * The fixture is the real capture (scripts/capture-session.mjs). It is replayed
 * here as the ACP chunks Grok sent, through the provider's own handler.
 * The rule is AcpProviderBase's, so Codex and Copilot keep history the same way.
 */
import fs from 'fs';
import path from 'path';
import { EventEmitter } from 'events';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';
import GrokProvider from '../../src/providers/grok/GrokProvider.js';
import CopilotProvider from '../../src/providers/copilot/CopilotProvider.js';
import CodexProvider from '../../src/providers/codex/CodexProvider.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const capture = JSON.parse(fs.readFileSync(path.join(here, '..', 'fixtures', 'grok-unasked-tokens.json'), 'utf8'));

const REPLY = 'The Tailscale game server on port **8748** hit its runtime limit and stopped, so ' +
  '**http://workstation:8748/** will not load until it is started again.\n\nWant me to bring it back up for your headphones session later?';

/** A captured message, as the ACP chunk Grok sent. */
const chunkOf = (e) => ({
  sessionId: 'acp-1',
  update: {
    sessionUpdate: e.secondary_type === 'thinking' ? 'agent_thought_chunk' : 'agent_message_chunk',
    content: { type: 'text', text: e.content }
  }
});
const toolCall = (id) => ({ sessionId: 'acp-1', update: { sessionUpdate: 'tool_call', toolCallId: id, title: 'read_file', status: 'pending' } });

let provider, session, client, sent;
beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  provider = new GrokProvider({ idleTimeout: 60000 });
  client = new EventEmitter();
  session = provider._createSessionState('s1', 'C:\\Projects\\photo-sorter', client, 'photo-sorter');
  provider.sessions.set('s1', session);
  session.machine.send('SPAWN_OK');               // ready: no turn running
  provider._attachClientHandlers(session);
  sent = [];
  provider.on('session-output', ({ event }) => sent.push(event));
});
afterEach(() => jest.restoreAllMocks());

// The end of a turn of Grok's own, as Grok says it (see GrokProvider._onAgentNotification).
const turnCompleted = () => client.emit('notification', {
  jsonrpc: '2.0', method: '_x.ai/session_notification',
  params: { sessionId: 'acp-1', update: { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' } }
});
const THOUGHT = 'The background HTTP server for the Tailscale game was terminated due to max runtime.';

it('the photo-sorter reply reloads as one message with all its words, not a word per row', () => {
  for (const e of capture.events) client.emit('session-update', chunkOf(e));
  turnCompleted();

  const history = provider.getEventBuffer('s1');
  expect(history.map(m => m.secondary_type)).toEqual(['thinking', 'assistant_text']);
  expect(history[0].text_content).toBe(THOUGHT);
  expect(history[1].text_content).toBe(REPLY);
  expect(history[1].content).toBe(REPLY);
  expect(session.lastAssistantText).toBe(REPLY);    // a turn's summary is the whole reply, not "?"
});

it('live, the photo-sorter reply streams as one message and is sent whole once, when Grok ends its turn', () => {
  for (const e of capture.events) client.emit('session-update', chunkOf(e));

  // While Grok is still on its turn: the reply is a stream, nothing of it closed;
  // the thought closed when the reply began.
  const reply = sent.filter(m => m.secondary_type === 'assistant_text');
  expect(reply.every(m => m.metadata.is_delta && !m.metadata.is_final)).toBe(true);
  expect(reply.map(m => m.content).join('')).toBe(REPLY);
  expect(sent.filter(m => m.metadata.is_final).map(m => m.secondary_type)).toEqual(['thinking']);

  // The reply closes on turn_completed.
  turnCompleted();
  const finals = sent.filter(m => m.metadata.is_final);
  expect(finals.map(m => [m.secondary_type, m.text_content])).toEqual([['thinking', THOUGHT], ['assistant_text', REPLY]]);
  expect(session.pendingDelta).toBeNull();

  turnCompleted();                                   // said again: nothing more is sent
  expect(sent.filter(m => m.metadata.is_final)).toHaveLength(2);
});

it('a turn starting ends what Grok was still saying on its own', async () => {
  session.acp_session_id = 'acp-1';
  client.sendPrompt = async () => ({ stopReason: 'end_turn' });
  for (const e of capture.events.slice(0, 20)) client.emit('session-update', chunkOf(e));
  await provider.sendPrompt('s1', 'and the headphones?');
  const finals = sent.filter(m => m.metadata?.is_final && m.secondary_type === 'assistant_text');
  expect(finals).toHaveLength(1);
  expect(sent.indexOf(finals[0])).toBeLessThan(sent.findIndex(m => m.type === 'session_result'));
});

it('a tool call between the chunks keeps its place, and no text is lost', () => {
  const words = capture.events.filter(e => e.secondary_type === 'assistant_text');
  const half = words.length / 2;
  for (const e of words.slice(0, half)) client.emit('session-update', chunkOf(e));
  client.emit('session-update', toolCall('call-1'));
  for (const e of words.slice(half)) client.emit('session-update', chunkOf(e));
  turnCompleted();

  const history = provider.getEventBuffer('s1');
  expect(history.map(m => m.secondary_type)).toEqual(['assistant_text', 'tool_call', 'assistant_text']);
  expect(history[0].text_content + history[2].text_content).toBe(REPLY);
});

/**
 * THE SHARED PATH. ACP chunks carry no message id: a message is a run of chunks
 * of one kind with nothing between them - the rule the in-turn stream already
 * keeps. Copilot streams tokens; Codex sends each message whole. Both, in a turn
 * or outside one, are kept one entry per message, in the order they came.
 */
const say = (text) => ({ sessionId: 'acp-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
function sessionOf(Provider) {
  const p = new Provider({ idleTimeout: 60000 });
  const c = new EventEmitter();
  const s = p._createSessionState('s2', 'C:\\Projects\\x', c, 'x');
  p.sessions.set('s2', s);
  s.machine.send('SPAWN_OK');
  p._attachClientHandlers(s);
  return { p, c, s };
}
const kept = (p) => p.getEventBuffer('s2').map(m => [m.secondary_type, m.text_content]);

describe.each([['in a turn', true], ['outside a turn', false]])('%s', (_, inTurn) => {
  it('Copilot-style tokens: two messages with a tool call between are two entries, in order', () => {
    const { p, c, s } = sessionOf(CopilotProvider);
    if (inTurn) s.machine.send('PROMPT');
    for (const t of ['Reading', ' the', ' file', '.']) c.emit('session-update', say(t));
    c.emit('session-update', toolCall('call-9'));
    for (const t of ['It', ' holds', ' one', ' note', '.']) c.emit('session-update', say(t));
    if (inTurn) p._closeStream(s);   // the end of the turn closes its stream
    expect(kept(p)).toEqual([
      ['assistant_text', 'Reading the file.'],
      ['tool_call', 'read_file'],
      ['assistant_text', 'It holds one note.']
    ]);
  });

  it('Codex-style whole messages come through unchanged', () => {
    const { p, c, s } = sessionOf(CodexProvider);
    if (inTurn) s.machine.send('PROMPT');
    c.emit('session-update', say('The store restriction is removed.'));
    c.emit('session-update', toolCall('call-10'));
    c.emit('session-update', say('Both review findings are fixed.'));
    if (inTurn) p._closeStream(s);
    expect(kept(p)).toEqual([
      ['assistant_text', 'The store restriction is removed.'],
      ['tool_call', 'read_file'],
      ['assistant_text', 'Both review findings are fixed.']
    ]);
  });
});
