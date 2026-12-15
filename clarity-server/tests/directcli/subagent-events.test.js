/**
 * Sub-agent events on the wire (2026-09-21).
 *
 * The 2026 CLI runs sub-agents in the background and reports each finish as
 * system/task_notification with the agent's answer in `summary`. The progress
 * batcher swallowed every system task_* event, so that answer never reached a
 * client and nothing a sub-agent said was ever read aloud. task_notification
 * must pass through; the chatty task_* progress stays batched.
 */
import { jest } from '@jest/globals'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import os from 'os'
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js'

function makeFakeProc() {
  const proc = new EventEmitter()
  proc.pid = undefined // never a real pid
  proc.exitCode = null
  proc.signalCode = null
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.stdin = { write: () => true, on: () => {} }
  proc.kill = () => true
  return proc
}

const flush = () => new Promise(resolve => setTimeout(resolve, 10))

describe('DirectCli forwards sub-agent finishes', () => {
  beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { console.log.mockRestore() })

  it('passes task_notification through and still batches task_* progress', async () => {
    const procs = []
    const manager = new DirectCliSessionManager({ spawnFn: () => { const p = makeFakeProc(); procs.push(p); return p } })
    const out = []
    manager.on('session-output', ({ event }) => out.push(event))
    await manager.startSession(os.tmpdir(), 'go', 'fresh', 'proj')

    const line = (e) => procs[0].stdout.write(JSON.stringify(e) + '\n')
    line({ type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'toolu_1', description: 'List files' })
    line({ type: 'system', subtype: 'task_progress', task_id: 't1', tool_use_id: 'toolu_1', description: 'Reading README.txt' })
    line({ type: 'system', subtype: 'task_updated', task_id: 't1', patch: { status: 'completed' } })
    line({ type: 'system', subtype: 'task_notification', task_id: 't1', tool_use_id: 'toolu_1', status: 'completed', summary: 'Only a README.' })
    await flush()

    const subtypes = out.map(e => e.subtype)
    expect(subtypes).toContain('task_notification')
    expect(subtypes).not.toContain('task_progress')
    expect(subtypes).not.toContain('task_started')
    expect(subtypes).not.toContain('task_updated')
    const done = out.find(e => e.subtype === 'task_notification')
    expect(done.summary).toBe('Only a README.')
    expect(done.project_id).toBe('proj')
  })
})

// Brett, 2026-11-11: sub-agents running, the turn's result in, and the app said Ready.
// The CLI says what is live (system/background_tasks_changed, the FULL set each time);
// the shapes below are the real ones, captured from a real session.
describe('DirectCli knows which background sub-agents are still running', () => {
  beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { console.log.mockRestore() })

  async function start() {
    const procs = []
    const manager = new DirectCliSessionManager({ spawnFn: () => { const p = makeFakeProc(); procs.push(p); return p } })
    const out = []
    const tasks = []
    const working = []
    manager.on('session-output', ({ event }) => out.push(event))
    manager.on('session-tasks', (d) => tasks.push(d))
    manager.on('session-working', (d) => working.push(d.working))
    const session = await manager.startSession(os.tmpdir(), 'go', 'fresh', 'proj')
    const sid = session.session_id || session.id
    const line = (e) => procs[0].stdout.write(JSON.stringify(e) + '\n')
    return { manager, procs, out, tasks, working, sid, line }
  }
  const agent = { task_id: 'a0ea035c64', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Run ping for 25 seconds' }

  it('announces the running sub-agents, and does not show the change as a row', async () => {
    const { out, tasks, line } = await start()
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [agent] })
    await flush()
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ project_id: 'proj', agents: 1, others: 0 })
    expect(tasks[0].tasks[0]).toMatchObject({ id: 'a0ea035c64', kind: 'agent', description: 'Run ping for 25 seconds' })
    expect(out.map(e => e.subtype)).not.toContain('background_tasks_changed')
  })

  it('REPLACES the set each time, so a finish that was never seen cannot leave one stuck', async () => {
    const { manager, tasks, sid, line } = await start()
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [agent, { task_id: 'sh1', task_type: 'local_bash', description: 'a build' }] })
    await flush()
    expect(tasks.at(-1)).toMatchObject({ agents: 1, others: 1 })
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    await flush()
    expect(tasks.at(-1)).toMatchObject({ agents: 0, others: 0, tasks: [] })
    expect(manager.getBackgroundTasks(sid).agents).toBe(0)
  })

  it('says nothing again when the set has not changed', async () => {
    const { tasks, line } = await start()
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [agent] })
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [agent] })
    await flush()
    expect(tasks).toHaveLength(1)
  })

  it('does not count a resumed sub-agent that a tool call is waiting on', async () => {
    const { tasks, line } = await start()
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ ...agent, awaited: true }] })
    await flush()
    expect(tasks.at(-1)?.agents ?? 0).toBe(0)
  })

  it('a result ends the turn while the sub-agents carry on; the turn the CLI then starts itself is a turn', async () => {
    const { manager, working, sid, line } = await start()
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [agent] })
    line({ type: 'result', subtype: 'success', result: 'STARTED', is_error: false })
    await flush()
    expect(manager.isWorking(sid)).toBe(false)                // the result ended the turn...
    expect(manager.getBackgroundTasks(sid).agents).toBe(1)    // ...and one sub-agent is still running
    // the sub-agent finishes; the CLI starts a turn to take in its answer, with no prompt
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    line({ type: 'system', subtype: 'init', session_id: 'conv-1' })
    await flush()
    expect(manager.isWorking(sid)).toBe(true)
    line({ type: 'result', subtype: 'success', result: 'done', is_error: false })
    await flush()
    expect(manager.isWorking(sid)).toBe(false)
    expect(working.at(-1)).toBe(false)
  })

  it('clears the list when the process is gone', async () => {
    const { manager, procs, tasks, sid, line } = await start()
    line({ type: 'system', subtype: 'background_tasks_changed', tasks: [agent] })
    await flush()
    procs[0].emit('exit', 0, null)
    await flush()
    expect(tasks.at(-1)).toMatchObject({ agents: 0 })
    expect(manager.getBackgroundTasks(sid).agents).toBe(0)
  })
})
