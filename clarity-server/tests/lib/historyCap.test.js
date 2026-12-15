/**
 * WHAT A SESSION KEEPS FOR A PAGE THAT JOINS, REFRESHES OR RECONNECTS.
 *
 * WHAT THIS PROTECTS (Brett, 2026-10-30: "if I refresh the browser I only get a
 * couple of things in the list"). Codex kept 200 entries and Claude 100, tools
 * included, so one long tool-heavy turn pushed every earlier prompt out. Now one
 * long limit for every kind of entry - tools are not treated differently ("if I
 * want to see tools then I expect to see them").
 */
import { describe, it, expect, jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { capHistory, capKept, clearKept, historyPage, HISTORY_LIMIT } from '../../lib/historyCap.js';
import { HISTORY_PAGE } from '../../../shared/config/historyPage.js';

jest.unstable_mockModule('../../src/providers/copilot/ACPClient.js', () => ({ default: class {}, ACPClient: class {} }));
const { default: CopilotProvider } = await import('../../src/providers/copilot/CopilotProvider.js');
const { default: DirectCliSessionManager } = await import('../../src/DirectCliSessionManager.js');
const { rowKind, isShownKind, isSubagentChild, isNoiseProgress, shownOf } = await import('../../../shared/utils/rowKinds.js');
const { messagesOfEvent } = await import('../../../shared/utils/messageNormalizer.js');

// 400 entries of a real Codex history (SongSketch, 2026-11-18), words replaced.
const LONG = JSON.parse(readFileSync(new URL('../fixtures/codex-long-history.json', import.meta.url), 'utf8')).events;

describe('capHistory', () => {
  it('the SongSketch case fits: 40 messages, then a 600-event tool turn - nothing dropped', () => {
    const list = Array.from({ length: 640 }, (_, i) => ({ i }));
    expect(capHistory(list)).toBe(list);
  });

  it('is long - far beyond the old 200 / 100', () => {
    expect(HISTORY_LIMIT).toBeGreaterThanOrEqual(2000);
  });

  it('past the limit, the newest are kept in order and the oldest dropped', () => {
    const kept = capHistory(Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => ({ i })));
    expect(kept).toHaveLength(HISTORY_LIMIT);
    expect(kept[0].i).toBe(5);
    expect(kept[kept.length - 1].i).toBe(HISTORY_LIMIT + 4);
  });
});

// A LONG SESSION OPENS WITH ITS NEWEST PAGE: SongSketch
// sent 2000 entries, about 1.9 MB, at every open over a slow link. Pages are
// read from the END of what is kept, newest first, HISTORY_PAGE at a time.
describe('historyPage - newest first, read from the end', () => {
  it('the first page is the newest HISTORY_PAGE, with where it sits', () => {
    const page = historyPage(LONG);
    expect(HISTORY_PAGE).toBe(50);
    expect(page.events).toHaveLength(50);
    expect(page.events[49]).toBe(LONG[399]);
    expect(page.events[0]).toBe(LONG[350]);
    expect(page).toMatchObject({ start: 350, older: 350, total: 400 });
  });

  it('walking back from each start returns every entry once, in order, and ends empty', () => {
    const seen = [];
    let page = historyPage(LONG);
    seen.unshift(...page.events);
    let pages = 1;
    while (page.older > 0) {
      page = historyPage(LONG, { before: page.start });
      seen.unshift(...page.events);
      pages++;
    }
    expect(pages).toBe(8);
    expect(seen).toEqual(LONG);
    expect(historyPage(LONG, { before: 0 })).toEqual({ events: [], start: 0, older: 0, older_counts: {}, total: 400 });
  });

  it('the boundaries: a short last page, an empty history, a place past the end, a limit asked for', () => {
    expect(historyPage(LONG, { before: 30 })).toMatchObject({ start: 0, older: 0, events: LONG.slice(0, 30) });
    expect(historyPage([])).toEqual({ events: [], start: 0, older: 0, older_counts: {}, total: 0 });
    expect(historyPage(LONG, { before: 9999 }).events[0]).toBe(LONG[350]);
    expect(historyPage(LONG, { before: 100, limit: 10 }).events).toEqual(LONG.slice(90, 100));
    expect(historyPage(LONG, { limit: -3 }).events).toHaveLength(HISTORY_PAGE);   // nonsense: the default
  });

  it('a place keeps its meaning while entries arrive and drop off the front', () => {
    const session = { buffer: LONG.slice() };
    const before = historyPage(session.buffer).start;                 // 350
    const want = historyPage(session.buffer, { before }).events;      // LONG[300..349]
    for (let i = 0; i < HISTORY_LIMIT; i++) { session.buffer.push({ i }); capKept(session, 'buffer'); }
    expect(session.history_dropped).toBe(400);
    expect(historyPage(session.buffer, { dropped: session.history_dropped, before }).events).toEqual([]);   // gone for good
    const s2 = { buffer: LONG.slice() };
    for (let i = 0; i < HISTORY_LIMIT - 400 + 10; i++) { s2.buffer.push({ i }); capKept(s2, 'buffer'); }
    expect(s2.history_dropped).toBe(10);
    expect(historyPage(s2.buffer, { dropped: s2.history_dropped, before }).events).toEqual(want);
    clearKept(s2, 'buffer');
    expect(historyPage(s2.buffer, { dropped: s2.history_dropped, before })).toMatchObject({ events: [], total: 0 });
  });

  it('a page is the page: it costs its own size, not the history', () => {
    const page = historyPage(LONG);
    const bytes = Buffer.byteLength(JSON.stringify(page.events));
    expect(bytes).toBeLessThan(Buffer.byteLength(JSON.stringify(LONG)) / 4);
  });
});

