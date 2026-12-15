/**
 * Per-project launch restrictions for Claude Code (2026-10-17).
 *
 * WHY THIS IS FENCED: these settings exist to RESTRICT a session — the locked
 * SampleApp project — and every way they can go wrong is quiet. A dropped or
 * misread setting does not fail; it launches the session WITHOUT its
 * restriction, under a name that says it is locked. So beyond "does each flag
 * appear", this pins the failure directions: defaults unchanged, crash relaunch
 * stays restricted, and malformed settings refuse rather than relax.
 */

import { jest } from '@jest/globals'
import fs from 'fs'
import os from 'os'
import path from 'path'
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js'
import { validateLaunchSettings } from '../../lib/routes/projects.js'

// A folder with something in it: --continue is only ever passed when there is a
// conversation that could be continued.
let folder
beforeAll(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-opts-'))
  fs.writeFileSync(path.join(folder, 'README.txt'), 'not empty\n')
})
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }))

const build = (mode, launchOpts, resumeId = null) =>
  new DirectCliSessionManager()._buildCliArgs(folder, mode, 'claude-opus-5-5', false, null, resumeId, launchOpts).args

describe('defaults: an existing project launches exactly as before', () => {
  test('no settings keeps --dangerously-skip-permissions and --continue', () => {
    const args = build('resume', undefined)
    expect(args).toContain('--dangerously-skip-permissions')
    expect(args).toContain('--continue')
  })

  test('an empty options object is the same as none', () => {
    expect(build('resume', {})).toEqual(build('resume', undefined))
  })

  test('null options do not throw — a default parameter does not cover null', () => {
    expect(() => build('resume', null)).not.toThrow()
    expect(build('resume', null)).toContain('--dangerously-skip-permissions')
  })
})

describe('skip_permissions: false', () => {
  test('leaves out the bypass flag', () => {
    expect(build('fresh', { skipPermissions: false })).not.toContain('--dangerously-skip-permissions')
  })

  test('only an explicit false turns it off', () => {
    // Anything else is the existing launch line — and malformed values never get
    // this far: validateLaunchSettings refuses them (see below).
    expect(build('fresh', { skipPermissions: true })).toContain('--dangerously-skip-permissions')
  })
})

describe('continue: false', () => {
  test('Resume does not pass --continue', () => {
    expect(build('resume', { allowContinue: false })).not.toContain('--continue')
  })

  test('crash relaunch with an UNKNOWN conversation id starts fresh, not --continue', () => {
    // This is the dangerous case. Crash relaunch calls with mode 'resume'; when
    // the conversation id was never learned it used to fall back to --continue,
    // which in a shared folder attaches to whatever conversation was touched
    // last — for the locked session, the unlocked one.
    const args = build('resume', { allowContinue: false }, null)
    expect(args).not.toContain('--continue')
    expect(args).not.toContain('--resume')
  })

  test('crash relaunch with a KNOWN id still resumes that exact conversation', () => {
    const args = build('resume', { allowContinue: false }, 'conv-123')
    expect(args).toEqual(expect.arrayContaining(['--resume', 'conv-123']))
    expect(args).not.toContain('--continue')
  })
})

describe('cli_args', () => {
  const LOCKED = [
    '--name', 'sample-app-coordinator',
    '--agent', 'sample-app-coordinator',
    '--permission-mode', 'dontAsk',
    '--settings', 'C:\\Users\\me\\.claude\\profiles\\sample-app-coordinator.json',
    '--tools', 'Bash,Monitor,Read,Grep,Glob,Edit,Write,TaskCreate,TaskGet,TaskList,TaskUpdate,TaskStop,SendMessage,ListAgents',
    '--strict-mcp-config'
  ]

  test('are appended LAST and in order', () => {
    const args = build('fresh', { cliArgs: LOCKED })
    expect(args.slice(-LOCKED.length)).toEqual(LOCKED)
  })

  test('the full locked launch line matches the spec', () => {
    // From the specification for "SampleApp (locked)": no bypass flag, no
    // --continue, no --chrome, and the locked flags at the end.
    const args = build('fresh', { skipPermissions: false, allowContinue: false, cliArgs: LOCKED })
    expect(args).toEqual([
      '--model', 'claude-opus-5-5',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose',
      ...LOCKED
    ])
  })
})

