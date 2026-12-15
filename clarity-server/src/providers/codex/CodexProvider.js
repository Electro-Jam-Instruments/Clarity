/**
 * CodexProvider — OpenAI Codex sessions over ACP (docs/TODOs/017, C1-C3).
 *
 * A THIRD AcpProviderBase subclass, not a new family. Codex speaks the same
 * Agent Client Protocol as Copilot and Grok, so everything that makes a session
 * work — prompt lifecycle, event normalisation, FS/terminal dispatch, permission
 * handling, teardown — is inherited. This file holds only what is Codex-specific.
 *
 * WHY CODEX AT ALL: it is the only route to GPT-6 Astra (shipped 2026-09-03, and
 * Codex's own bundled default). Copilot's list tops out at GPT-5.6.
 *
 * THREE THINGS DIFFER FROM GROK, each measured against codex-acp 1.10.0 and
 * codex-cli 0.153.4 on 2026-09-07:
 *
 * 1. SPAWN. `codex` itself has NO ACP mode — it offers `mcp-server` (a different
 *    protocol) and nothing else. ACP comes from a separate bridge,
 *    `@agentclientprotocol/codex-acp`, spawned as `codex-acp` with NO arguments.
 *    Copilot takes `--acp`; this takes nothing.
 *
 * 2. NO `authenticate` RPC. Grok must authenticate after initialize; the Codex
 *    bridge reads stored credentials itself. It completes `initialize` happily
 *    with no credentials at all and only refuses at `session/new`, with
 *    -32000 "Authentication required" — so a failure there means SIGN IN, not
 *    "broken", and startSession says exactly that rather than leaking a code.
 *
 * 3. RESUME CANNOT SCAN FILES. Grok finds a prior session by walking
 *    ~/.grok/sessions. Codex has no such tree — it keeps state in SQLite
 *    (goals_*.sqlite, logs_*.sqlite under ~/.codex). Reading another tool's
 *    private database would be brittle and rude, so resume ASKS the agent
 *    instead: the bridge advertises sessionCapabilities.list, so we call
 *    `session/list` and load the most recent session for this directory.
 *    That is a better mechanism than Grok's, not merely a different one.
 *
 * AUTH: THE LOGIN, OR A KEY THAT IS SET. By default the bridge uses the stored
 * ChatGPT sign-in (`codex login`), which is not billed per token. Brett,
 * 2026-11-13: API keys are allowed for every agent - so when CODEX_API_KEY or
 * OPENAI_API_KEY is set, the session signs in with the bridge's `api-key` method
 * (it reads the key from the environment itself), and bills that key.
 */

import ACPClient from '../copilot/ACPClient.js';
import AcpProviderBase, { applyModel } from '../AcpProviderBase.js';

const SOURCE = 'codex-cli';

/** Is an OpenAI key set for Codex? (codex-acp reads CODEX_API_KEY, then OPENAI_API_KEY.) */
export function codexApiKeyIsSet(env = process.env) {
  return Boolean(String(env.CODEX_API_KEY || env.OPENAI_API_KEY || '').trim());
}

// The ACP bridge binary. Not `codex` — see (1) above.
const DEFAULT_COMMAND = 'codex-acp';

// Read VERBATIM off a live signed-in session (codex-acp 1.10.0, 2026-09-07):
// the `reasoning_effort` config option, category 'thought_level'. Note 'ultra'
// — a level above 'max' that the Claude family has no equivalent for, so it is
// currently only reachable by setting `effort` in projects.json.
const CODEX_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

/**
 * THE MODEL ID THIS BRIDGE ACCEPTS (Brett, 2026-11-05: "I tried to start as an
 * astra agent but the UI keeps dropping it back to 6.1 Sol"). codex-acp 2.5
 * lists its models as `model[effort]` - "gpt-6-astra[medium]" - and refuses a
 * bare "gpt-6-astra" ("Unsupported format of modelId ... Expected:
 * modelId[effort]"), so the session stayed on the default, gpt-6.1-sol[low].
 * The effort: the one asked for, else the session's current one, else the first
 * this model offers. A bridge without the bracket form gets the plain id. Pure.
 * @returns {string|null} what to send to session/set_model (null: send nothing)
 */