describe('getHistoryPage - both kinds of session read their own buffer from the end', () => {
  it('Claude (DirectCli): its buffer, places stable through the cap', () => {
    const manager = new DirectCliSessionManager();
    manager.sessions.s1 = { buffer: [] };
    for (const e of LONG) manager.addEventToBuffer('s1', e);
    expect(manager.getHistoryPage('s1')).toMatchObject({ start: 350, older: 350, total: 400 });
    expect(manager.getHistoryPage('s1', 350).events).toEqual(LONG.slice(300, 350));
    expect(() => manager.getHistoryPage('nope')).toThrow('Session not found');
  });

  it('ACP: its finalized history, with the reply still being built as the newest entry', () => {
    const provider = new CopilotProvider({ idleTimeout: 60000 });
    const session = { id: 's1', messageHistory: LONG.slice(), pendingDelta: { id: 'open', content: 'half a repl' } };
    provider.sessions.set('s1', session);
    const page = provider.getHistoryPage('s1');
    expect(page.total).toBe(401);
    expect(page.events[49]).toMatchObject({ id: 'open', text_content: 'half a repl' });
    expect(page.events[0]).toBe(LONG[351]);
    expect(provider.getHistoryPage('s1', page.start).events).toEqual(LONG.slice(301, 351));
    expect(provider.getHistoryPage('gone')).toEqual({ events: [], start: 0, older: 0, older_counts: {}, total: 0 });
  });
});

