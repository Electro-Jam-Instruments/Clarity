/**
 * The Codex connector — OpenAI Codex sessions over ACP (docs/TODOs/017, C1-C3).
 *
 * Codex speaks the same Agent Client Protocol as Copilot and Grok, so the whole
 * session — prompt lifecycle, event normalisation, FS/terminal dispatch,
 * permission handling, teardown — is Clarity's session core (AcpProviderBase).
 * This file holds only what is Codex-specific.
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
 *
 * 2. NO `authenticate` RPC. The Codex bridge reads stored credentials itself.
 *    It completes `initialize` with no credentials at all and only refuses at
 *    `session/new`, with -32000 "Authentication required" — so a failure there
 *    means SIGN IN, and startupError says exactly that.
 *
 * 3. RESUME CANNOT SCAN FILES. Codex keeps state in SQLite under ~/.codex, so
 *    resume ASKS the agent (session/list, then session/load) — the core's
 *    default when a connector has no findSession.
 *
 * AUTH: THE LOGIN, OR A KEY THAT IS SET. By default the bridge uses the stored
 * ChatGPT sign-in (`codex login`), which is not billed per token. Brett,
 * 2026-11-13: API keys are allowed for every agent - so when CODEX_API_KEY or
 * OPENAI_API_KEY is set, the session signs in with the bridge's `api-key` method
 * (it reads the key from the environment itself), and bills that key.
 *
 * A PLUGIN (clarity-server/plugins/codex): this file imports nothing from
 * Clarity. The ACP client and applyModel come from the plugin context
 * (lib/plugins.js), the same way an outside plugin gets them.
 */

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

/**
 * The Codex connector, built on what Clarity hands a plugin.
 * @param {{ACPClient: Function, applyModel: Function, resolveCommand: Function}} ctx
 */
export function defineCodexConnector(ctx) {
  return {
    source: SOURCE,
    logPrefix: 'CX',
    // Measured in a real Codex session (2026-11-14): the last agent_message_chunk,
    // then usage_update, then - sometimes 4 s later - the end of the prompt. The
    // usage report is Codex saying it has finished writing.
    usageClosesMessage: true,
    resumeByDefault: true,
    capabilities: { model_change: true, effort_change: true, permissions: true, resume: true, list_sessions: true, cancel: true },

    createClient(options, session) {
      const resolved = ctx.resolveCommand(options, DEFAULT_COMMAND);
      const command = resolved.command || DEFAULT_COMMAND;
      const commandArgs = [...resolved.prefixArgs];
      const promptTimeoutMs = options.promptTimeoutMinutes > 0 ? options.promptTimeoutMinutes * 60000 : undefined;
      session.log('START', 'spawning Codex ACP bridge', { command, args: commandArgs });
      return new ctx.ACPClient({ command, commandArgs, promptTimeoutMs });
    },

    /** An API key that is set is used (file header); otherwise no authenticate RPC - see (2). */
    async prepare(client, init) {
      if (codexApiKeyIsSet() && (init?.authMethods || []).some(m => m?.id === 'api-key')) {
        await client.authenticate('api-key');
      }
    },

    /**
     * MODEL AND EFFORT, set after the session exists, never allowed to block a
     * working session. The model really running (what was set, or - when Codex
     * refuses it - what Codex says is current) goes out with session-started, with
     * the refused model, so the app shows the truth.
     */
    /** The model that answered: the last in the turn's model usage (measured, codex-acp 2.16.1). */
    reportedModel(result) {
      const usage = result?._meta?.quota?.model_usage;
      return Array.isArray(usage) && usage.length ? plainCodexModel(usage[usage.length - 1]?.model) : null;
    },

    /** A live model change goes as at start: the model with its effort. */
    liveModelId(opened, model, effort) {
      return codexModelId(opened, model, effort) || model;
    },

    async configure(client, opened, options, session) {
      const wanted = codexModelId(opened, options.model, options.effort);
      const applied = await ctx.applyModel(client, opened, wanted, { session_id: session.session_id, log: session.log });
      const model = plainCodexModel(applied.running_model);
      const modelRefused = applied.model_refused ? options.model : null;
      // Codex starts with full access: a session that only looks starts without.
      if (options.look_only) await client.setConfigOption(opened.sessionId, 'mode', 'read-only');
      // With the bracket form the effort travelled inside the model id.
      const effortInModel = !!wanted && wanted.includes('[');
      // Only values Codex accepts: 'default' is the UI's "send nothing" sentinel,
      // and 'ultracode' is a Claude Code setting, not a reasoning level.
      if (effortInModel) {
        // already set, as part of the model
      } else if (CODEX_EFFORT_LEVELS.includes(options.effort)) {
        try {
          await client.setConfigOption(opened.sessionId, 'reasoning_effort', options.effort);
        } catch (e) {
          session.log('START', 'set reasoning_effort failed (continuing)', { effort: options.effort, error: e.message });
        }
      } else if (options.effort && options.effort !== 'default') {
        session.log('START', 'ignoring effort Codex does not accept', { effort: options.effort, accepted: CODEX_EFFORT_LEVELS.join('/') });
      }
      return { model, model_refused: modelRefused };
    },

    /** Looking at a picture (lib/describePictures.js): Luna, Codex's low-cost model, the newest it lists. */
    pictureOptions(models) {
      return { model: models.find(m => /luna/i.test(m.id))?.id || null, effort: 'low' };
    },

    startupError(err, options) {
      const { command } = ctx.resolveCommand(options, DEFAULT_COMMAND);
      return formatCodexStartupError(err?.message || String(err), command || DEFAULT_COMMAND);
    }
  };
}
