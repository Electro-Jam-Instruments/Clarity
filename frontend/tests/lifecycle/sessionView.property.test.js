/**
 * P4 — fast-check properties for the client session-view machine
 * (docs/research/011 §5, round 3).
 *
 * Random event interleavings against the pure machine, asserting the 011
 * invariants:
 *  - inv6: after ANY sequence, can(START) holds in idle/active/error — the
 *    busy guard can never wedge a legal (re)start.
 *  - inv4: stale-epoch events (dropped by the matchesEpoch caller convention)
 *    never change the machine — a run with stale events interleaved ends in
 *    exactly the state of the run without them.
 *  - TRANSPORT_LOST never leaves a turn open (the stream-finalize gate).
 *  - SESSION_ENDED (current epoch) always lands in idle.
 *  - RACE-C3: SESSION_ERROR is never accepted while stopping.
 *  - determinism: the machine is a pure function of its event sequence.
 */

import fc from 'fast-check';
import { createSessionViewMachine, SESSION_VIEW_STATES } from '../../../shared/lifecycle/sessionViewMachine.js';

const EVENTS = [
  'START', 'START_OK', 'START_FAIL', 'START_ABORT',
  'SEND', 'TURN_DONE',
  'STOP', 'STOP_OK', 'STOP_FAIL',
  'RESTART',
  'SESSION_STARTED', 'SESSION_ENDED', 'SESSION_ERROR',
  'TRANSPORT_LOST',
  'DISCONNECT', 'RECONNECT'
];

const eventArb = fc.constantFrom(...EVENTS);
const sequenceArb = fc.array(eventArb, { maxLength: 60 });

describe('P4 — session-view machine properties', () => {
  it('state is always one of the seven table states', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          m.send(event);
          expect(SESSION_VIEW_STATES).toContain(m.state);
        }
      }),
      { numRuns: 300 }
    );
  });

  it('inv6: can(START) always holds in idle, active and error — no wedged busy guard', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          m.send(event);
          if (m.state === 'idle' || m.state === 'active' || m.state === 'error') {
            expect(m.can('START')).toBe(true);
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('TRANSPORT_LOST never leaves a turn in flight', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          m.send(event);
          if (event === 'TRANSPORT_LOST') {
            expect(m.state).not.toBe('turn');
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('SESSION_ENDED (current epoch) always lands in idle', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          m.send(event);
          if (event === 'SESSION_ENDED') {
            expect(m.state).toBe('idle');
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('RACE-C3: SESSION_ERROR is never legal while stopping', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          if (m.state === 'stopping') {
            expect(m.can('SESSION_ERROR')).toBe(false);
          }
          m.send(event);
        }
      }),
      { numRuns: 300 }
    );
  });

  it('inv4: dropping stale-epoch events (matchesEpoch convention) never changes the outcome', () => {
    // Events optionally tagged with a stale generation id. The caller
    // convention (pinned in both hooks) is: check matchesEpoch BEFORE send,
    // drop on mismatch. A run where stale events are interleaved must end in
    // exactly the state of the run without them.
    const taggedArb = fc.array(
      fc.record({
        event: eventArb,
        session_id: fc.constantFrom(undefined, 'live-gen', 'stale-gen')
      }),
      { maxLength: 60 }
    );
    fc.assert(
      fc.property(taggedArb, (tagged) => {
        const withDrop = createSessionViewMachine();
        withDrop.setEpoch('live-gen');
        for (const { event, session_id: sessionId } of tagged) {
          if (!withDrop.matchesEpoch(sessionId)) continue; // stale → dropped
          withDrop.send(event);
        }

        const reference = createSessionViewMachine();
        reference.setEpoch('live-gen');
        for (const { event, session_id: sessionId } of tagged) {
          if (sessionId === 'stale-gen') continue;
          reference.send(event);
        }

        expect(withDrop.state).toBe(reference.state);
      }),
      { numRuns: 300 }
    );
  });

  it('DISCONNECT is only ever accepted from a live state (active/turn) and always lands in disconnected', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          const before = m.state;
          m.send(event);
          if (event === 'DISCONNECT' && m.state === 'disconnected' && before !== 'disconnected') {
            // A real (non-self-loop) DISCONNECT transition happened — it must have
            // come from a live state.
            expect(before === 'active' || before === 'turn').toBe(true);
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('disconnected never wedges: RECONNECT and STOP are always available to resume or terminate', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          m.send(event);
          if (m.state === 'disconnected') {
            expect(m.can('RECONNECT')).toBe(true); // can always rejoin
            expect(m.can('STOP')).toBe(true); // can always terminate the CLI
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('a socket drop never undoes an intentional disconnect (disconnected × TRANSPORT_LOST stays disconnected)', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          const before = m.state;
          m.send(event);
          if (event === 'TRANSPORT_LOST' && before === 'disconnected') {
            expect(m.state).toBe('disconnected');
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('RECONNECT (from disconnected) resumes into starting', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const m = createSessionViewMachine();
        for (const event of events) {
          const before = m.state;
          m.send(event);
          if (event === 'RECONNECT' && before === 'disconnected') {
            expect(m.state).toBe('starting');
          }
        }
      }),
      { numRuns: 300 }
    );
  });

  it('determinism: the same sequence always produces the same state', () => {
    fc.assert(
      fc.property(sequenceArb, (events) => {
        const a = createSessionViewMachine();
        const b = createSessionViewMachine();
        for (const event of events) {
          a.send(event);
          b.send(event);
        }
        expect(a.state).toBe(b.state);
      }),
      { numRuns: 200 }
    );
  });
});
