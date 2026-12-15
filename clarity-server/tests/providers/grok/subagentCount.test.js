/**
 * GROK'S SUB-AGENTS STILL RUNNING (Brett, 2026-11-11: "sub agents running but a status
 * message came back as completed - the system looks ready").
 *
 * WHAT THIS PROTECTS. Measured with a real Grok session: `subagent_spawned` (with a
 * subagent_id) at 4.3 s, the turn ended at 7.1 s, and `subagent_finished` (the same id)
 * at 33.2 s, after the turn. Grok says it in its own _x.ai/session_notification updates,
 * not in session/update, and the sub-agent's own tool calls arrive on the same stream under
 * its own session id. The notifications below are the real ones, sent through the client
 * the provider listens to.
 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'events';

jest.unstable_mockModule('../../../src/providers/copilot/ACPClient.js', () => ({ default: class {}, ACPClient: class {} }));
const { default: GrokProvider } = await import('../../../src/providers/grok/GrokProvider.js');

const PARENT = '01a1d27e-2899-7dc1-a1c4-a4a31cbd82e0';
const CHILD = '01a1d27e-3857-7381-bcde-2a8e0342710e';

let provider, session, client, said;
beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  provider = new GrokProvider({ idleTimeout: 60000 });
  client = new EventEmitter();
  session = { id: 's1', project_id: 'sample-app', acp_session_id: PARENT, client, messageHistory: [], pendingDelta: null };
  provider.sessions.set('s1', session);
  provider._attachClientHandlers(session);
  said = [];
  provider.on('session-tasks', (d) => said.push(d));
});
afterEach(() => jest.restoreAllMocks());

const note = (sessionId, update) => client.emit('notification', { jsonrpc: '2.0', method: '_x.ai/session_notification', params: { sessionId: sessionId, update } });
const spawned = (id = CHILD, description = 'Ping then reply DONE') =>
  note(PARENT, { sessionUpdate: 'subagent_spawned', subagent_id: id, parent_session_id: PARENT, child_session_id: id, subagent_type: 'general-purpose', description });
const finished = (id = CHILD) =>
  note(PARENT, { sessionUpdate: 'subagent_finished', subagent_id: id, child_session_id: id, status: 'completed', output: 'DONE', will_wake: true });

it('counts a sub-agent from spawn to finish, across the end of the turn', () => {
  spawned();
  expect(provider.getBackgroundTasks('s1')).toMatchObject({ agents: 1, project_id: 'sample-app' });
  expect(provider.getBackgroundTasks('s1').tasks[0]).toMatchObject({ id: CHILD, kind: 'agent', description: 'Ping then reply DONE' });
  // the turn ends, the sub-agent reports progress: nothing changes
  note(PARENT, { sessionUpdate: 'turn_completed', prompt_id: 'p1', stop_reason: 'end_turn' });
  note(PARENT, { sessionUpdate: 'subagent_progress', subagent_id: CHILD, duration_ms: 10100 });
  expect(provider.getBackgroundTasks('s1').agents).toBe(1);
  finished();
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
  expect(said.map((d) => d.agents)).toEqual([1, 0]);
});

it('counts a sub-agent once however often it is announced, and finishes it by its own id', () => {
  spawned('a');
  spawned('a');
  spawned('b');
  expect(provider.getBackgroundTasks('s1').agents).toBe(2);
  finished('a');
  expect(provider.getBackgroundTasks('s1').tasks.map((t) => t.id)).toEqual(['b']);
  finished('a');
  expect(provider.getBackgroundTasks('s1').agents).toBe(1);
  finished('b');
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
});

it('a finish for a sub-agent it never saw (a restart in between) is ignored', () => {
  finished('ghost');
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
  expect(said).toHaveLength(0);
});

it('reads only the updates that name THIS session, not the sub-agent\'s own', () => {
  // the sub-agent's own stream: its tool calls, and a spawn of its own, under the child's session id
  note(CHILD, { sessionUpdate: 'subagent_spawned', subagent_id: 'grandchild' });
  note(CHILD, { sessionUpdate: 'tool_call_delta_chunk', name: 'run_terminal_command' });
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
});

it('ignores every other notification, and a session update', () => {
  client.emit('notification', { method: '_x.ai/queue/changed', params: { sessionId: PARENT } });
  client.emit('notification', { method: 'session/update', params: { sessionId: PARENT, update: { sessionUpdate: 'agent_message_chunk' } } });
  note(PARENT, { sessionUpdate: 'model_changed', model_id: 'grok-4.7' });
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
  expect(said).toHaveLength(0);
});

it('the turn Grok starts by itself to take the answer in is said as working, and ends as working over', () => {
  const working = [];
  provider.on('session-working', (d) => working.push(d.working));
  spawned();
  finished();                                         // will_wake: true
  expect(working).toEqual([true]);
  note(PARENT, { sessionUpdate: 'turn_completed', prompt_id: 'subagent-completed-' + CHILD, stop_reason: 'end_turn' });
  expect(working).toEqual([true, false]);
  // an ordinary turn's end is the provider's own business, not said here
  note(PARENT, { sessionUpdate: 'turn_completed', prompt_id: '3601b86d', stop_reason: 'end_turn' });
  expect(working).toEqual([true, false]);
});
