/**
 * WHICH AGENTS CAN THIS MACHINE ACTUALLY RUN? (docs/TODOs/017 Phase 6)
 *
 * A different question from "which models" — that is lib/modelCatalog. This one
 * is about the agent itself: is the CLI here, and is it signed in?
 *
 * WHY IT MATTERS: every machine currently offers every session type regardless.
 * A box with no Grok still shows "New Grok session", which then fails at start;
 * a box with Codex installed but not signed in fails at the FIRST SEND, several
 * steps after the point where it could have said so. For a screen-reader user
 * that is the worst shape of failure — you commit to a path, then find out.
 *
 * THREE STATES, deliberately, because they need different words:
 *   - missing        the CLI is not installed. Nothing to offer.
 *   - unauthenticated  installed but not signed in. Offerable, but say so —
 *                      this is a five-second fix, not a broken machine.
 *   - ready          installed and signed in.
 *
 * "installed but not signed in" is NOT the same as "not there", and collapsing
 * them would tell someone to install software they already have.
 *
 * EVERY PROBE IS THE AGENT'S OWN. No guessing from file paths or PATH lookups:
 *   claude   `claude auth status --json`  -> { loggedIn, subscriptionType, ... }
 *   grok     `grok models`                -> the list, or a failure
 *   codex    `codex doctor --json`        -> a purpose-built health report whose
 *                                            auth.credentials check is exactly
 *                                            this question
 *   copilot  ACP `initialize` handshake   -> succeeds/fails; auth surfaces later
 */

import { runCli } from '../platform.js';
import { commandInstalled } from './commandInstalled.js';
import { findClaudeCli } from '../../src/DirectCliSessionManager.js';
import { resolveGrokCommand, withGrokBinOnPath } from '../../src/providers/grok/grokCommand.js';

// A bound on a child process, not a lifecycle watchdog. A wedged CLI must not
// wedge the answer — "we could not tell in 10 seconds" is itself an answer.
const PROBE_TIMEOUT_MS = 10_000;

export const MISSING = 'missing';
export const UNAUTHENTICATED = 'unauthenticated';
export const READY = 'ready';

/**
 * Run a command and hand back everything a probe might need to judge.
 * Never rejects — a failure IS the signal here.
 */
function run(command, args, env) {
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
const USING_KEY = 'using an API key';
function keySet(...names) {
    return names.some(n => String(process.env[n] || '').trim() !== '');
}

/** ENOENT means the binary is not there; anything else means it ran and failed. */
function isMissing(error) {
    return Boolean(error && (error.code === 'ENOENT' || /not recognized|not found|ENOENT/i.test(error.message || '')));
}

/**
 * Claude Code — `claude auth status --json`.
 * Reports loggedIn plus the plan, which is worth surfacing: "max" vs "pro"
 * changes what a user should expect from the same machine.
 *
 * THE PROGRAM A SESSION STARTS (findClaudeCli, so CLAUDE_CMD_PATH counts), looked
 * for first: asking a different `claude` than the one sessions run could call
 * Claude Code missing on a machine that runs it, or present where it is not.
 */
async function detectClaude() {
    const command = findClaudeCli();
    if (!(await commandInstalled(command))) return { state: MISSING, detail: 'Claude Code is not installed' };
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
        // It ran but said something unparseable — installed, state unknown. Do
        // not claim "not signed in" on a parse failure; that sends someone to
        // fix an auth problem they may not have.
        return { state: ok ? READY : UNAUTHENTICATED, detail: 'auth status could not be read' };
    }
}

/**
 * Grok — `grok models`.
 * The same probe the model catalog uses: if it can list models it is usable, and
 * if it cannot, it is not. One command answering both questions is deliberate —
 * a box where the picker works but sessions are refused would be a contradiction
 * nobody would think to look for.
 */
