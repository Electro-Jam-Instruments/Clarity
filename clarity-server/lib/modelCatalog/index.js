/**
 * THE model catalog — where each agent's list comes from (docs/TODOs/017).
 *
 *     the agent itself, asked live  ->  this machine's models.json  ->  nothing
 *
 * NOTHING IS BUILT IN (Brett, 2026-11-21: "assume all models will change over
 * time, and that you don't know when someone will install, or which client or
 * agent they want"). A list comes from the agent installed on this machine, or
 * from what someone wrote for this machine. An agent that is not installed, or
 * does not answer, offers no models, and its entry says why:
 *
 *     { models: [], default_model: null, source: 'none', reason: 'Claude Code is not installed' }
 *
 * PER AGENT TYPE, so a machine can take Grok from a live query while Copilot
 * comes from a file. `source` says which answered: 'local-file', 'live-query'
 * or 'none'.
 *
 *   live query  — it IS the agent, on this box, for this account, asked fresh
 *                 at every start: what it offers today wins
 *   models.json — someone wrote it for this machine: the list for an agent
 *                 that cannot list its own (an older CLI, a plan with no model
 *                 option), and an optional defaultModel. Never over a live
 *                 list (2026-12-01: a hand-written list from months before can
 *                 put an older model at the top, and a project then starts on
 *                 it).
 *
 * WHY THE CACHES: a GET must not shell out to a CLI or read a disk, so each
 * layer is resolved once and held. `refreshCatalogSources()` re-runs them all,
 * which is what POST /api/reload-models calls — edit a file or sign in to an
 * agent, hit reload, the picker updates without dropping a single session to a
 * server restart. Nothing survives a restart: every start asks every agent again.
 *
 * EVERY ROUND'S END IS AN EVENT (onCatalogAsked): the server tells every page
 * the new lists then, so no page has to reload or ask again to see them.
 */

import { SESSION_TYPES } from '../../../shared/config/sessionTypes.js';
import { readLocalOverrides, toModel } from './localFile.js';
import { LIVE_QUERIES } from './liveQuery.js';
import { offeredModelIn, sameModelIn, splitContextSuffix } from '../../../shared/config/modelContext.js';

// ---------------------------------------------------------------------------
// Layer caches
// ---------------------------------------------------------------------------
//
// LAZY: the file is read on first use and on reload, not at module load, so a
// models.json edited while the server runs is picked up by a reload.
let localOverrides = null;

// Live-query results, per agent, and the promises for the FIRST asking. Callers
// await a promise rather than polling: the answer either is not in yet or never
// will be, and both are settled states of one promise.
//
// ONE PROMISE PER AGENT (review M1): a Codex session start waits for Codex's
// own first answer, never for Claude Code's. A reload never replaces these, so
// a start during a reload does not wait for the reload.
let liveResults = {};
let firstRound = null;
let firstAnswers = {};

// ONE ROUND OF ASKING AT A TIME (review H4). Each round starts every agent's CLI,
// so a reload that started its own round on every call could be made to start
// process trees without bound, and two overlapping rounds let the one that
// FINISHED last win, even when it started first. So: the round being asked now,
// and at most one queued behind it. Every reload asked during a round shares that
// one follow-up, which starts when the round ends and so sees whatever changed
// meanwhile (a sign-in, an install, an edited models.json). Rounds never overlap,
// so no round can overwrite a newer one's answer.
let roundInFlight = null;
let roundQueued = null;

// The registry actually used. Indirection exists ONLY so tests can replace the
// queries themselves rather than their results: a test that stubs results is
// undone by the first refresh, which re-runs the real ones — and the real ones
// SPAWN the agents, so the same test would pass on a box with Grok signed in
// and fail on one without. Replacing the queries makes a refresh deterministic.
let liveQueries = LIVE_QUERIES;

// Told when a round of asking has ended: the lists are then what the agents said.
const askedListeners = new Set();

/**
 * Be told each time a round of asking ends (the first at start, and every
 * reload). The listener reads the lists itself (buildCatalog). Returns the
 * unsubscribe function.
 */
export function onCatalogAsked(listener) {
    askedListeners.add(listener);
    return () => askedListeners.delete(listener);
}

function tellAsked() {
    for (const listener of askedListeners) {
        try { listener(); } catch (error) { console.error('[MODELS] a catalog listener threw:', error.message); }
    }
}

function getLocalOverrides() {
    if (localOverrides === null) localOverrides = readLocalOverrides();
    return localOverrides;
}

