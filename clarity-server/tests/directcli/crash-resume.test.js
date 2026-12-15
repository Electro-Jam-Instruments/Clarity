/**
 * Crash park / relaunch regressions (2026-09-21).
 *
 * Incident: three sessions crashed at 09:37. A newer session was then started
 * in SampleApp with --continue, which picked up the crashed session's
 * conversation. After a sleep/reconnect the UI was pointed at the old crashed
 * session, its replayed "crashed" lines read as a brand-new crash, and typing
 * into it relaunched it with --continue — a SECOND claude process on the live
 * session's conversation (PIDs 11512 + 26096 on bb7df488).
 *
 * Driven by in-memory fake processes (options.spawnFn) — no real CLI and no
 * real pids, so nothing here can ever touch a process on the machine.
 */
import { jest } from '@jest/globals'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import os from 'os'
import DirectCliSessionManager, { formatCrashTime } from '../../src/DirectCliSessionManager.js'

function makeFakeProc(args) {
  const proc = new EventEmitter()
  proc.pid = undefined // never a real pid
  proc.args = args
  proc.exitCode = null
  proc.signalCode = null
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.written = []
  proc.stdin = {
    write: (data) => {
      proc.written.push(String(data))
      return true
    },
    end: () => setImmediate(() => exit(proc, 0)),
    on: () => {}
  }
  proc.kill = () => { setImmediate(() => exit(proc, null, 'SIGTERM')); return true }
  return proc
}

function exit(proc, code, signal = null) {
  if (proc.exitCode !== null || proc.signalCode !== null) return
  proc.exitCode = code
  proc.signalCode = signal
  proc.emit('exit', code, signal)
}

// The real CLI announces its conversation id on the stream-json init event.
function init(proc, conversationId) {
  proc.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: conversationId }) + '\n')
}

const flush = () => new Promise(resolve => setTimeout(resolve, 10))

