/**
 * DirectCliSessionManager - Manages Claude Code CLI sessions via direct subprocess
 *
 * This is the Node.js session manager that spawns the system `claude` CLI directly,
 * reads stdout line-by-line for stream-json events, and writes to stdin for
 * multi-turn input.
 *
 * NO SDK dependency. NO Python dependency. Just subprocess I/O.
 *
 * The raw stream-json events from the CLI are forwarded as-is so the frontend
 * normalizer handles them without any changes.
 *
 * Events Emitted:
 * - 'session-started': { session_id, working_dir, pid, project_id, model, effort }
 * - 'session-output': { session_id, event }
 * - 'session-error': { session_id, error, type }
 * - 'session-ended': { session_id, project_id, exit_code, signal, completed_at | stopped_at }
 * - 'session-restarted': { session_id, mode, restarted_at }
 */

import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import { spawnCli, killTree } from '../lib/platform.js'
import fs from 'fs'
import path from 'path'
import readline from 'readline'
import { ultracodeSettingsPath } from './ultracodeSettings.js'
import { getConversationId, setConversationId, clearConversationId } from './conversationStore.js'
import { createMachine } from '../../shared/lifecycle/machine.js'
import { capKept, clearKept, historyPage } from '../lib/historyCap.js'
import { messagesOfEvent } from '../../shared/utils/messageNormalizer.js'
import { assertNotRunningOnSibling } from '../lib/siblingGuard.js'
import { claimFolder, releaseFolder } from '../lib/folderClaims.js'
import { issuePass, deliverPass, LAUNCH as PASS_LAUNCH } from '../lib/sessionPass.js'
import { CONTEXT_200K_SUFFIX, splitContextSuffix } from '../../shared/config/modelContext.js'

// Machine state → externally visible legacy status string (getActiveSessions /
// get-sessions-by-workdir vocabulary is pinned: starting|running|stopping|
// completed|error).
const LEGACY_STATUS = {
  starting: 'starting',
  running: 'running',
  stopping: 'stopping',
  crashed: 'completed', // parked for same-id auto-restart (was needsRestart flag)
  draining: 'completed', // ended, 5s read grace before deletion (was bare timer)
  ended: 'completed'
}

/**
 * Wall-clock label for a crash, e.g. "9:37 AM on September 21". Server-local
 * time: Clarity runs on the user's own machine. The date is included because a
 * parked crash can be replayed days later.
 */
export function formatCrashTime(date) {
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const day = date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })
  return `${time} on ${day}`
}

/**
 * The Claude program a session is started with - THE one lookup (sessions, and
 * GET /api/agents/in-use, which the agents' updater reads so it updates exactly
 * this copy). CLAUDE_CMD_PATH overrides everything (also used by tests).
 */
export function findClaudeCli(env = process.env) {
  if (env.CLAUDE_CMD_PATH) return env.CLAUDE_CMD_PATH
  if (process.platform === 'win32') {
    const paths = [
      path.join(env.USERPROFILE || '', '.local', 'bin', 'claude.exe'),
      path.join(env.LOCALAPPDATA || '', 'bin', 'claude.exe'),
      path.join(env.APPDATA || '', 'npm', 'claude.cmd'),
    ]
    for (const p of paths) {
      if (fs.existsSync(p)) return p
    }
    return path.join(env.APPDATA || '', 'npm', 'claude.cmd')
  }
  return 'claude'
}

class DirectCliSessionManager extends EventEmitter {
  /**
   * @param {Object} [options] - test seams (011 §5): timings + process spawner.
   * @param {number} [options.drainMs=5000] - post-exit read grace before deletion
   * @param {number} [options.exitWaitMs=5000] - stop ladder: wait after closing stdin
   * @param {number} [options.sigtermWaitMs=3000] - stop ladder: wait after SIGTERM
   * @param {number} [options.killWaitMs=2000] - stop ladder: wait after tree-kill
   * @param {number} [options.restartWaitMs=2000] - restart: wait after closing stdin
   * @param {Function} [options.spawnFn] - child_process.spawn replacement
   */
  constructor(options = {}) {
    super()
    this.sessions = {}
    // What a session keeps to show a page that joins: lib/historyCap.js.
    this.drainMs = options.drainMs ?? 5000
    this.exitWaitMs = options.exitWaitMs ?? 5000
    this.sigtermWaitMs = options.sigtermWaitMs ?? 3000
    this.killWaitMs = options.killWaitMs ?? 2000
    this.restartWaitMs = options.restartWaitMs ?? 2000
    this._spawn = options.spawnFn || spawnCli
  }

  /**
   * Per-session lifecycle machine (011 §3.3) — the SINGLE writer of lifecycle
   * state. Replaces the status string + exitRequested + needsRestart shadow
   * flags (~40 implicit combinations → 6 states). Events:
   *   SPAWN_OK / SPAWN_FAIL - launch outcome
   *   EXIT_CRASH            - recoverable crash (park for same-id relaunch)
   *   EXIT_DRAIN            - clean/non-recoverable exit (5s read grace)
   *   STOP                  - stopSession/restartSession (an EXIT received in
   *                           'stopping' is by definition intentional)
   *   EXIT / KILL_FAILED    - observed stop outcome (honest facts, BUG-B1 fix)
   *   DRAIN_TIMEOUT         - read-grace elapsed
   */
  _createMachine(session) {
    return createMachine({
      name: `directcli:${session.id}`,
      initial: 'starting',
      onIllegal: (name, state, event) =>
        console.warn(`[DirectCli] [${session.id}] ignored illegal lifecycle event ${event} in state ${state}`),
      states: {
        starting: {
          SPAWN_OK: 'running',
          SPAWN_FAIL: 'ended',
          STOP: 'stopping'
        },
        running: {
          EXIT_CRASH: 'crashed',
          EXIT_DRAIN: 'draining',
          STOP: 'stopping'
        },
        stopping: {
          EXIT: 'ended',
          KILL_FAILED: 'ended',
          STOP: 'stopping' // idempotent double-stop
        },
        crashed: {
          // sendInput relaunches the SAME session id: a successful respawn
          // returns straight to running (staying in 'crashed' on a failed
          // spawn keeps the retry-on-next-input contract).
          SPAWN_OK: 'running',
          STOP: 'ended'
        },
        draining: {
          DRAIN_TIMEOUT: 'ended',
          STOP: 'ended',
          $enter: (ctx) => this._onDrainEnter(session, ctx || {})
        },
        ended: {
          // Idempotent self-loops for late/duplicate terminal events.
          STOP: 'ended',
          EXIT: 'ended',
          KILL_FAILED: 'ended',
          EXIT_CRASH: 'ended',
          EXIT_DRAIN: 'ended',
          DRAIN_TIMEOUT: 'ended',
          $enter: (ctx) => this._onEndedEnter(session, ctx || {})
        }
      }
    })
  }

