/**
 * The Copilot connector: GitHub Copilot CLI over ACP.
 *
 * Clarity's session core (AcpProviderBase) owns the session; this holds only
 * what is genuinely Copilot-specific:
 *   - spawn argv: `copilot --acp --stdio --allow-all --no-ask-user` + tuning flags
 *   - model/agent/effort set over ACP after the session opens (the CLI ignores
 *     the launch flags in ACP mode)
 *   - nothing about resume: the core asks the agent (session/list + session/load,
 *     measured on 1.0.91), which retired the old events.jsonl history injection.
 *
 * A PLUGIN (clarity-server/plugins/copilot): this file imports nothing from
 * Clarity. The ACP client and helpers come from the plugin context
 * (lib/plugins.js), the same way an outside plugin gets them.
 */

// --effort <level>: none|low|medium|high|xhigh|max. Skip falsy/'default'/invalid.
const EFFORT_LEVELS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

// --allow-all + --no-ask-user: full autonomous mode (no permission prompts,
// no clarifying questions). Mirrors ACPClient's default — keep in sync.
const BASE_ARGS = ['--acp', '--stdio', '--allow-all', '--no-ask-user'];

/**
 * The Copilot connector, built on what Clarity hands a plugin.
 * @param {{ACPClient: Function, resolveCommand: Function}} ctx
 */
export function defineCopilotConnector(ctx) {
  return {
    source: 'copilot-cli',
    logPrefix: 'CP',
    capabilities: { model_change: true, effort_change: true, permissions: true, resume: true, list_sessions: true, cancel: true },

    /**
     * options.command overrides the binary (string, or [binary, ...prefixArgs]);
     * options.context → --context; options.agentArgs are appended verbatim.
     */
    createClient(options, session) {
      const { command, prefixArgs } = ctx.resolveCommand(options, 'copilot');
      const commandArgs = [...prefixArgs, ...BASE_ARGS.filter(a => !(options.look_only && a === '--allow-all'))];

      // --model, --effort and --agent are NOT flags here: in ACP mode Copilot
      // ignores them, so configure() sets each over ACP. --context has no ACP
      // option, so the flag is the only way to set it.
      if (options.context && options.context !== 'default') {
        if (options.context === 'long_context') commandArgs.push('--context', 'long_context');
        else session.log('START', 'ignoring invalid context', { context: options.context });
      }
      if (Array.isArray(options.agentArgs)) {
        for (const a of options.agentArgs) {
          if (typeof a === 'string' && a.length) commandArgs.push(a);
        }
      }

      // Per-project prompt idle timeout; undefined → ACPClient's generous default.
      const promptTimeoutMs = options.promptTimeoutMinutes > 0 ? options.promptTimeoutMinutes * 60000 : undefined;
      session.log('START', 'spawning Copilot', {
        model: options.model || 'auto', effort: options.effort || null, context: options.context || null,
        agent: options.agent || null, command, args: commandArgs
      });
      return new ctx.ACPClient({ command, commandArgs, promptTimeoutMs });
    },

    /**
     * Looking at a picture (lib/describePictures.js): a small model of the ones
     * this plan lists, by the names their makers give small models; with none,
     * Copilot's own choice.
     */
    pictureOptions(models) {
      return { model: models.find(m => /haiku|luna|-mini|flash/i.test(m.id))?.id || null, effort: 'low' };
    },

    /**
     * Model, custom agent and effort, set after the session exists. Each is
     * best-effort: a bad value is logged and skipped, never blocking a start.
     */
    async configure(client, opened, options, session) {
      const id = opened.sessionId;
      try {
        if (options.model && options.model !== 'auto') await client.setModel(id, options.model);
      } catch (e) {
        session.log('START', 'set_model failed (continuing)', { model: options.model, error: e.message });
      }
      try {
        if (options.agent) await client.setConfigOption(id, 'agent', options.agent);
      } catch (e) {
        session.log('START', 'set agent failed (continuing)', { agent: options.agent, error: e.message });
      }
      try {
        if (options.effort && options.effort !== 'default' && EFFORT_LEVELS.includes(options.effort)) {
          await client.setConfigOption(id, 'reasoning_effort', options.effort);
        }
      } catch (e) {
        session.log('START', 'set reasoning_effort failed (continuing)', { effort: options.effort, error: e.message });
      }
      return null;
    }
  };
}
