/**
 * A MODEL CHOICE CARRIES ITS CONTEXT SIZE IN ITS ID (Brett, 2026-11-21: offer
 * both sizes where the agent confirms them, and save the choice).
 *
 * One saved field, one path: the id a project saves IS the choice.
 *
 *   opus            the model at its own size (Claude Code says which)
 *   <id>[1m]        Claude Code's own suffix: started with the 1M window
 *   <id>[200k]      Clarity's: started with CLAUDE_CODE_DISABLE_1M_CONTEXT=1,
 *                   which Claude Code reads as "the 200K window"
 *
 * Only Claude Code reads these (lib/modelCatalog/liveQuery.js offers them, and
 * the Claude Code plugin launches them, plugins/claude/cli.js). For any other agent an id is passed
 * through untouched.
 */

const SUFFIXES = [
    ['[1m]', 1000000],
    ['[200k]', 200000]
];

/** The suffix that means "Claude Code with the 1M window turned off". */
export const CONTEXT_200K_SUFFIX = '[200k]';

/**
 * Split a size suffix off a model id.
 * @returns {{ base: string, suffix: string|null, size: number|null }}
 */
export function splitContextSuffix(id) {
    const text = String(id || '');
    const lower = text.toLowerCase();
    for (const [suffix, size] of SUFFIXES) {
        if (lower.endsWith(suffix)) return { base: text.slice(0, -suffix.length), suffix, size };
    }
    return { base: text, suffix: null, size: null };
}

/** "1M", "200K": how a size is said in a model's name. */
export function contextLabel(size) {
    if (!Number.isFinite(size) || size <= 0) return '';
    if (size >= 1000000 && size % 1000000 === 0) return `${size / 1000000}M`;
    return `${Math.round(size / 1000)}K`;
}

/** A model's name without any size in it: "Opus 5.5 (1M context)" -> "Opus 5.5". */
export function plainModelName(name) {
    return String(name || '').replace(/\s*\([^)]*context[^)]*\)\s*$/i, '');
}

/**
 * A MODEL ID, READABLE (Brett, 2026-11-01: a Grok session's status bar said
 * "grok-4.7"). Its id, words capitalised: "grok-4.7" -> "Grok 4.7",
 * "grok-4.7-build-fast" -> "Grok 4.7 Build Fast", "gpt-6.1-sol" -> "GPT 6.1
 * Sol", "claude-opus-5[1m]" -> "Claude Opus 5 1M". The server names a listed
 * id the agent did not describe with it (lib/modelCatalog/localFile.js); the
 * page names a saved model no list has any more with it.
 */
export function readableModelName(id) {
    const ACRONYMS = { gpt: 'GPT', ai: 'AI', '1m': '1M' };
    return String(id).split(/[-_\s[\]]+/).filter(Boolean)
        .map(w => ACRONYMS[w.toLowerCase()] || (/^[a-z]/i.test(w) ? w[0].toUpperCase() + w.slice(1) : w))
        .join(' ');
}

/** A model's name with its size: "Opus 5.5, 1M context". No size known, the name. */
export function sizedModelName(name, size) {
    if (!size) return name;
    return `${plainModelName(name)}, ${contextLabel(size)} context`;
}

/**
 * THE MODEL ACTUALLY ANSWERING, from a session's own messages: the
 * newest that names one - the init row at the start of every turn, or a reply
 * of the session itself (sub-agents' replies are not marked; messageNormalizer).
 * Claude Code's `default` picks the model itself, so this is the only place it
 * is known. Null when nothing has said yet. `<synthetic>` is Claude Code's own
 * stand-in for a reply no model gave, not a model.
 * @param {Array<{metadata?: {model?: string}}>} messages - normalized messages
 * @returns {string|null}
 */
export function answeringModelOf(messages) {
    for (let i = (messages?.length || 0) - 1; i >= 0; i--) {
        const model = messages[i]?.metadata?.model;
        if (typeof model === 'string' && model && !model.startsWith('<')) return model;
    }
    return null;
}

