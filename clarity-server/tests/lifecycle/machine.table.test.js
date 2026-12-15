/**
 * Transition-table tests for the hand-rolled lifecycle machine
 * (shared/lifecycle/machine.js — docs/research/011 §3.1).
 *
 * Pins the module's normative semantics:
 *  - send() is the only state writer; returns the (possibly unchanged) state
 *  - illegal events are logged via onIllegal and IGNORED (never throw)
 *  - $enter/$exit actions run in exit-then-enter order with (ctx, from, event)
 *  - function targets resolve against the send context
 *  - self-transitions are silent no-ops (no actions, no illegal log)
 *  - $-prefixed keys are actions, never sendable events
 */

import { jest } from '@jest/globals';
import { createMachine } from '../../../shared/lifecycle/machine.js';

function buildMachine(overrides = {}) {
  const calls = [];
  const onIllegal = jest.fn();
  const machine = createMachine({
    name: 'test',
    initial: 'a',
    onIllegal,
    states: {
      a: {
        GO: 'b',
        SELF: 'a',
        PICK: (ctx) => (ctx && ctx.toB ? 'b' : 'c'),
        BAD_FN: () => 'no-such-state',
        $exit: (ctx, from, event) => calls.push(['a.$exit', ctx, from, event])
      },
      b: {
        BACK: 'a',
        $enter: (ctx, from, event) => calls.push(['b.$enter', ctx, from, event])
      },
      c: {}
    },
    ...overrides
  });
  return { machine, calls, onIllegal };
}

describe('createMachine', () => {
  it('starts in the initial state', () => {
    const { machine } = buildMachine();
    expect(machine.state).toBe('a');
  });

  it('moves state on a legal event and returns the new state', () => {
    const { machine } = buildMachine();
    expect(machine.send('GO')).toBe('b');
    expect(machine.state).toBe('b');
  });

  it('runs from.$exit then to.$enter with (ctx, from, event)', () => {
    const { machine, calls } = buildMachine();
    const ctx = { reason: 'x' };
    machine.send('GO', ctx);
    expect(calls).toEqual([
      ['a.$exit', ctx, 'a', 'GO'],
      ['b.$enter', ctx, 'a', 'GO']
    ]);
  });

  it('logs and ignores an illegal event (state unchanged, no throw)', () => {
    const { machine, onIllegal } = buildMachine();
    expect(machine.send('NOPE')).toBe('a');
    expect(machine.state).toBe('a');
    expect(onIllegal).toHaveBeenCalledWith('test', 'a', 'NOPE');
  });

  it('treats a self-transition as a silent no-op: no actions, no illegal log', () => {
    const { machine, calls, onIllegal } = buildMachine();
    expect(machine.send('SELF')).toBe('a');
    expect(calls).toEqual([]);
    expect(onIllegal).not.toHaveBeenCalled();
  });

  it('resolves function targets against the send context', () => {
    const one = buildMachine();
    expect(one.machine.send('PICK', { toB: true })).toBe('b');
    const two = buildMachine();
    expect(two.machine.send('PICK', { toB: false })).toBe('c');
  });

  it('treats a function target resolving to an unknown state as illegal', () => {
    const { machine, onIllegal } = buildMachine();
    expect(machine.send('BAD_FN')).toBe('a');
    expect(onIllegal).toHaveBeenCalledWith('test', 'a', 'BAD_FN');
  });

  it('never treats $enter/$exit keys as sendable events', () => {
    const { machine, calls, onIllegal } = buildMachine();
    machine.send('GO'); // now in b, which has $enter
    calls.length = 0;
    expect(machine.send('$enter')).toBe('b');
    expect(calls).toEqual([]);
    expect(onIllegal).toHaveBeenCalledWith('test', 'b', '$enter');
  });

  it('can() mirrors the table, including function targets and self-loops', () => {
    const { machine } = buildMachine();
    expect(machine.can('GO')).toBe(true);
    expect(machine.can('SELF')).toBe(true);
    expect(machine.can('PICK', { toB: true })).toBe(true);
    expect(machine.can('NOPE')).toBe(false);
    expect(machine.can('$exit')).toBe(false);
    machine.send('GO');
    expect(machine.can('GO')).toBe(false);
    expect(machine.can('BACK')).toBe(true);
  });

  it('tolerates a missing onIllegal handler', () => {
    const machine = createMachine({
      name: 't2',
      initial: 'a',
      states: { a: {} }
    });
    expect(() => machine.send('NOPE')).not.toThrow();
    expect(machine.state).toBe('a');
  });
});