// "N OF M" EXACT FROM THE START: with each page, the
// ROWS the entries before it make, by kind - the rule the message list draws by
// (shared/utils/rowKinds.js), so the page counts them as it would count them.
describe('older_counts - the rows not sent yet, by kind', () => {
  const rowsByRule = (messages, show) => messages.filter(m => isShownKind(m, show) && !isSubagentChild(m) && !isNoiseProgress(m)).length;

  it('a real Codex history: the counts give exactly the rows the list would draw, for every show option', () => {
    const page = historyPage(LONG);
    const tally = {};
    for (const m of LONG.slice(0, 350)) tally[rowKind(m)] = (tally[rowKind(m)] || 0) + 1;
    expect(page.older_counts).toEqual(tally);
    for (const show of [{}, { showToolCalls: false }, { showThinking: false }, { showToolCalls: false, showThinking: false, showSubagents: false }]) {
      expect(shownOf(page.older_counts, show)).toBe(rowsByRule(LONG.slice(0, 350), show));
    }
    // With tool calls hidden, entries are not rows: counting entries would be wrong.
    expect(shownOf(page.older_counts, { showToolCalls: false })).toBeLessThan(350);
  });

  it('Claude: ROWS, as the page makes them from each CLI event - not events', () => {
    const say = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
    const todo = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'TodoWrite', input: { todos: [{ content: 'a', activeForm: 'doing a', status: 'in_progress' }] } }] } };
    const system = { type: 'system', subtype: 'hook_response' };
    const showsNothing = { type: 'system', subtype: 'thinking_tokens', tokens: 12 };   // messagesOfEvent: null
    const events = [say('one'), todo, system, showsNothing, say('two'), ...Array.from({ length: 50 }, (_, i) => say(`n${i}`))];
    expect(messagesOfEvent(showsNothing)).toBeNull();
    const manager = new DirectCliSessionManager();
    manager.sessions.s1 = { buffer: [] };
    for (const e of events) manager.addEventToBuffer('s1', e);
    const page = manager.getHistoryPage('s1');
    expect(page.older).toBe(5);
    const rows = events.slice(0, 5).flatMap(e => messagesOfEvent(e) || []);
    const tally = {};
    for (const m of rows) tally[rowKind(m)] = (tally[rowKind(m)] || 0) + 1;
    expect(page.older_counts).toEqual(tally);
    expect(page.older_counts.todo).toBe(1);   // the TodoWrite's summary: a row the event itself is not
  });

  it('each entry is worked out once, however many pages are asked for', () => {
    const rowsOf = jest.fn((entry) => [entry]);
    const list = LONG.map(e => ({ ...e }));
    for (let i = 0; i < 20; i++) historyPage(list, { before: 350 - (i % 7) * 50, rowsOf });
    expect(rowsOf.mock.calls.length).toBeLessThanOrEqual(list.length);
  });
});

