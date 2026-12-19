/**
 * ASK GROK WHAT IT OFFERS: `grok models` prints the list.
 *
 * Answers the one query shape every agent's model query answers
 * (clarity-server/lib/modelCatalog/liveQuery.js):
 *   { models: string[], default_model, efforts? }   it answered
 *   { models: [], reason }                          it did not, and why
 */

import { resolveGrokCommand, withGrokBinOnPath, GROK_EFFORT_LEVELS } from './grokCommand.js';

/** "This agent offers nothing here, and this is why." */
const unavailable = (reason) => ({ models: [], reason });

// A bound on a CHILD PROCESS, not a lifecycle watchdog. `grok models` is a
// short-lived command that either prints a list or fails; if the binary wedges
// (no network, a hung auth refresh) the catalog refresh must not wedge with it.
const QUERY_TIMEOUT_MS = 10_000;

/**
 * Parse `grok models` output.
 *
 * Verbatim, from a live run against @xai-official/grok v1.0.5 (2026-08-11):
 *
 *     Default model: grok-4.6
 *     Available models:
 *       * grok-4.6 (default)
 *       - grok-4.5
 *
 * `*` marks the default and `-` the rest; the trailing "(default)" is noise.
 * Anything that does not look like a list item is ignored, so a login banner or
 * an update notice printed above the list does not corrupt the result.
 *
 * Exported for tests: this is a text format owned by somebody else, so it is the
 * part most likely to break silently when the CLI changes.
 *
 * @returns {{models: string[], default_model: string|null}}
 */
export function parseGrokModels(stdout) {
    const models = [];
    let defaultModel = null;

    for (const line of String(stdout || '').split(/\r?\n/)) {
        const trimmed = line.trim();

        const declaredDefault = trimmed.match(/^Default model:\s*(\S+)/i);
        if (declaredDefault) {
            defaultModel = declaredDefault[1];
            continue;
        }

        const item = trimmed.match(/^[*-]\s+(\S+)/);
        if (item && item[1] !== '(default)') models.push(item[1]);
    }

    // De-dup while keeping order: the CLI lists the default under both the
    // "Default model:" line and the bulleted list, and a picker must not show
    // the same model twice.
    const seen = new Set();
    const unique = models.filter(id => (seen.has(id) ? false : seen.add(id)));

    // Only trust a declared default that is actually in the list. NO GUESS when
    // it declares none (2026-12-01): a project with no model is then started
    // with none, and Grok runs its own.
    if (defaultModel && !unique.includes(defaultModel)) defaultModel = null;

    return { models: unique, default_model: defaultModel };
}

/**
 * Ask the Grok CLI what it offers.
 *
 * Uses the SAME binary resolution and PATH fixups as a real Grok session
 * (resolveGrokCommand / withGrokBinOnPath). If it used its own, this could
 * report "Grok unavailable" on a box where sessions start perfectly well.
 *
 * @param {object} ctx - the plugin context (commandInstalled, runCli)
 */
export async function queryGrokModels(ctx, { command = resolveGrokCommand() } = {}) {
    if (!(await ctx.commandInstalled(command))) {
        console.log('[MODELS] Grok is not installed - not asked.');
        return unavailable('Grok is not installed');
    }

    const { error, stdout } = await ctx.runCli(command, ['models'], { env: withGrokBinOnPath(process.env, command), timeout: QUERY_TIMEOUT_MS });
    if (error) {
        const why = error.message.split('\n')[0];
        console.log(`[MODELS] Grok live query unavailable: ${why}`);
        return unavailable(`Grok did not list its models: ${why}`);
    }

    const parsed = parseGrokModels(stdout);
    if (parsed.models.length === 0) {
        // It ran and said nothing useful — a changed output format, or signed
        // out. Either way, do not adopt an empty list as an answer.
        console.warn('[MODELS] `grok models` ran but no models were parsed from its output.');
        return unavailable('Grok ran but listed no models (it may be signed out)');
    }

    console.log(`[MODELS] Grok answered live with ${parsed.models.length} model(s), default ${parsed.default_model}`);
    // `grok models` does not describe effort; the levels are the ones its own
    // --reasoning-effort flag takes (grokCommand.js), the same for every model.
    const efforts = Object.fromEntries(parsed.models.map(id => [id, GROK_EFFORT_LEVELS]));
    return { ...parsed, efforts };
}