describe('DirectCli crash park / relaunch (2026-09-21)', () => {
  let manager
  let procs
  let outputs
  let errors
  let started
  let ended
  const dir = os.tmpdir()

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    procs = []
    manager = new DirectCliSessionManager({
      drainMs: 20, exitWaitMs: 10, sigtermWaitMs: 10, killWaitMs: 10, restartWaitMs: 10,
      spawnFn: (cmd, args) => { const p = makeFakeProc(args); procs.push(p); return p }
    })
    outputs = []
    errors = []
    started = []
    ended = []
    manager.on('session-output', e => outputs.push(e))
    manager.on('session-error', e => errors.push(e))
    manager.on('session-started', e => started.push(e))
    manager.on('session-ended', e => ended.push(e))
  })

  afterEach(() => {
    console.log.mockRestore()
    console.warn.mockRestore()
  })

  const liveProcs = () => procs.filter(p => p.exitCode === null && p.signalCode === null)

  it('says WHEN a crash happened, in every crash message and in the replay buffer', async () => {
    const { session_id: sessionId } = await manager.startSession(dir, 'hi', 'resume', 'sample-app')
    exit(procs[0], 1)
    await flush()

    const when = formatCrashTime(manager.sessions[sessionId].crashed_at)
    expect(when).toMatch(/^\d{1,2}:\d{2} (AM|PM) on [A-Z][a-z]+ \d{1,2}$/)

    const history = manager.getSessionHistory(sessionId)
    const crashLines = history.filter(e => e.subtype === 'crash_detected' || e.type === 'error')
    expect(crashLines).toHaveLength(2)
    for (const e of crashLines) {
      expect(e.content).toContain(`crashed at ${when}`)
      expect(e.crashed_at).toEqual(expect.any(String))
    }
    expect(errors).toEqual([expect.objectContaining({
      type: 'cli-crash', crashed_at: expect.any(String), error: expect.stringContaining(`crashed at ${when}`)
    })])
  })

  it('relaunches a crashed session on ITS OWN conversation (--resume <id>), not --continue', async () => {
    const { session_id: sessionId } = await manager.startSession(dir, 'hi', 'resume', 'sample-app')
    init(procs[0], 'bb7df488')
    await flush()
    exit(procs[0], 1)
    await flush()

    const routed = manager.sendInput(sessionId, 'are you there?')

    expect(routed).toBe(sessionId)
    expect(procs).toHaveLength(2)
    expect(procs[1].args).toEqual(expect.arrayContaining(['--resume', 'bb7df488']))
    expect(procs[1].args).not.toContain('--continue')
    expect(manager.sessions[sessionId].machine.state).toBe('running')
    expect(manager.sessions[sessionId].crashed_at).toBeNull()
  })

  it('INCIDENT REPRO: typing into the old crash while a live session runs its conversation does not spawn a second process', async () => {
    // 09:37 — session A (conversation bb7df488) crashes and is parked.
    const a = (await manager.startSession(dir, 'work', 'resume', 'sample-app')).session_id
    init(procs[0], 'bb7df488')
    await flush()
    exit(procs[0], 1)
    await flush()
    expect(manager.sessions[a].machine.state).toBe('crashed')

    // 09:38 — the user resumes SampleApp: a NEW session B (--continue picks up
    // the same conversation). It has not produced its init event yet.
    const b = (await manager.startSession(dir, null, 'resume', 'sample-app')).session_id
    expect(liveProcs()).toHaveLength(1)

    // 10:43 — after the reconnect, the user types into A.
    const routed = manager.sendInput(a, 'hello again')

    // Before the fix: a --continue relaunch → two live processes.
    expect(liveProcs()).toHaveLength(1)
    expect(procs).toHaveLength(2) // no third spawn
    expect(routed).toBe(b)
    expect(procs[1].written.join('')).toContain('hello again')
    // A is retired; clients were pointed at B and told in words.
    expect(manager.hasSession(a)).toBe(false)
    expect(started.map(e => e.session_id)).toEqual([a, b, b])
    expect(ended.map(e => e.session_id)).toEqual([a])
    const note = outputs.find(o => o.event.subtype === 'session_superseded')
    expect(note.session_id).toBe(b)
    expect(note.event.content).toMatch(/crashed at .+\)/)
  })

  it('retires a parked crash as soon as a live session reports the SAME conversation', async () => {
    const a = (await manager.startSession(dir, 'work', 'resume', 'sample-app')).session_id
    init(procs[0], 'bb7df488')
    await flush()
    exit(procs[0], 1)
    await flush()

    const b = (await manager.startSession(dir, 'next', 'resume', 'sample-app')).session_id
    init(procs[1], 'bb7df488')
    await flush()

    expect(manager.hasSession(a)).toBe(false)
    expect(manager.sessions[b].machine.state).toBe('running')
    expect(ended.map(e => e.session_id)).toEqual([a])
  })

  it('keeps a parked crash whose conversation differs when no live session shares its project', async () => {
    const a = (await manager.startSession(dir, 'work', 'resume', 'sample-app')).session_id
    init(procs[0], 'conv-a')
    await flush()
    exit(procs[0], 1)
    await flush()

    const b = (await manager.startSession(dir, 'other', 'resume', 'ej-hardware')).session_id
    init(procs[1], 'conv-b')
    await flush()

    expect(manager.sessions[a].machine.state).toBe('crashed')
    // Its own relaunch is unaffected by a live session in ANOTHER project.
    expect(manager.sendInput(a, 'back')).toBe(a)
    expect(procs[2].args).toEqual(expect.arrayContaining(['--resume', 'conv-a']))
    expect(manager.sessions[b].machine.state).toBe('running')
  })

  it('falls back to --continue only when the conversation id was never seen', async () => {
    const { session_id: sessionId } = await manager.startSession(dir, 'hi', 'resume', 'sample-app')
    exit(procs[0], 1) // crashed before any init event
    await flush()

    manager.sendInput(sessionId, 'retry')

    expect(procs[1].args).not.toContain('--resume')
  })
})
