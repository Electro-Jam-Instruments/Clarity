/**
 * THE PROMPT QUEUE — one gate, no ceiling.
 *
 * THE PRODUCTION FAILURE these pin, from the Server-A log of 2026-10-17:
 *
 *   01:35:42  a Codex turn starts; it runs ~40 minutes (sub-agents and all)
 *   02:14:41  the next message queues behind it — correct
 *   02:16:41  that wait TIMES OUT after 120s and is rejected. Rejecting it also
 *             settled session.promptQueue, while the turn was still running.
 *   02:16:55  the next message finds a settled queue, skips the wait, and is
 *             rejected by the state check: "not ready (state=prompting)"
 *   02:18:41  likewise. The session took no further input until it was restarted.
 *
 * Four of the user's messages were destroyed by a two-minute guess about how
 * long an agent's work may take. So: the wait has NO ceiling; a wait can never
 * leave the queue detached from a running turn; "busy" is handled in ONE place
 * (the queue) and not also by a state check that throws.
 *
 * And because "wait indefinitely" is only honest if the user can get out, the
 * ways out are pinned too: a cancelled turn releases the queue, and ending the
 * session frees its waiters at once even when the agent never answers.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';

let mockClientInstance = null;
// Settle the in-flight client.sendPrompt. The point of these tests is turns
// that do NOT finish on their own, so completion is always explicit.
let finishTurn = null;
let failTurn = null;

jest.unstable_mockModule('../../src/providers/copilot/ACPClient.js', () => ({
  default: class MockACPClient extends EventEmitter {
    constructor() {
      super();
      // 'ready' matters: TURN_FAIL asks the client whether it is still alive,
      // and only a live client keeps the session — and so the queue — usable.
      this.state = 'ready';
      this.start = jest.fn().mockResolvedValue({ protocolVersion: 1 });
      this.createSession = jest.fn().mockResolvedValue({ sessionId: 'acp-1', availableCommands: [] });
      this.listSessions = jest.fn().mockResolvedValue({ sessions: [] });
      this.loadSession = jest.fn();
      this.sendPrompt = jest.fn(() => new Promise((resolve, reject) => {
        finishTurn = resolve;
        failTurn = reject;
      }));
      this.setModel = jest.fn().mockResolvedValue({});
      this.setConfigOption = jest.fn().mockResolvedValue({});
      this.cancel = jest.fn();
      this.kill = jest.fn();
      this.destroy = jest.fn();
      this.respondToPermission = jest.fn();
      mockClientInstance = this;
    }
  }
}));

const { default: CopilotProvider } = await import('../../src/providers/copilot/CopilotProvider.js');

const settled = (p) => {
  let done = false;
  p.then(() => { done = true; }, () => { done = true; });
  return () => done;
};
// Let pending microtasks run without advancing fake timers.
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
// A promise deliberately left pending still needs a handler attached.
const ignore = (p) => { p.catch(() => {}); return p; };

let provider;
beforeEach(async () => {
  finishTurn = null;
  failTurn = null;
  mockClientInstance = null;
  provider = new CopilotProvider({ idleTimeout: 600000 });
  await provider.startSession('s1', '/project');
});
afterEach(() => provider.stopAll());

describe('a second prompt waits instead of being rejected', () => {
  it('does not reach the agent until the first turn finishes', async () => {
    const first = provider.sendPrompt('s1', 'one');
    await tick();
    expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(1);

    const second = provider.sendPrompt('s1', 'two');
    const secondDone = settled(second);
    await tick();

    // Still only ONE prompt in flight — the queue is holding the second.
    expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(1);
    expect(secondDone()).toBe(false);

    finishTurn({ stopReason: 'end_turn' });
    await first;
    await tick();
    finishTurn({ stopReason: 'end_turn' });
    await second;

    expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(2);
    expect(mockClientInstance.sendPrompt.mock.calls[1][1]).toEqual([{ type: 'text', text: 'two' }]);
  });

  it('keeps order across several queued prompts', async () => {
    const turns = [provider.sendPrompt('s1', 'a'), provider.sendPrompt('s1', 'b'), provider.sendPrompt('s1', 'c')];
    for (let i = 0; i < 3; i++) {
      await tick();
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(i + 1);
      finishTurn({ stopReason: 'end_turn' });
      await turns[i];
    }
    const sent = mockClientInstance.sendPrompt.mock.calls.map(c => c[1][0].text);
    expect(sent).toEqual(['a', 'b', 'c']);
  });
});

describe('no ceiling on how long a turn may take', () => {
  it('a prompt queued behind a 40-minute turn still waits, and then sends', async () => {
    // The exact production shape. The old ceiling was 120_000 ms.
    jest.useFakeTimers();
    try {
      const first = provider.sendPrompt('s1', 'long song-sketch task');
      await tick();

      const second = provider.sendPrompt('s1', 'a question while it works');
      const secondDone = settled(second);

      await jest.advanceTimersByTimeAsync(40 * 60 * 1000);
      await tick();

      // Not rejected, not sent — still waiting, as it should be.
      expect(secondDone()).toBe(false);
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(1);

      finishTurn({ stopReason: 'end_turn' });
      await first;
      await tick();
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(2);

      finishTurn({ stopReason: 'end_turn' });
      await expect(second).resolves.toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('THE REGRESSION: a wait never detaches the queue from the running turn', async () => {
    // This is the bug itself rather than its symptom. Under the old code the
    // second prompt's wait rejected at the 120s mark AND settled the queue
    // tail, so the THIRD prompt skipped the wait entirely and was thrown out
    // with "not ready (state=prompting)" while the first turn still worked.
    jest.useFakeTimers();
    try {
      const first = provider.sendPrompt('s1', 'the long one');
      await tick();
      const second = provider.sendPrompt('s1', 'queued at 39 min');
      const third = provider.sendPrompt('s1', 'queued one second later');
      const secondDone = settled(second);
      const thirdDone = settled(third);

      // Well past any ceiling anyone might have guessed at.
      await jest.advanceTimersByTimeAsync(40 * 60 * 1000);
      await tick();

      expect(secondDone()).toBe(false);
      expect(thirdDone()).toBe(false);
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(1);

      // The real turn ends, and BOTH queued messages are delivered, in order.
      finishTurn({ stopReason: 'end_turn' });
      await first;
      await tick();
      finishTurn({ stopReason: 'end_turn' });
      await second;
      await tick();
      finishTurn({ stopReason: 'end_turn' });
      await third;

      expect(mockClientInstance.sendPrompt.mock.calls.map(c => c[1][0].text))
        .toEqual(['the long one', 'queued at 39 min', 'queued one second later']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('the session still accepts prompts after a very long turn ends', async () => {
    // The symptom was a session that took no further input until restarted.
    jest.useFakeTimers();
    try {
      const first = provider.sendPrompt('s1', 'long');
      await tick();
      const second = provider.sendPrompt('s1', 'during');
      await jest.advanceTimersByTimeAsync(40 * 60 * 1000);
      await tick();

      finishTurn({ stopReason: 'end_turn' });
      await first;
      await tick();
      finishTurn({ stopReason: 'end_turn' });
      await second;
      await tick();

      // A fresh prompt afterwards works — the queue is not poisoned.
      const third = provider.sendPrompt('s1', 'after');
      await tick();
      finishTurn({ stopReason: 'end_turn' });
      await expect(third).resolves.toBeDefined();
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the way out of a long turn is Stop, not a stopwatch', () => {
  it('a cancelled turn releases the queue', async () => {
    // Waiting indefinitely is only defensible because the user can interrupt.
    // ACP answers a cancel by resolving session/prompt with stopReason
    // 'cancelled' — the agent's own confirmation — and that settles the turn,
    // which is what lets the queue move.
    const first = provider.sendPrompt('s1', 'something enormous');
    await tick();
    const second = provider.sendPrompt('s1', 'never mind, do this instead');

    // CHANGED in WP4: Stop also takes back what was queued behind the turn
    // (the client's own queue used to; the server's is now the only one), so
    // cancelling never releases the next prompt.
    expect(provider.cancelPrompt('s1')).toEqual(['never mind, do this instead']);
    expect(mockClientInstance.cancel).toHaveBeenCalledWith('acp-1');

    finishTurn({ stopReason: 'cancelled' });
    await expect(first).resolves.toMatchObject({ stop_reason: 'cancelled' });
    await expect(second).resolves.toEqual({ stop_reason: 'withdrawn' });
    expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(1);

    // The queue moves on: the next prompt after the cancel is sent.
    const third = provider.sendPrompt('s1', 'now this');
    await tick();
    expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(2);
    finishTurn({ stopReason: 'end_turn' });
    await expect(third).resolves.toBeDefined();
  });

  it('ending the session frees its waiters at once, even if the agent never answers', async () => {
    // The hole left by deleting the timeout: a waiter used to be released by
    // the clock, so nothing else had to release it. A stopped session must not
    // leave a queued prompt awaiting a turn with no agent behind it any more —
    // the ended signal is raced directly, so this does not depend on the client
    // settling anything. This mock client never does.
    const first = ignore(provider.sendPrompt('s1', 'in flight'));
    await tick();
    const second = provider.sendPrompt('s1', 'queued behind it');
    const secondDone = settled(second);
    await tick();
    expect(secondDone()).toBe(false);

    provider.stopSession('s1');

    await expect(second).rejects.toThrow(/ended while waiting/);
    expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(1);
    expect(first).toBeInstanceOf(Promise); // still pending; the agent never replied
  });
});

describe('a failed turn does not take the queue down with it', () => {
  it('the next prompt still sends after one turn rejects', async () => {
    const first = provider.sendPrompt('s1', 'one');
    await tick();
    const second = provider.sendPrompt('s1', 'two');

    // The agent fails this turn. The client is still ready, so the machine
    // returns to 'ready' and the queue must carry on.
    failTurn(new Error('turn blew up'));
    await expect(first).rejects.toThrow('turn blew up');
    await tick();

    expect(mockClientInstance.sendPrompt).toHaveBeenCalledTimes(2);
    finishTurn({ stop_reason: 'end_turn' });
    await expect(second).resolves.toBeDefined();
  });
});

describe('what the state check still refuses', () => {
  it('rejects a prompt for a session that has ENDED', async () => {
    // A dead session is a real reason to refuse — the queue cannot fix it.
    await provider.stopSession('s1');
    await expect(provider.sendPrompt('s1', 'hello')).rejects.toThrow();
  });

  it('never rejects merely because a turn is running', async () => {
    // The whole bug in one assertion: "busy" is the queue's job, not an error.
    const first = provider.sendPrompt('s1', 'one');
    await tick();
    const second = provider.sendPrompt('s1', 'two');
    const outcome = second.then(() => 'resolved', e => `rejected: ${e.message}`);
    await tick();

    finishTurn({ stop_reason: 'end_turn' });
    await first;
    await tick();
    finishTurn({ stop_reason: 'end_turn' });

    await expect(outcome).resolves.toBe('resolved');
  });
});

describe('working, said to every client (2026-10-29)', () => {
  it('a turn starting and ending is announced - also when it fails or the session stops mid-turn', async () => {
    const said = [];
    provider.on('session-working', (d) => said.push(d.working));
    const first = provider.sendPrompt('s1', 'one');
    await tick();
    expect(said).toEqual([true]);
    finishTurn({ stop_reason: 'end_turn' });
    await first;
    expect(said).toEqual([true, false]);

    ignore(provider.sendPrompt('s1', 'two'));
    await tick();
    provider.stopSession('s1');
    await tick();
    expect(said).toEqual([true, false, true, false]);
  });
});
