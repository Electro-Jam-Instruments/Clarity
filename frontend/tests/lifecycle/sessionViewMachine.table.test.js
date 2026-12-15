/**
 * sessionViewMachine table tests (docs/research/011 §3.4, round 3).
 *
 * Pins EVERY legal transition of the ONE client session-view machine shared
 * by both session families, the illegal-event log-and-ignore contract, the
 * epoch helpers (inv4), and the toSidebarStatus projection (BUG-D2's one
 * vocabulary). The RACE-C3 rule — SESSION_ERROR illegal in `stopping` — is
 * pinned explicitly.
 */

import {
  createSessionViewMachine,
  toSidebarStatus,
  SESSION_VIEW_STATES
} from '../../../shared/lifecycle/sessionViewMachine.js';

// Drive a fresh machine into `state` via a known legal path.
function machineAt(state, onIllegal) {
  const m = createSessionViewMachine({ name: 'v', onIllegal });
  const paths = {
    idle: [],
    starting: ['START'],
    active: ['START', 'START_OK'],
    turn: ['START', 'START_OK', 'SEND'],
    stopping: ['START', 'START_OK', 'STOP'],
    restarting: ['START', 'START_OK', 'RESTART'],
    error: ['START', 'START_FAIL'],
    disconnected: ['START', 'START_OK', 'DISCONNECT']
  };
  for (const event of paths[state]) m.send(event);
  expect(m.state).toBe(state);
  return m;
}

