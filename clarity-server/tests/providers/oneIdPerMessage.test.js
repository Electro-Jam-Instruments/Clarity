/**
 * ONE ID PER MESSAGE, FIRST WORD TO LAST (Brett, 2026-11-19: on a reply as it
 * streamed, the next arrow key after it finished jumped to the TOP of the list).
 *
 * The client keys the streaming row on the id its pieces carry. Every piece
 * used to carry an id of its own, and the last piece (is_final) the server's
 * history id: the client made up `streaming-<ms>` for the row, the final came
 * with another, the row was unmounted, and the list's active row named nothing.
 * Now every piece of a stream, its last piece and its history entry carry ONE
 * id - the one the stream got when it opened.
 */
import { EventEmitter } from 'events';
import { jest } from '@jest/globals';
import CodexProvider from '../../src/providers/codex/CodexProvider.js';
import GrokProvider from '../../src/providers/grok/GrokProvider.js';

const chunk = (kind, text) => ({
  sessionId: 'acp-1',
  update: { sessionUpdate: kind === 'thinking' ? 'agent_thought_chunk' : 'agent_message_chunk', content: { type: 'text', text } }
});

const open = (Provider, { turn }) => {
  const provider = new Provider({ idleTimeout: 60000 });
  const client = new EventEmitter();
  const session = provider._createSessionState('s1', 'C:\\Projects\\p', client, 'p');
  provider.sessions.set('s1', session);
  session.machine.send('SPAWN_OK');
  if (turn) session.machine.send('PROMPT');
  provider._attachClientHandlers(session);
  const sent = [];
  provider.on('session-output', ({ event }) => sent.push(event));
  return { provider, client, session, sent };
};

beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

it('a thought then a reply: each streams under one id, its last piece and its history entry have it too', () => {
  const { provider, client, session, sent } = open(CodexProvider, { turn: true });
  for (const w of ['Let me ', 'think.']) client.emit('session-update', chunk('thinking', w));
  for (const w of ['Hello ', 'there ', 'Brett.']) client.emit('session-update', chunk('text', w));
  provider._closeStream(session);   // the turn ends

  const thought = sent.filter(m => m.secondary_type === 'thinking');
  const reply = sent.filter(m => m.secondary_type === 'assistant_text');
  expect(thought.map(m => m.metadata.is_final ? 'final' : 'delta')).toEqual(['delta', 'delta', 'final']);
  expect(reply.map(m => m.metadata.is_final ? 'final' : 'delta')).toEqual(['delta', 'delta', 'delta', 'final']);
  expect(new Set(thought.map(m => m.id)).size).toBe(1);
  expect(new Set(reply.map(m => m.id)).size).toBe(1);
  expect(thought[0].id).not.toBe(reply[0].id);

  const history = provider.getEventBuffer('s1');
  expect(history.map(m => m.id)).toEqual([thought[0].id, reply[0].id]);
  expect(history[1].text_content).toBe('Hello there Brett.');
});

it('a reply still streaming is in the history under the id its pieces carry (a reconnect joins the same row)', () => {
  const { provider, client, sent } = open(CodexProvider, { turn: true });
  client.emit('session-update', chunk('text', 'Half a '));
  const [tail] = provider.getEventBuffer('s1');
  expect(tail.id).toBe(sent[0].id);
  client.emit('session-update', chunk('text', 'reply.'));
  expect(sent[1].id).toBe(tail.id);
});

it('Grok speaking outside a turn (it ends its own turns) streams under one id as well', () => {
  const { provider, client, sent } = open(GrokProvider, { turn: false });
  for (const w of ['The server ', 'stopped.']) client.emit('session-update', chunk('text', w));
  client.emit('notification', {
    jsonrpc: '2.0', method: '_x.ai/session_notification',
    params: { sessionId: 'acp-1', update: { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' } }
  });
  const reply = sent.filter(m => m.secondary_type === 'assistant_text');
  expect(reply.at(-1).metadata.is_final).toBe(true);
  expect(new Set(reply.map(m => m.id)).size).toBe(1);
  expect(provider.getEventBuffer('s1').at(-1).id).toBe(reply[0].id);
});
