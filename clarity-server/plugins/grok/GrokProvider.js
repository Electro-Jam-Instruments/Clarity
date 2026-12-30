/**
 * The Grok connector - Grok CLI sessions via ACP (agent stdio)
 *
 * Clarity's session core (AcpProviderBase) owns the session (prompt lifecycle,
 * event normalization/buffering, FS/terminal dispatch, permission
 * auto-approval, teardown). This connector holds only what is genuinely
 * Grok-specific:
 *   - spawn argv: `grok agent [--always-approve] [-m model] [--reasoning-effort level] stdio`
 *   - binary resolution (~/.grok/bin) + PATH fixups + friendly startup errors
 *   - authenticate RPC after initialize (cached_token / xai.api_key)
 *   - continue/resume: ACP-native `session/load` on the most recent session for the
 *     cwd (projects.json `"continue": true` — default). NOT `grok --continue` (a
 *     no-op for ACP session/new) and NOT chat_history injection (caused re-runs).
 *   - `isUserEcho`: drops oversized/resume-context user echoes
 *   - Grok's own sub-agent and turn notifications (onNotification)
 *
 * Uses ACPClient from the plugin context, so streaming events map to the same
 * normalized message shape as every other agent.
 */

import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join, resolve as pathResolve } from 'path';
import os from 'os';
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

/**
 * The Grok connector, built on what the plugin context hands over
 * (clarity-server/lib/plugins.js): this file imports nothing from Clarity.
 */
export function defineGrokConnector(ctx) {
  return {
    source: SOURCE,
    logPrefix: 'GP',
    // Grok says when a turn of its own ends (turn_completed, onNotification).
    endsOwnTurns: true,
    resumeByDefault: true,
    // Resume finds the prior session in ~/.grok/sessions (findSession), not by asking.
    capabilities: { model_change: true, effort_change: true, permissions: true, resume: true, list_sessions: false, cancel: true },

    /**
     * options.command (binary override), options.agentArgs (extra raw flags),
     * options.alwaysApprove (projects.json always_approve, default true).
     */
    createClient(options, session) {
      const resolved = ctx.resolveCommand(options, 'grok');
      // Bare `grok` often fails under service/short PATH — prefer absolute install path
      const command = resolveGrokCommand(resolved.command);
      const alwaysApprove = options.alwaysApprove !== undefined ? !!options.alwaysApprove : true;
      const commandArgs = [
        ...resolved.prefixArgs,
        ...buildGrokCommandArgs({ effort: options.effort, extraArgs: options.agentArgs, alwaysApprove })
      ];
      const promptTimeoutMs = options.promptTimeoutMinutes > 0 ? options.promptTimeoutMinutes * 60000 : undefined;
      session.log('START', 'spawning Grok ACP', {
        model: options.model || null, effort: options.effort || null, alwaysApprove,
        sandbox: resolveGrokSandboxEnv(options.sandbox) || '(none)', continue: options.continue !== false, command, args: commandArgs
      });
      return new ctx.ACPClient({ command, commandArgs, promptTimeoutMs });
    },

    /** Env from projects.json sandbox (null/false/"" = no sandbox), with Grok's bin on PATH. */
    startOptions(options) {
      const command = resolveGrokCommand(ctx.resolveCommand(options, 'grok').command);
      return { env: withGrokBinOnPath({ GROK_SANDBOX: resolveGrokSandboxEnv(options.sandbox) }, command) };
    },

    /** Grok requires authenticate after initialize (Copilot does not). */
    async prepare(client, init, _options, session) {
      const methodId = pickGrokAuthMethod(init);
      try {
        await client.authenticate(methodId, { headless: true });
      } catch (authErr) {
        const msg = authErr?.message || String(authErr);
        if (!/method not found|not supported|-32601/i.test(msg)) throw authErr;
        session.log('AUTH', 'authenticate not supported by agent — continuing', { methodId, error: msg });
      }
    },

    /**
     * RESUME via ACP session/load of the folder's most recent session. NOT
     * `grok --continue` (a no-op for ACP session/new) and NOT chat_history
     * injection (caused re-runs).
     */
    findSession(workingDir) {
      return findMostRecentGrokSession(workingDir)?.uuid || null;
    },

    /**
     * THE MODEL (2026-11-05): `grok agent` ignores a model on its command line,
     * so it is set after the session opens (applyModel). The context window comes
     * from Grok's model list.
     */
    /** The model that answered: the prompt result's modelId (measured, 2026-12-21). */
    reportedModel(result) {
      return result?._meta?.modelId || null;
    },

    async configure(client, opened, options, session) {
      const applied = await ctx.applyModel(client, opened, options.model, { session_id: session.session_id, log: session.log });
      return { model: applied.running_model, model_refused: applied.model_refused, context_size: ctx.contextSizeFrom(opened) };
    },

    /**
     * Looking at a picture (lib/describePictures.js): Grok has no low-cost model
     * (measured 2026-12-25: its fast one costs twice as much), so its own
     * default, at low effort.
     */
    pictureOptions() {
      return { model: null, effort: 'low', alwaysApprove: false };
    },

    startupError(err, options) {
      return formatGrokStartupError(err?.message || String(err), resolveGrokCommand(ctx.resolveCommand(options, 'grok').command));
    },

    /** True when ~/.grok/sessions has a prior chat for this folder (Resume in the UI). */
    hasResumableSession(workingDir) {
      return !!this.findSession(workingDir);
    },

    /**
     * GROK'S SUB-AGENTS (Brett, 2026-11-11). Grok says a sub-agent's whole life in
     * its own _x.ai/session_notification updates: `subagent_spawned` (with a
     * subagent_id), then `subagent_finished` (same id, will_wake) - often after the
     * turn; Grok then runs a turn of its own to take the answer in, which ends with
     * a turn_completed whose prompt_id starts "subagent-completed-". Only updates
     * naming THIS session are read: the sub-agent's own tool calls arrive on the
     * same stream under its own session id.
     *
     * A TURN OF GROK'S OWN ENDS ON ITS turn_completed (Brett, 2026-11-19): that
     * close lets an unasked reply stream as one growing message, said once.
     */
    onNotification(msg, session) {
      if (msg?.method !== '_x.ai/session_notification') return;
      const p = msg.params;
      const u = p?.update;
      if (!u) return;
      if (p.sessionId && session.acp_session_id && p.sessionId !== session.acp_session_id) return;
      if (u.sessionUpdate === 'subagent_spawned' && u.subagent_id) {
        session.subagentStarted(u.subagent_id, u.description || u.subagent_type);
      } else if (u.sessionUpdate === 'subagent_finished' && u.subagent_id) {
        session.subagentFinished(u.subagent_id);
        if (u.will_wake) session.working(true, [u.subagent_id]);
      } else if (u.sessionUpdate === 'turn_completed') {
        session.endTurn();
        if (/^subagent-completed-/.test(String(u.prompt_id || ''))) session.working(false);
      }
    },

    /** Oversized user echoes (resume context blobs) are dropped. */
    isUserEcho(text, session) {
      if (text.length <= 4000) return false;
      session.log('EVENT', 'skipping oversized user echo', { len: text.length });
      return true;
    }
  };
}