  /**
   * draining-entry: announce the REAL exit facts, then hold the session for
   * a read grace so clients can fetch final messages before deletion.
   */
  _onDrainEnter(session, ctx) {
    releaseFolder(session.id) // the agent has exited: another server may run the folder
    session._endedEmitted = true // exactly one session-ended per generation
    this.emit('session-ended', {
      session_id: session.id,
      project_id: session.project_id,
      exit_code: ctx.exit_code,
      signal: ctx.signal,
      completed_at: new Date()
    })
    session._drainTimer = setTimeout(() => {
      session.machine.send('DRAIN_TIMEOUT')
    }, this.drainMs)
    if (typeof session._drainTimer.unref === 'function') session._drainTimer.unref()
  }

  /**
   * ended-entry — the ONE teardown home (invariant 1: ended ⇒ deregistered).
   * HONEST STOP (2026-07-15, BUG-B1 / 009 M3): the emitted exit facts are the
   * observed EXIT (or explicit nulls after a reported kill failure) — never
   * the fabricated exitCode:0/SIGTERM the old stopSession invented.
   */
  _onEndedEnter(session, ctx) {
    if (session._drainTimer) {
      clearTimeout(session._drainTimer)
      session._drainTimer = null
    }
    delete this.sessions[session.id]
    releaseFolder(session.id)
    if (session._endedEmitted || ctx.emitEnded === false) return
    session._endedEmitted = true
    this.emit('session-ended', {
      session_id: session.id,
      project_id: session.project_id,
      exit_code: ctx.exit_code !== undefined ? ctx.exit_code : null,
      signal: ctx.signal !== undefined ? ctx.signal : null,
      stopped_at: new Date()
    })
  }

  /**
   * Find the system claude CLI path.
   * CLAUDE_CMD_PATH overrides everything (also used by tests to point at a fake CLI).
   */
  _findClaudeCli() {
    return findClaudeCli()
  }

  /**
   * A TURN STARTS OR ENDS - the one place (2026-10-29). The app used to GUESS
   * "working" after a refresh from the last message replayed: anything after a
   * turn's result (session_title_changed, a sub-agent notice) read as "still
   * working", and nothing ever cleared it. The server knows: a turn runs from
   * its input to its result, or to the process exiting. Every change is
   * announced ('session-working'), and every replay carries the state.
   */
  _setTurn(session, working) {
    const was = !!session.turnStartedAt
    session.turnStartedAt = working ? (session.turnStartedAt || new Date()) : null
    if (was !== working) {
      this.emit('session-working', { session_id: session.id, project_id: session.project_id, working, since: working ? session.turnStartedAt.toISOString() : null })
    }
  }

  /** A model id in the words the app uses ("Opus 5.5 1M"); server.js wires the catalog in. */
  describeModel(id) {
    return id || null
  }

  /** Is this session in the middle of a turn? */
  isWorking(sessionId) {
    return !!this.sessions[sessionId]?.turnStartedAt
  }

  /**
   * THE BACKGROUND TASKS STILL RUNNING (Brett, 2026-11-11: "I have sub agents running
   * but a status message came back as completed - the system looks ready"). The
   * turn's `result` arrives while a background sub-agent is still working (measured
   * with the real CLI: result at 12 s, the agent finished at 49 s), so "no turn
   * running" does not mean "nothing running". The CLI says what is live, with
   * system/background_tasks_changed: the FULL set after every change, to be
   * replaced, never added to - so a missed finish cannot leave a task stuck.
   * A task with a subagent_type is a sub-agent; anything else (a background shell
   * command) is a task. A resumed sub-agent a tool call is waiting on (`awaited`)
   * is part of that call's own turn, so it is not counted. Emits 'session-tasks'.
   */
  _setBackgroundTasks(session, tasks) {
    const list = (Array.isArray(tasks) ? tasks : [])
      .filter(t => t && t.task_id && !t.awaited)
      .map(t => ({
        id: String(t.task_id),
        kind: t.subagent_type && t.subagent_type !== 'main-session' ? 'agent' : 'task',
        description: t.description || '',
        agent_type: t.subagent_type || null
      }))
    const sig = JSON.stringify(list)
    if (sig === session._tasksSig) return
    session._tasksSig = sig
    session.backgroundTasks = list
    this.emit('session-tasks', this.getBackgroundTasks(session.id))
  }

  /** { sessionId, project_id, agents, others, tasks } for a session; empty when it has none. */
  getBackgroundTasks(sessionId) {
    const session = this.sessions[sessionId]
    const tasks = session?.backgroundTasks || []
    return {
      session_id: sessionId,
      project_id: session?.project_id,
      agents: tasks.filter(t => t.kind === 'agent').length,
      others: tasks.filter(t => t.kind !== 'agent').length,
      tasks
    }
  }

  _isDirEmpty(dir) {
    try {
      return fs.readdirSync(dir).length === 0
    } catch {
      return true   // unreadable / missing → treat as empty, skip --continue
    }
  }

