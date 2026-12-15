/**
 * ONE HISTORY ENTRY PER TOOL CALL.
 *
 * WHAT THIS PROTECTS. Codex repeats a running command's update: SongSketch's
 * history held 198 tool results for 3 calls - 178 of them one call, every one
 * "completed" and empty - each stored as a new entry, so one command pushed the
 * whole conversation out of what a refreshing page is sent. A later update now
 * replaces its call's entry; an exact repeat is neither kept nor sent.
 */
import { jest } from '@jest/globals';

jest.unstable_mockModule('../../src/providers/copilot/ACPClient.js', () => ({ default: class {}, ACPClient: class {} }));
const { default: CopilotProvider } = await import('../../src/providers/copilot/CopilotProvider.js');

const user = (t) => ({ primary_category: 'USER', secondary_type: 'user_text', content: t, text_content: t, metadata: {} });
const reply = (t) => ({ primary_category: 'ASSISTANT', secondary_type: 'assistant_text', content: t, text_content: t, metadata: {} });
const result = (toolId, status, text = '') => ({ primary_category: 'TOOL', secondary_type: 'tool_result', content: text, text_content: text, metadata: { tool_id: toolId, status } });

let provider, session;
beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  provider = new CopilotProvider({ idleTimeout: 60000 });
  session = { id: 's1', messageHistory: [], pendingDelta: null };
});
afterEach(() => jest.restoreAllMocks());

it('the SongSketch case: 178 identical empty updates of one call are one entry; the conversation stays', () => {
  provider._bufferEvent(session, user('fix the scene launch'))
  provider._bufferEvent(session, reply('Working on it.'))
  expect(provider._bufferEvent(session, result('exec-1', 'completed', 'npm test ... 12 passed'))).toBe(true)
  let sent = 0
  for (let i = 0; i < 178; i++) if (provider._bufferEvent(session, result('exec-1', 'completed'))) sent++
  expect(sent).toBe(0)                                   // repeats are not sent to pages either
  expect(session.messageHistory).toHaveLength(3)
  expect(session.messageHistory[2].text_content).toBe('npm test ... 12 passed')   // its text kept
  expect(session.messageHistory[0].text_content).toBe('fix the scene launch')
})

it('a real change replaces the entry in place: new text, or a new status', () => {
  provider._bufferEvent(session, result('exec-2', 'in_progress', 'running'))
  provider._bufferEvent(session, reply('meanwhile'))
  expect(provider._bufferEvent(session, result('exec-2', 'completed'))).toBe(true)        // status only: text kept
  expect(session.messageHistory[0]).toMatchObject({ text_content: 'running', metadata: { status: 'completed' } })
  expect(provider._bufferEvent(session, result('exec-2', 'completed', 'done: 3 files'))).toBe(true)
  expect(session.messageHistory).toHaveLength(2)
  expect(session.messageHistory[0].text_content).toBe('done: 3 files')
})

it('different tool calls are different entries', () => {
  provider._bufferEvent(session, result('a', 'completed', 'one'))
  provider._bufferEvent(session, result('b', 'completed', 'two'))
  expect(session.messageHistory.map(m => m.text_content)).toEqual(['one', 'two'])
})