describe('sessionViewMachine', () => {
  it('exposes the eight pinned states', () => {
    expect([...SESSION_VIEW_STATES].sort()).toEqual(
      ['active', 'disconnected', 'error', 'idle', 'restarting', 'starting', 'stopping', 'turn']
    );
  });

  it('starts idle', () => {
    expect(createSessionViewMachine().state).toBe('idle');
  });

  const LEGAL = {
    idle: {
      START: 'starting',
      SESSION_STARTED: 'active',
      SESSION_ENDED: 'idle',
      STOP: 'idle',
      TRANSPORT_LOST: 'idle'
    },
    starting: {
      START: 'starting',
      START_OK: 'active',
      START_FAIL: 'error',
      START_ABORT: 'idle',
      SESSION_STARTED: 'active',
      SESSION_ENDED: 'idle',
      SESSION_ERROR: 'error',
      STOP: 'stopping',
      TRANSPORT_LOST: 'idle'
    },
    active: {
      START: 'starting', // replace — mirrors the server's same-id rule (inv3)
      SEND: 'turn',
      STOP: 'stopping',
      RESTART: 'restarting',
      DISCONNECT: 'disconnected', // user disconnect — CLI keeps running
      SESSION_STARTED: 'active',
      SESSION_ENDED: 'idle',
      SESSION_ERROR: 'error',
      TRANSPORT_LOST: 'idle'
    },
    turn: {
      SEND: 'turn',
      TURN_DONE: 'active',
      START: 'starting',
      STOP: 'stopping',
      RESTART: 'restarting',
      DISCONNECT: 'disconnected', // disconnect mid-turn
      SESSION_STARTED: 'active',
      SESSION_ENDED: 'idle',
      SESSION_ERROR: 'error',
      TRANSPORT_LOST: 'idle'
    },
    stopping: {
      STOP: 'stopping',
      STOP_OK: 'idle',
      STOP_FAIL: 'error',
      START: 'starting',
      SESSION_STARTED: 'active',
      SESSION_ENDED: 'idle',
      TRANSPORT_LOST: 'idle'
    },
    restarting: {
      RESTART: 'restarting',
      START_OK: 'active',
      START_FAIL: 'error',
      SESSION_STARTED: 'active',
      SESSION_ENDED: 'idle',
      SESSION_ERROR: 'error',
      STOP: 'stopping',
      TRANSPORT_LOST: 'idle'
    },
    error: {
      START: 'starting',
      START_OK: 'active',
      START_FAIL: 'error',
      STOP: 'stopping',
      STOP_OK: 'idle',
      RESTART: 'restarting',
      SESSION_STARTED: 'active',
      SESSION_ENDED: 'idle',
      SESSION_ERROR: 'error',
      TRANSPORT_LOST: 'error' // documented deviation: keep visible error on socket drop
    },
    disconnected: {
      DISCONNECT: 'disconnected', // idempotent double-disconnect
      RECONNECT: 'starting', // Claude reconnect → rejoin the running session
      STOP: 'stopping', // terminate the still-running CLI from the server list
      SESSION_STARTED: 'active', // ACP resume / room broadcast
      SESSION_ENDED: 'idle', // underlying session ended while away
      TRANSPORT_LOST: 'disconnected' // intentional disconnect survives a socket drop
    }
  };

  for (const [from, events] of Object.entries(LEGAL)) {
    for (const [event, to] of Object.entries(events)) {
      it(`${from} × ${event} → ${to}`, () => {
        const m = machineAt(from);
        expect(m.can(event)).toBe(true);
        expect(m.send(event)).toBe(to);
      });
    }
  }

  // RACE-C3: error suppression during an intentional stop is BY STATE.
  it('stopping × SESSION_ERROR is ILLEGAL (suppressed by state — RACE-C3)', () => {
    const onIllegal = jest.fn();
    const m = machineAt('stopping', onIllegal);
    expect(m.can('SESSION_ERROR')).toBe(false);
    expect(m.send('SESSION_ERROR')).toBe('stopping');
    expect(onIllegal).toHaveBeenCalledWith('v', 'stopping', 'SESSION_ERROR');
  });

  // DISCONNECT (first-class 'disconnected' state, 2026-07-16) is legal ONLY from
  // the live states (active/turn) — the menu only offers Disconnect for a live
  // session. From every other state it is log-and-ignored.
  it.each(['idle', 'starting', 'stopping', 'restarting', 'error'])(
    'DISCONNECT is ILLEGAL from %s (only active/turn are disconnectable)',
    (from) => {
      const onIllegal = jest.fn();
      const m = machineAt(from, onIllegal);
      expect(m.can('DISCONNECT')).toBe(false);
      expect(m.send('DISCONNECT')).toBe(from);
      expect(onIllegal).toHaveBeenCalledWith('v', from, 'DISCONNECT');
    }
  );

  // A fresh START/RESTART on a disconnected slot is a busy-guard reject ABOVE the
  // table (the CLI is still alive) — the machine treats them as illegal here.
  it.each(['START', 'RESTART', 'SEND'])(
    'disconnected × %s is ILLEGAL (busy-guarded above the table)',
    (event) => {
      const onIllegal = jest.fn();
      const m = machineAt('disconnected', onIllegal);
      expect(m.can(event)).toBe(false);
      expect(m.send(event)).toBe('disconnected');
      expect(onIllegal).toHaveBeenCalledWith('v', 'disconnected', event);
    }
  );

  it('RECONNECT is ILLEGAL outside disconnected (reconnect only resumes a disconnect)', () => {
    const onIllegal = jest.fn();
    const m = machineAt('active', onIllegal);
    expect(m.can('RECONNECT')).toBe(false);
    expect(m.send('RECONNECT')).toBe('active');
    expect(onIllegal).toHaveBeenCalledWith('v', 'active', 'RECONNECT');
  });

  // INTENTIONAL-DISCONNECT CONVERGENCE (2026-07-16) — the race future agents must not
  // reopen. disconnect() sends DISCONNECT, then tears the socket down, whose handler
  // would fire TRANSPORT_LOST. At the machine level the intended ordering is safe
  // (DISCONNECT first + the disconnected×TRANSPORT_LOST self-loop). The REVERSE order
  // is NOT self-healing here — which is exactly why useUnifiedSession also carries an
  // intentionalDisconnectRef guard to make the runtime outcome order-INDEPENDENT.
  // If either half changes, one of these two assertions breaks and tells you which.
  describe('intentional-disconnect convergence', () => {
    it('DISCONNECT then TRANSPORT_LOST → disconnected (the intended ordering)', () => {
      const m = machineAt('active');
      expect(m.send('DISCONNECT')).toBe('disconnected');
      expect(m.send('TRANSPORT_LOST')).toBe('disconnected'); // self-loop absorbs the drop
    });
    it('TRANSPORT_LOST first from active → idle (machine does NOT self-heal — hence the hook guard)', () => {
      const m = machineAt('active');
      expect(m.send('TRANSPORT_LOST')).toBe('idle');  // unintentional-drop semantics
      expect(m.send('DISCONNECT')).toBe('idle');       // DISCONNECT illegal from idle → no self-heal
    });
  });

  it('turn does not accept a bare TURN_DONE replay after it already ended', () => {
    const m = machineAt('idle');
    expect(m.can('TURN_DONE')).toBe(false);
    expect(m.send('TURN_DONE')).toBe('idle');
  });

  it('unknown events are logged via onIllegal and ignored', () => {
    const onIllegal = jest.fn();
    const m = machineAt('active', onIllegal);
    expect(m.send('BOGUS')).toBe('active');
    expect(onIllegal).toHaveBeenCalledWith('v', 'active', 'BOGUS');
  });

  describe('epoch helpers (inv4)', () => {
    it('matchesEpoch passes id-less events and the current generation only', () => {
      const m = createSessionViewMachine();
      // No epoch established yet — everything passes (pinned pre-machine behavior)
      expect(m.matchesEpoch('any')).toBe(true);
      m.setEpoch('gen-2');
      expect(m.session_id).toBe('gen-2');
      expect(m.matchesEpoch('gen-2')).toBe(true);
      expect(m.matchesEpoch(undefined)).toBe(true);
      expect(m.matchesEpoch(null)).toBe(true);
      expect(m.matchesEpoch('gen-1')).toBe(false); // stale generation → drop
      m.clearEpoch();
      expect(m.matchesEpoch('gen-1')).toBe(true);
    });
  });

  describe('toSidebarStatus (the ONE ACP sidebar projection — BUG-D2)', () => {
    it.each([
      ['idle', 'idle'],
      ['starting', 'starting'],
      ['active', 'active'],
      ['turn', 'active'],
      ['stopping', 'idle'],
      ['restarting', 'starting'],
      ['error', 'error'],
      ['disconnected', 'disconnected']
    ])('%s → %s', (state, expected) => {
      expect(toSidebarStatus(state)).toBe(expected);
    });
  });
});
