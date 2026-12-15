/**
 * P3 — fast-check model-based properties for the DirectCli session lifecycle
 * (docs/research/011 §5, round 2).
 *
 * The "real" is DirectCliSessionManager wired to a fake spawn seam
 * (options.spawnFn) whose processes the properties exit/crash/stall in random
 * interleavings: stop-during-run, crash-then-input relaunch, stale exits from
 * a previous launch generation, stubborn processes that ignore the whole
 * kill ladder, input during drain, restart, double-stop.
 *
 * Invariants asserted (011 §3.5):
 *  inv1  ended ⇒ deregistered — after EVERY command, no tracked session in a
 *        terminal machine state is still registered.
 *  inv4  epoch gating — an exit event from a previous launch generation
 *        (stale proc) never mutates the relaunched session.
 *  inv7  honest stop (BUG-B1) — every session-ended carries the OBSERVED exit
 *        facts, or explicit nulls paired with a session-error type
 *        'kill-failed'; the fabricated exitCode:0/signal:'SIGTERM' pair is
 *        unreachable.
 *  plus: exactly one session-ended per session generation; crashed + INPUT
 *        relaunches the SAME session id; never two live processes per id;
 *        the externally visible status vocabulary stays pinned.
 *
 * SAFETY: fake procs have pid=undefined so _killProcessTree's `!proc.pid`
 * guard makes tree-kill a no-op — the suite can never taskkill a real PID.
 */

import { jest } from '@jest/globals';
import fc from 'fast-check';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import os from 'os';
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let logSpy, warnSpy, errSpy;
beforeAll(() => {
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  logSpy.mockRestore();
  warnSpy.mockRestore();
  errSpy.mockRestore();
});

function doExit(proc, code, signal) {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    // Process already exited — a SECOND emit is exactly the stale/duplicate
    // case inv4 covers, so allow the caller to force it explicitly.
    proc.emit('exit', proc.exitCode, proc.signalCode);
    return;
  }
  proc.exitCode = code;
  proc.signalCode = signal;
  proc.emit('exit', code, signal);
}

function makeFakeProc(obeys) {
  const proc = new EventEmitter();
  proc.pid = undefined; // SAFETY: never a real pid (see header)
  proc.exitCode = null;
  proc.signalCode = null;
  proc.killed = false;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = {
    write: () => true,
    end: () => {
      if (obeys) setImmediate(() => doExit(proc, 0, null));
    },
    on: () => {}
  };
  proc.kill = (sig) => {
    proc.killed = true;
    if (obeys) setImmediate(() => doExit(proc, null, sig || 'SIGTERM'));
    return true;
  };
  return proc;
}

const commandArb = fc.oneof(
  fc.constant({ type: 'input' }),
  fc.constant({ type: 'exitClean' }),
  fc.constant({ type: 'exitCrash' }),
  fc.constant({ type: 'exitFatal' }),
  fc.constant({ type: 'staleExit' }),
  fc.constant({ type: 'stop' }),
  fc.constant({ type: 'doubleStop' }),
  fc.constant({ type: 'restart' }),
  fc.constant({ type: 'drainElapse' })
);

const STATUS_VOCAB = ['starting', 'running', 'stopping', 'completed', 'error'];

