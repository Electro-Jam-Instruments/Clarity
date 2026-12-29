/**
 * THE CODEX PLUGIN, shipped with Clarity: OpenAI Codex over ACP.
 *
 * Everything Clarity knows about Codex is in this folder. The core names it in
 * one place only, shared/config/builtinPlugins.js (its id and name, so the page
 * knows it before any server answers). Nothing here imports Clarity: what a
 * plugin needs arrives as `ctx` (clarity-server/lib/plugins.js), exactly as it
 * does for a plugin installed from outside. That makes this the example to copy.
 */

import path from 'path';
import fs from 'fs';
import { defineCodexConnector } from './CodexProvider.js';
import { codexUsage } from './usage.js';

const COMMAND = 'codex-acp';

/**
 * Find the auth check anywhere in the `codex doctor` report.
 *
 * Walks rather than indexing a fixed path: this is somebody else's report shape
 * and it will move. A walk that finds nothing degrades to "ready", which is the
 * safe direction - better to offer an agent that then complains than to hide one
 * that works.
 */
export function findAuthCheck(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.category === 'auth' && node.status) return node;
    for (const value of Object.values(node)) {
        const found = findAuthCheck(value);
        if (found) return found;
    }
    return null;
}

function packageVersion(dir, pkg) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', ...pkg.split('/'), 'package.json'), 'utf8')).version || null; } catch { return null; }
}

export default {
    apiVersion: 2,
    id: 'codex',
    displayName: 'Codex',
    transport: 'acp',

    createConnector(ctx) {
        return defineCodexConnector(ctx);
    },

    /** The models and efforts the bridge offers, read off a throwaway session. */
    queryModels(ctx, { command = COMMAND, commandArgs = [] } = {}) {
        return ctx.queryAcpConfigModels({ type: 'codex', label: 'Codex', command, commandArgs });
    },

    /**
     * Installed and signed in? `codex doctor --json`: Codex's own health report,
     * whose auth check is exactly the question. Better than an ACP handshake: the
     * bridge completes `initialize` with no credentials and only fails at
     * `session/new` with -32000 "Authentication required" (measured 2026-09-07).
     *
     * The ChatGPT sign-in is the default and not billed per token; the remedy for
     * a missing one is `codex login`, or copying `~/.codex/auth.json` from a
     * signed-in box. A key that is set (CODEX_API_KEY or OPENAI_API_KEY) is used
     * instead and reported as such (Brett, 2026-11-13).
     */
    async detect(ctx) {
        const { run, isMissing, keySet, MISSING, UNAUTHENTICATED, READY, USING_KEY } = ctx.agentProbe;
        const { stdout, error } = await run('codex', ['doctor', '--json'], process.env);
        if (isMissing(error)) return { state: MISSING, detail: 'Codex CLI is not installed' };
        if (keySet('CODEX_API_KEY', 'OPENAI_API_KEY')) return { state: READY, detail: USING_KEY };
        try {
            const auth = findAuthCheck(JSON.parse(stdout));
            if (auth && auth.status === 'fail') {
                return { state: UNAUTHENTICATED, detail: 'Run `codex login`, or copy ~/.codex/auth.json from a signed-in machine' };
            }
            return { state: READY, detail: 'signed in' };
        } catch {
            return { state: UNAUTHENTICATED, detail: 'codex doctor could not be read' };
        }
    },

    /**
     * The program a Codex session runs, for GET /api/agents/in-use and the
     * agents' updater. The bridge carries its own Codex, so both versions count.
     */
    usage: (_ctx, range) => codexUsage(range),

    async programs(ctx) {
        const found = await ctx.onPath(COMMAND);
        let version = null;
        if (found) {
            const dir = path.dirname(found);
            const bridge = packageVersion(dir, '@agentclientprotocol/codex-acp');
            const inner = bridge ? packageVersion(path.join(dir, 'node_modules', '@agentclientprotocol', 'codex-acp'), '@openai/codex') : null;
            version = bridge ? (inner ? `${bridge} (Codex ${inner})` : bridge) : null;
        }
        return [{ name: COMMAND, label: 'Codex (Clarity bridge)', path: found, found_by: 'PATH', version }];
    },
};
