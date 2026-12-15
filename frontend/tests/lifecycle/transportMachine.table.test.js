/**
 * transportMachine table tests (docs/research/011 §3.4, round 3).
 *
 * Pins every legal transition of the client transport machine and the
 * log-and-ignore contract for unknown events. The table is deliberately
 * permissive (socket.io owns the real transport lifecycle) — what these tests
 * fence is that the six states and their pinned pool vocabulary
 * (disconnected|connecting|connected|reconnecting|error|stopped) never drift.
 */

import { createTransportMachine, TRANSPORT_STATES } from '../../../shared/lifecycle/transportMachine.js';

// Drive a fresh machine into `state` via a known path.
function machineAt(state, onIllegal) {
  const m = createTransportMachine({ name: 't', onIllegal });
  const paths = {
    disconnected: [],
    connecting: ['CONNECT'],
    connected: ['CONNECTED'],
    reconnecting: ['RECONNECT_ATTEMPT'],
    error: ['CONNECT_ERROR'],
    stopped: ['CONNECT', 'RECONNECT_FAILED']
  };
  for (const event of paths[state]) m.send(event);
  expect(m.state).toBe(state);
  return m;
}

describe('transportMachine', () => {
  it('exposes the six pinned states', () => {
    expect([...TRANSPORT_STATES].sort()).toEqual(
      ['connected', 'connecting', 'disconnected', 'error', 'reconnecting', 'stopped']
    );
  });

  it('starts disconnected', () => {
    expect(createTransportMachine().state).toBe('disconnected');
  });

  // Every legal transition, one assertion per (from, event) pair.
  const LEGAL = {
    disconnected: {
      CONNECT: 'connecting',
      CONNECTED: 'connected',
      CONNECT_ERROR: 'error',
      RECONNECT_ATTEMPT: 'reconnecting',
      DISCONNECT: 'disconnected'
    },
    connecting: {
      CONNECT: 'connecting',
      CONNECTED: 'connected',
      CONNECT_ERROR: 'error',
      RECONNECT_ATTEMPT: 'reconnecting',
      RECONNECT_FAILED: 'stopped',
      DISCONNECT: 'disconnected'
    },
    connected: {
      CONNECT: 'connected',
      CONNECTED: 'connected',
      CONNECT_ERROR: 'error',
      RECONNECT_ATTEMPT: 'reconnecting',
      DISCONNECT: 'disconnected'
    },
    reconnecting: {
      CONNECT: 'connecting',
      CONNECTED: 'connected',
      CONNECT_ERROR: 'error',
      RECONNECT_ATTEMPT: 'reconnecting',
      RECONNECT_FAILED: 'stopped',
      DISCONNECT: 'disconnected'
    },
    error: {
      CONNECT: 'connecting',
      CONNECTED: 'connected',
      CONNECT_ERROR: 'error',
      RECONNECT_ATTEMPT: 'reconnecting',
      RECONNECT_FAILED: 'stopped',
      DISCONNECT: 'disconnected'
    },
    stopped: {
      CONNECT: 'connecting',
      CONNECTED: 'connected',
      CONNECT_ERROR: 'error',
      RECONNECT_ATTEMPT: 'reconnecting',
      DISCONNECT: 'disconnected'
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

  it('stopped has NO RECONNECT_FAILED entry (budget already exhausted)', () => {
    const m = machineAt('stopped');
    expect(m.can('RECONNECT_FAILED')).toBe(false);
  });

  it('unknown events are logged via onIllegal and ignored', () => {
    const onIllegal = jest.fn();
    const m = machineAt('connected', onIllegal);
    // machineAt path used legal events only — onIllegal untouched so far
    expect(onIllegal).not.toHaveBeenCalled();
    expect(m.send('BOGUS')).toBe('connected');
    expect(onIllegal).toHaveBeenCalledWith('t', 'connected', 'BOGUS');
  });
});