// A SUB-AGENT STILL RUNNING KEEPS ITS ROW (taskreread, 2026-11-22). Its tasks
// came three events at a time; once a newest page of HISTORY_PAGE no longer
// reached its launch, a page that reconnected (or reloaded) mid-run had its tasks
// with no row - nothing more of it was said, its finish included - and its count
// started again from what the page held. In the run that failed, the rejoin
// came at about task 17: some 60 events, the launch the 11th.
describe('the newest page reaches back to the launch of every sub-agent still running', () => {
  const say = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  const launch = (id, extra = {}) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Agent', input: { description: 'Survey the code', subagent_type: 'general-purpose', prompt: 'x', ...extra } }] } });
  const task = (id, i) => [
    { type: 'user', parent_tool_use_id: id, message: { role: 'user', content: [{ type: 'text', text: `Task ${i}` }] } },
    { type: 'assistant', parent_tool_use_id: id, message: { role: 'assistant', content: [{ type: 'text', text: `narration ${i}` }] } },
    { type: 'assistant', parent_tool_use_id: id, message: { role: 'assistant', content: [{ type: 'tool_use', id: `${id}_read_${i}`, name: 'Read', input: { file_path: 'f' } }] } }
  ];
  const tasks = (id, n) => Array.from({ length: n }, (_, i) => task(id, i + 1)).flat();
  const finish = (id) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'done' }] } });
  const launched = (id) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Async agent launched successfully. (This tool result is internal metadata.)' }] }] } });
  const bgFinish = (id) => ({ type: 'system', subtype: 'task_notification', task_id: `t_${id}`, tool_use_id: id, status: 'completed', summary: 'done' });
  const turnEnd = { type: 'result', subtype: 'success', result: 'x' };
  const before = Array.from({ length: 10 }, (_, i) => say(`before ${i}`));
  const pageOf = (events) => {
    const manager = new DirectCliSessionManager();
    manager.sessions.s1 = { buffer: [] };
    for (const e of events) manager.addEventToBuffer('s1', e);
    return manager.getHistoryPage('s1');
  };

  it('the taskreread case: task 17 of a running sub-agent - the page starts at its launch, every task with it', () => {
    const events = [...before, launch('toolu_a'), ...tasks('toolu_a', 17)];
    expect(events.length).toBe(62);
    const page = pageOf(events);
    expect(page.events[0]).toBe(events[10]);
    expect(page).toMatchObject({ start: 10, older: 10, total: 62 });
    expect(page.events.length).toBe(52);
  });

  it('a finished sub-agent, or one whose turn ended, takes the plain newest page', () => {
    expect(pageOf([...before, launch('toolu_a'), ...tasks('toolu_a', 17), finish('toolu_a')]).events.length).toBe(HISTORY_PAGE);
    expect(pageOf([...before, launch('toolu_a'), ...tasks('toolu_a', 17), turnEnd]).events.length).toBe(HISTORY_PAGE);
  });

  it('a background sub-agent outlives its turn, until its own finish', () => {
    const bg = [...before, launch('toolu_bg', { run_in_background: true }), launched('toolu_bg'), turnEnd, ...tasks('toolu_bg', 17)];
    expect(pageOf(bg).events[0]).toBe(bg[10]);
    expect(pageOf([...bg, bgFinish('toolu_bg')]).events.length).toBe(HISTORY_PAGE);
  });

  // M6: the CLI runs an agent in the background by default, with no flag in its
  // input; the only sign is its launch acknowledgement.
  it('a sub-agent acknowledged as launched in the background, with no flag, also outlives its turn', () => {
    const bg = [...before, launch('toolu_noflag'), launched('toolu_noflag'), turnEnd, ...tasks('toolu_noflag', 17)];
    expect(pageOf(bg).events[0]).toBe(bg[10]);
    expect(pageOf([...bg, bgFinish('toolu_noflag')]).events.length).toBe(HISTORY_PAGE);
  });

  // H2: a background agent whose finish never comes (its CLI restarted) must not
  // make every join reach back to its launch, up to the whole kept history: only
  // its launch comes, ahead of the page.
  it('a launch 1,000 entries back: the page stays bounded, and paging and the counts stay right', () => {
    const events = [...before, launch('toolu_lost', { run_in_background: true }), launched('toolu_lost'), turnEnd, ...Array.from({ length: 1000 }, (_, i) => say(`after ${i}`))];
    const manager = new DirectCliSessionManager();
    manager.sessions.s1 = { buffer: [] };
    for (const e of events) manager.addEventToBuffer('s1', e);
    const page = manager.getHistoryPage('s1');
    expect(page.events).toEqual([events[10], ...events.slice(-HISTORY_PAGE)]);
    expect(page).toMatchObject({ start: events.length - HISTORY_PAGE, older: events.length - HISTORY_PAGE, total: events.length });
    const older = manager.getHistoryPage('s1', page.start);
    expect(older.events).toEqual(events.slice(-2 * HISTORY_PAGE, -HISTORY_PAGE));
    const rows = (list) => list.reduce((n, e) => n + (messagesOfEvent(e) || []).length, 0);
    const counted = Object.values(page.older_counts).reduce((a, b) => a + b, 0);
    expect(counted + rows(page.events)).toBe(rows(events));
  });

  it("only Claude's buffer asks for it: a plain page is the newest HISTORY_PAGE", () => {
    const events = [...before, launch('toolu_a'), ...tasks('toolu_a', 17)];
    expect(historyPage(events, { rowsOf: (e) => messagesOfEvent(e) || [] }).events.length).toBe(HISTORY_PAGE);
  });

  it('an older page asked for is only its own size', () => {
    const events = [...before, launch('toolu_a'), ...tasks('toolu_a', 40)];
    const manager = new DirectCliSessionManager();
    manager.sessions.s1 = { buffer: [] };
    for (const e of events) manager.addEventToBuffer('s1', e);
    expect(manager.getHistoryPage('s1', 100).events).toEqual(events.slice(50, 100));
  });
});

