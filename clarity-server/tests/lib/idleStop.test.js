/**
 * STOP WHEN IDLE (#108): a quiet session stops by itself after its idle time -
 * never during a turn, while a sub-agent runs, or while a command it started
 * still runs. One timer, started by the turn ending.
 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import { initIdleStop, clearIdleStop, idleMsFor } from '../../lib/idleStop.js';

const P = 'server-a:recipe-book';
const MIN = 60000;

function fakeProvider() {
  const p = new EventEmitter();
  p.sessions = new Map();
  p.stopSession = jest.fn((id, { reason } = {}) => {
    p.sessions.delete(id);
    p.emit('session-ended', { session_id: id, project_id: P, stop_reason: reason });
  });
  return p;
}

let provider, background;
const start = (id = 's1') => {
  provider.sessions.set(id, {});
  provider.emit('session-started', { session_id: id, project_id: P });
};
const turn = (working, id = 's1') => provider.emit('session-working', { session_id: id, project_id: P, working });
const agents = (n, id = 's1') => provider.emit('session-tasks', { session_id: id, project_id: P, agents: n });
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => {
  jest.useFakeTimers();
  provider = fakeProvider();
  background = false;
  initIdleStop({ providers: { codex: provider }, idleMs: () => 30 * MIN, hasBackgroundCommand: async () => background });
});
afterEach(() => {
  clearIdleStop();
  jest.useRealTimers();
});

test('a turn ends and nothing follows: it stops after the idle time', async () => {
  start();
  turn(true);
  turn(false);
  jest.advanceTimersByTime(30 * MIN - 1);
  await flush();
  expect(provider.stopSession).not.toHaveBeenCalled();
  jest.advanceTimersByTime(1);
  await flush();
  expect(provider.stopSession).toHaveBeenCalledWith('s1', { reason: 'idle' });
});

test('a new turn before the idle time: no stop, and the time starts again when it ends', async () => {
  start();
  turn(false);
  jest.advanceTimersByTime(20 * MIN);
  turn(true);
  jest.advanceTimersByTime(60 * MIN);
  await flush();
  expect(provider.stopSession).not.toHaveBeenCalled();
  turn(false);
  jest.advanceTimersByTime(30 * MIN);
  await flush();
  expect(provider.stopSession).toHaveBeenCalledTimes(1);
});

test('never while a sub-agent runs; its time starts when the last one finishes', async () => {
  start();
  turn(false);
  agents(1);
  jest.advanceTimersByTime(90 * MIN);
  await flush();
  expect(provider.stopSession).not.toHaveBeenCalled();
  agents(0);
  jest.advanceTimersByTime(30 * MIN);
  await flush();
  expect(provider.stopSession).toHaveBeenCalledTimes(1);
});

test('a command still running in the background holds the stop off one more period', async () => {
  start();
  turn(false);
  background = true;
  jest.advanceTimersByTime(30 * MIN);
  await flush();
  expect(provider.stopSession).not.toHaveBeenCalled();
  background = false;
  jest.advanceTimersByTime(30 * MIN);
  await flush();
  expect(provider.stopSession).toHaveBeenCalledWith('s1', { reason: 'idle' });
});

test('no idle time (unset or 0): it never stops', async () => {
  clearIdleStop();
  initIdleStop({ providers: { codex: provider }, idleMs: () => null, hasBackgroundCommand: async () => false });
  start();
  turn(false);
  jest.advanceTimersByTime(24 * 60 * MIN);
  await flush();
  expect(provider.stopSession).not.toHaveBeenCalled();
});

test('a session that ended its own way leaves no timer behind', async () => {
  start();
  turn(false);
  provider.sessions.delete('s1');
  provider.emit('session-ended', { session_id: 's1', project_id: P, stop_reason: 'stopped' });
  jest.advanceTimersByTime(60 * MIN);
  await flush();
  expect(provider.stopSession).not.toHaveBeenCalled();
});

// Review 2026-12-23: the wiring from a session's key to its project's idle time.
describe('idle time for a session', () => {
    const store = { 'photo-sorter': { stop_after_idle_minutes: 5 }, 'recipe-book': { stop_after_idle_minutes: 0 }, 'garden-app': {} };
    it('the project\'s own time wins, found from the "serverId:projectId" key', () => {
        expect(idleMsFor(store, 'home-server:photo-sorter', 30)).toBe(5 * 60000);
    });
    it('0 on the project means never, even with a server default', () => {
        expect(idleMsFor(store, 'home-server:recipe-book', 30)).toBe(null);
    });
    it('a project with no time of its own takes the server default; none means never', () => {
        expect(idleMsFor(store, 'home-server:garden-app', 30)).toBe(30 * 60000);
        expect(idleMsFor(store, 'home-server:garden-app', 0)).toBe(null);
        expect(idleMsFor(store, 'home-server:no-such', 0)).toBe(null);
    });
});