/**
 * A MODEL IN THE PAGE'S WORDS, and for Claude Code's `default` the model that
 * is really answering when that is known: "Default, now Sonnet 5.5, 1M
 * context". `default` is never said as a model it is not running - the list
 * says "Default (Claude Code chooses)" - because what it picks moves.
 * The answering id is named from the list itself: the entry that runs it.
 *
 * @param {Array<{id: string, name?: string, short_name?: string, model_name?: string, resolved_model?: string, context_window?: number}>} models
 * @param {string} id - the chosen entry
 * @param {string|null} [answering] - the model the session's own events name
 * @returns {string|null} null when the list has no such entry
 */
export function modelWordsIn(models, id, answering = null) {
    const entry = models.find(m => m.id === id);
    if (!entry) return null;
    const words = entry.short_name || entry.name || id;
    if (!answering || splitContextSuffix(id).base !== 'default') return words;
    const base = splitContextSuffix(answering).base;
    const runs = models.find(m => {
        const own = splitContextSuffix(m.id).base;
        return own !== 'default' && (own === base || splitContextSuffix(m.resolved_model).base === base);
    });
    return sizedModelName(`${entry.model_name || id}, now ${runs?.model_name || base}`, entry.context_window);
}

/**
 * THE ENTRY THAT RUNS THE SAVED MODEL ITSELF, or null when this list has none.
 *
 * A SAVED MODEL IS NEVER REPLACED BY A DIFFERENT MODEL (Brett, 2026-12-01: a
 * project left on Sonnet came back on an older Opus). Only the same model
 * counts: the saved id itself; else the entry Claude Code says runs it - a saved
 * `opus[1m]` is the `opus` entry that is 1M, a saved `claude-opus-5-5` is the
 * `opus` entry that resolves to it; where the list has that model but not at
 * that size, the model at its own size.
 *
 * NEVER `default`: what it runs moves, so a project saved on a model is
 * not "on default" because default runs that model today.
 *
 * Among several entries for one model, the one named like the saved id is
 * preferred (`opus` for `claude-opus-5-5`), then the first (review M3).
 *
 * @param {Array<{id: string, resolved_model?: string, context_window?: number}>} models
 * @param {string|null} saved
 * @returns {string|null}
 */
export function sameModelIn(models, saved) {
    if (!saved) return null;
    if (models.some(m => m.id === saved)) return saved;

    const want = splitContextSuffix(saved);
    const runs = models.filter(m => {
        const own = splitContextSuffix(m.id).base;
        return own !== 'default' && (own === want.base || m.resolved_model === want.base);
    });
    if (runs.length === 0) return null;

    const atSize = want.size
        ? runs.filter(m => m.context_window === want.size)
        : [];
    const ownSize = runs.filter(m => !splitContextSuffix(m.id).suffix);
    const pool = atSize.length ? atSize : (ownSize.length ? ownSize : runs);

    const rank = (m) => (splitContextSuffix(m.id).base === want.base ? 0 : want.base.includes(splitContextSuffix(m.id).base) ? 1 : 2);
    return pool.reduce((best, m) => (rank(m) < rank(best) ? m : best)).id;
}

/**
 * THE MODEL A PROJECT IS STARTED ON - the one rule, for the server's launch
 * (lib/modelCatalog offeredModel) and the page's picker alike, so what is shown
 * is what runs (Brett, 2026-10-30).
 *
 *   - no saved model: the agent's default;
 *   - the agent has no list here: the saved model as it is (nothing to check it
 *     against; the agent itself accepts or refuses it);
 *   - the saved model, or the entry that runs that same model (sameModelIn);
 *   - else the agent's OWN default - never another named model. A saved model
 *     the list no longer has never fails a session, and is never rewritten:
 *     projects.json keeps it until someone chooses a model.
 *
 * @param {Array<{id: string, resolved_model?: string, context_window?: number}>} models
 * @param {string|null} defaultModel - the agent's own default, or null (it then picks)
 * @param {string|null} saved
 * @returns {string|null}
 */
export function offeredModelIn(models, defaultModel, saved) {
    if (!saved) return defaultModel || null;
    if (!models.length) return saved;
    return sameModelIn(models, saved) ?? (defaultModel || null);
}
