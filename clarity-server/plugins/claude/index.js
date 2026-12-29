/**
 * THE CLAUDE CODE PLUGIN: Claude Code in Clarity's one session core.
 *
 * Claude Code does not speak ACP. Its connector makes a ClaudeClient, which
 * runs the `claude` program in stream-json mode and has the shape of
 * ctx.ACPClient (ClaudeClient.js). Its output becomes the messages Claude Code
 * sessions have always shown (translate.js), and a resumed session's history
 * comes from Claude Code's own transcripts (transcripts.js).
 */

import ClaudeClient from './ClaudeClient.js';
import { findClaudeCli } from './cli.js';
import { latestConversation, transcriptFile } from './transcripts.js';
import { claudeUsage } from './usage.js';
import { queryClaudeModels } from '../../lib/modelCatalog/liveQuery.js';

export function defineClaudeConnector(ctx) {
    return {
        source: 'claude-cli',
        logPrefix: 'CLAUDE',
        // Every start goes on with the folder's last conversation unless the start
        // says not to (New), as Claude Code sessions always have.
        resumeByDefault: true,

        createClient(options, session) {
            const { command, prefixArgs } = ctx.resolveCommand(options, findClaudeCli());
            return new ClaudeClient({ command, prefixArgs, options, session, ctx });
        },

        /**
         * The folder's most recent conversation, as `claude --continue` picks it.
         * Claude Code keeps it in its own folder, so a project folder with no
         * files can still have one (#120).
         */
        findSession(workingDir) {
            return latestConversation(workingDir);
        },

        /**
         * A project that shares its folder (continue: false) resumes only its own
         * last conversation, by id - and only while Claude Code still has it:
         * transcripts are pruned by age, and a missing one is forgotten.
         */
        findOwnSession(workingDir, session, options) {
            const id = ctx.ownConversation.get(options.project_id);
            if (!id) return null;
            if (transcriptFile(workingDir, id)) return id;
            ctx.ownConversation.clear(options.project_id);
            return null;
        },

        hasResumableSession(workingDir) {
            return !!latestConversation(workingDir);
        },

        /**
         * Looking at a picture (lib/describePictures.js): Haiku, whichever this
         * install offers, with no tools and none of the person's own add-ons
         * (--safe-mode keeps the sign-in).
         */
        pictureOptions(models) {
            const small = models.find(m => /haiku/i.test(m.resolved_model || m.id));
            return { model: small?.id || null, effort: small && !small.efforts ? null : 'low', alwaysApprove: false, agentArgs: ['--safe-mode', '--strict-mcp-config', '--tools', ''] };
        },

        /** The model the session was started on; its size when the choice names one. */
        configure(_client, _opened, options) {
            return { model: options.model || null };
        },
    };
}

export default {
    apiVersion: 2,
    id: 'claude',
    displayName: 'Claude Code',
    transport: 'acp',
    features: ['spawnAgent', 'clientMessages', 'ownConversation'],
    launchOptions: ['alwaysApprove'],
    projectSettings: {
        chrome: { type: 'boolean', default: false, description: 'Start Claude Code with --chrome.' },
    },
    capabilities: {
        model_change: true,
        effort_change: true,
        permissions: false,
        resume: true,
        list_sessions: false,
        cancel: true,
        questions: false,
    },

    createConnector(ctx) {
        return defineClaudeConnector(ctx);
    },

    queryModels() {
        return queryClaudeModels();
    },

    /**
     * Installed and signed in? `claude auth status --json`, asked of the program
     * sessions start (findClaudeCli, so CLAUDE_CMD_PATH counts): asking a
     * different `claude` could call Claude Code missing on a machine that runs
     * it. The plan is worth saying: "max" and "pro" change what to expect.
     */
    async detect(ctx) {
        const { run, keySet, isMissing, USING_KEY, MISSING, UNAUTHENTICATED, READY } = ctx.agentProbe;
        const command = findClaudeCli();
        if (!(await ctx.commandInstalled(command))) return { state: MISSING, detail: 'Claude Code is not installed' };
        const { ok, stdout, error } = await run(command, ['auth', 'status', '--json'], process.env);
        if (!ok && isMissing(error)) return { state: MISSING, detail: 'Claude Code is not installed' };
        if (keySet('ANTHROPIC_API_KEY')) return { state: READY, detail: USING_KEY };
        try {
            const status = JSON.parse(stdout);
            if (!status.loggedIn) return { state: UNAUTHENTICATED, detail: 'Run `claude auth login`' };
            return {
                state: READY,
                detail: status.subscriptionType ? `signed in (${status.subscriptionType})` : 'signed in',
                account: status.email || null
            };
        } catch {
            // It ran but said something unparseable: installed, state unknown. Not
            // "not signed in" on a parse failure, which sends someone to fix an
            // auth problem they may not have.
            return { state: ok ? READY : UNAUTHENTICATED, detail: 'auth status could not be read' };
        }
    },

    usage: (_ctx, range) => claudeUsage(range),

    programs() {
        return [{ name: 'claude', label: 'Claude Code', path: findClaudeCli(), found_by: process.env.CLAUDE_CMD_PATH ? 'CLAUDE_CMD_PATH' : "Claude's install locations" }];
    },
};