async function detectGrok() {
    const command = resolveGrokCommand();
    const { ok, stdout, stderr, error } = await run(command, ['models'], withGrokBinOnPath(process.env, command));
    if (!ok && isMissing(error)) return { state: MISSING, detail: 'Grok CLI is not installed' };

    if (ok && /grok-/i.test(stdout)) return { state: READY, detail: keySet('XAI_API_KEY') ? USING_KEY : 'signed in' };
    if (keySet('XAI_API_KEY')) return { state: READY, detail: USING_KEY };

    const said = `${stdout} ${stderr}`;
    if (/login|auth|sign in|unauthor/i.test(said)) return { state: UNAUTHENTICATED, detail: 'Run `grok login`' };
    return { state: UNAUTHENTICATED, detail: 'Grok did not return a model list' };
}

/**
 * Codex — `codex doctor --json`.
 *
 * Codex ships a health command built for exactly this, and its `auth.credentials`
 * check is the question. Better than inferring from an ACP handshake: the bridge
 * happily completes `initialize` with no credentials and only fails at
 * `session/new` with -32000 "Authentication required" — so a handshake-only probe
 * would report a machine ready that cannot open a session (measured 2026-09-07).
 *
 * AUTH: THE LOGIN, OR AN API KEY. The ChatGPT sign-in is the default and is not
 * billed per token; the remedy reported for a missing one is `codex login` - or,
 * for a machine you cannot reach a browser from, copying `~/.codex/auth.json`
 * from a signed-in box. An API key that is set (CODEX_API_KEY or OPENAI_API_KEY)
 * is used instead and reported as such (Brett, 2026-11-13: keys are allowed for
 * every agent).
 */
async function detectCodex() {
    const { stdout, error } = await run('codex', ['doctor', '--json'], process.env);
    if (isMissing(error)) return { state: MISSING, detail: 'Codex CLI is not installed' };
    if (keySet('CODEX_API_KEY', 'OPENAI_API_KEY')) return { state: READY, detail: USING_KEY };

    try {
        const report = JSON.parse(stdout);
        const auth = findAuthCheck(report);
        if (auth && auth.status === 'fail') {
            return { state: UNAUTHENTICATED, detail: 'Run `codex login`, or copy ~/.codex/auth.json from a signed-in machine' };
        }
        return { state: READY, detail: 'signed in' };
    } catch {
        return { state: UNAUTHENTICATED, detail: 'codex doctor could not be read' };
    }
}

/**
 * Find the auth check anywhere in the doctor report.
 *
 * Walks rather than indexing a fixed path: this is somebody else's report shape
 * and it will move. A walk that finds nothing degrades to "ready", which is the
 * safe direction — better to offer an agent that then complains than to hide one
 * that works.
 */
function findAuthCheck(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.category === 'auth' && node.status) return node;
    for (const value of Object.values(node)) {
        const found = findAuthCheck(value);
        if (found) return found;
    }
    return null;
}

/**
 * Copilot — the ACP `initialize` handshake, via the model catalog's live query.
 *
 * Deliberately NOT a second spawn. Phase 5 already starts `copilot --acp` to read
 * config options, and a `session/new` that returns a session id is proof of both
 * "installed" and "usable". Probing again would double the startup cost to learn
 * something already known.
 */
async function detectCopilotFrom(copilotProbeSucceeded) {
    if (copilotProbeSucceeded) return { state: READY, detail: keySet('COPILOT_GITHUB_TOKEN') ? USING_KEY : 'signed in' };
    // Not there at all is a different answer from "there, not signed in": an
    // agent that is not installed is not offered (it used to be listed on every
    // machine, installed or not).
    if (!(await commandInstalled('copilot'))) return { state: MISSING, detail: 'Copilot CLI is not installed' };
    return { state: UNAUTHENTICATED, detail: 'Run `copilot login`' };
}

/**
 * Detect every agent, in parallel.
 *
 * @param {object} [context] - `reachable` (session types) lets the catalog share
 *        which agents its own ACP live queries opened a session on.
 * @returns {Promise<object>} sessionType -> { state, detail, account? }
 */
export async function detectAgents(context = {}) {
    const reached = new Set(context.reachable || []);
    const [claude, grok, codex, copilot] = await Promise.all([
        detectClaude(), detectGrok(), detectCodex(), detectCopilotFrom(reached.has('copilot'))
    ]);
    return { claude, grok, codex, copilot };
}

/** Convenience: is this agent worth offering at all? */
export function isOfferable(entry) {
    return Boolean(entry) && entry.state !== MISSING;
}