/** Ask one agent and keep its answer. Never rejects. */
async function askAgent(sessionType, query) {
    let result;
    try {
        result = await query();
    } catch (error) {
        // A live query throwing is a bug in the query; the agent then
        // offers nothing, and says this.
        console.error(`[MODELS] live query for "${sessionType}" threw:`, error.message);
        result = { models: [], reason: `Asking it failed: ${error.message}` };
    }
    if (result) liveResults = { ...liveResults, [sessionType]: result };
}

/**
 * Ask every agent, in parallel.
 *
 * One agent failing must not stop another from answering — a box with Grok
 * signed out and Copilot working should still get everything Copilot can give.
 * Each agent's answer is kept as it comes, and its first is remembered.
 */
function runLiveQueries() {
    const asks = Object.entries(liveQueries).map(([sessionType, query]) => {
        const asked = askAgent(sessionType, query);
        if (!(sessionType in firstAnswers)) firstAnswers[sessionType] = asked;
        return asked;
    });
    return Promise.all(asks).then(() => liveResults);
}

/**
 * Resolve when the first round of live queries has finished: every agent has
 * answered once, or its query has run out of time (each query is bounded by its
 * own request timeout, so this is too).
 *
 * Kicks them off on first call. The GET handlers await this: before the agents
 * have answered there is no list at all.
 */
export function whenLiveQueriesSettled() {
    if (!firstRound) firstRound = nextRound();
    return firstRound;
}

/**
 * Resolve when ONE agent has first answered. A session start awaits this for its
 * own agent only; after the first answer it is already settled.
 */
export function whenAgentAsked(sessionType) {
    whenLiveQueriesSettled();
    return firstAnswers[sessionType] || Promise.resolve();
}

/** The next round of asking: a new one, or the one already queued behind the one in flight. */
function nextRound() {
    if (!roundInFlight) {
        roundInFlight = (async () => {
            localOverrides = readLocalOverrides();
            await runLiveQueries();
        })().finally(() => { roundInFlight = null; tellAsked(); });
        return roundInFlight;
    }
    if (!roundQueued) {
        roundQueued = roundInFlight.then(() => {
            roundQueued = null;
            return nextRound();
        });
    }
    return roundQueued;
}

/**
 * Re-read every source: models.json and every agent. Returns when a round that
 * STARTED AFTER this call has answered, so what changed before it is in. A call
 * during a round joins the one round queued behind it.
 */
export async function refreshCatalogSources() {
    const round = nextRound();
    if (!firstRound) firstRound = round;
    await round;
}

/**
 * Test seam: forget every cached layer and install a query registry.
 *
 * Defaults to NO queries — "no agent was asked" — so a suite never shells out to
 * a real CLI by accident. Pass e.g. `{ grok: async () => ({ models: [...] }) }`
 * to exercise the live layer.
 */
