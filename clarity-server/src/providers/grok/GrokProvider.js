/**
 * GrokProvider - Orchestrates Grok CLI sessions via ACP (agent stdio)
 *
 * Thin subclass of AcpProviderBase (which owns the shared ACP orchestration:
 * prompt lifecycle, event normalization/buffering, FS/terminal dispatch,
 * permission auto-approval, teardown). This class holds only what is
 * genuinely Grok-specific:
 *   - spawn argv: `grok agent [--always-approve] [-m model] [--reasoning-effort level] stdio`
 *   - binary resolution (~/.grok/bin) + PATH fixups + friendly startup errors
 *   - authenticate RPC after initialize (cached_token / xai.api_key)
 *   - continue/resume: ACP-native `session/load` on the most recent session for the
 *     cwd (projects.json `"continue": true` — default). NOT `grok --continue` (a
 *     no-op for ACP session/new) and NOT chat_history injection (caused re-runs).
 *   - `_filterUserEcho`: drops oversized/resume-context user echoes
 *
 * Reuses ACPClient + CopilotNormalizer so streaming events map to the same
 * normalized message shape as Copilot (UnifiedMessageDisplay / TTS).
 *
 * Events Emitted (parity with CopilotProvider / DirectCliSessionManager):
 * - 'session-started': { session_id, project_id, working_dir, acp_session_id, available_commands, provider, model, model_refused }
 * - 'session-output': { session_id, event }
 * - 'session-error': { session_id, error, type }
 * - 'session-ended': { session_id, project_id, stop_reason }
 * - 'permission-request': { session_id, request_id, tool_call, options, auto_approved }
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join, resolve as pathResolve } from 'path';
import os from 'os';
import ACPClient from '../copilot/ACPClient.js';
import AcpProviderBase, { contextSizeFrom, applyModel } from '../AcpProviderBase.js';
import { resolveGrokCommand, withGrokBinOnPath, GROK_EFFORT_LEVELS } from './grokCommand.js';

const SOURCE = 'grok-cli';

function gpLog(tag, msg, data = {}) {
  const ts = new Date().toISOString().slice(11, 23);
  const extra = Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
  console.log(`[GP ${ts}] [${tag}]${msg ? ' ' + msg : ''}${extra}`);
}

/**
 * Turn raw spawn/ACP startup failures into a short user-facing message.
 * Keeps technical detail, but leads with what to do.
 * @param {string} raw
 * @param {string} [command]
 * @returns {string}
 */
export function formatGrokStartupError(raw, command = 'grok') {
  const msg = String(raw || 'Unknown startup error').trim();
  const lower = msg.toLowerCase();

  if (
    /not recognized|enoent|not found|cannot find|is not recognized as an internal/i.test(msg) ||
    (/exited during startup \(code=1\)/i.test(msg) && !/:/i.test(msg.split('startup')[1] || ''))
  ) {
    return (
      `Could not start the Grok CLI (${command}). ` +
      `Clarity could not find or run "grok" — install Grok CLI and ensure it is on PATH, ` +
      `or restart Clarity from a terminal where "where grok" / "which grok" works. ` +
      `Detail: ${msg}`
    );
  }

  if (/exited during startup/i.test(msg)) {
    return `Grok CLI exited before the session was ready. Detail: ${msg}`;
  }

  if (/authenticate|auth|login|token/i.test(lower) && /fail|error|required|denied/i.test(lower)) {
    return `Grok authentication failed. Run "grok" once in a terminal to sign in, then retry. Detail: ${msg}`;
  }

  return msg;
}

/**
 * Pick an ACP auth method id from initialize result.
 * Prefers cached OAuth token; falls back to XAI_API_KEY when advertised.
 * @param {Object} initResult - Result of ACP initialize
 * @returns {string} methodId
 */
