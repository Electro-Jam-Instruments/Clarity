/**
 * Stop = interrupt the current turn, keep the session (2026-09-28).
 *
 * The toolbar Stop called stopSession, ending the whole Claude process and
 * dropping the session while its label said "Stop current response". It now
 * sends the stream-json interrupt control request. Verified against the real CLI
 * (probe): acknowledged at once, the turn ends with an error_during_execution
 * result, the same process answers the next message.
 *
 * In-memory fake processes (options.spawnFn): no real CLI, no real pids.
 */
import { jest } from '@jest/globals'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import os from 'os'
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js'

function makeFakeProc() {
  const proc = new EventEmitter()
  proc.pid = undefined
  proc.exitCode = null
  proc.signalCode = null
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.written = []
  proc.stdin = { write: (d) => { proc.written.push(String(d)); return true }, on: () => {} }
  proc.kill = jest.fn(() => true)
  return proc
}
const flush = () => new Promise(r => setTimeout(r, 10))
const line = (proc, e) => proc.stdout.write(JSON.stringify(e) + '\n')

describe('interruptSession', () => {
  let manager, procs, out, ended
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    procs = []
    manager = new DirectCliSessionManager({ spawnFn: () => { const p = makeFakeProc(); procs.push(p); return p } })
    out = []; ended = []
    manager.on('session-output', ({ event }) => out.push(event))
    manager.on('session-ended', e => ended.push(e))
  })
  afterEach(() => { console.log.mockRestore(); console.warn.mockRestore() })

  it('sends the interrupt control request and does NOT end the process or the session', async () => {
    const { session_id: sessionId } = await manager.startSession(os.tmpdir(), 'run the long thing', 'fresh', 'proj')
    const result = manager.interruptSession(sessionId)

    expect(result).toEqual({ interrupted: true })
    const sent = procs[0].written.map(w => { try { return JSON.parse(w) } catch { return null } }).filter(Boolean)
    expect(sent.at(-1)).toMatchObject({ type: 'control_request', request: { subtype: 'interrupt' } })
    expect(sent.at(-1).request_id).toEqual(expect.any(String))
    expect(procs[0].kill).not.toHaveBeenCalled()
    expect(procs[0].written.join('')).not.toContain('/exit')
    expect(manager.sessions[sessionId].machine.state).toBe('running')
    expect(ended).toEqual([])
  })

  it("the CLI's control_response ack is not forwarded to clients", async () => {
    const { session_id: sessionId } = await manager.startSession(os.tmpdir(), 'go', 'fresh', 'proj')
    manager.interruptSession(sessionId)
    line(procs[0], { type: 'control_response', response: { subtype: 'success', request_id: 'x', response: { still_queued: [] } } })
    await flush()
    expect(out.some(e => e.type === 'control_response')).toBe(false)
  })

  it('the stopped turn\'s result is tagged interrupted; the next result is not', async () => {
    const { session_id: sessionId } = await manager.startSession(os.tmpdir(), 'go', 'fresh', 'proj')
    manager.interruptSession(sessionId)
    line(procs[0], { type: 'result', subtype: 'error_during_execution', is_error: true })
    line(procs[0], { type: 'result', subtype: 'success', is_error: false, result: 'STILL HERE' })
    await flush()
    const results = out.filter(e => e.type === 'result')
    expect(results[0].interrupted).toBe(true)
    expect(results[1].interrupted).toBeUndefined()
  })

  it('the session takes the next message on the SAME process afterwards', async () => {
    const { session_id: sessionId } = await manager.startSession(os.tmpdir(), 'go', 'fresh', 'proj')
    manager.interruptSession(sessionId)
    line(procs[0], { type: 'result', subtype: 'error_during_execution', is_error: true })
    await flush()
    expect(manager.sendInput(sessionId, 'are you there?')).toBe(sessionId)
    expect(procs).toHaveLength(1) // no respawn
    expect(procs[0].written.at(-1)).toContain('are you there?')
  })

  it('with nothing running it says so instead of pretending', async () => {
    const { session_id: sessionId } = await manager.startSession(os.tmpdir(), 'go', 'fresh', 'proj')
    procs[0].exitCode = 1
    procs[0].emit('exit', 1, null) // crash → parked, no process
    await flush()
    expect(manager.interruptSession(sessionId)).toEqual({ interrupted: false, reason: 'nothing running' })
  })

  it('an unknown session is an error', () => {
    expect(() => manager.interruptSession('nope')).toThrow(/Session not found/)
  })
})
