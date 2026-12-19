/**
 * WHAT EVERY AGENT PROBE SHARES (lib/agents/detect.js, and plugins' detect(ctx)
 * through ctx.agentProbe): the three states, a bounded run, and the same words
 * for "not there" and "using an API key", whoever's probe it is.
 */

import { runCli } from '../platform.js';

// A bound on a child process, not a lifecycle watchdog. A wedged CLI must not
// wedge the answer — "we could not tell in 10 seconds" is itself an answer.
export const PROBE_TIMEOUT_MS = 10_000;

export const MISSING = 'missing';
export const UNAUTHENTICATED = 'unauthenticated';
export const READY = 'ready';

/**
 * Run a command and hand back everything a probe might need to judge.
 * Never rejects — a failure IS the signal here.
 */
export function run(command, args, env) {
    // runCli (lib/platform.js) starts the npm .cmd shims `claude` and `codex` on
    // Windows - execFile without a shell cannot, and fails ENOENT, which this
    // module would then report as "not installed" (measured: it once said
    // "Claude Code is not installed" on a machine running Claude Code).
    return runCli(command, args, { env, timeout: PROBE_TIMEOUT_MS })
        .then(({ error, stdout, stderr }) => ({ ok: !error, stdout, stderr, error }));
}

// AN API KEY THAT IS SET IS USED, and the status says so, so it is always clear
// which agent bills per token. Standard names only: ANTHROPIC_API_KEY (Claude),
// CODEX_API_KEY / OPENAI_API_KEY (Codex), XAI_API_KEY (Grok), COPILOT_GITHUB_TOKEN
// (Copilot - never GH_TOKEN, which is this server's git-push credential).
export const USING_KEY = 'using an API key';
export function keySet(...names) {
    return names.some(n => String(process.env[n] || '').trim() !== '');
}

/** ENOENT means the binary is not there; anything else means it ran and failed. */
export function isMissing(error) {
    return Boolean(error && (error.code === 'ENOENT' || /not recognized|not found|ENOENT/i.test(error.message || '')));
}
