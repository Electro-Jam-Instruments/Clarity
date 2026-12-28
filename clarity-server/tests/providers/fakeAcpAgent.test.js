/**
 * A SCRIPTED ACP TURN, END TO END THROUGH AcpProviderBase - no paid agent.
 *
 * The fake agent (tests/fixtures/fake-acp-agent.mjs) is spawned for real by
 * ACPClient, through CodexProvider (the plainest AcpProviderBase subclass) with
 * the project's `command` setting pointed at the fixture. Each test pins the exact normalised
 * messages the provider emits, in order: this is the server half of the fence
 * the headless acp-stream / acp-viewers recordings are the browser half of.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { CodexProvider } from '../fixtures/codexPlugin.js';
import { rowKind } from '../../../shared/utils/rowKinds.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const AGENT = path.join(here, '..', 'fixtures', 'fake-acp-agent.mjs');
const SCRIPT = path.join(here, '..', 'fixtures', 'fake-acp-script.json');

// What a message IS, without the parts that differ run to run (ids, times).
const shape = (m) => [
  m.message_type,
  m.content,
  m.metadata?.is_delta ? 'delta' : m.metadata?.is_final ? 'final' : 'whole',
  m.metadata?.status ?? null
];

describe('the fake ACP agent through AcpProviderBase', () => {
  let provider;
  let workingDir;
  let out;
  let savedScript;

  // Resolves at the first emitted message `pred` accepts (already seen or yet to come).
  const nextMessage = (pred) => {
    const seen = out.find(pred);
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve) => {
      const on = ({ event }) => { if (pred(event)) { provider.off('session-output', on); resolve(event); } };
      provider.on('session-output', on);
    });
  };

  async function start(options = {}, script = SCRIPT) {
    process.env.FAKE_ACP_SCRIPT = script;
    provider = new CodexProvider();
    out = [];
    provider.on('session-output', ({ event }) => out.push(event));
    // The project's `command` setting, as a projects.json entry would give it.
    await provider.startSession('fake-1', workingDir, { command: [process.execPath, AGENT], continue: false, ...options });
  }

  beforeAll(() => {
    savedScript = process.env.FAKE_ACP_SCRIPT;
    workingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-acp-'));
  });
  // Wait for the agent to exit: on Windows its folder cannot be removed while it runs there.
  afterEach(async () => {
    const child = provider?.sessions.get('fake-1')?.client.process;
    const gone = child && child.exitCode === null ? new Promise((r) => child.once('exit', r)) : null;
    provider?.stopAll();
    await gone;
  });
  afterAll(() => {
    if (savedScript === undefined) delete process.env.FAKE_ACP_SCRIPT;
    else process.env.FAKE_ACP_SCRIPT = savedScript;
    fs.rmSync(workingDir, { recursive: true, force: true });
  });

  test('a streamed turn: thoughts, a tool call, mid-word chunks, usage, then a chunk after the end', async () => {
    await start();
    const activity = [];
    provider.on('session-activity', (a) => activity.push([a.used, a.size]));

    const result = await provider.sendPrompt('fake-1', 'STREAM please');
    expect(result).toEqual({ stop_reason: 'end_turn' });
    await nextMessage((m) => m.content === 'ng, after the end.');

    expect(out.map(shape)).toEqual([
      // CHANGED in WP4: the accepted prompt is sent to every client (it was only kept in history).
      ['USER:user_text', 'STREAM please', 'whole', null],
      ['ASSISTANT:thinking', 'Look', 'delta', null],
      ['ASSISTANT:thinking', 'ing at the fi', 'delta', null],
      ['ASSISTANT:thinking', 'le first.', 'delta', null],
      // CHANGED in WP4: the thought is closed, whole, when the tool call starts (it was never marked final).
      ['ASSISTANT:thinking', 'Looking at the file first.', 'final', null],
      ['TOOL:tool_call', 'Read README.txt', 'whole', 'pending'],
      ['TOOL:tool_result', '', 'whole', 'in_progress'],
      ['TOOL:tool_result', 'Scratch project for headless tests.', 'whole', 'completed'],
      ['ASSISTANT:assistant_text', 'The fi', 'delta', null],
      ['ASSISTANT:assistant_text', 'le is a scra', 'delta', null],
      ['ASSISTANT:assistant_text', 'tch project. It hol', 'delta', null],
      ['ASSISTANT:assistant_text', 'ds one note.', 'delta', null],
      // The turn's end closes the reply it was streaming: the whole text, once.
      ['ASSISTANT:assistant_text', 'The file is a scratch project. It holds one note.', 'final', null],
      ['SESSION:session_result', 'The file is a scratch project. It holds one note.', 'whole', null],
      // CHANGED in WP4: a chunk after the turn is over is a whole message (it was a delta nothing closed).
      ['ASSISTANT:assistant_text', 'One more thi', 'final', null],
      ['ASSISTANT:assistant_text', 'ng, after the end.', 'final', null]
    ]);
    // The prompt comes from the user, not the agent.
    expect(out[0].metadata).toEqual({ source: 'user' });
    // Usage is a signal, not a message: it reached the session_result and session-activity.
    expect(activity).toEqual([[12000, 200000]]);
    expect(out[13].metadata.usage).toMatchObject({ used: 12000, size: 200000 });
    // The reply is a message already: the end repeats it, and gets no row (#42).
    expect(out[13].metadata.repeats_reply).toBe(true);
    expect(rowKind(out[13])).toBe('none');
  });

  test('a permission request is answered (auto-approved today) and the turn goes on', async () => {
    await start();
    const asked = [];
    provider.on('permission-request', (p) => asked.push(p));

    await provider.sendPrompt('fake-1', 'PERMISSION please');

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ session_id: 'fake-1', auto_approved: true, tool_call: { toolCallId: 'call-edit' } });
    expect(out.map(shape)).toEqual([
      // CHANGED in WP4: the accepted prompt is sent to every client.
      ['USER:user_text', 'PERMISSION please', 'whole', null],
      ['TOOL:tool_call', 'Edit README.txt', 'whole', 'pending'],
      ['TOOL:tool_result', 'Edited README.txt.', 'whole', 'completed'],
      ['ASSISTANT:assistant_text', 'I chan', 'delta', null],
      ['ASSISTANT:assistant_text', 'ged the note.', 'delta', null],
      ['ASSISTANT:assistant_text', 'I changed the note.', 'final', null],
      ['SESSION:session_result', 'I changed the note.', 'whole', null]
    ]);
  });

  test('an error from the agent fails the turn and the session stays ready', async () => {
    await start();
    const errors = [];
    provider.on('session-error', (e) => errors.push(e));

    await expect(provider.sendPrompt('fake-1', 'ERROR please')).rejects.toThrow('The fake agent failed on purpose.');

    expect(errors).toEqual([{ session_id: 'fake-1', error: 'RPC error -32603: The fake agent failed on purpose.', type: 'prompt' }]);
    expect(out.map(shape)).toEqual([
      // CHANGED in WP4: the accepted prompt is sent to every client.
      ['USER:user_text', 'ERROR please', 'whole', null],
      ['ASSISTANT:assistant_text', 'Trying that n', 'delta', null],
      ['ASSISTANT:assistant_text', 'ow.', 'delta', null],
      // CHANGED in WP4: the failed turn closes its message (it was left open, and
      // the next reply was glued onto it). Still no session_result: the turn failed.
      ['ASSISTANT:assistant_text', 'Trying that now.', 'final', null]
    ]);
    // The turn failed; the session did not - it is ready for the next prompt.
    expect(provider.sessions.get('fake-1').state).toBe('ready');

    // ...and the next reply starts a message of its own.
    out.length = 0;
    await provider.sendPrompt('fake-1', 'PERMISSION please');
    expect(out.map(shape).slice(-2)).toEqual([
      ['ASSISTANT:assistant_text', 'I changed the note.', 'final', null],
      ['SESSION:session_result', 'I changed the note.', 'whole', null]
    ]);
  });

  test('a slow stream arrives piece by piece and ends with the whole reply', async () => {
    await start();
    const turn = provider.sendPrompt('fake-1', 'SLOW please');
    // The first piece is out while the turn is still running.
    await nextMessage((m) => m.content === 'This rep');
    expect(provider.sessions.get('fake-1').state).toBe('prompting');
    await turn;

    expect(out.map(shape)).toEqual([
      // CHANGED in WP4: the accepted prompt is sent to every client.
      ['USER:user_text', 'SLOW please', 'whole', null],
      ['ASSISTANT:assistant_text', 'This rep', 'delta', null],
      ['ASSISTANT:assistant_text', 'ly comes slo', 'delta', null],
      ['ASSISTANT:assistant_text', 'wly. Each pie', 'delta', null],
      ['ASSISTANT:assistant_text', 'ce waits a whi', 'delta', null],
      ['ASSISTANT:assistant_text', 'le. Then it ends.', 'delta', null],
      ['ASSISTANT:assistant_text', 'This reply comes slowly. Each piece waits a while. Then it ends.', 'final', null],
      ['SESSION:session_result', 'This reply comes slowly. Each piece waits a while. Then it ends.', 'whole', null]
    ]);
  });

  test('cancel ends the turn as Stopped', async () => {
    await start();
    const turn = provider.sendPrompt('fake-1', 'SLOW please');
    await nextMessage((m) => m.content === 'This rep');
    provider.cancelPrompt('fake-1');

    expect(await turn).toEqual({ stop_reason: 'cancelled' });
    expect(out.map(shape).slice(-2)).toEqual([
      ['ASSISTANT:assistant_text', 'This rep', 'final', null],
      ['SESSION:session_result', 'Stopped', 'whole', null]
    ]);
  });

  // NEW in WP4 (usageClosesMessage): Codex reports usage after the last chunk
  // of a message and may end the turn seconds later. The message is closed at
  // the report, so its unpunctuated tail is not held until the end.
  test('Codex: the usage report closes the open message, not the end of the turn', async () => {
    await start();
    expect(provider.usageClosesMessage).toBe(true);
    let usageAt = null;
    provider.on('session-activity', () => { usageAt = usageAt ?? Date.now(); });
    const turn = provider.sendPrompt('fake-1', 'USAGE please');

    const final = await nextMessage((m) => m.metadata?.is_final);
    const finalAt = Date.now();
    expect(final.content).toBe('Two things to check. The list ends with a bare item and no stop');
    // Still mid-turn: the end is ~3 s away.
    expect(provider.sessions.get('fake-1').state).toBe('prompting');
    await turn;
    const endAt = Date.now();
    expect(usageAt).not.toBeNull();
    expect(finalAt - usageAt).toBeLessThan(500);
    expect(endAt - finalAt).toBeGreaterThan(2000);
    // One last piece, then the result: nothing is closed twice.
    expect(out.map(shape).slice(-2)).toEqual([
      ['ASSISTANT:assistant_text', 'Two things to check. The list ends with a bare item and no stop', 'final', null],
      ['SESSION:session_result', 'Two things to check. The list ends with a bare item and no stop', 'whole', null]
    ]);
  });

  test('an agent whose usage report does not end a message keeps it open until the turn ends', async () => {
    await start();
    provider.usageClosesMessage = false;
    const turn = provider.sendPrompt('fake-1', 'USAGE please');
    await new Promise((r) => provider.once('session-activity', r));
    expect(out.some((m) => m.metadata?.is_final)).toBe(false);
    await turn;
    expect(out.filter((m) => m.metadata?.is_final)).toHaveLength(1);
  });

  // NEW in WP4: an ended session is told by session-ended alone - no last piece
  // after it (a client would read the reply again), and no error for the turn
  // the stop cut short (it is the stop's echo, not news).
  test('a session stopped mid-turn sends nothing after it has ended', async () => {
    await start();
    const after = [];
    let ended = false;
    provider.on('session-ended', () => { ended = true; });
    provider.on('session-output', ({ event }) => { if (ended) after.push(event); });
    provider.on('session-error', (e) => after.push(e));
    const turn = provider.sendPrompt('fake-1', 'SLOW please');
    await nextMessage((m) => m.content === 'This rep');

    provider.stopSession('fake-1');

    await expect(turn).rejects.toThrow();
    expect(ended).toBe(true);
    expect(after).toEqual([]);
  });

  // NEW in WP4: the server's queue is the one queue, and it says what waits.
  test('a prompt sent during a turn is shown at once, marked queued, and runs after it', async () => {
    await start();
    const first = provider.sendPrompt('fake-1', 'SLOW please');
    await nextMessage((m) => m.content === 'This rep');
    const second = provider.sendPrompt('fake-1', 'PERMISSION please', { client_message_id: 'c-2' });

    const queued = out.find((m) => m.content === 'PERMISSION please');
    expect(queued.metadata).toEqual({ source: 'user', queued: true, client_message_id: 'c-2' });
    expect((await first).stop_reason).toBe('end_turn');
    expect(await second).toEqual({ stop_reason: 'end_turn' });
    // As its turn starts it is sent again - the same line, no longer queued:
    // the moment the device that sent it says "sent". History says the same.
    const handed = out.filter((m) => m.id === queued.id);
    expect(handed.map((m) => m.metadata)).toEqual([
      { source: 'user', queued: true, client_message_id: 'c-2' },
      { source: 'user', client_message_id: 'c-2' }
    ]);
    expect(provider.getEventBuffer('fake-1').filter((m) => m.id === queued.id).map((m) => m.metadata))
      .toEqual([{ source: 'user', client_message_id: 'c-2' }]);
    expect(out.map(shape).slice(-2)).toEqual([
      ['ASSISTANT:assistant_text', 'I changed the note.', 'final', null],
      ['SESSION:session_result', 'I changed the note.', 'whole', null]
    ]);
  });

  test('Stop takes the queued prompts back: they never run and leave the history', async () => {
    await start();
    const withdrawn = [];
    provider.on('session-prompts-withdrawn', (w) => withdrawn.push(w));
    const first = provider.sendPrompt('fake-1', 'SLOW please');
    await nextMessage((m) => m.content === 'This rep');
    const second = provider.sendPrompt('fake-1', 'PERMISSION please');
    const queuedId = out.find((m) => m.content === 'PERMISSION please').id;

    expect(provider.cancelPrompt('fake-1')).toEqual(['PERMISSION please']);
    expect(withdrawn).toEqual([{ session_id: 'fake-1', message_ids: [queuedId] }]);
    expect(await first).toEqual({ stop_reason: 'cancelled' });
    expect(await second).toEqual({ stop_reason: 'withdrawn' });
    expect(provider.getEventBuffer('fake-1').some((m) => m.content === 'PERMISSION please')).toBe(false);
    expect(out.some((m) => m.content === 'I changed the note.')).toBe(false);
  });

  test('resume: session/list offers the folder\'s session and session/load replays it as history', async () => {
    const script = path.join(workingDir, 'resume.json');
    fs.writeFileSync(script, JSON.stringify({
      load: {
        session_id: 'earlier',
        replay: [
          { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Hello before' } },
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi ag' } },
          { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ain.' } }
        ]
      },
      turns: []
    }));
    await start({ continue: true }, script);

    expect(provider.sessions.get('fake-1').acp_session_id).toBe('earlier');
    // Replay is kept as history, never sent live.
    expect(out).toEqual([]);
    expect(provider.getEventBuffer('fake-1').map((m) => [m.message_type, m.content, m.is_history])).toEqual([
      ['USER:user_text', 'Hello before', true],
      ['ASSISTANT:assistant_text', 'Hi again.', true]
    ]);
  });
});