// A SUB-AGENT LAUNCHED BEYOND THE REACH STILL HAS ITS ROW. A Claude session at the 2,000-entry cap was opened from another
// machine's page: three background sub-agents launched some 500 entries back
// were still running, the newest page was all their internals, the reach-back
// (SUBAGENT_REACH_PAGES) stopped short of their launches, and the page showed
// nothing. The events are that session's, anonymised
// (tests/fixtures/claude-running-subagents.json); the page was opened when they
// ended at the prompt at index 1988.
describe('a running sub-agent launched beyond the reach: its launch comes with the newest page', () => {
  const ALL = JSON.parse(readFileSync(new URL('../fixtures/claude-running-subagents.json', import.meta.url), 'utf8')).events;
  const OPENED = ALL.slice(0, 1988);
  const rows = (list) => list.reduce((n, e) => n + (messagesOfEvent(e) || []).length, 0);
  const counted = (page) => Object.values(page.older_counts).reduce((a, b) => a + b, 0);
  const launchAt = (list, id) => list.findIndex(e => Array.isArray(e.message?.content) && e.message.content.some(b => b.type === 'tool_use' && b.id === id));
  const managerOf = (events) => {
    const manager = new DirectCliSessionManager();
    manager.sessions.s1 = { buffer: [] };
    for (const e of events) manager.addEventToBuffer('s1', e);
    return manager;
  };
  const running = [...new Set(OPENED.slice(-HISTORY_PAGE).map(e => e.parent_tool_use_id).filter(Boolean))];

  it('the real shape: the newest page is all the internals of three sub-agents launched ~500 entries back', () => {
    expect(running.map(id => launchAt(OPENED, id)).sort((a, b) => a - b)).toEqual([1468, 1495, 1524]);
    expect(OPENED.slice(-HISTORY_PAGE).filter(e => e.parent_tool_use_id).length).toBeGreaterThan(HISTORY_PAGE * 0.7);
  });

  it('the newest page: each running launch, once, then the plain newest page - its place, and every row counted once', () => {
    const page = managerOf(OPENED).getHistoryPage('s1');
    const launches = running.map(id => OPENED[launchAt(OPENED, id)]);
    expect(page.events.slice(0, 3)).toEqual([...launches].sort((a, b) => OPENED.indexOf(a) - OPENED.indexOf(b)));
    expect(page.events.slice(3)).toEqual(OPENED.slice(-HISTORY_PAGE));
    expect(page).toMatchObject({ start: 1938, older: 1938, total: 1988 });
    expect(counted(page) + rows(page.events)).toBe(rows(OPENED));
  });

  it('walking back to the oldest, every page its own plain slice, and the rows shown plus those counted stay exact', () => {
    const manager = managerOf(OPENED);
    let page = manager.getHistoryPage('s1');
    const loaded = new Set([...running.map(id => launchAt(OPENED, id)), ...Array.from({ length: HISTORY_PAGE }, (_, i) => 1938 + i)]);
    while (page.older > 0) {
      const older = manager.getHistoryPage('s1', page.start);
      expect(older.events).toEqual(OPENED.slice(older.start, page.start));
      for (let i = older.start; i < page.start; i++) loaded.add(i);
      expect(counted(older) + rows([...loaded].map(i => OPENED[i]))).toBe(rows(OPENED));
      page = older;
    }
    expect(loaded.size).toBe(OPENED.length);
  });

  it('bounded: the session at the cap, a turn later, sends the newest page and three launches - never the gap', () => {
    const page = managerOf(ALL).getHistoryPage('s1');
    expect(page.events.length).toBe(HISTORY_PAGE + 3);
    expect(page.events.slice(3)).toEqual(ALL.slice(-HISTORY_PAGE));
  });

  it('a sub-agent that finishes is no longer sent ahead of its page', () => {
    const done = { type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: running[0], status: 'completed', summary: 'Done.' };
    const page = managerOf([...OPENED, done]).getHistoryPage('s1');
    expect(page.events.length).toBe(HISTORY_PAGE + 2);
    expect(page.events).not.toContain(OPENED[launchAt(OPENED, running[0])]);
  });
});

// EVERY KEPT ENTRY HAS ITS OWN ID (found by headless-devtest paging): a
// reply built from chunks was named `history-<ms>`, so replies closed in the
// same millisecond shared it - 714 of SongSketch's 2000 entries did - and a page
// of history put above them made the list take one for another.
it('replies built in the same millisecond each get their own id', () => {
  const provider = new CopilotProvider({ idleTimeout: 60000 });
  const session = { id: 's1', messageHistory: [], pendingDelta: null };
  const chunk = (kind, text) => ({ primary_category: 'ASSISTANT', secondary_type: kind, message_type: `ASSISTANT:${kind}`, content: text, text_content: text, metadata: { is_delta: true } });
  const now = Date.now;
  Date.now = () => 1795146836161;
  try {
    for (let i = 0; i < 40; i++) provider._bufferEvent(session, chunk(i % 2 ? 'thinking' : 'assistant_text', `part ${i}`));
  } finally { Date.now = now; }
  const ids = session.messageHistory.map(m => m.id);
  expect(ids.length).toBe(39);
  expect(new Set(ids).size).toBe(ids.length);
});