describe('the session keeps its restrictions', () => {
  test('startSession stores launchOpts on the session', async () => {
    const manager = new DirectCliSessionManager()
    // Do not actually spawn anything. startSession reads `.pid` off the result.
    manager._launchProcess = jest.fn(() => ({ pid: 0 }))
    const opts = { skipPermissions: false, allowContinue: false, cliArgs: ['--strict-mcp-config'] }
    const { session_id: sessionId } = await manager.startSession(folder, null, 'fresh', 'sample-app-locked', null, false, null, opts)
    expect(manager.sessions[sessionId].launchOpts).toEqual(opts)
  })

  test('restartSession passes the SAME restrictions back in', async () => {
    const manager = new DirectCliSessionManager()
    const opts = { skipPermissions: false, allowContinue: false, cliArgs: ['--strict-mcp-config'] }
    manager.sessions.s1 = {
      id: 's1', working_dir: folder, project_id: 'sample-app-locked', model: null, effort: null,
      launchOpts: opts, process: null, machine: { state: 'ended', send() {} }
    }
    manager.startSession = jest.fn(async () => ({ session_id: 's2' }))

    await manager.restartSession('s1', null, 'fresh')

    // The 8th argument is launchOpts. Losing it here would bring the session
    // back UNLOCKED the first time anyone pressed restart.
    expect(manager.startSession).toHaveBeenCalledTimes(1)
    expect(manager.startSession.mock.calls[0][7]).toEqual(opts)
  })
})

describe('validateLaunchSettings: malformed restrictions REFUSE, never relax', () => {
  test('a valid locked project passes', () => {
    expect(validateLaunchSettings({
      skip_permissions: false, continue: false,
      cli_args: ['--permission-mode', 'dontAsk', '--strict-mcp-config']
    })).toBeNull()
  })

  test('a project naming none of the settings passes', () => {
    expect(validateLaunchSettings({ project_id: 'x' })).toBeNull()
  })

  test('a string "false" is refused — under !== false it would read as TRUE', () => {
    // The worst kind of typo: it looks like it locks the session and does the
    // opposite. Refused so the project will not start.
    expect(validateLaunchSettings({ skip_permissions: 'false' })).toMatch(/skip_permissions/)
    expect(validateLaunchSettings({ continue: 'false' })).toMatch(/continue/)
  })

  test('cli_args that is not a list is refused rather than ignored', () => {
    // Ignoring it would drop the --settings that loads the lock.
    expect(validateLaunchSettings({ cli_args: '--strict-mcp-config' })).toMatch(/list/)
  })

  test.each([
    ['a space', 'C:\\Program Files\\x.json'],
    ['an ampersand', 'a&b'],
    ['a pipe', 'a|b'],
    ['a redirect', 'a>b'],
    ['a caret', 'a^b']
  ])('a value containing %s passes - every argument is passed as exactly one, never through a shell', (_label, value) => {
    // FENCE UPDATED DELIBERATELY (2026-11-13): these were refused while the CLI
    // was started through cmd.exe. lib/platform.js quotes each argument now.
    expect(validateLaunchSettings({ cli_args: ['--settings', value] })).toBeNull()
  })

  test('empty or non-string values are refused', () => {
    expect(validateLaunchSettings({ cli_args: [''] })).toMatch(/cli_args/)
    expect(validateLaunchSettings({ cli_args: [42] })).toMatch(/cli_args/)
  })

  // THE ACP SETTINGS GET THE SAME CHECKS (2026-11-13). always_approve: "false"
  // read as true under !== false, so a project asking for prompts got none.
  test('always_approve must be true or false', () => {
    expect(validateLaunchSettings({ always_approve: false })).toBeNull()
    expect(validateLaunchSettings({ always_approve: 'false' })).toMatch(/always_approve/)
    expect(validateLaunchSettings({ always_approve: 0 })).toMatch(/always_approve/)
  })

  test('agent_args must be a list of non-empty strings', () => {
    expect(validateLaunchSettings({ agent_args: ['--experimental'] })).toBeNull()
    expect(validateLaunchSettings({ agent_args: '--experimental' })).toMatch(/agent_args/)
    expect(validateLaunchSettings({ agent_args: [''] })).toMatch(/agent_args/)
    expect(validateLaunchSettings({ agent_args: [7] })).toMatch(/agent_args/)
  })

  test('command must be a program name or a list of words', () => {
    expect(validateLaunchSettings({ command: 'codex-acp' })).toBeNull()
    expect(validateLaunchSettings({ command: ['mywrapper', 'copilot'] })).toBeNull()
    expect(validateLaunchSettings({ command: null })).toBeNull()
    expect(validateLaunchSettings({ command: '' })).toMatch(/command/)
    expect(validateLaunchSettings({ command: [] })).toMatch(/command/)
    expect(validateLaunchSettings({ command: 42 })).toMatch(/command/)
    expect(validateLaunchSettings({ command: ['mywrapper', ''] })).toMatch(/command/)
  })
})

/**
 * RESUME BY THE PROJECT'S OWN CONVERSATION (corrected spec, 2026-10-17).
 *
 * `continue: false` alone over-corrected: every Resume started fresh, and only
 * a crash relaunch kept the conversation. The project now remembers its own
 * latest conversation id on disk and resumes it by exact id — never by recency,
 * which in a shared folder can mean the other project's conversation.
 */