export function codexModelId(result, model, effort) {
  if (!model || model === 'auto') return null;
  if (model.includes('[')) return model;
  const ids = (result?.models?.availableModels || []).map(m => m?.modelId).filter(Boolean);
  if (!ids.some(id => id.includes('['))) return model;
  const option = (result?.configOptions || []).find(o => o?.id === 'reasoning_effort');
  const current = option?.currentValue || /\[([^\]]+)\]$/.exec(result?.models?.currentModelId || '')?.[1];
  const level = CODEX_EFFORT_LEVELS.includes(effort) ? effort : current;
  const exact = `${model}[${level}]`;
  return ids.includes(exact) ? exact : (ids.find(id => id.startsWith(`${model}[`)) || model);
}

/** "gpt-6-astra[medium]" -> "gpt-6-astra": the app names models without the effort. */
export const plainCodexModel = (id) => (typeof id === 'string' ? id.replace(/\[[^\]]*\]$/, '') : id);

function cxLog(tag, msg, data = {}) {
  const ts = new Date().toISOString().slice(11, 23);
  const extra = Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
  console.log(`[CX ${ts}] [${tag}]${msg ? ' ' + msg : ''}${extra}`);
}

/**
 * Turn a raw startup failure into something a person can act on.
 *
 * The -32000 case is the one that matters: it is not a fault, it is a machine
 * that has never been signed in, and the remedy differs depending on whether you
 * can reach a browser from it.
 */
export function formatCodexStartupError(raw, command = DEFAULT_COMMAND) {
  const text = String(raw || '');

  if (/-32000|Authentication required|not (logged|signed) in/i.test(text)) {
    return 'Codex is not signed in. Run `codex login` on the server machine, '
      + 'or copy ~/.codex/auth.json from a machine that is already signed in.';
  }
  if (/ENOENT|not recognized|not found/i.test(text)) {
    return `Could not start "${command}". Install the ACP bridge with `
      + '`npm install -g @agentclientprotocol/codex-acp` (Codex itself has no ACP mode).';
  }
  return text;
}


class CodexProvider extends AcpProviderBase {
  constructor(options = {}) {
    super({ source: SOURCE, logPrefix: 'CX', ...options });
    this.command = options.command || DEFAULT_COMMAND;
    // Measured in a real Codex session (2026-11-14): the last agent_message_chunk,
    // then usage_update, then - sometimes 4 s later - the end of the prompt. The
    // usage report is Codex saying it has finished writing; the unpunctuated end
    // of a list item or a code line is spoken then, not 4 s later.
    this.usageClosesMessage = true;
  }

  /**
   * Start a Codex session.
   *
   * Mirrors GrokProvider.startSession minus the pieces that do not apply: no
   * authenticate RPC, no sandbox env, no launch flags (the bridge takes none —
   * model selection, if the plan offers it, is an ACP config option set after
   * session/new, the same as Copilot).
   */
  async startSession(sessionId, workingDir, options = {}) {
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }

    const resolved = this._resolveCommandOverride(options, this.command);
    const command = resolved.command || DEFAULT_COMMAND;
    const commandArgs = [...resolved.prefixArgs];

    const promptTimeoutMs = options.promptTimeoutMinutes > 0
      ? options.promptTimeoutMinutes * 60000
      : undefined;

    const client = new ACPClient({ command, commandArgs, promptTimeoutMs });
    const session = this._createSessionState(sessionId, workingDir, client, options.project_id);
    this.sessions.set(sessionId, session);

    const shouldResume = options.continue !== false && options.resume !== false;

    cxLog('START', 'spawning Codex ACP bridge', {
      session_id: sessionId, working_dir: workingDir, command, args: commandArgs, resume: shouldResume
    });