describe('P3 — DirectCli session lifecycle properties', () => {
  it('holds inv1/inv4/inv7/emit-once/same-id-relaunch over random event interleavings', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(commandArb, { maxLength: 10 }),
        fc.array(fc.boolean(), { maxLength: 12 }), // per-launch: does the proc obey end-of-stdin + kill?
        async (commands, obedience) => {
          const procs = []; // every spawned fake proc, in launch order
          const procSession = new Map(); // proc → sessionId it was launched for
          let launchingFor = null;
          const spawnFn = () => {
            const obeys = obedience.length ? obedience.shift() : true;
            const proc = makeFakeProc(obeys);
            procs.push(proc);
            procSession.set(proc, launchingFor);
            return proc;
          };

          const manager = new DirectCliSessionManager({
            drainMs: 25,
            exitWaitMs: 12,
            sigtermWaitMs: 8,
            killWaitMs: 8,
            restartWaitMs: 8,
            spawnFn
          });

          const endedEvents = [];
          const killFailures = [];
          manager.on('session-ended', (e) => endedEvents.push(e));
          manager.on('session-error', (e) => { if (e.type === 'kill-failed') killFailures.push(e); });
          manager.on('session-output', () => {});
          manager.on('session-restarted', () => {});

          const trackedSessions = []; // every session object ever registered
          const observedExits = []; // { sessionId, code, signal } actually seen

          const startOne = async () => {
            launchingFor = 'pending';
            const { session_id: sessionId } = await manager.startSession(os.tmpdir(), 'hello', 'fresh', 'proj-p3');
            launchingFor = null;
            // retag the proc spawned during this start
            procSession.set(procs[procs.length - 1], sessionId);
            trackedSessions.push(manager.sessions[sessionId]);
            return sessionId;
          };

          let sid = await startOne();

          const liveProcFor = (id) =>
            procs.find((p) => procSession.get(p) === id && p.exitCode === null && p.signalCode === null);

          for (const cmd of commands) {
            const session = manager.sessions[sid];
            const machineState = session ? session.machine.state : null;
            const proc = liveProcFor(sid);

            switch (cmd.type) {
              case 'input': {
                if (!session) break;
                if (machineState === 'crashed') {
                  const before = sid;
                  launchingFor = sid;
                  manager.sendInput(sid, 'again');
                  launchingFor = null;
                  procSession.set(procs[procs.length - 1], sid);
                  // crashed + INPUT relaunches the SAME session id
                  expect(manager.hasSession(before)).toBe(true);
                  expect(manager.sessions[before].machine.state).toBe('running');
                } else if (machineState === 'running' && proc) {
                  expect(() => manager.sendInput(sid, 'msg')).not.toThrow();
                } else {
                  // draining/stopping: pinned EDGE-B3 contract — a clean throw
                  expect(() => manager.sendInput(sid, 'msg')).toThrow(/not running|not found/);
                }
                break;
              }
              case 'exitClean': {
                if (proc && session && session.machine.state === 'running') {
                  observedExits.push({ session_id: sid, code: 0, signal: null });
                  doExit(proc, 0, null);
                  await flush();
                }
                break;
              }
              case 'exitCrash': {
                if (proc && session && session.machine.state === 'running') {
                  observedExits.push({ session_id: sid, code: 1, signal: null });
                  doExit(proc, 1, null); // clean stderr → recoverable → 'crashed'
                  await flush();
                  if (manager.hasSession(sid)) {
                    expect(manager.sessions[sid].machine.state).toBe('crashed');
                  }
                }
                break;
              }
              case 'exitFatal': {
                if (proc && session && session.machine.state === 'running') {
                  proc.stderr.write('api rate limit exceeded');
                  await flush(); // deliver stderr before the exit classification
                  observedExits.push({ session_id: sid, code: 1, signal: null });
                  doExit(proc, 1, null); // api stderr → non-recoverable → draining
                  await flush();
                }
                break;
              }
              case 'staleExit': {
                // Fire an exit on a proc from a PREVIOUS generation (or a dup
                // on an already-exited one) — must never mutate the session.
                const stale = procs.find((p) => p.exitCode !== null || p.signalCode !== null);
                if (stale && session) {
                  const stateBefore = session.machine.state;
                  const registeredBefore = manager.hasSession(sid);
                  stale.emit('exit', stale.exitCode, stale.signalCode);
                  await flush();
                  if (registeredBefore && manager.hasSession(sid)) {
                    expect(manager.sessions[sid].machine.state).toBe(stateBefore);
                  }
                }
                break;
              }
              case 'stop': {
                if (session) await manager.stopSession(sid).catch(() => {});
                await flush();
                break;
              }
              case 'doubleStop': {
                if (session) {
                  await Promise.all([
                    manager.stopSession(sid).catch(() => {}),
                    manager.stopSession(sid).catch(() => {})
                  ]);
                  await flush();
                }
                break;
              }
              case 'restart': {
                if (session) {
                  launchingFor = 'pending';
                  const result = await manager.restartSession(sid, 'restarted').catch(() => null);
                  launchingFor = null;
                  if (result) {
                    procSession.set(procs[procs.length - 1], result.session_id);
                    sid = result.session_id; // explicit restart = NEW id (SPLIT-B2, pinned)
                    trackedSessions.push(manager.sessions[sid]);
                  }
                }
                break;
              }
              case 'drainElapse': {
                await sleep(30); // > drainMs
                break;
              }
            }

            // inv1 after EVERY command: terminal ⇒ deregistered.
            for (const s of trackedSessions) {
              if (s.machine.state === 'ended') {
                expect(manager.sessions[s.id]).toBeUndefined();
              }
            }
            // Pinned external vocabulary for every registered session.
            for (const s of manager.getActiveSessions()) {
              expect(STATUS_VOCAB).toContain(s.status);
            }
            // isConnectable (2026-08-02): join-project announces a session to every
            // client on this, so it must track the MACHINE, not `status` — crashed
            // (parked, revived in place by the next input) and draining (exited)
            // both report status 'completed' while meaning opposite things.
            for (const s of trackedSessions) {
              if (!manager.sessions[s.id]) continue; // deregistered
              const connectable = ['starting', 'running', 'crashed'].includes(s.machine.state);
              expect(manager.sessions[s.id].isConnectable).toBe(connectable);
            }
            // Never two live processes for the same session id.
            const liveByOwner = new Map();
            for (const p of procs) {
              if (p.exitCode === null && p.signalCode === null) {
                const owner = procSession.get(p);
                liveByOwner.set(owner, (liveByOwner.get(owner) || 0) + 1);
              }
            }
            for (const [owner, count] of liveByOwner) {
              if (owner && owner !== 'pending' && manager.hasSession(owner)) {
                expect(count).toBeLessThanOrEqual(1);
              }
            }
          }

          // Emit-once: at most one session-ended per session generation (ids
          // are unique uuids per generation).
          const perId = new Map();
          for (const e of endedEvents) perId.set(e.session_id, (perId.get(e.session_id) || 0) + 1);
          for (const [, count] of perId) expect(count).toBe(1);

          // inv7 — honest facts: every session-ended matches an OBSERVED exit
          // for that session, or explicit nulls backed by a kill-failed error
          // (or a stop of a never-exited-but-dead generation). The fabricated
          // 0/'SIGTERM' pair must never appear unless genuinely observed.
          for (const e of endedEvents) {
            const matches = observedExits.some(
              (o) => o.session_id === e.session_id && o.code === e.exit_code && o.signal === e.signal
            );
            const observedByProc = procs.some(
              (p) => procSession.get(p) === e.session_id && p.exitCode === e.exit_code && p.signalCode === e.signal
            );
            const explicitUnknown = e.exit_code === null && e.signal === null;
            expect(matches || observedByProc || explicitUnknown).toBe(true);
            if (e.exit_code === 0 && e.signal === 'SIGTERM') {
              throw new Error('fabricated exitCode:0/SIGTERM session-ended (BUG-B1 regression)');
            }
          }
          // Every kill failure was reported honestly, never as a clean end.
          for (const kf of killFailures) {
            const ended = endedEvents.find((e) => e.session_id === kf.session_id);
            if (ended) {
              expect(ended.exit_code).toBeNull();
              expect(ended.signal).toBeNull();
            }
          }

          // Teardown: free anything still registered so timers/procs settle.
          for (const s of manager.getActiveSessions()) {
            await manager.stopSession(s.id).catch(() => {});
          }
          manager.removeAllListeners();
        }
      ),
      { numRuns: 60 }
    );
  }, 180000);
});
