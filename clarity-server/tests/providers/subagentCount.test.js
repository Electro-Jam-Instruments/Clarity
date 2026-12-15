/**
 * THE SUB-AGENTS STILL RUNNING, FOR THE ACP AGENTS (Brett, 2026-11-11: "sub agents
 * running but a status message came back as completed - the system looks ready").
 *
 * WHAT THIS PROTECTS. Measured with a real Codex session: "Start subagent ping" at 7 s,
 * the turn ended at 9.6 s (the thread even said "idle"), and "Complete subagent ping"
 * arrived at 42 s - after the turn. Codex says nothing else, so the count is starts
 * minus completes, by the titles codex-acp sends. The events below are the real ones,
 * run through the real normalizer.
 */
import { jest } from '@jest/globals';

jest.unstable_mockModule('../../src/providers/copilot/ACPClient.js', () => ({ default: class {}, ACPClient: class {} }));
const { default: CopilotProvider } = await import('../../src/providers/copilot/CopilotProvider.js');
const { normalizeACPEvent } = await import('../../src/providers/copilot/CopilotNormalizer.js');

let provider, session, said;
beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  provider = new CopilotProvider({ idleTimeout: 60000 });
  session = { id: 's1', project_id: 'song-sketch', messageHistory: [], pendingDelta: null };
  provider.sessions.set('s1', session);
  said = [];
  provider.on('session-tasks', (d) => said.push(d));
});
afterEach(() => jest.restoreAllMocks());

// An ACP update as the bridge sends it, through the normalizer, then through the counter.
const arrive = (update) => {
  for (const msg of normalizeACPEvent({ sessionId: 's1', update })) provider._noteSubagentLifecycle(session, msg);
};
const start = (name, id = 'call_c0c') => arrive({ sessionUpdate: 'tool_call', title: `Start subagent ${name}`, status: 'in_progress', toolCallId: id });
const done = (name, id = 'subagent-1') => arrive({ sessionUpdate: 'tool_call', title: `Complete subagent ${name}`, status: 'in_progress', toolCallId: id });

it('counts a sub-agent from its start to its completion, across the end of the turn', () => {
  start('ping');
  expect(provider.getBackgroundTasks('s1')).toMatchObject({ agents: 1, project_id: 'song-sketch' });
  expect(said.at(-1)).toMatchObject({ agents: 1 });
  // the start's own result (no title) and the turn ending change nothing
  arrive({ sessionUpdate: 'tool_call_update', status: 'completed', toolCallId: 'call_c0c' });
  expect(provider.getBackgroundTasks('s1').agents).toBe(1);
  done('ping');
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
  expect(said.at(-1)).toMatchObject({ agents: 0, tasks: [] });
});

it('counts the same tool call once, however often it is repeated', () => {
  start('ping');
  start('ping');
  expect(provider.getBackgroundTasks('s1').agents).toBe(1);
  done('ping', 'subagent-1');
  done('ping', 'subagent-1');
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
});

it('two sub-agents are two, even with the same name, and finish one at a time', () => {
  start('ping', 'a');
  start('ping', 'b');
  start('lint', 'c');
  expect(provider.getBackgroundTasks('s1').agents).toBe(3);
  done('ping', 'x1');
  expect(provider.getBackgroundTasks('s1').agents).toBe(2);
  done('lint', 'x2');
  done('ping', 'x3');
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
});

it('a completion for a sub-agent it never saw start (a restart in between) is ignored, not negative', () => {
  done('ghost');
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
  expect(said).toHaveLength(0);
});

it('ordinary tool calls and an agent with no such titles never have a count', () => {
  arrive({ sessionUpdate: 'tool_call', title: 'Run npm test', status: 'in_progress', toolCallId: 't1', kind: 'execute' });
  arrive({ sessionUpdate: 'tool_call', title: 'Read README.md', status: 'in_progress', toolCallId: 't2', kind: 'read' });
  expect(provider.getBackgroundTasks('s1').agents).toBe(0);
  expect(said).toHaveLength(0);
});

it('a session that is gone has none', () => {
  expect(provider.getBackgroundTasks('nope')).toMatchObject({ agents: 0, tasks: [] });
});
