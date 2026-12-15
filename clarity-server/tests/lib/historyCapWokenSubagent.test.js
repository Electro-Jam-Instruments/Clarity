/**
 * A SUB-AGENT WOKEN AGAIN AFTER IT FINISHED IS RUNNING AGAIN. A
 * background sub-agent ended its turn - the CLI said so (task_notification,
 * status completed, with the launch's tool_use_id) - then its own Monitors and
 * background tasks woke it again and again. Each later finish names it ONLY by
 * its agentId (task_id, no tool_use_id), so none was taken for its finish, and
 * after the first one the server's newest page no longer reached back to its
 * launch: a page that joined while it worked had no row for it.
 *
 * The events are that session's, from the launch to the end, anonymised
 * (tests/fixtures/claude-woken-subagent.json). Running, as the server keeps it
 * (openSubagentLaunches): from the launch to a finish; its own work after a
 * finish makes it running again, until its next finish.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { historyPage, openSubagentLaunches } from '../../lib/historyCap.js';
import { HISTORY_PAGE } from '../../../shared/config/historyPage.js';

jest.unstable_mockModule('../../src/providers/copilot/ACPClient.js', () => ({ default: class {}, ACPClient: class {} }));
const { messagesOfEvent } = await import('../../../shared/utils/messageNormalizer.js');

const ALL = JSON.parse(readFileSync(new URL('../fixtures/claude-woken-subagent.json', import.meta.url), 'utf8')).events;
// Each event's rows, made once and in order, as the server makes them (historyCap keeps them per entry).
const ROWS = new Map(ALL.map(e => [e, messagesOfEvent(e) || []]));
const rowsOf = (e) => ROWS.get(e);
const LAUNCH = ALL[0].message.content[0].id;
const isFinish = (e) => e.subtype === 'task_notification' && e.task_id.startsWith('agent_');
const isOwn = (e) => e.parent_tool_use_id === LAUNCH;
const FINISHES = ALL.map((e, i) => (isFinish(e) ? i : -1)).filter(i => i >= 0);

// After each event: is the sub-agent running, by the events themselves?
const truth = [];
ALL.reduce((running, e, i) => (truth[i] = isFinish(e) ? false : (i === 0 || isOwn(e) || running)), false);

describe('a background sub-agent woken again after it finished', () => {
  it('the real shape: its launch, ten finishes, only the first with a tool_use_id, and work after nine of them', () => {
    expect(ALL[0].message.content[0]).toMatchObject({ name: 'Agent', input: { run_in_background: true } });
    expect(FINISHES).toHaveLength(10);
    expect(FINISHES.map(i => !!ALL[i].tool_use_id)).toEqual([true, ...Array(9).fill(false)]);
    const wakes = FINISHES.filter(f => ALL.slice(f + 1).some(isOwn));
    expect(wakes).toHaveLength(9);
    // Its finishes start main turns; and main turns end while it works.
    expect(ALL[FINISHES[1] + 1].type).toBe('assistant');
    expect(ALL.some((e, i) => e.type === 'result' && truth[i])).toBe(true);
  });

  it('running from its launch to each finish and again from each wake - across turn ends, sends and replies', () => {
    const seen = [];
    for (let i = 0; i < ALL.length; i++) seen.push(openSubagentLaunches(ALL.slice(0, i + 1), rowsOf).includes(0));
    expect(seen).toEqual(truth);
    // Done at the end: its last finish came after its last work.
    expect(seen[seen.length - 1]).toBe(false);
  });

  it('running across a send, its reply, its turn end and a turn that another task notification starts', () => {
    // Made here, in the real run's first stretch (the real sends came while it slept).
    const turn = [
      { type: 'user', message: { role: 'user', content: 'A question.' }, content: 'A question.', has_images: false, image_count: 0 },
      { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'Text.' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: 'The answer.', duration_ms: 1000, num_turns: 1 },
      { type: 'system', subtype: 'task_notification', task_id: 'task_woken_9001', tool_use_id: 'toolu_woken_9002', status: 'completed', summary: 'Done.' },
      { type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: 'Text.' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: 'The answer.', duration_ms: 1000, num_turns: 1 }
    ];
    for (const e of turn) ROWS.set(e, messagesOfEvent(e) || []);
    const list = [...ALL.slice(0, 100)];
    expect(truth[99]).toBe(true);
    for (const e of turn) {
      list.push(e);
      expect(openSubagentLaunches(list, rowsOf)).toContain(0);
    }
  });

  it('a page that joins while it is woken again gets its launch with the newest page; once it is done, not', () => {
    const woken = ALL.findIndex((e, i) => i > FINISHES[7] && isOwn(e));   // its last wakes are far past a page from its launch
    expect(woken).toBeGreaterThan(HISTORY_PAGE * 4);
    const page = historyPage(ALL.slice(0, woken + 1), { rowsOf, keepRunningSubagents: true });
    expect(page.events[0]).toBe(ALL[0]);
    const done = historyPage(ALL, { rowsOf, keepRunningSubagents: true });
    expect(done.events.includes(ALL[0])).toBe(false);
  });

  it('each finish is the agent finishing, under its launch: found by its agentId', () => {
    const finishes = FINISHES.map(i => rowsOf(ALL[i])[0]);
    expect(finishes.map(m => m.metadata.parent_tool_use_id)).toEqual(Array(10).fill(LAUNCH));
    expect(finishes.map(m => m.type)).toEqual(Array(10).fill('subagent_complete'));
  });
});
