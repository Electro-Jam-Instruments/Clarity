/**
 * CopilotProvider - Orchestrates GitHub Copilot CLI sessions
 *
 * Thin subclass of AcpProviderBase (which owns the shared ACP orchestration:
 * prompt lifecycle, event normalization/buffering, FS/terminal dispatch,
 * permission auto-approval, teardown). This class holds only what is
 * genuinely Copilot-specific:
 *   - spawn argv: `copilot --acp --stdio --allow-all --no-ask-user` + tuning flags
 *   - post-session/new model/agent/effort application via ACP RPC (the CLI
 *     ignores the launch flags in ACP mode)
 *   - nothing about resume: it goes through AcpProviderBase._openSession like
 *     Codex. Copilot gained native session/load + session/list (measured on
 *     1.0.91), which retired the old events.jsonl history injection.
 *
 * Emits the same event interface as DirectCliSessionManager
 * so socket handlers can use either provider interchangeably.
 *
 * Events Emitted:
 * - 'session-started': { session_id, project_id, working_dir, acp_session_id, available_commands }
 * - 'session-output': { session_id, event } (normalized message)
 * - 'session-error': { session_id, error, type }
 * - 'session-ended': { session_id, project_id, stop_reason }
 */

import ACPClient from './ACPClient.js';
import AcpProviderBase from '../AcpProviderBase.js';

function cpLog(tag, msg, data = {}) {
  const ts = new Date().toISOString().slice(11, 23);
  const extra = Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
  console.log(`[CP ${ts}] [${tag}]${msg ? ' ' + msg : ''}${extra}`);
}

// --effort <level>: none|low|medium|high|xhigh|max. Skip falsy/'default'/invalid.
const EFFORT_LEVELS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];



class CopilotProvider extends AcpProviderBase {
  constructor(options = {}) {
    super({ source: 'copilot-cli', logPrefix: 'CP', ...options });
    this.command = options.command || 'copilot';
    // --allow-all + --no-ask-user: full autonomous mode (no permission prompts,
    // no clarifying questions). Mirrors ACPClient's default — keep in sync.
    this.commandArgs = options.commandArgs || ['--acp', '--stdio', '--allow-all', '--no-ask-user'];
  }

  /**
   * Start a new Copilot session
   * @param {string} sessionId - Unique session ID (caller provides)
   * @param {string} workingDir - Project working directory
   * @param {Object} options - Optional settings
   * @param {boolean} options.resume - If true, inject previous conversation history into first prompt
   * @param {string} options.model - Copilot model id (e.g. "gpt-5.2"). 'auto'/falsy → CLI default.
   * @param {string} options.effort - Reasoning effort → --effort (low|medium|high|xhigh|max). Falsy → omit.
   * @param {string} options.context - Context tier → --context (default|long_context). Falsy → omit.
   * @param {string} options.agent - Custom agent name → --agent. Falsy → omit.
   * @param {string[]} options.agentArgs - Extra raw flags appended verbatim to the spawn.
   * @param {string|string[]} options.command - Launch binary override; string, or [binary, ...prefixArgs]
   *   for a wrapper+subcommand (e.g. ["mywrapper","copilot"]). Must speak ACP. Falsy → provider default.
   * @returns {Promise<Object>} Session metadata with acpSessionId
   */
  async startSession(sessionId, workingDir, options = {}) {
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }

    // Resolve the launch binary and any wrapper-subcommand prefix.
    const { command, prefixArgs } = this._resolveCommandOverride(options, this.command);

    // Assemble argv: [prefix] + ACP base + mapped structured flags + verbatim passthrough.
    // The Copilot CLI accepts each flag for the spawned process; falsy/'auto' → omit.
    // Values are validated against the CLI allowlists — invalid values are logged and
    // skipped (never thrown) so a bad config can't block session startup.
    const model = options.model;
    const commandArgs = [...prefixArgs, ...this.commandArgs];

    // --model, --effort and --agent are NOT passed here, deliberately. In ACP
    // mode the Copilot CLI ignores all three for the created session — they only
    // affect its interactive TUI — which is why each is set over ACP after
    // session/new below, and why the comment there has always said so. Pushing
    // them as flags TOO was two paths for one thing, one of them documented in
    // this very file as inert: exactly what a later reader would trust and copy.
    //
    // --context stays a flag: it has no ACP config option, so the flag is the
    // only way to set it.
    if (options.context && options.context !== 'default') {
      if (options.context === 'long_context') commandArgs.push('--context', 'long_context');
      else cpLog('START', `ignoring invalid context`, { context: options.context });
    }

