/**
 * DirectCliSessionManager Test Suite
 *
 * Exercises the manager end-to-end against a fake `claude` CLI fixture
 * (tests/fixtures/fake-claude-cli.mjs) that speaks the stream-json protocol.
 * No real CLI, subscription, or network is required.
 *
 * Coverage:
 * - spawn flag construction, CLAUDECODE stripped, ANTHROPIC_API_KEY passed through
 * - stdin stream-json protocol
 * - progress-event batching (one summary per turn)
 * - crash auto-recovery (respawn with --continue on next input)
 * - graceful shutdown by closing stdin (exit code 0)
 * - model switch with buffer preservation
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'fake-claude-cli.mjs')

// Collect emitted events and provide a promise-based waiter.
function collector(manager) {
  const events = []
  const onOutput = ({ event }) => events.push(event)
  manager.on('session-output', onOutput)
  return {
    events,
    waitFor(pred, timeout = 8000) {
      return new Promise((resolve, reject) => {
        const existing = events.find(pred)
        if (existing) return resolve(existing)
        const iv = setInterval(() => {
          const found = events.find(pred)
          if (found) { cleanup(); resolve(found) }
        }, 20)
        const to = setTimeout(() => { cleanup(); reject(new Error('timeout waiting for event')) }, timeout)
        const cleanup = () => { clearInterval(iv); clearTimeout(to) }
      })
    },
    detach() { manager.off('session-output', onOutput) }
  }
}

describe('DirectCliSessionManager (direct CLI, no bridge)', () => {
  let manager
  let workingDir
  let savedEnv
  const tmpFiles = []

  beforeAll(() => {
    // The fixture is a .mjs with a node shebang — directly executable on POSIX but NOT
    // on Windows (no shebang support), so the manager's `shell: true` spawn can't launch
    // it and every event-wait times out. On Windows, point CLAUDE_CMD_PATH at a tiny .cmd
    // shim that invokes node — mirroring how the real claude.cmd is spawned there.
    let cmdPath = FIXTURE
    if (process.platform === 'win32') {
      cmdPath = path.join(os.tmpdir(), `fake-claude-cli-${process.pid}.cmd`)
      fs.writeFileSync(cmdPath, `@node "${FIXTURE}" %*\r\n`)
      tmpFiles.push(cmdPath)
    }
    process.env.CLAUDE_CMD_PATH = cmdPath
    workingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'directcli-'))
    fs.writeFileSync(path.join(workingDir, 'seed.txt'), 'not empty') // so --continue is used
  })

  afterAll(() => {
    delete process.env.CLAUDE_CMD_PATH
    try { fs.rmSync(workingDir, { recursive: true, force: true }) } catch { /* noop */ }
    for (const f of tmpFiles) { try { fs.rmSync(f, { force: true }) } catch { /* noop */ } }
  })

  beforeEach(() => {
    savedEnv = {
      api: process.env.ANTHROPIC_API_KEY,
      cc: process.env.CLAUDECODE,
      scenario: process.env.FAKE_CLI_SCENARIO,
      progress: process.env.FAKE_CLI_PROGRESS,
      marker: process.env.FAKE_CLI_MARKER
    }
    manager = new DirectCliSessionManager()
  })

  afterEach(async () => {
    // Tear down any lingering fake CLI processes.
    for (const s of manager.getActiveSessions()) {
      try { await manager.stopSession(s.id) } catch { /* noop */ }
    }
    // Restore env
    const restore = (k, v) => { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    restore('ANTHROPIC_API_KEY', savedEnv.api)
    restore('CLAUDECODE', savedEnv.cc)
    restore('FAKE_CLI_SCENARIO', savedEnv.scenario)
    restore('FAKE_CLI_PROGRESS', savedEnv.progress)
    restore('FAKE_CLI_MARKER', savedEnv.marker)
  })

  test('spawns with correct flags, strips CLAUDECODE and passes a set ANTHROPIC_API_KEY', async () => {
    // A key that is set is used (API keys are allowed for every agent).
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-key-for-the-cli'
    process.env.CLAUDECODE = '1'
    const col = collector(manager)

    const { session_id: sessionId } = await manager.startSession(workingDir, 'hello', 'resume', 'proj-1', 'claude-test-model', false, 'high')
    const init = await col.waitFor(e => e.type === 'fake_init')

    expect(init.hasApiKey).toBe(true)
    expect(init.hasClaudeCode).toBe(false)
    expect(init.argv).toEqual(expect.arrayContaining([
      '--continue',
      '--model', 'claude-test-model',
      '--dangerously-skip-permissions',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose',
      '--effort', 'high'
    ]))
    expect(init.project_id).toBe('proj-1') // manager tags project_id onto events
    col.detach()
    await manager.stopSession(sessionId)
  }, 15000)

  test('a 200K choice runs the model with CLAUDE_CODE_DISABLE_1M_CONTEXT=1 and CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000 in that session only', async () => {
    const col = collector(manager)

    const { session_id: sessionId } = await manager.startSession(workingDir, 'hello', 'fresh', 'proj-200k', 'opus[200k]')
    const init = await col.waitFor(e => e.type === 'fake_init')

    expect(init.argv).toEqual(expect.arrayContaining(['--model', 'opus']))
    expect(init.disable1m).toBe('1')
    expect(init.compactWindow).toBe('200000')
    expect(process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT).toBeUndefined()
    expect(process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBeUndefined()
    col.detach()
    await manager.stopSession(sessionId)
  }, 15000)

  test('any other choice sets neither', async () => {
    for (const model of ['opus', 'opus[1m]', 'default']) {
      const col = collector(manager)
      const { session_id: sessionId } = await manager.startSession(workingDir, 'hello', 'fresh', 'proj-' + model, model)
      const init = await col.waitFor(e => e.type === 'fake_init')
      expect([model, init.disable1m, init.compactWindow]).toEqual([model, null, null])
      col.detach()
      await manager.stopSession(sessionId)
    }
  }, 30000)

  // IS IT QUIET? (lib/activity.js, 2026-10-28): a turn runs from the input to
  // its result - set by the first prompt and by every later input, cleared by
  // the result - so a scheduler can tell a working session from an idle one.
  test('marks a turn from its input to its result', async () => {
    const col = collector(manager)
    const said = []
    manager.on('session-working', (d) => said.push(d.working))
    const { session_id: sessionId } = await manager.startSession(workingDir, 'turn one', 'resume', 'proj-turn')
    expect(manager.sessions[sessionId].turnStartedAt).toBeInstanceOf(Date)
    await col.waitFor(e => e.type === 'result')
    expect(manager.sessions[sessionId].turnStartedAt).toBeNull()
    manager.sendInput(sessionId, 'turn two')
    expect(manager.sessions[sessionId].turnStartedAt).toBeInstanceOf(Date)
    await col.waitFor(e => e.type === 'result' && col.events.filter(x => x.type === 'result').length >= 2)
    expect(manager.sessions[sessionId].turnStartedAt).toBeNull()
    // Each change announced once, for every client (session-working).
    expect(said).toEqual([true, false, true, false])
    expect(manager.isWorking(sessionId)).toBe(false)
    col.detach()
    await manager.stopSession(sessionId)
  }, 15000)

  test('sends a well-formed stream-json user message on stdin', async () => {
    const col = collector(manager)
    await manager.startSession(workingDir, 'do the thing', 'resume', 'proj-2')
    const echo = await col.waitFor(e => e.type === 'received_input')

    expect(echo.received.type).toBe('user')
    expect(echo.received.message).toEqual({ role: 'user', content: 'do the thing' })
    expect(echo.received).toHaveProperty('parent_tool_use_id', null)
    col.detach()
  }, 15000)

  test('batches tool_progress into a single summary per turn', async () => {
    process.env.FAKE_CLI_PROGRESS = '3'
    const col = collector(manager)
    await manager.startSession(workingDir, 'go', 'resume', 'proj-3')
    await col.waitFor(e => e.type === 'result')

    const rawProgress = col.events.filter(e => e.type === 'tool_progress')
    const summaries = col.events.filter(e => e.type === 'system' && e.subtype === 'progress_summary')

    expect(rawProgress).toHaveLength(0) // individual progress events are not forwarded
    expect(summaries).toHaveLength(1)
    expect(summaries[0].content).toContain('3 tool operations')
    expect(summaries[0].content).toContain('last: Read')
    col.detach()
  }, 15000)

  test('one compaction is one "compacting" status, however often Claude repeats it (2026-10-30)', async () => {
    const col = collector(manager)
    await manager.startSession(workingDir, 'COMPACT_REPEATS then TWO_COMPACTS', 'resume', 'proj-compact')
    await col.waitFor(e => e.type === 'result')
    const statuses = col.events.filter(e => e.type === 'system' && e.subtype === 'status' && e.status === 'compacting')
    expect(statuses).toHaveLength(1)   // the fake sent four
    col.detach()
  }, 15000)

  test('two real compactions are two', async () => {
    const col = collector(manager)
    await manager.startSession(workingDir, 'TWO_COMPACTS please', 'resume', 'proj-compact2')
    await col.waitFor(e => e.type === 'result', 10000)
    const statuses = col.events.filter(e => e.type === 'system' && e.subtype === 'status' && e.status === 'compacting')
    expect(statuses).toHaveLength(2)
    col.detach()
  }, 15000)

  test('auto-recovers from a recoverable crash on next input', async () => {
    const marker = path.join(os.tmpdir(), `directcli-crash-${Date.now()}-${Math.floor(process.hrtime()[1])}`)
    tmpFiles.push(marker)
    process.env.FAKE_CLI_SCENARIO = 'crash_then_ok'
    process.env.FAKE_CLI_MARKER = marker

    const col = collector(manager)
    const { session_id: sessionId } = await manager.startSession(workingDir, 'first message', 'resume', 'proj-4')

    // First launch crashes → crash_detected + recoverable error, session kept alive.
    await col.waitFor(e => e.type === 'system' && e.subtype === 'crash_detected')
    await col.waitFor(e => e.type === 'error' && e.recoverable === true)
    expect(manager.hasSession(sessionId)).toBe(true)

    // Next input transparently respawns with --continue and succeeds.
    manager.sendInput(sessionId, 'second message')
    await col.waitFor(e => e.type === 'system' && e.subtype === 'restarting')
    await col.waitFor(e => e.type === 'result')
    expect(manager.hasSession(sessionId)).toBe(true)
    col.detach()
  }, 20000)

  // The real CLI in stream-json mode rejects a line that is not JSON with exit
  // code 1 ("Error parsing streaming input line (type=unknown, 5 chars)" - it
  // was sent "/exit"); the end of its input is its clean stop.
  test('stops a session gracefully by closing stdin - exit code 0', async () => {
    const col = collector(manager)
    const { session_id: sessionId } = await manager.startSession(workingDir, 'hi', 'resume', 'proj-5')
    await col.waitFor(e => e.type === 'result')

    const ended = new Promise(resolve => manager.once('session-ended', resolve))
    await manager.stopSession(sessionId)
    expect(await ended).toMatchObject({ session_id: sessionId, exit_code: 0 })
    expect(manager.hasSession(sessionId)).toBe(false)
    col.detach()
  }, 15000)

  test('throws when sending input to an unknown session', () => {
    expect(() => manager.sendInput('nope', 'x')).toThrow(/Session not found/)
  })
})
