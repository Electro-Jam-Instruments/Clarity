/**
 * THE GROK PLUGIN, shipped with Clarity: xAI's Grok CLI over ACP
 * (`grok agent ... stdio`).
 *
 * Everything Clarity knows about Grok is in this folder. The core names it in
 * one place only, shared/config/builtinPlugins.js (its id and name, so the page
 * knows it before any server answers). Nothing here imports Clarity: what a
 * plugin needs arrives as `ctx` (clarity-server/lib/plugins.js).
 */

import { defineGrokConnector } from './GrokProvider.js';
import { grokUsage } from './usage.js';
import { resolveGrokCommand, withGrokBinOnPath } from './grokCommand.js';
import { queryGrokModels } from './models.js';

export default {
    apiVersion: 2,
    id: 'grok',
    displayName: 'Grok',
    transport: 'acp',
    // Grok's own launch settings from projects.json: always_approve and sandbox.
    launchOptions: ['alwaysApprove', 'sandbox'],

    createConnector(ctx) {
        return defineGrokConnector(ctx);
    },

    /** `grok models`; the efforts are the ones its --reasoning-effort flag takes. */
    queryModels(ctx, opts) {
        return queryGrokModels(ctx, opts);
    },

    /**
     * Installed and signed in? `grok models` - the same probe the model query
     * uses: if it can list models it is usable, and if it cannot, it is not. A
     * box where the picker works but sessions are refused would be a
     * contradiction nobody would think to look for.
     */
    async detect(ctx) {
        const { run, isMissing, keySet, MISSING, UNAUTHENTICATED, READY, USING_KEY } = ctx.agentProbe;
        const command = resolveGrokCommand();
        const { ok, stdout, stderr, error } = await run(command, ['models'], withGrokBinOnPath(process.env, command));
        if (!ok && isMissing(error)) return { state: MISSING, detail: 'Grok CLI is not installed' };

        if (ok && /grok-/i.test(stdout)) return { state: READY, detail: keySet('XAI_API_KEY') ? USING_KEY : 'signed in' };
        if (keySet('XAI_API_KEY')) return { state: READY, detail: USING_KEY };

        const said = `${stdout} ${stderr}`;
        if (/login|auth|sign in|unauthor/i.test(said)) return { state: UNAUTHENTICATED, detail: 'Run `grok login`' };
        return { state: UNAUTHENTICATED, detail: 'Grok did not return a model list' };
    },

    /** The program a Grok session runs, found the way a session finds it; core asks it for its version. */
    usage: (_ctx, range) => grokUsage(range),

    async programs(ctx) {
        const command = resolveGrokCommand();
        return [command === 'grok'
            ? { name: 'grok', label: 'Grok', path: await ctx.onPath('grok'), found_by: 'PATH' }
            : { name: 'grok', label: 'Grok', path: command, found_by: "Grok's install folder" }];
    },
};