export function pickGrokAuthMethod(initResult = {}) {
  const methods = Array.isArray(initResult.authMethods) ? initResult.authMethods : [];
  const ids = new Set(methods.map(m => m?.id).filter(Boolean));

  if (ids.has('cached_token')) return 'cached_token';
  if (process.env.XAI_API_KEY && ids.has('xai.api_key')) return 'xai.api_key';

  // Some builds omit authMethods when already authenticated — try cached_token.
  if (methods.length === 0) return 'cached_token';

  throw new Error(
    'Grok ACP auth required: run `grok login` or set XAI_API_KEY. ' +
    `Available methods: ${[...ids].join(', ') || '(none)'}`
  );
}

/**
 * Grok stores sessions under ~/.grok/sessions/<encodeURIComponent(absPath)>/<uuid>/
 * Module-internal (de-exported in the 2026-07 convergence pass — only caller is
 * findMostRecentGrokSession; zero external importers repo-wide).
 * @param {string} workingDir
 * @returns {string[]} candidate encoded directory names
 */
function grokSessionKeyCandidates(workingDir) {
  if (!workingDir) return [];
  const abs = workingDir.replace(/\//g, '\\');
  // Grok uses encodeURIComponent of the path with backslashes on Windows
  const keys = new Set([
    encodeURIComponent(abs),
    encodeURIComponent(workingDir),
    encodeURIComponent(abs.replace(/\\/g, '/')),
  ]);
  // Case variants (Windows paths sometimes differ in drive letter case)
  try {
    const resolved = pathResolve(workingDir);
    keys.add(encodeURIComponent(resolved));
    keys.add(encodeURIComponent(resolved.replace(/\//g, '\\')));
  } catch { /* ignore */ }
  return [...keys];
}

/**
 * Find most recent Grok session directory for a working directory.
 * Module-internal (de-exported in the 2026-07 convergence pass — callers are
 * GrokProvider.startSession/hasResumableSession in this file; zero external importers).
 * @param {string} workingDir
 * @param {string|null} excludeUuid
 * @returns {{ uuid: string, dir: string, summary: object|null }|null}
 */
function findMostRecentGrokSession(workingDir, excludeUuid = null) {
  const sessionsRoot = join(os.homedir(), '.grok', 'sessions');
  if (!existsSync(sessionsRoot)) return null;

  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const target = norm(workingDir);
  const keySet = new Set(grokSessionKeyCandidates(workingDir).map(k => k.toLowerCase()));

  let best = null;
  let bestTime = 0;

  let parentDirs = [];
  try {
    parentDirs = readdirSync(sessionsRoot, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name);
  } catch {
    return null;
  }

  for (const parentName of parentDirs) {
    // Fast path: encoded key match
    const keyMatch = keySet.has(parentName.toLowerCase());
    const parentPath = join(sessionsRoot, parentName);

    let sessionUuids = [];
    try {
      sessionUuids = readdirSync(parentPath, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name);
    } catch {
      continue;
    }

    for (const uuid of sessionUuids) {
      if (excludeUuid && uuid === excludeUuid) continue;
      const sessDir = join(parentPath, uuid);
      const summaryPath = join(sessDir, 'summary.json');
      const chatPath = join(sessDir, 'chat_history.jsonl');
      if (!existsSync(chatPath) && !existsSync(summaryPath)) continue;

      let summary = null;
      let cwdMatch = keyMatch;
      try {
        if (existsSync(summaryPath)) {
          summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
          const cwd = summary?.info?.cwd || summary?.cwd;
          if (cwd && norm(cwd) === target) cwdMatch = true;
        }
      } catch {
        // ignore bad summary
      }
      if (!cwdMatch) continue;

      let mtime = 0;
      try {
        mtime = statSync(existsSync(chatPath) ? chatPath : summaryPath).mtimeMs;
      } catch {
        continue;
      }
      if (mtime > bestTime) {
        bestTime = mtime;
        best = { uuid, dir: sessDir, summary };
      }
    }
  }

  return best;
}

/**
 * Resolve sandbox env for max-open vs restricted Grok sessions.
 * @param {string|boolean|null|undefined} sandbox - from projects.json
 * @returns {string} value for GROK_SANDBOX (empty = no sandbox)
 */
export function resolveGrokSandboxEnv(sandbox) {
  // null / undefined / false / '' → no sandbox (full FS + network)
  if (sandbox == null || sandbox === false || sandbox === '') return '';
  if (typeof sandbox === 'string' && sandbox.trim()) return sandbox.trim();
  return '';
}

/**
 * Build spawn argv for `grok agent … stdio`.
 * Flags belong on `grok agent` before the `stdio` subcommand.
 *
 * NO --model: `grok agent ... stdio` ignores it (measured 2026-11-05: started
 * with --model grok-4.6, Grok said grok-4.7 was current and ran it). The model
 * is set after the session opens - session/set_model, which Grok honours.
 *
 * @param {Object} options
 * @param {string} [options.effort] - maps to --reasoning-effort (low|medium|high)
 * @param {string[]} [options.extraArgs] - verbatim extra flags before `stdio`
 * @param {boolean} [options.alwaysApprove=true]
 * @returns {string[]}
 */
export function buildGrokCommandArgs({
  effort,
  extraArgs,
  alwaysApprove = true,
} = {}) {
  // `agent` subcommand + agent flags, then `stdio`. Resume is via the ACP
  // `session/load` RPC, not a `grok --continue` global flag (see startSession).
  const args = [];
  args.push('agent');
  if (alwaysApprove) args.push('--always-approve');
  if (effort && effort !== 'default' && effort !== 'auto') {
    // NO SILENT SUBSTITUTION. This used to rewrite xhigh/max/ultracode to
    // 'high', because the UI offered one shared effort list to every agent while
    // Grok only has three levels — so the menu said Max, the agent ran High, and
    // nothing anywhere said so. Effort levels now come from the model's own
    // entry in the catalog, so Grok's picker only ever offers what Grok has.
    // Anything else can now only arrive from a hand-edited projects.json, and
    // that gets said out loud rather than quietly reinterpreted.
    if (GROK_EFFORT_LEVELS.includes(effort)) {
      args.push('--reasoning-effort', effort);
    } else {
      gpLog('START', 'ignoring effort Grok does not have — running its default', {
        effort, accepted: GROK_EFFORT_LEVELS.join('/')
      });
    }
  }
  if (Array.isArray(extraArgs)) {
    for (const a of extraArgs) {
      if (typeof a === 'string' && a.length) args.push(a);
    }
  }
  args.push('stdio');
  return args;
}

class GrokProvider extends AcpProviderBase {
  constructor(options = {}) {
    super({ source: SOURCE, logPrefix: 'GP', ...options });
    this.command = options.command || 'grok';
    // Base argv without model/effort — rebuilt per startSession
    this.alwaysApprove = options.alwaysApprove !== false;
    // Grok says when a turn of its own ends (turn_completed, _onAgentNotification).
    this.endsOwnTurns = true;
  }

  /**
   * Start a new Grok ACP session
   * @param {string} sessionId
   * @param {string} workingDir
   * @param {Object} [options]
   * @param {string} [options.model]
   * @param {string} [options.effort] - reasoning effort → --reasoning-effort
   * @param {string|string[]} [options.command] - binary override (string or [binary, ...prefix])
   * @param {string[]} [options.agentArgs] - extra raw flags from projects.json agent_args
   * @param {boolean} [options.alwaysApprove] - projects.json always_approve (default true)
   * @param {string|boolean|null} [options.sandbox] - projects.json sandbox (null/false = none)
   * @returns {Promise<Object>}
   */
  async startSession(sessionId, workingDir, options = {}) {
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }

    const resolved = this._resolveCommandOverride(options, this.command);
    const prefixArgs = resolved.prefixArgs;
    // Bare `grok` often fails under service/short PATH — prefer absolute install path
    const command = resolveGrokCommand(resolved.command);

    // projects.json always_approve wins when set; else provider default (true)
    const alwaysApprove = options.alwaysApprove !== undefined
      ? !!options.alwaysApprove
      : this.alwaysApprove !== false;

    // Resume via the ACP-native `session/load` RPC (grok advertises loadSession).
    // `grok --continue` is a NO-OP for ACP `session/new` (verified: it never loads
    // prior history into the new session), and injecting chat_history caused Grok to
    // re-run old work. session/load replays the prior session into the agent natively.
    const continueEnabled = options.continue !== false;
    const shouldResume = continueEnabled && options.resume !== false;

    // Prior session to resume, resolved BEFORE spawn (session/load loads it by id).
    const priorUuid = shouldResume ? (findMostRecentGrokSession(workingDir)?.uuid || null) : null;

    const commandArgs = [
      ...prefixArgs,
      ...buildGrokCommandArgs({
        effort: options.effort,
        extraArgs: options.agentArgs,
        alwaysApprove,
      })
    ];

    // Per-project prompt idle timeout (projects.json prompt_timeout_minutes) for
    // long training/agentic runs; undefined → ACPClient's generous default.
    const promptTimeoutMs = options.promptTimeoutMinutes > 0 ? options.promptTimeoutMinutes * 60000 : undefined;
    const client = new ACPClient({ command, commandArgs, promptTimeoutMs });
    const session = this._createSessionState(sessionId, workingDir, client, options.project_id);

    this.sessions.set(sessionId, session);

    // Env from projects.json sandbox field (null/false/"" = no sandbox = max open)
    const sandboxEnv = resolveGrokSandboxEnv(options.sandbox);
    const spawnEnv = withGrokBinOnPath(
      { GROK_SANDBOX: sandboxEnv },
      command
    );

    gpLog('START', `spawning Grok ACP`, {
      session_id: sessionId,
      working_dir: workingDir,
      model: options.model || null,
      effort: options.effort || null,
      alwaysApprove,
      sandbox: sandboxEnv || '(none)',
      continue: continueEnabled,
      command,
      args: commandArgs
    });

    try {
      const initResult = await client.start({ cwd: workingDir, env: spawnEnv, pass: options.pass });

      // LISTEN BEFORE ASKING (bug fix 2026-09-08). This used to run at the END of
      // startup, after session/load. But session/load makes the agent REPLAY the
      // whole prior conversation, and an agent replaying tool use asks US things —
      // permission requests and file reads, which ACPClient delivers as a 'request'
      // event. With no listener yet, those were emitted into the void: Grok waited
      // for an answer that could never come, and the resume hung until the 5-minute
      // RPC timeout. Nothing is lost by attaching earlier — none of these handlers
      // need acpSessionId, only session.id and session.workingDir.
      this._attachClientHandlers(session);

      // Grok requires authenticate after initialize (Copilot does not)
      const methodId = pickGrokAuthMethod(initResult);
      try {
        await client.authenticate(methodId, { headless: true });
      } catch (authErr) {
        // If agent doesn't implement authenticate, continue when method was best-effort
        const msg = authErr?.message || String(authErr);
        if (/method not found|not supported|-32601/i.test(msg)) {
          gpLog('AUTH', `authenticate not supported by agent — continuing`, { methodId, error: msg });
        } else {
          throw authErr;
        }
      }

      // RESUME via ACP session/load — the agent replays the prior conversation into
      // itself (full native context), so no prompt injection and no re-run of old
      // work. Fall back to a fresh session/new when there's nothing to resume or the
      // agent doesn't advertise loadSession.
      const canLoad = !!initResult?.agentCapabilities?.loadSession;
      let result;
      if (priorUuid && canLoad) {
        gpLog('RESUME', `resuming via ACP session/load`, { session_id: sessionId, priorUuid });
        result = await client.loadSession(priorUuid, workingDir);
        if (!result?.sessionId) result = { ...(result || {}), sessionId: priorUuid };
      } else {
        if (priorUuid && !canLoad) gpLog('RESUME', `agent lacks loadSession — starting fresh`, { session_id: sessionId });
        result = await client.createSession(workingDir);
      }

      session.acp_session_id = result.sessionId;
      // The model's context window, for the status bar's percentage (Grok
      // reports it only in its model list - AcpProviderBase contextSizeFrom).
      session.contextSize = contextSizeFrom(result);
      // THE MODEL (2026-11-05, found by the model switching check): every Grok
      // session ran grok-4.7, whatever was chosen - the model went on Grok's
      // command line, which `grok agent` ignores. It is set now, after the session
      // opens, the way Codex is (applyModel); the app is told the
      // model really running, and when one was refused.
      const { running_model: runningModel, model_refused: modelRefused } = await applyModel(client, result, options.model, { session_id: sessionId, log: gpLog });
      session.running_model = runningModel;
      session.machine.send('SPAWN_OK');

      this.emit('session-started', {
        session_id: sessionId,
        project_id: session.project_id,
        working_dir: workingDir,
        acp_session_id: result.sessionId,
        available_commands: result.availableCommands || [],
        provider: 'grok',
        model: runningModel,
        model_refused: modelRefused
      });

      return {
        session_id: sessionId,
        acp_session_id: result.sessionId,
        available_commands: result.availableCommands || [],
        provider: 'grok'
      };
    } catch (err) {
      // Machine ended-entry deregisters + destroys; no session-ended for a
      // session that never started (the error ack + session-error report it).
      session.machine.send('SPAWN_FAIL', { emitEnded: false });

      const friendly = formatGrokStartupError(err?.message || String(err), command);
      gpLog('START', `startup failed`, { session_id: sessionId, command, error: friendly });

      this.emit('session-error', {
        session_id: sessionId,
        error: friendly,
        type: 'startup'
      });

      const wrapped = new Error(friendly);
      wrapped.cause = err;
      throw wrapped;
    }
  }

  /**
   * True when ~/.grok/sessions has a prior chat for this working directory.
   * Used by unified:check-resumable / Resume in the UI.
   * @param {string} workingDir
   * @returns {boolean}
   */
  hasResumableSession(workingDir) {
    return !!findMostRecentGrokSession(workingDir);
  }

  // --- AcpProviderBase hooks ---

  /**
   * GROK'S SUB-AGENTS (Brett, 2026-11-11). Measured with a real Grok session: Grok says a
   * sub-agent's whole life itself, in its own _x.ai/session_notification updates -
   * `subagent_spawned` (with a subagent_id) at 4.3 s, the turn ended at 7.1 s, and
   * `subagent_finished` (the same id, status, output, will_wake: true) at 33.2 s, after the
   * turn; Grok then runs a turn of its own to take the answer in (`will_wake`), which ends
   * with a turn_completed whose prompt_id starts "subagent-completed-" - said as working, so
   * the session does not read Ready while it does. Counted by id. Only the updates that name
   * THIS session are read: the sub-agent's own tool calls arrive on the same stream under its
   * own session id.
   *
   * A TURN OF GROK'S OWN ENDS ON ITS turn_completed (Brett, 2026-11-19: an
   * unasked reply came a word per row). Measured on photo-sorter: Grok's own log
   * has the unasked turn from turn_started 01:12:17.771 to turn_ended
   * 01:12:30.188, and the server got a session_notification at each (17.776,
   * 30.181) - the reply's last chunk at 29.164. That close is what lets the
   * reply stream as one growing message, said once.
   */
  _onAgentNotification(session, msg) {
    if (msg?.method !== '_x.ai/session_notification') return;
    const p = msg.params;
    const u = p?.update;
    if (!u) return;
    if (p.sessionId && session.acp_session_id && p.sessionId !== session.acp_session_id) return;
    const working = (on) => this.emit('session-working', {
      session_id: session.id, project_id: session.project_id, working: on, since: on ? new Date().toISOString() : null
    });
    if (u.sessionUpdate === 'subagent_spawned' && u.subagent_id) {
      this._subagentStarted(session, u.subagent_id, u.description || u.subagent_type);
    } else if (u.sessionUpdate === 'subagent_finished' && u.subagent_id) {
      this._subagentFinished(session, (r) => r.key === u.subagent_id);
      if (u.will_wake) working(true);
    } else if (u.sessionUpdate === 'turn_completed') {
      this._closeStream(session);
      if (/^subagent-completed-/.test(String(u.prompt_id || ''))) working(false);
    }
  }

  _filterUserEcho(session, _msg, text) {
    if (text.length > 4000) {
      gpLog('EVENT', `skipping oversized user echo`, { sid: session.id, len: text.length });
      return true;
    }
    return false;
  }

}

export default GrokProvider;