    try {
      const initResult = await client.start({ cwd: workingDir, pass: options.pass });

      // LISTEN BEFORE ASKING (bug fix 2026-09-08). This used to run at the END of
      // startup, after session/load. But session/load makes the agent REPLAY the
      // prior conversation, and an agent replaying tool use asks US things —
      // permission requests and file reads, delivered as ACPClient 'request'
      // events. With no listener yet those were emitted into the void and the
      // agent waited for an answer that could never come. None of these handlers
      // need acpSessionId, only session.id and session.workingDir.
      this._attachClientHandlers(session);

      // An API key that is set is used (file header); otherwise no authenticate
      // RPC - see (2): the bridge reads the stored sign-in, and a missing one
      // surfaces at session/new below.
      if (codexApiKeyIsSet() && (initResult?.authMethods || []).some(m => m?.id === 'api-key')) {
        await client.authenticate('api-key');
      }

      // Resume natively (ACP session/list + session/load) or start fresh — the
      // one shared path in AcpProviderBase._openSession, used by Copilot too.
      const result = await this._openSession(client, initResult, workingDir, { session_id: sessionId, shouldResume });

      // MODEL AND EFFORT. These were accepted and silently dropped: the picker
      // showed a model, unified-handlers logged it as resolved, and the session
      // ran on whatever the bridge defaults to. A picker that does nothing is
      // worse than no picker, because nothing on screen or in the log disagrees
      // with it. Same shape as CopilotProvider — set after the session exists,
      // each in its own try, never allowed to block a working session.
      // THE MODEL ACTUALLY RUNNING: what was set, or - when Codex
      // refuses it - the model Codex says is current, else 'default' (the app's
      // own "the agent decides"). Sent with session-started, with the refused
      // model, so the app shows the truth and says the refusal once - it only
      // ever reached this log, while the toolbar showed the refused model.
      const wanted = codexModelId(result, options.model, options.effort);
      const applied = await applyModel(client, result, wanted, { session_id: sessionId, log: cxLog });
      const runningModel = plainCodexModel(applied.running_model);
      const modelRefused = applied.model_refused ? options.model : null;
      // With the bracket form the effort travelled inside the model id.
      const effortInModel = !!wanted && wanted.includes('[');
      // Only values Codex actually accepts. Two ways a bad one arrives, both
      // real: 'default' is the UI's SENTINEL for "send nothing and let the agent
      // decide" — passing it through would set the literal string "default" as a
      // reasoning level — and 'ultracode' is a Claude Code setting that is not a
      // reasoning level anywhere. Codex rejecting them is harmless (this is in a
      // try) but the session would then run at the agent default while the
      // toolbar said otherwise, which is the silent-mismatch class of bug.
      if (effortInModel) {
        // already set, as part of the model
      } else if (CODEX_EFFORT_LEVELS.includes(options.effort)) {
        try {
          await client.setConfigOption(result.sessionId, 'reasoning_effort', options.effort);
        } catch (e) {
          cxLog('START', 'set reasoning_effort failed (continuing)',
            { session_id: sessionId, effort: options.effort, error: e.message });
        }
      } else if (options.effort && options.effort !== 'default') {
        cxLog('START', 'ignoring effort Codex does not accept',
          { session_id: sessionId, effort: options.effort, accepted: CODEX_EFFORT_LEVELS.join('/') });
      }

      session.acp_session_id = result.sessionId;
      // Kept on the session: a page that joins later is told it too.
      session.running_model = runningModel;
      session.machine.send('SPAWN_OK');

      this.emit('session-started', {
        session_id: sessionId,
        project_id: session.project_id,
        working_dir: workingDir,
        acp_session_id: result.sessionId,
        available_commands: result.availableCommands || [],
        provider: 'codex',
        model: runningModel,
        model_refused: modelRefused
      });

      return {
        session_id: sessionId,
        acp_session_id: result.sessionId,
        available_commands: result.availableCommands || [],
        provider: 'codex'
      };
    } catch (err) {
      session.machine.send('SPAWN_FAIL', { emitEnded: false });

      const friendly = formatCodexStartupError(err?.message || String(err), command);
      cxLog('START', 'startup failed', { session_id: sessionId, command, error: friendly });

      this.emit('session-error', { session_id: sessionId, error: friendly, type: 'startup' });

      const wrapped = new Error(friendly);
      wrapped.cause = err;
      throw wrapped;
    }
  }

}

export default CodexProvider;
