/**
 * THE COPILOT PLUGIN, shipped with Clarity: GitHub Copilot CLI over ACP.
 *
 * Everything Clarity knows about running Copilot is in this folder. The core
 * names it in two places only: shared/config/builtinPlugins.js (its id and name,
 * so the page knows it before any server answers) and DEFAULT_ACP_SESSION_TYPE
 * (the agent a project without a session_type gets). Nothing here imports
 * Clarity: what a plugin needs arrives as `ctx` (clarity-server/lib/plugins.js).
 *
 * The ACP client and the event normalizer it uses stay in core
 * (src/providers/copilot/): every ACP agent shares them, not only Copilot.
 */

import os from 'os';
import path from 'path';
import { defineCopilotConnector } from './CopilotProvider.js';
import { copilotUsage } from './usage.js';

const COMMAND = 'copilot';

/**
 * Where Copilot keeps the record of a session: `<COPILOT_HOME or ~/.copilot>/
 * session-state/<session id>/`, holding a workspace.yaml that names its folder
 * (measured, Copilot CLI 1.0.114, 2026-11-21). The model query removes the one
 * its throwaway session leaves.
 */
export const copilotSessionFolder = (sessionId) =>
    path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state', sessionId);

export default {
    apiVersion: 2,
    id: 'copilot',
    displayName: 'Copilot',
    transport: 'acp',
    // Copilot's own launch settings from projects.json: --context, and the custom agent.
    launchOptions: ['context', 'agent'],

    createConnector(ctx) {
        return defineCopilotConnector(ctx);
    },

    /**
     * The models THIS account can run, read off a throwaway ACP session. A plan
     * with no model selector (Free) answers with no list, and is still reachable.
     */
    queryModels(ctx, { command = COMMAND, commandArgs } = {}) {
        return ctx.queryAcpConfigModels({ type: 'copilot', label: 'Copilot', command, commandArgs, sessionFolder: copilotSessionFolder });
    },

    /**
     * Installed and signed in? Deliberately not a second spawn: the model query
     * already opened a session on `copilot --acp`, and that is proof of both.
     * The token Copilot reads is COPILOT_GITHUB_TOKEN - never GH_TOKEN, which is
     * this server's git-push credential.
     */
    async detect(ctx, { reachable } = {}) {
        const { keySet, MISSING, UNAUTHENTICATED, READY, USING_KEY } = ctx.agentProbe;
        if (reachable) return { state: READY, detail: keySet('COPILOT_GITHUB_TOKEN') ? USING_KEY : 'signed in' };
        // Not there at all is a different answer from "there, not signed in".
        if (!(await ctx.onPath(COMMAND))) return { state: MISSING, detail: 'Copilot CLI is not installed' };
        return { state: UNAUTHENTICATED, detail: 'Run `copilot login`' };
    },

    /** The program a Copilot session runs; core asks it for its version. */
    usage: (_ctx, range) => copilotUsage(range),

    async programs(ctx) {
        return [{ name: COMMAND, label: 'GitHub Copilot CLI', path: await ctx.onPath(COMMAND), found_by: 'PATH' }];
    },
};