describe('resume by the saved conversation id', () => {
  let store, home, storeMod

  beforeAll(async () => {
    storeMod = await import('../../src/conversationStore.js')
  })
  beforeEach(() => {
    store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'conv-store-')), 'conversations.json')
    storeMod.__setStoreFileForTests(store)
    // A fake ~/.claude/projects with one surviving transcript.
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-home-'))
    fs.mkdirSync(path.join(home, '.claude', 'projects', 'C--Projects-SampleApp'), { recursive: true })
    fs.writeFileSync(path.join(home, '.claude', 'projects', 'C--Projects-SampleApp', 'conv-live.jsonl'), '{}\n')
    process.env.USERPROFILE_BACKUP = process.env.USERPROFILE
    process.env.USERPROFILE = home
  })
  afterEach(() => {
    storeMod.__setStoreFileForTests(null)
    process.env.USERPROFILE = process.env.USERPROFILE_BACKUP
  })

  const lockedSession = (overrides = {}) => ({
    id: 's1', working_dir: folder, project_id: 'sample-app-locked', model: null, effort: null, chrome: false,
    launchOpts: { skipPermissions: false, allowContinue: false, cliArgs: [] }, ...overrides
  })

  test('the store round-trips and survives a "restart" (it is on disk)', () => {
    storeMod.setConversationId('sample-app-locked', 'conv-live')
    // A fresh read from the file is what a restarted server would see.
    expect(JSON.parse(fs.readFileSync(store, 'utf-8'))['sample-app-locked'].conversationId).toBe('conv-live')
    expect(storeMod.getConversationId('sample-app-locked')).toBe('conv-live')
  })

  test('Resume reopens the saved conversation by exact id', () => {
    storeMod.setConversationId('sample-app-locked', 'conv-live')
    const m = new DirectCliSessionManager()
    // The resumeId handed to _buildCliArgs is argument index 5.
    m._findClaudeCli = () => 'claude'
    let given = null
    m._buildCliArgs = (...a) => { given = a; throw new Error('stop') }
    try { m._launchProcess(lockedSession(), null, 'resume') } catch { /* expected */ }
    expect(given[5]).toBe('conv-live')
  })

  test('with no saved conversation (the very first launch) it starts fresh', () => {
    const m = new DirectCliSessionManager()
    m._findClaudeCli = () => 'claude'
    let given = null
    m._buildCliArgs = (...a) => { given = a; throw new Error('stop') }
    try { m._launchProcess(lockedSession(), null, 'resume') } catch { /* expected */ }
    expect(given[5]).toBeNull()
  })

  test("a saved conversation Claude says is gone is forgotten, and never re-adopted", () => {
    // Measured: Claude prints "No conversation found with session ID: <id>" and
    // exits 1, and its error result CARRIES that id. Adopting it would save it
    // again and make every following message fail the same way.
    storeMod.setConversationId('sample-app-locked', 'conv-pruned')
    const m = new DirectCliSessionManager()
    const session = lockedSession({ _resumedFromSaved: 'conv-pruned' })

    m._forgetMissingConversation(session, 'No conversation found with session ID: conv-pruned')

    expect(storeMod.getConversationId('sample-app-locked')).toBeNull()
    expect(session._resumeFailedId).toBe('conv-pruned')
    expect(session._resumedFromSaved).toBeNull()
  })

  test('the same message about some OTHER id does not touch the saved one', () => {
    storeMod.setConversationId('sample-app-locked', 'conv-live')
    const m = new DirectCliSessionManager()
    const session = lockedSession({ _resumedFromSaved: 'conv-live' })
    m._forgetMissingConversation(session, 'No conversation found with session ID: something-else')
    expect(storeMod.getConversationId('sample-app-locked')).toBe('conv-live')
  })

  test('an explicit id (crash relaunch of a known conversation) wins over the saved one', () => {
    storeMod.setConversationId('sample-app-locked', 'conv-live')
    const m = new DirectCliSessionManager()
    m._findClaudeCli = () => 'claude'
    let given = null
    m._buildCliArgs = (...a) => { given = a; throw new Error('stop') }
    try { m._launchProcess(lockedSession(), null, 'resume', 'conv-crashed') } catch { /* expected */ }
    expect(given[5]).toBe('conv-crashed')
  })

  test('New never resumes, even with a saved conversation', () => {
    storeMod.setConversationId('sample-app-locked', 'conv-live')
    const m = new DirectCliSessionManager()
    m._findClaudeCli = () => 'claude'
    let given = null
    m._buildCliArgs = (...a) => { given = a; throw new Error('stop') }
    try { m._launchProcess(lockedSession(), null, 'new') } catch { /* expected */ }
    expect(given[5]).toBeNull()
  })

  test('an ordinary project never reads the store — it keeps --continue as before', () => {
    storeMod.setConversationId('ordinary', 'conv-live')
    const m = new DirectCliSessionManager()
    m._findClaudeCli = () => 'claude'
    let given = null
    m._buildCliArgs = (...a) => { given = a; throw new Error('stop') }
    try {
      m._launchProcess(lockedSession({ project_id: 'ordinary', launchOpts: {} }), null, 'resume')
    } catch { /* expected */ }
    expect(given[5]).toBeNull()   // no --resume; _buildCliArgs then uses --continue
  })
})