  /**
   * Build the CLI args array
   */
  /**
   * @param {object} [launchOpts] per-project launch settings (2026-10-17, the
   *   locked SampleApp session). Every default reproduces the launch line that
   *   existed before, so a project naming none of these is unchanged.
   * @param {boolean} [launchOpts.skipPermissions=true] false → no
   *   --dangerously-skip-permissions. A locked profile disables bypass mode, and
   *   Claude Code REFUSES to start when given the flag anyway.
   * @param {boolean} [launchOpts.allowContinue=true] false → never --continue.
   *   For a project sharing a folder with another, "the most recent conversation
   *   here" can be someone else's — for the locked session, the UNLOCKED one.
   * @param {string[]} [launchOpts.cliArgs] extra flags appended last, in order,
   *   one array item per argument (each is passed as exactly one, lib/platform.js).
   */
  _buildCliArgs(workingDir, mode, model, chrome, effort, resumeId = null, launchOpts = {}) {
    const opts = launchOpts || {}   // a default parameter does not cover null
    const skipPermissions = opts.skipPermissions !== false
    const allowContinue = opts.allowContinue !== false
    const cliArgs = Array.isArray(opts.cliArgs) ? opts.cliArgs : []
    const args = []

    // Crash relaunch of a KNOWN conversation: resume that exact conversation.
    // --continue means "the most recent conversation in this folder", which is
    // whatever another session in the same project touched last — relaunching a
    // crashed session with it attached a SECOND claude process to a live
    // session's conversation (2026-09-21, SampleApp PIDs 11512 + 26096).
    if (resumeId) {
      args.push('--resume', resumeId)
    } else if (mode === 'resume' && allowContinue && !this._isDirEmpty(workingDir)) {
      // --continue if resuming, but skip it if the working directory is empty —
      // a brand-new/empty project has nothing to continue and the CLI would fail.
      //
      // Also skipped when the project forbids it. That covers CRASH RELAUNCH
      // too: it calls this with mode 'resume', and when the conversation id is
      // unknown it used to fall back to --continue. A locked session in that
      // situation now starts fresh instead of attaching to whatever conversation
      // in the shared folder was touched last.
      args.push('--continue')
    }

    if (chrome) {
      args.push('--chrome')
    }

    // NO MODEL WRITTEN IN HERE (2026-10-30). This used to fall back to a model
    // id in the code, which the catalog had long since moved past - so a session
    // could run one model while the app showed another. The server resolves the
    // model (resolveLaunchParams: the project's saved one, else this server's
    // default); without one, the CLI's own default is used and the init event
    // says which, rather than this pretending to know.
    const effectiveModel = model || null

    // `default` is Claude Code's own name for "whatever I default to" in the
    // list it gives (lib/modelCatalog/liveQuery.js): it is run by sending no
    // --model at all.
    //
    // THE 200K CHOICE of a model that is 1M on its own (shared/config/modelContext.js)
    // is that model with CLAUDE_CODE_DISABLE_1M_CONTEXT=1 and
    // CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000 in THIS session's environment, never
    // the server's: for some models Claude Code does not enforce the first alone
    // (live-models review 2, H-1). A `[1m]` choice is Claude Code's own id and goes as it is.
    const { base, suffix } = splitContextSuffix(effectiveModel)
    const without1m = suffix === CONTEXT_200K_SUFFIX
    const cliModel = without1m ? base : effectiveModel
    if (cliModel && cliModel !== 'default') args.push('--model', cliModel)
    if (skipPermissions) args.push('--dangerously-skip-permissions')
    args.push(
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose'
    )

    // Effort handling:
    //  - 'ultracode' is a Claude Code SETTING (xhigh + dynamic workflows), enabled via
    //    --settings {"ultracode":true}, NOT --effort. Only valid on xhigh-capable models.
    //  - low..max map to --effort.
    //  - default/null → no flag (let the model use its own default; Opus 4.8 = high).
    let effectiveEffort = null
    if (effort === 'ultracode') {
      args.push('--settings', ultracodeSettingsPath())
      effectiveEffort = 'ultracode'
    } else if (['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) {
      effectiveEffort = effort
      args.push('--effort', effectiveEffort)
    }

    // LAST, and in order — so a project's own flags are never reinterpreted by
    // anything Clarity adds after them.
    args.push(...cliArgs)

    return { args, effectiveModel, effectiveEffort, env: without1m ? { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' } : {} }
  }

  /**
   * Format a stream-json stdin message
   */
  _formatStdinMessage(sessionId, content) {
    // Content can be a string or array of content blocks (for images)
    return JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content
      },
      session_id: sessionId,
      parent_tool_use_id: null
    }) + '\n'
  }

