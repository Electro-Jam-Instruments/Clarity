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
 *   plugins  their own detect(ctx), with the helpers in ./probe.js (Codex:
 *            `codex doctor --json`; Copilot: whether the model query's ACP
 *            session opened; Grok: `grok models` - clarity-server/plugins/<id>)
 */

import claudePlugin from '../../plugins/claude/index.js';
import { pluginDetectors, pluginContext } from '../plugins.js';
import { MISSING, UNAUTHENTICATED, READY } from './probe.js';

export { MISSING, UNAUTHENTICATED, READY };

/**
 * A plugin's own probe. One that throws, or answers without a known state, is
 * reported as not signed in with its words, never as missing: it is installed
 * (it is loaded), and hiding it would hide the reason.
 */
async function detectWithPlugin(id, detect, info) {
    try {
        const r = await detect(info);
        if (r && [MISSING, UNAUTHENTICATED, READY].includes(r.state)) return r;
        return { state: UNAUTHENTICATED, detail: `the ${id} plugin's check gave no state` };
    } catch (e) {
        return { state: UNAUTHENTICATED, detail: `the ${id} plugin's check failed: ${e.message}` };
    }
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
    const plugins = pluginDetectors();
    const [claude, ...fromPlugins] = await Promise.all([
        claudePlugin.detect(pluginContext('claude')),
        ...plugins.map(({ id, detect }) => detectWithPlugin(id, detect, { reachable: reached.has(id) }))
    ]);
    const map = { claude };
    plugins.forEach(({ id }, i) => { map[id] = fromPlugins[i]; });
    return map;
}

/** Convenience: is this agent worth offering at all? */
export function isOfferable(entry) {
    return Boolean(entry) && entry.state !== MISSING;
}