    if (Array.isArray(options.agentArgs)) {
      for (const a of options.agentArgs) {
        if (typeof a === 'string' && a.length) commandArgs.push(a);
      }
    }

    // Per-project prompt idle timeout (projects.json prompt_timeout_minutes) for
    // long agentic runs; undefined → ACPClient's generous default.
    const promptTimeoutMs = options.promptTimeoutMinutes > 0 ? options.promptTimeoutMinutes * 60000 : undefined;
    const client = new ACPClient({ command, commandArgs, promptTimeoutMs });
    const session = this._createSessionState(sessionId, workingDir, client, options.project_id);

    this.sessions.set(sessionId, session);

    const isResume = options.resume || false;
    cpLog('START', `resume=${isResume}`, {
      session_id: sessionId, working_dir: workingDir,
      model: model || 'auto',
      effort: options.effort || null,
      context: options.context || null,
      agent: options.agent || null,
      command,
      args: commandArgs,
    });

    try {
      // Initialize ACP protocol
      const initResult = await client.start({ cwd: workingDir, pass: options.pass });

      // LISTEN BEFORE ASKING (2026-09-08) — same ordering as Grok and Codex, so all
      // three agents start identically. session/load makes the agent replay the
      // prior conversation, and a replaying agent asks us things; a request
      // arriving before the 'request' listener exists is dropped on the floor.
      this._attachClientHandlers(session);

      // RESUME NATIVELY, or start fresh — the shared path Codex uses. This used to
      // always create a fresh session and paste the previous transcript into the
      // first prompt, because Copilot could not load sessions (copilot-cli#936).
      // It can now, so that workaround is gone. See AcpProviderBase._openSession.
      const result = await this._openSession(client, initResult, workingDir, {
        session_id: sessionId,
        shouldResume: isResume && options.continue !== false
      });

      // IMPORTANT: In ACP mode the copilot CLI ignores the --model / --agent / --effort
      // launch flags for the created session — they only affect the interactive TUI. The
      // session inherits CLI defaults (e.g. model 'auto', no custom agent) unless we set
      // them explicitly via ACP RPC after session/new. Apply them here so projects.json
      // (and live UI selections) actually take effect. Each call is best-effort: a bad
      // value is logged and skipped so it can never block session startup.
      try {
        if (model && model !== 'auto') {
          await client.setModel(result.sessionId, model);
        }
      } catch (e) {
        cpLog('START', `set_model failed (continuing)`, { session_id: sessionId, model, error: e.message });
      }
      try {
        if (options.agent) {
          await client.setConfigOption(result.sessionId, 'agent', options.agent);
        }
      } catch (e) {
        cpLog('START', `set agent failed (continuing)`, { session_id: sessionId, agent: options.agent, error: e.message });
      }
      try {
        if (options.effort && options.effort !== 'default' && EFFORT_LEVELS.includes(options.effort)) {
          await client.setConfigOption(result.sessionId, 'reasoning_effort', options.effort);
        }
      } catch (e) {
        cpLog('START', `set reasoning_effort failed (continuing)`, { session_id: sessionId, effort: options.effort, error: e.message });
      }

      session.acp_session_id = result.sessionId;
      session.machine.send('SPAWN_OK');

      this.emit('session-started', {
        session_id: sessionId,
        project_id: session.project_id,
        working_dir: workingDir,
        acp_session_id: result.sessionId,
        available_commands: result.availableCommands || []
      });

      return {
        session_id: sessionId,
        acp_session_id: result.sessionId,
        available_commands: result.availableCommands || []
      };
    } catch (err) {
      // Machine ended-entry deregisters + destroys; no session-ended for a
      // session that never started (the error ack + session-error report it).
      session.machine.send('SPAWN_FAIL', { emitEnded: false });

      this.emit('session-error', {
        session_id: sessionId,
        error: err.message,
        type: 'startup'
      });

      throw err;
    }
  }

}

export default CopilotProvider;