export function __resetCatalogCachesForTests(queries = {}) {
    localOverrides = null;
    liveResults = {};
    firstRound = null;
    firstAnswers = {};
    roundInFlight = null;
    roundQueued = null;
    liveQueries = queries;
    askedListeners.clear();
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * One id as a model entry, with whatever the agent itself said about it: its
 * name, the model it resolves to, and its own effort levels. An id the agent
 * did not describe is said as its id, made readable (localFile.toModel).
 */
function describedModel(id, live) {
    const model = toModel(id);
    if (!model) return null;
    const levels = live?.efforts?.[model.id];
    return {
        ...model,
        ...(live?.meta?.[model.id] || {}),
        ...(levels?.length ? { efforts: levels } : {})
    };
}

/**
 * Resolve one agent type.
 *
 * `models` and `default_model` resolve SEPARATELY, so a file can set just the
 * default (`{"claude": {"defaultModel": "sonnet"}}`) and keep the agent's own
 * list.
 */
function resolveAgent(sessionType) {
    const live = liveResults[sessionType];
    const override = getLocalOverrides()[sessionType];

    let ids = [];
    let source = 'none';
    if (live?.models?.length) {
        ids = live.models;
        source = 'live-query';
    } else if (override?.models?.length) {
        ids = override.models;
        source = 'local-file';
    }
    const models = ids.map(id => describedModel(id, live)).filter(Boolean);

    // THE DEFAULT MUST BE IN THE LIST: the picker checks one of its own rows.
    // The file's choice first (someone typed it on purpose), then what the agent
    // itself calls its default; a list from the file with neither, its first
    // (the file's own rule). NEVER A GUESS AT A LIVE LIST: an agent that names
    // no default has none here, and is started with no model, to run its own.
    const defaultModel = [override?.default_model, live?.default_model].find(id => id && models.some(m => m.id === id))
        ?? (source === 'local-file' ? models[0]?.id : null)
        ?? null;

    if (override?.default_model && override.default_model !== defaultModel) {
        console.warn(`[MODELS] models.json: "${sessionType}" defaultModel "${override.default_model}" is not in that agent's list — using ${defaultModel ? `"${defaultModel}"` : 'its own default'}.`);
    }
    if (source === 'live-query' && override?.models?.length) {
        console.warn(`[MODELS] models.json: the "${sessionType}" list is not used - the agent answered with its own.`);
    }

    const entry = { models, default_model: defaultModel, source };
    if (source === 'none') entry.reason = live?.reason || 'This agent has not been asked for its models';
    return entry;
}

/**
 * THE MODEL A PROJECT IS STARTED ON, as this server's catalog has it - what the
 * app shows, so what must be launched (Brett, 2026-10-30: the picker said one
 * model while the session ran another). The rule is shared with the page
 * (shared/config/modelContext.js offeredModelIn): the saved model, the entry that
 * runs that same model, else the agent's own default - never another model;
 * with no list here, the saved model as it is.
 *
 * Null means "start the agent with no model": nothing saved and no list here.
 *
 * @param {string} sessionType  'claude' | 'codex' | 'copilot' | 'grok'
 * @param {string|null} [saved]  the project's saved model
 * @returns {string|null}
 */
export function offeredModel(sessionType, saved = null) {
    let entry;
    try { entry = resolveAgent(sessionType); } catch { return saved || null; }
    const chosen = offeredModelIn(entry.models, entry.default_model, saved);
    if (saved && entry.models.length && !sameModelIn(entry.models, saved)) {
        console.warn(`[MODELS] "${saved}" is not a model ${sessionType} offers here - starting on its default (${chosen || 'chosen by the agent'}); the project keeps "${saved}".`);
    }
    return chosen;
}

/**
 * THE MODEL A SESSION REALLY RUNS, as this server's catalog names it (#87): the
 * id the agent reports, at the context size the session was started with. An
 * alias can run another model than its list entry says ("opus" listed as 5.6
 * ran claude-opus-5-5), so the toolbar names what the agent says it runs.
 * A session on Default keeps it: that choice is the agent's to make. Not in the
 * list: the reported id as it is.
 *
 * @param {string} sessionType
 * @param {string} reported - the model the agent says it ran
 * @param {string|null} current - the model the session is named by now
 * @returns {string}
 */
export function runningModelId(sessionType, reported, current = null) {
    const now = splitContextSuffix(current || '');
    if (now.base === 'default') return current;
    let entry;
    try { entry = resolveAgent(sessionType); } catch { return reported; }
    if (!entry.models.length) return reported;
    return sameModelIn(entry.models, now.suffix ? `${reported}${now.suffix}` : reported) ?? reported;
}

/**
 * THE PROJECTS SAVED ON A MODEL THEIR AGENT DOES NOT OFFER, against the lists
 * just asked: one line each, after every round of asking (every start, every
 * reload). Nothing is rewritten - the project keeps its model until someone
 * chooses one; meanwhile it starts on its agent's default.
 *
 * @param {Object<string, {model?: string, session_type?: string}>} projects - by id
 * @returns {string[]} the lines said
 */
export function reportSavedModelsNotOffered(projects) {
    const lines = [];
    for (const [id, project] of Object.entries(projects || {})) {
        const saved = project?.model;
        if (!saved) continue;
        const sessionType = SESSION_TYPES.includes(project.session_type) ? project.session_type : 'claude';
        let models;
        try { models = resolveAgent(sessionType).models; } catch { continue; }
        if (!models.length || sameModelIn(models, saved)) continue;
        lines.push(`[MODELS] Project '${id}' is saved on "${saved}", which ${sessionType} does not offer here now - it starts on the default until a model is chosen.`);
    }
    lines.forEach(line => console.log(line));
    return lines;
}

/**
 * Build the catalog for every session type.
 *
 * NO `version` FIELD, deliberately. Nothing read it — not this server, not the
 * frontend — so it was decoration, and decoration that looks like a contract is
 * worse than none.
 */
/** A model id in the words the app shows ("Opus 5.5 1M"), from the catalog; the id itself when it is not there. */
export function describeModel(id) {
    if (!id) return null;
    try {
        for (const entry of Object.values(buildCatalog()?.agents || {})) {
            const m = (entry?.models || []).find(x => x.id === id);
            if (m) return m.short_name || m.name || id;
        }
    } catch { /* the id itself */ }
    return id;
}

export function buildCatalog() {
    const agents = {};
    for (const sessionType of SESSION_TYPES) {
        agents[sessionType] = resolveAgent(sessionType);
    }
    return { agents };
}