  /**
   * CONTEXT USED, for the status bar: the size of each main-agent request
   * (input + cache tokens of the reply), and the model's context window from the
   * turn's result. Kept on the session (so a joining client gets the last known
   * value) and emitted as 'session-usage' { sessionId, project_id, used, size, at }
   * - the same shape the ACP agents send.
   */
  _noteUsage(session, event) {
    if (!event || typeof event !== 'object') return
    if (event.type === 'system' && event.subtype === 'init' && event.model) session._liveModel = event.model
    let next = null
    if (event.type === 'assistant' && !event.parent_tool_use_id && event.message?.usage) {
      const u = event.message.usage
      const used = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0)
      if (used > 0 && used !== session.usage?.used) next = { ...session.usage, used }
    } else if (event.type === 'result' && event.modelUsage && typeof event.modelUsage === 'object') {
      const windows = Object.entries(event.modelUsage)
      const own = windows.find(([model]) => model === session._liveModel)
      const size = own?.[1]?.contextWindow || Math.max(0, ...windows.map(([, m]) => m?.contextWindow || 0))
      if (size > 0 && size !== session.usage?.size) next = { ...session.usage, size }
    }
    if (!next) return
    // Until a turn's result names the window, a model launched at a chosen size
    // ("[1m]", "[200k]") is known to have it - so the bar shows from the first reply.
    if (next.size == null) next.size = splitContextSuffix(session.model).size
    session.usage = { used: next.used ?? null, size: next.size ?? null, at: new Date().toISOString() }
    this.emit('session-usage', { session_id: session.id, project_id: session.project_id, ...session.usage })
  }

  /**
   * Push an event into the session buffer (bounded) and emit it to listeners.
   */
  _bufferAndEmit(session, event) {
    session.buffer.push(event)
    capKept(session, 'buffer')
    this.emit('session-output', { session_id: session.id, event })
  }

  /**
   * Flush any accumulated tool-progress count as a single summary event.
   *
   * Raw tool_progress events often arrive without description/content/tool_name,
   * so the frontend normalizer would fall back to a bare "Working..." string and
   * render one row per event — a lot of noise, and (critically for a screen-reader
   * app) a lot of live-region chatter. Batching produces one meaningful summary
   * per turn, e.g. "Working... 3 tool operations completed (last: Read)".
   */
  _flushProgressSummary(session) {
    const count = session._progressCount || 0
    if (count === 0) return
    const lastTool = session._lastToolName
    const summaryEvent = {
      type: 'system',
      subtype: 'progress_summary',
      content: `Working... ${count} tool ${count === 1 ? 'operation' : 'operations'} completed${lastTool ? ` (last: ${lastTool})` : ''}`,
      session_id: session.id,
      project_id: session.project_id,
      timestamp: new Date().toISOString()
    }
    this._bufferAndEmit(session, summaryEvent)
    session._progressCount = 0
    session._lastToolName = null
  }

  /**
   * Wait up to `ms` for a process to exit. Resolves true if it exited, false on timeout.
   */
  _waitForExit(proc, ms) {
    return new Promise((resolve) => {
      if (proc.exitCode !== null || proc.signalCode !== null) return resolve(true)
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) { settled = true; resolve(false) }
      }, ms)
      proc.once('exit', () => {
        if (!settled) { settled = true; clearTimeout(timer); resolve(true) }
      })
    })
  }

  /**
   * Forcibly kill a process AND its children. On Windows proc.pid is the cmd.exe
   * that runs claude.cmd, so a plain kill would orphan the real `claude` process
   * and its tool subprocesses (lib/platform.js killTree).
   */
  _killProcessTree(proc) {
    killTree(proc, 'SIGKILL')
  }

  /**
   * The saved conversation no longer exists — Claude says so, in these words:
   *   "No conversation found with session ID: <id>"
   * (measured: it prints that and exits 1, with an error result that CARRIES the
   * missing id). Transcripts are pruned by age, so this is expected eventually.
   *
   * Forget the saved id, and refuse to adopt the missing one as this session's
   * conversation. Otherwise the error result's session_id would be taken as the
   * conversation, saved again, and used by the crash relaunch on the next
   * message — failing identically every time until the user pressed New.
   */
  _forgetMissingConversation(session, text) {
    const missing = /No conversation found with session ID:\s*(\S+)/.exec(String(text || ''))?.[1]
    if (!missing || missing !== session._resumedFromSaved) return
    console.warn(`[DirectCli] ${session.project_id}: saved conversation ${missing} no longer exists — forgetting it; the next message starts fresh`)
    clearConversationId(session.project_id)
    session._resumeFailedId = missing
    session._resumedFromSaved = null
  }

  /**
   * Spawn the CLI process for a session and wire up its stdout/stderr/exit
   * handlers. Shared by initial start and by crash auto-restart so both paths
   * behave identically and keep the same sessionId.
   */
  _launchProcess(session, prompt, mode, resumeId = null) {
    const sessionId = session.id
    const claudeCmd = this._findClaudeCli()

    // RESUME BY THE PROJECT'S OWN CONVERSATION, never by recency.
    //
    // A project with continue:false may not use --continue — it shares a folder,
    // and "most recent conversation here" can belong to the other project. It
    // resumes its OWN last conversation by exact id instead. An explicit id
    // (crash relaunch of a known conversation) always wins; with none, the saved
    // one is used; with no saved one — the very first launch — it starts fresh.
    let effectiveResumeId = resumeId
    session._resumedFromSaved = null
    if (!effectiveResumeId && mode === 'resume' && session.launchOpts?.allowContinue === false) {
      const saved = getConversationId(session.project_id)
      if (saved) {
        // Whether it still exists is CLAUDE'S answer to give, not ours. An
        // earlier version looked for the transcript file on disk and was wrong:
        // Claude Code keeps its folder somewhere other than this process's home
        // on this machine, so every saved conversation looked deleted and every
        // Resume started fresh. If it really is gone, Claude says so — see
        // _forgetMissingConversation below.
        effectiveResumeId = saved
        session._resumedFromSaved = saved
        console.log(`[DirectCli] ${session.project_id}: resuming its own conversation ${saved}`)
      } else {
        console.log(`[DirectCli] ${session.project_id}: no saved conversation yet — starting fresh`)
      }
    }

    const { args, effectiveModel, effectiveEffort, env: launchEnv } = this._buildCliArgs(
      session.working_dir, mode, session.model, session.chrome, session.effort, effectiveResumeId,
      session.launchOpts
    )

    console.log(`[DirectCli] Launching CLI for session ${sessionId} (project '${session.project_id}', mode ${mode})`)
    console.log(`[DirectCli] CLI: ${claudeCmd}`)
    console.log(`[DirectCli] Args: ${args.join(' ')}`)
    if (Object.keys(launchEnv).length) console.log(`[DirectCli] Env: ${Object.entries(launchEnv).map(([k, v]) => `${k}=${v}`).join(' ')}`)

    // The CLI's environment. AN API KEY THAT IS SET IS USED (Brett, 2026-11-13: API
    // keys are allowed for every agent). With ANTHROPIC_API_KEY in .env, Claude Code
    // bills that key per token; without it, Claude Code uses its own login. It used
    // to be stripped because the server once kept a key for a proxy that is gone.
    // Drop CLAUDECODE to avoid "cannot launch inside another Claude Code session".
    const cleanEnv = { ...process.env, ...launchEnv }
    delete cleanEnv.CLAUDECODE

    // A PASS, when Clarity to Clarity control is on (lib/sessionPass.js): an extra
    // pipe only this process holds, and a cmd.exe in front so claude.exe leaves
    // it inheritable for its tools. Never in the environment or the arguments.
    const pass = issuePass({ session_id: sessionId, project_id: session.project_id })
    const proc = this._spawn(claudeCmd, args, {
      cwd: session.working_dir,
      env: cleanEnv,
      stdio: pass ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(pass ? PASS_LAUNCH : {})
      // spawnCli (lib/platform.js) starts the .cmd shim with every argument quoted.
    })
    deliverPass(proc, pass)

    // Reset per-launch state
    session.process = proc
    session.model = effectiveModel
    session.effort = effectiveEffort
    session._spawnError = false
    session._stderrBuffer = ''
    session._progressCount = 0
    session._lastToolName = null
    // starting → running (initial start) or crashed → running (same-id relaunch)
    session.machine.send('SPAWN_OK')

    console.log(`[DirectCli] Process spawned with PID: ${proc.pid}`)

    // stdin 'error' (EPIPE when the CLI dies mid-write) must have a listener — an
    // unhandled stream 'error' throws and would crash the whole server. The process
    // 'exit' handler owns cleanup; this only prevents the crash and logs.
    proc.stdin.on('error', (err) => {
      console.warn(`[DirectCli] stdin write failed for session ${sessionId}: ${err.message}`)
    })

    // Read stdout line-by-line — each line is a JSON event
    const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity })
    session._rl = rl

    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return

      let event
      try {
        event = JSON.parse(trimmed)
      } catch {
        // Non-JSON line from CLI (startup messages, etc.) — log but don't crash
        console.log(`[DirectCli] [${sessionId}] non-JSON stdout: ${trimmed.substring(0, 200)}`)
        this._forgetMissingConversation(session, trimmed)
        return
      }

      // Batch tool_progress / task_progress events — accumulate a count and don't
      // forward individually. Flush ONLY at turn end (the 'result' event) so each
      // turn gets at most one summary row instead of N small ones.
      // EXCEPT task_notification: it is how a (background) subagent reports it
      // FINISHED, and it carries the agent's answer as `summary` — the line a
      // screen-reader user needs to hear. Swallowing it here (2026-09-21) was why
      // subagent results were never spoken.
      // The live background tasks: kept and announced, never shown as a row.
      if (event.type === 'system' && event.subtype === 'background_tasks_changed') {
        this._setBackgroundTasks(session, event.tasks)
        return
      }

      const isProgress = event.type === 'tool_progress'
        || event.type === 'task_progress'
        || event.type === 'task_started'
        || (event.type === 'system' && typeof event.subtype === 'string' &&
            event.subtype.startsWith('task_') && event.subtype !== 'task_notification')

      if (isProgress) {
        session._progressCount = (session._progressCount || 0) + 1
        const name = event.tool_name || event.last_tool_name || event.name
        if (name) session._lastToolName = name
        return
      }

      // The CLI's acknowledgement of a control request (interrupt). A protocol
      // ack, not conversation: never forwarded, or it would reach the client as
      // an unrecognised event.
      if (event.type === 'control_response') {
        console.log(`[DirectCli] [${sessionId}] control_response: ${JSON.stringify(event.response || {}).slice(0, 200)}`)
        return
      }

      // The turn an interrupt stopped ends with an error-shaped result
      // (error_during_execution). Tag it so clients say "Stopped", not "error".
      if (event.type === 'result' && session._interruptPending) {
        session._interruptPending = false
        if (event.is_error || event.subtype === 'error_during_execution') event.interrupted = true
      }

      // Learn which Claude CONVERSATION this process is on (the CLI's own
      // session_id — distinct from our Clarity session id). A crash relaunch
      // resumes exactly this conversation, and it is how we detect two
      // Clarity sessions driving one conversation.
      if (typeof event.session_id === 'string' && event.session_id &&
          event.session_id !== session._resumeFailedId &&   // never adopt a conversation Claude just said is gone
          (event.type === 'system' && event.subtype === 'init' || !session.claude_session_id)) {
        if (session.claude_session_id !== event.session_id) {
          session.claude_session_id = event.session_id
          this._retireCrashedTwins(session)
          // A project that may not use --continue remembers ITS OWN conversation
          // instead, so its next Resume can reopen exactly this one — even after a
          // Clarity restart. See conversationStore.js.
          if (session.launchOpts?.allowContinue === false) {
            setConversationId(session.project_id, event.session_id)
          }
        }
      }

      // A TURN THE CLI STARTS BY ITSELF: when a background sub-agent finishes, the CLI
      // runs a turn to take in its answer, with no prompt from us (measured: a result
      // at 12 s, then init at 49 s and another result at 52 s). It says init when a
      // turn begins - and says nothing before the first prompt - so init is the start
      // of a turn. A no-op when a prompt already started it.
      if (event.type === 'system' && event.subtype === 'init') this._setTurn(session, true)

      // Flush the per-turn progress summary at end of turn.
      if (event.type === 'result') {
        this._flushProgressSummary(session)
        this._setTurn(session, false)
      }

      // Tag project_id onto each event so
      // multi-project clients can route events without extra bookkeeping.
      if (event && typeof event === 'object' && event.project_id == null) {
        event.project_id = session.project_id
      }

      // The start says which model at which effort (2026-10-29): Claude's init
      // names a model id; the catalog's name and the session's effort go with it.
      if (event.type === 'system' && event.subtype === 'init') {
        event.clarity_model_name = this.describeModel(event.model || session.model)
        if (session.effort) event.clarity_effort = session.effort
      }

      // ONE "COMPACTING" PER COMPACTION (Brett, 2026-10-30: four "Compacting
      // conversation..." for one compaction). Claude repeats its compacting
      // status while it works - one project's history held four, then one
      // compact_boundary. The first is passed on; repeats are dropped until the
      // compaction ends (its boundary, or the turn's result).
      if (event.type === 'system' && event.subtype === 'status' && event.status === 'compacting') {
        if (session._compacting) return
        session._compacting = true
      } else if (event.type === 'system' && event.subtype === 'compact_boundary' || event.type === 'result') {
        session._compacting = false
      }

      this._noteUsage(session, event)
      this._bufferAndEmit(session, event)
    })

    // Collect stderr for error reporting
    proc.stderr.on('data', (data) => {
      const text = data.toString()
      session._stderrBuffer += text
      if (session._stderrBuffer.length > 10000) {
        session._stderrBuffer = session._stderrBuffer.slice(-5000)
      }
      console.error(`[DirectCli] [${sessionId}] stderr: ${text.trim()}`)
      this._forgetMissingConversation(session, text)
    })

    proc.on('exit', (code, signal) => {
      console.log(`[DirectCli] Process ${proc.pid} exited: code=${code}, signal=${signal}`)

      // EPOCH GUARD (formalized, 011 inv4): this handler is bound to ITS proc —
      // an exit from a previous launch generation (crash relaunch, restart)
      // must never mutate the session's current generation.
      const current = this.sessions[sessionId]
      if (!current || current.process !== proc) {
        return
      }

      // Flush any progress accumulated before the process died.
      this._flushProgressSummary(current)
      current._lastExit = { code, signal }
      this._setTurn(current, false)
      this._setBackgroundTasks(current, [])   // nothing runs for a process that is gone

      // Intentional stop/restart — an EXIT in 'stopping' completes the stop;
      // ended-entry emits the observed facts exactly once (BUG-B1 fix).
      if (current.machine.state === 'stopping') {
        current.machine.send('EXIT', { exit_code: code, signal })
        return
      }

      const stderrStr = (current._stderrBuffer || '').trim()
      const crashed = code !== 0 && code !== null

      if (crashed) {
        const isApiError = /\bapi\b|rate limit/i.test(stderrStr)
        const isPermissionError = /permission/i.test(stderrStr)

        // Recoverable crash: the CLI died but it isn't an API/permission problem and
        // we still know the project + working dir. Park in 'crashed' for auto-restart
        // on next input instead of tearing the session down.
        if (current.project_id && current.working_dir && !isApiError && !isPermissionError) {
          console.log(`[DirectCli] [${sessionId}] recoverable crash — marking for restart on next input`)
          current.machine.send('EXIT_CRASH')
          current.process = null

          // STALE-CRASH FIX (2026-09-21): every crash message carries WHEN it
          // happened. A parked crash is replayed to every client that joins
          // later (reconnect after sleep, a second machine); without a time a
          // screen-reader user cannot tell an hours-old crash from a new one.
          const crashedAt = new Date()
          current.crashed_at = crashedAt
          const when = formatCrashTime(crashedAt)

          this._bufferAndEmit(current, {
            type: 'system',
            subtype: 'crash_detected',
            content: `Session crashed at ${when}. Will auto-restart on next message.`,
            crashed_at: crashedAt.toISOString(),
            session_id: sessionId,
            project_id: current.project_id,
            timestamp: crashedAt.toISOString()
          })
          this._bufferAndEmit(current, {
            type: 'error',
            content: `Claude Code crashed at ${when} (exit code ${code}). Session will auto-restart on next message.`,
            recoverable: true,
            crashed_at: crashedAt.toISOString(),
            session_id: sessionId,
            project_id: current.project_id,
            timestamp: crashedAt.toISOString()
          })
          this.emit('session-error', {
            session_id: sessionId,
            error: `Claude Code crashed at ${when} (exit code ${code})`,
            type: 'cli-crash',
            recoverable: true,
            crashed_at: crashedAt.toISOString(),
            project_id: current.project_id
          })
          return  // keep the session for restart — no session-ended
        }

        // Non-recoverable error — surface it, then fall through to draining.
        const errorMsg = stderrStr || `CLI exited with code ${code}`
        this._bufferAndEmit(current, {
          type: 'error',
          content: errorMsg,
          recoverable: false,
          session_id: sessionId,
          project_id: current.project_id,
          timestamp: new Date().toISOString()
        })
        this.emit('session-error', {
          session_id: sessionId,
          error: errorMsg,
          type: 'cli-exit',
          project_id: current.project_id
        })
      }

      // draining-entry emits session-ended with the REAL exit facts and holds
      // the session for the read grace before ended-entry deletes it.
      current.machine.send('EXIT_DRAIN', { exit_code: code, signal })
    })

    proc.on('error', (error) => {
      console.error(`[DirectCli] Spawn error for ${sessionId}:`, error.message)
      const current = this.sessions[sessionId]
      // Pre-machine contract preserved: a spawn 'error' reports status 'error'
      // and emits session-error, but does NOT end/deregister the session.
      if (current) current._spawnError = true

      const errorEvent = {
        type: 'error',
        content: `Failed to start CLI: ${error.message}`,
        session_id: sessionId,
        timestamp: new Date().toISOString()
      }
      if (current) this._bufferAndEmit(current, errorEvent)
      this.emit('session-error', { session_id: sessionId, error: error.message, type: 'spawn' })
    })

    // Send the prompt via stdin (initial prompt or the input that triggered a restart)
    if (prompt) {
      // A TURN IS RUNNING from here to its 'result' (or the process exiting) -
      // what GET /api/activity reports as "working" (lib/activity.js, 2026-10-28).
      this._setTurn(session, true)
      const stdinMsg = this._formatStdinMessage(sessionId, prompt)
      console.log(`[DirectCli] Sending prompt via stdin (${stdinMsg.length} bytes)`)
      try {
        proc.stdin.write(stdinMsg)
      } catch (e) {
        console.error(`[DirectCli] Failed to write initial prompt for ${sessionId}:`, e.message)
      }
    }

    return proc
  }

  /**
   * Start a new Claude Code CLI session via direct subprocess
   */
  async startSession(workingDir, prompt, mode = 'resume', project_id = 'root-session', model = null, chrome = false, effort = null, launchOpts = {}) {
    const sessionId = randomUUID()

    // Validate working directory
    if (!fs.existsSync(workingDir)) {
      const error = new Error(`Working directory does not exist: ${workingDir}`)
      this.emit('session-error', { session_id: sessionId, error: error.message, type: 'validation' })
      throw error
    }

    // Not while another Clarity server on this machine runs this folder. Every
    // Claude start comes through here - a client's start, a Restart, the restore
    // after a restart - so they are all checked: a server that does not claim folders is asked
    // (lib/siblingGuard.js), and the folder is claimed machine-wide
    // (lib/folderClaims.js) until this session ends (_onDrainEnter/_onEndedEnter).
    await assertNotRunningOnSibling(workingDir)
    claimFolder(workingDir, { session_id: sessionId, project_id })

    // Create session object. `status` is READ-ONLY — derived from the
    // lifecycle machine (its single writer); lifecycle changes go through
    // `session.machine.send()`.
    const session = {
      id: sessionId,
      working_dir: workingDir,
      project_id,
      model,
      effort,
      chrome,
      // Kept ON THE SESSION, because crash relaunch rebuilds the command line
      // from the session — so a locked session stays locked when it comes back.
      launchOpts: launchOpts || {},
      process: null,
      buffer: [],
      started_at: new Date(),
      machine: null,
      _endedEmitted: false, // session-ended emit-once guard (one per generation)
      _spawnError: false,
      _lastExit: null, // last observed { code, signal } (honest-stop source)
      claude_session_id: null, // the CLI's own conversation id (from stream-json session_id)
      crashed_at: null, // Date of the last recoverable crash (null once relaunched)
      _drainTimer: null,
      get status() { return this._spawnError ? 'error' : LEGACY_STATUS[this.machine.state] },
      // Is this a session a client should CONNECT to? (2026-08-02)
      //
      // `status` cannot answer this: crashed and draining both report 'completed'
      // while meaning opposite things. Crashed is PARKED ON PURPOSE — sendInput
      // respawns it under the same id with --continue, so it is still the user's
      // session, holding their history, waiting for their next message. Draining
      // has genuinely exited (5s read grace, then deleted) and stopping is going
      // away because the user asked it to; announcing either would show a dead
      // session as live.
      get isConnectable() {
        if (this._spawnError) return false
        const s = this.machine.state
        return s === 'starting' || s === 'running' || s === 'crashed'
      },
      clients: [],
      _stderrBuffer: ''
    }
    session.machine = this._createMachine(session)

    this.sessions[sessionId] = session

    try {
      const proc = this._launchProcess(session, prompt, mode)

      // project, model and effort ride along for the running-sessions record.
      this.emit('session-started', { session_id: sessionId, working_dir: workingDir, pid: proc.pid, project_id, model: session.model, effort: session.effort })
      console.log(`[DirectCli] Session ${sessionId} started successfully`)

      return {
        session_id: sessionId,
        pid: proc.pid,
        working_dir: workingDir,
        started_at: session.started_at
      }
    } catch (error) {
      // ended-entry deregisters; no session-ended for a session that never
      // started (the thrown error + session-error report the failure).
      session.machine.send('SPAWN_FAIL', { emitEnded: false })
      console.error(`[DirectCli] Failed to start session ${sessionId}:`, error.message)
      this.emit('session-error', { session_id: sessionId, error: error.message, type: 'spawn' })
      throw error
    }
  }

  /**
   * Send input to an active session via stdin.
   * If the session crashed and is flagged for restart, transparently respawn it
   * with --continue and use this input as the initial prompt.
   */
  sendInput(sessionId, input) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)

    // Crash auto-recovery ('crashed' state): respawn the SAME session id
    // instead of writing to a dead process.
    if (session.machine.state === 'crashed') {
      // DUPLICATE-PROCESS FIX (2026-09-21): if another live session is already
      // driving this conversation, relaunching would put a SECOND claude
      // process on it. Hand the input to the live one and retire this park.
      const twin = this._findLiveTwin(session)
      if (twin) {
        console.log(`[DirectCli] Session ${sessionId} crashed, but its conversation ${session.claude_session_id} is live in session ${twin.id} (pid ${twin.process?.pid}) — routing input there instead of relaunching`)
        this._supersede(session, twin)
        this.sendInput(twin.id, input)
        return twin.id
      }

      const resumeId = session.claude_session_id
      console.log(`[DirectCli] Session ${sessionId} needs restart — recreating with ${resumeId ? `--resume ${resumeId}` : '--continue (conversation id unknown)'}`)
      this._bufferAndEmit(session, {
        type: 'system',
        subtype: 'restarting',
        content: 'Restarting crashed session...',
        session_id: sessionId,
        project_id: session.project_id,
        timestamp: new Date().toISOString()
      })
      session.crashed_at = null
      this._launchProcess(session, input, 'resume', resumeId)
      this.emit('session-restarted', { session_id: sessionId, mode: 'resume', restarted_at: new Date() })
      return sessionId
    }

    const proc = session.process
    if (!proc || proc.exitCode !== null) {
      throw new Error(`Session process not running: ${sessionId}`)
    }

    const stdinMsg = this._formatStdinMessage(sessionId, input)
    console.log(`[DirectCli] Sending input to session ${sessionId} (${stdinMsg.length} bytes)`)
    this._setTurn(session, true)

    try {
      proc.stdin.write(stdinMsg)
    } catch (error) {
      console.error(`[DirectCli] Error writing to stdin for ${sessionId}:`, error.message)
      throw error
    }
    return sessionId
  }

  /**
   * STOP THE CURRENT TURN, KEEP THE SESSION (2026-09-28).
   *
   * The toolbar Stop used to call stopSession — ending the whole CLI process and
   * dropping the session — while its label said "Stop current response". This
   * is what that button means: the stream-json control request
   * {type:'control_request', request:{subtype:'interrupt'}}. Verified against
   * the real CLI: acknowledged at once, the running turn ends (a tool 55s from
   * finishing stopped in 0.2s) with an error_during_execution result, and the
   * SAME process answers the next message on the same conversation.
   *
   * @returns {{interrupted: boolean, reason?: string}}
   */
  interruptSession(sessionId) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    if (!this._isLive(session)) return { interrupted: false, reason: 'nothing running' }
    const request = { type: 'control_request', request_id: `interrupt-${Date.now()}`, request: { subtype: 'interrupt' } }
    try {
      session.process.stdin.write(JSON.stringify(request) + '\n')
    } catch (error) {
      console.warn(`[DirectCli] interrupt write failed for ${sessionId}: ${error.message}`)
      return { interrupted: false, reason: error.message }
    }
    session._interruptPending = true
    console.log(`[DirectCli] Interrupt sent to session ${sessionId}`)
    return { interrupted: true }
  }

  /** Has a process that can take input right now (not parked, draining or stopping). */
  _isLive(s) {
    const state = s.machine.state
    return (state === 'running' || state === 'starting') && !!s.process && s.process.exitCode === null
  }

  /**
   * The live session a crashed one must NOT be relaunched beside, or null.
   * Same conversation id first (exact duplicate). Failing that, any live
   * session in the same project: a crash relaunch must never become a second
   * agent in one working directory — the same rule start-session's
   * "resume attaches" applies (lib/socket/handlers.js).
   */
  _findLiveTwin(crashed) {
    const others = Object.values(this.sessions).filter(s => s !== crashed && this._isLive(s))
    if (crashed.claude_session_id) {
      const sameConversation = others.find(s => s.claude_session_id === crashed.claude_session_id)
      if (sameConversation) return sameConversation
    }
    return others.find(s => s.project_id === crashed.project_id) || null
  }

  /**
   * Retire a parked crash in favour of a live session: point every client in
   * the project at the live session (session-started is adopted
   * unconditionally), tell the user in words what happened, then end the
   * parked session (its session-ended is stale for clients by then).
   */
  _supersede(crashed, live) {
    const when = crashed.crashed_at ? ` (it crashed at ${formatCrashTime(crashed.crashed_at)})` : ''
    this.emit('session-started', {
      session_id: live.id,
      working_dir: live.working_dir,
      pid: live.process?.pid || null
    })
    this._bufferAndEmit(live, {
      type: 'system',
      subtype: 'session_superseded',
      content: `Switched to the running session for this project; the crashed session was closed${when}.`,
      superseded_session_id: crashed.id,
      session_id: live.id,
      project_id: live.project_id,
      timestamp: new Date().toISOString()
    })
    crashed.machine.send('STOP', {
      exit_code: crashed._lastExit ? crashed._lastExit.code : null,
      signal: crashed._lastExit ? crashed._lastExit.signal : null
    })
    if (crashed._rl) { try { crashed._rl.close() } catch { /* noop */ } }
  }

  /**
   * A live session just identified its conversation: any session PARKED on
   * that same conversation is now a stale duplicate (its history continues
   * in the live one) — retire it so it can never be relaunched beside it.
   */
  _retireCrashedTwins(live) {
    for (const s of Object.values(this.sessions)) {
      if (s !== live && s.machine.state === 'crashed' && s.claude_session_id === live.claude_session_id) {
        console.log(`[DirectCli] Session ${s.id} (crashed) shares conversation ${live.claude_session_id} with live session ${live.id} — retiring the crashed one`)
        this._supersede(s, live)
      }
    }
  }

  /**
   * Stop a running session gracefully, then forcibly if needed.
   * Ladder: close stdin → SIGTERM → process-tree kill.
   */
  async stopSession(sessionId) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)

    console.log(`[DirectCli] Stopping session ${sessionId}`)
    const project_id = session.project_id
    const machine = session.machine

    // No live process ('crashed' park / 'draining' grace): straight to ended.
    // ended-entry deregisters and emits once with the last OBSERVED exit facts
    // (draining already emitted its session-ended — never a duplicate).
    if (machine.state === 'crashed' || machine.state === 'draining') {
      machine.send('STOP', {
        exit_code: session._lastExit ? session._lastExit.code : null,
        signal: session._lastExit ? session._lastExit.signal : null
      })
      if (session._rl) { try { session._rl.close() } catch { /* noop */ } }
      session.process = null
      console.log(`[DirectCli] Session ${sessionId} cleaned up`)
      return
    }

    machine.send('STOP') // starting/running → stopping: the coming EXIT is intentional
    const proc = session.process

    try {
      if (proc && proc.exitCode === null) {
        // STEP 1: close stdin. With --input-format stream-json the CLI reads
        // one JSON message per line and exits (code 0) when its input ends.
        // It used to be sent the text "/exit", which is not JSON: the CLI
        // logged "Error parsing streaming input line (type=unknown, 5 chars)"
        // and exited with code 1.
        try { proc.stdin.end() } catch { /* stdin may already be closed */ }
        let exited = await this._waitForExit(proc, this.exitWaitMs)

        // STEP 2: SIGTERM
        if (!exited) {
          console.log(`[DirectCli] Closing stdin did not stop ${sessionId}, sending SIGTERM`)
          try { proc.kill('SIGTERM') } catch { /* gone */ }
          exited = await this._waitForExit(proc, this.sigtermWaitMs)
        }

        // STEP 3: force-kill the whole process tree
        if (!exited) {
          console.log(`[DirectCli] Force killing session ${sessionId} (process tree)`)
          this._killProcessTree(proc)
          await this._waitForExit(proc, this.killWaitMs)
        }
      }
    } catch (error) {
      console.error(`[DirectCli] Error stopping session ${sessionId}:`, error.message)
      this.emit('session-error', { session_id: sessionId, project_id, error: error.message, type: 'stop-error' })
      throw error
    } finally {
      if (session._rl) { try { session._rl.close() } catch { /* noop */ } }
      // HONEST STOP (2026-07-15, BUG-B1 / 009 M3): the exit handler normally
      // completed the stop already (EXIT in 'stopping' → ended, real facts).
      // If we're still 'stopping' here, no exit was observed:
      //  - process demonstrably dead → complete with its recorded facts;
      //  - ladder exhausted → report session-error type 'kill-failed' and
      //    STILL free the id (deregister-first; the orphan is reported, not
      //    hidden behind a fabricated exitCode:0/SIGTERM clean end).
      if (machine.state === 'stopping') {
        if (proc && proc.exitCode === null && proc.signalCode === null) {
          this.emit('session-error', {
            session_id: sessionId,
            project_id,
            error: `Failed to kill session process (pid ${proc.pid}) — it may still be running`,
            type: 'kill-failed'
          })
          machine.send('KILL_FAILED', { exit_code: null, signal: null })
        } else {
          machine.send('EXIT', {
            exit_code: proc ? proc.exitCode : null,
            signal: proc ? proc.signalCode : null
          })
        }
      }
      session.process = null
      console.log(`[DirectCli] Session ${sessionId} cleaned up`)
    }
  }

  /**
   * Restart a running session with a new prompt (explicit restart, not crash recovery).
   */
  async restartSession(sessionId, prompt, mode = 'fresh', settings = null) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)

    console.log(`[DirectCli] Restarting session ${sessionId} in ${mode} mode`)

    const { working_dir: workingDir, project_id } = session
    // The project's saved model and effort (2026-10-29), null meaning the
    // agent's own default; without them, what the session already ran.
    const effort = settings ? settings.effort : session.effort
    const effectiveModel = settings ? settings.model : session.model

    // Explicit restart keeps its pre-machine contract (SPLIT-B2 unification
    // deferred — the client pairs restart-session with session-restarted):
    // the OLD session is torn down SILENTLY — no session-ended is emitted for
    // it — and the NEW session gets a fresh id via startSession below.
    session._endedEmitted = true
    const machine = session.machine

    // Kill old process (graceful, then tree-kill fallback)
    if (session.process && session.process.exitCode === null) {
      machine.send('STOP') // the coming EXIT is intentional
      try { session.process.stdin.end() } catch { /* noop */ }   // end of input: the CLI exits
      const exited = await this._waitForExit(session.process, this.restartWaitMs)
      if (!exited) this._killProcessTree(session.process)
    }
    if (session._rl) { try { session._rl.close() } catch { /* noop */ } }
    // Settle the machine — ended-entry deregisters (emit suppressed above).
    // crashed/draining go straight to ended on STOP; starting/running pass
    // through stopping and are completed with the observed (or null) facts.
    if (machine.state !== 'ended') {
      if (machine.state !== 'stopping') machine.send('STOP')
      if (machine.state === 'stopping') {
        machine.send('EXIT', {
          exit_code: session.process ? session.process.exitCode : null,
          signal: session.process ? session.process.signalCode : null
        })
      }
    }

    // Start fresh with a new process (new sessionId)
    const result = await this.startSession(
      workingDir, prompt, mode, project_id,
      effectiveModel, false, effort, session.launchOpts
    )

    this.emit('session-restarted', {
      session_id: result.session_id,
      mode,
      restarted_at: new Date()
    })

    return result
  }

  // --- Buffer & client management (same interface as before) ---

  /**
   * A restored session's earlier conversation: what clients were shown
   * before the restart, put back at the front of its buffer so a joining client
   * is sent it (tagged as history by the join replay).
   */
  seedHistory(sessionId, events) {
    const session = this.sessions[sessionId]
    if (!session || !Array.isArray(events) || !events.length) return
    session.buffer.unshift(...events)
    capKept(session, 'buffer')
  }

  getSessionHistory(sessionId) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    return [...session.buffer]
  }

  /**
   * One page of a session's history, newest first: the entries just
   * before place `before` (none: the newest), read from the end of its buffer.
   * @returns {{ events, start, older, total }} (lib/historyCap.js historyPage)
   */
  getHistoryPage(sessionId, before, limit) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    // Each kept event is a CLI event: the rows it makes are what the page makes of it.
    // A sub-agent still running keeps its launch row on the newest page (taskreread).
    return historyPage(session.buffer, { dropped: session.history_dropped, before, limit, rowsOf: messagesOfEvent, keepRunningSubagents: true })
  }

  clearSessionHistory(sessionId) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    console.log(`[DirectCli] Clearing history for session ${sessionId}`)
    clearKept(session, 'buffer')
  }

  addEventToBuffer(sessionId, event) {
    const session = this.sessions[sessionId]
    if (!session) throw new Error(`Session not found: ${sessionId}`)
    session.buffer.push(event)
    capKept(session, 'buffer')
  }

  addClient(sessionId, clientId) {
    const session = this.sessions[sessionId]
    if (session && !session.clients.includes(clientId)) {
      session.clients.push(clientId)
    }
  }

  removeClient(sessionId, clientId) {
    const session = this.sessions[sessionId]
    if (session) {
      session.clients = session.clients.filter(id => id !== clientId)
    }
  }

  getActiveSessions() {
    return Object.values(this.sessions).map(s => ({
      id: s.id,
      working_dir: s.working_dir,
      project_id: s.project_id,
      pid: s.process?.pid || null,
      status: s.status,
      started_at: s.started_at,
      client_count: s.clients.length
    }))
  }

  getSessionsByWorkingDir(workingDir) {
    if (!workingDir) return []
    const normalizedSearch = workingDir.replace(/\\/g, '/').toLowerCase()

    return Object.values(this.sessions)
      .filter(s => s.working_dir.replace(/\\/g, '/').toLowerCase() === normalizedSearch)
      .sort((a, b) => b.started_at - a.started_at)
      .map(s => ({
        id: s.id,
        working_dir: s.working_dir,
        pid: s.process?.pid || null,
        status: s.status,
        started_at: s.started_at,
        client_count: s.clients.length
      }))
  }

  hasSession(sessionId) {
    return !!this.sessions[sessionId]
  }
}

export default DirectCliSessionManager
