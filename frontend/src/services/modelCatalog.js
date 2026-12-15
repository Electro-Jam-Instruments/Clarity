/**
 * The model catalog, taken from the SERVER — one catalog PER server.
 *
 * WHY (docs/TODOs/017): the list of models used to be compiled into this bundle.
 * Adding a model therefore meant a rebuild, a release and a redeploy of the whole
 * app — for what is only data. It also could not be correct for everyone: what is
 * actually available depends on the machine and the account (Copilot Free exposes
 * a fraction of what a paid tier does; Grok access follows subscription tier), and
 * sessions run on the SERVER, so the server is the thing that knows.
 *
 * WHY PER SERVER: Brett drives several servers from one app — home and work. Once
 * a machine can have its own models.json (Phase 4) the lists legitimately DIVERGE,
 * and at that point "which server's list" stops being academic: showing the local
 * box's models for a session running on the work box would offer a model that
 * server does not have. Before Phase 4 every machine had the same compiled-in
 * list, so a single cache was harmless. It is not any more.
 *
 * TWO PROPERTIES THIS DELIBERATELY KEEPS:
 *
 * 1. THE GETTERS STAY SYNCHRONOUS. They are called from render paths
 *    (ModelSwitcher) and from click handlers (sessionStorage, CopilotSessionUI).
 *    Making them async would ripple into every one of those call sites for no
 *    gain, so fetches fill a cache and the getters just read it.
 *
 * 2. NOTHING IS BUILT IN (Brett, 2026-11-21: models change, and nobody knows
 *    which agent a machine has). A server that has not answered, or an agent it
 *    could not ask, offers no models here: the getters answer an empty list and
 *    no default, and a session then runs the agent's own default. A model
 *    catalog must never be able to take the app down.
 *
 * Because of (1) a catalog can land AFTER something has already rendered, so
 * there is a subscription: `subscribeToModelCatalog` + `getModelCatalogVersion`
 * are shaped for React's useSyncExternalStore (see ModelSwitcher).
 *
 * Where the server gets its lists (asking the agent, or that machine's
 * models.json) is decided on the SERVER side of this boundary. Nothing here
 * changes when a source does. That is the point of doing it.
 */

import { isAcpSessionType, getAgentDisplayName } from '@shared/config/sessionTypes.js'
import { offeredModelIn, sameModelIn, modelWordsIn, readableModelName } from '@shared/config/modelContext.js'
import { getApiBase } from '../config/api'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'

// serverUrl -> that server's catalog. A server with no entry has not answered
// (yet, or ever), which is indistinguishable from here and handled the same way:
// no models are offered for it.
const catalogs = new Map()

// Servers with a fetch in flight -> that fetch, so a re-render storm cannot turn
// into a request storm, and a second asker waits for the SAME answer rather than
// being handed the old one (2026-12-01). Cleared when the fetch settles.
const inFlight = new Map()

// Bumped on every change so useSyncExternalStore sees a new snapshot. A counter
// rather than the catalogs themselves: they are read through the getters, and a
// plain integer is trivially cheap to compare. One counter for all servers — a
// change anywhere re-renders the pickers, which are cheap and few.
let catalogVersion = 0

const listeners = new Set()

/**
 * Normalise a server URL into a cache key.
 *
 * Trailing slashes are stripped because the same server reached as
 * "http://laptop:3001" and "http://laptop:3001/" must not end up as two entries with
 * two separate fetches and two answers that can disagree.
 */
function keyFor(serverUrl) {
  return String(serverUrl || getApiBase() || '').trim().replace(/\/+$/, '')
}

/**
 * Subscribe to catalog changes. Returns the unsubscribe function, matching the
 * contract useSyncExternalStore expects.
 */
export function subscribeToModelCatalog(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The useSyncExternalStore snapshot: changes only when a catalog changes. */
export function getModelCatalogVersion() {
  return catalogVersion
}

function publish(serverUrl, catalog) {
  catalogs.set(keyFor(serverUrl), catalog)
  catalogVersion++
  listeners.forEach(listener => listener())
}

// Session type -> catalog key: each ACP agent is its own universe, and a
// project that names no agent is a Claude Code project (the projects.json
// format, shared/config/projectSchema.js).
//
// Uses the shared predicate rather than naming the agents: this was
// `=== 'copilot' || === 'grok'`, which meant a Codex session silently read
// CLAUDE's model list — a picker offering models the agent cannot run.
function agentEntryFor(sessionType, serverUrl) {
  const catalog = catalogs.get(keyFor(serverUrl))
  if (!catalog) return null
  const key = isAcpSessionType(sessionType) ? sessionType : 'claude'
  return catalog.agents?.[key] ?? null
}

/**
 * The models to offer for a session type on a given server.
 * @param {string} sessionType - any ACP agent | anything else → Claude.
 * @param {string} [serverUrl] - defaults to the primary server.
 */
export function getModelsForSessionType(sessionType, serverUrl) {
  const entry = agentEntryFor(sessionType, serverUrl)
  return Array.isArray(entry?.models) ? entry.models : NO_MODELS
}

// One empty list, so "no models" is the same value on every render.
const NO_MODELS = []

/**
 * WHY AN AGENT OFFERS NO MODELS ON THIS SERVER, in the words the page says it
 * (review H2): the server's own reason - "No models: Claude Code did not answer
 * in 30 seconds", "No models: Copilot is not signed in". Null when the agent
 * offers models, or the server has not answered yet (nothing is known then).
 * @param {string} sessionType
 * @param {string} [serverUrl]
 * @returns {string|null}
 */
export function noModelsReason(sessionType, serverUrl) {
  const entry = agentEntryFor(sessionType, serverUrl)
  if (!entry || entry.models?.length) return null
  return entry.reason ? `No models: ${entry.reason}` : null
}

/**
 * The reasoning-effort levels a specific MODEL supports on a given server.
 *
 * Effort is per model, not per agent: on Codex, gpt-6-astra offers six levels up
 * to `ultra` while gpt-5.5 offers four. Where the agent said, the server passes
 * its levels through per model.
 *
 * Returns null when nothing is known, which the caller must read as "use the
 * default set" — never as "this model has no effort levels".
 *
 * @param {string} sessionType
 * @param {string} modelId
 * @param {string} [serverUrl]
 * @returns {string[]|null}
 */
export function getEffortsForModel(sessionType, modelId, serverUrl) {
  if (!modelId) return null
  const model = getModelsForSessionType(sessionType, serverUrl).find(m => m.id === modelId)
  return model?.efforts?.length ? model.efforts : null
}

/**
 * The default model id for a session type on a given server: what the agent
 * itself calls its default (or that machine's models.json). Null when the agent
 * offers no list there - it then runs its own default.
 * @param {string} sessionType - any ACP agent | anything else → Claude.
 * @param {string} [serverUrl] - defaults to the primary server.
 * @returns {string|null}
 */
export function getDefaultModelForSessionType(sessionType, serverUrl) {
  return agentEntryFor(sessionType, serverUrl)?.default_model || null
}

/**
 * THE MODEL A PROJECT SAVED ON `saved` IS STARTED ON - the server's own rule,
 * the same function (shared/config/modelContext.js offeredModelIn), so the
 * picker shows what runs: the saved model, the entry that runs it at the same
 * context size (`claude-opus-5-5` -> Claude Code's `opus`), else the agent's
 * default. An agent with no list here starts on the saved model as it is, or
 * with none saved, on its own (null).
 * @returns {string|null}
 */
export function offeredModel(sessionType, saved, serverUrl) {
  return offeredModelIn(
    getModelsForSessionType(sessionType, serverUrl),
    getDefaultModelForSessionType(sessionType, serverUrl),
    saved || null
  )
}

/**
 * A PROJECT SAVED ON A MODEL ITS AGENT NO LONGER OFFERS HERE (2026-12-01): the
 * server starts it on Default and keeps the saved model (lib/modelCatalog
 * reportSavedModelsNotOffered, the same rule: sameModelIn). The sentence the
 * page says and shows for it, or null - nothing saved, the model offered, or
 * no list here to check it against. A model no list has is named from its id.
 * @param {string} projectName
 * @param {string} sessionType
 * @param {string|null} saved - the project's saved model
 * @param {string} [serverUrl]
 * @returns {string|null}
 */
export function savedModelGoneSentence(projectName, sessionType, saved, serverUrl) {
  const models = getModelsForSessionType(sessionType, serverUrl)
  if (!saved || !models.length || sameModelIn(models, saved)) return null
  const words = getModelShortName(saved, serverUrl)
  const modelName = words === saved ? readableModelName(saved) : words
  return `${projectName} was saved on ${modelName}, which ${getAgentDisplayName(sessionType)} doesn't offer here now, so it is starting on Default. Choose a model to change it.`
}

/**
 * A SERVER'S NEW LISTS, TOLD BY THE SERVER ('models-changed', 2026-12-01): it
 * sends them each time it has asked its agents - at every start, after an
 * update, on every reload - so the menu shows them at once, with no reload and
 * no "refresh" press. An answer that is not a catalog is ignored.
 * @param {string} serverUrl
 * @param {object} catalog - the server's buildCatalog()
 */
export function takeModelCatalog(serverUrl, catalog) {
  if (isCatalog(catalog)) publish(serverUrl, catalog)
}

/**
 * The short display name for a model id — used in the toolbar label and in the
 * spoken "switched to X" announcement, so an unknown id must still say something.
 *
 * Searches the named server's catalog; an id it does not list is said as itself.
 * `answering`, the model a session's own events say is answering, names what
 * Claude Code's `default` really runs (modelContext.js modelWordsIn).
 */
export function getModelShortName(modelId, serverUrl, answering = null) {
  const catalog = catalogs.get(keyFor(serverUrl))
  if (catalog?.agents) {
    for (const entry of Object.values(catalog.agents)) {
      const words = modelWordsIn(entry?.models || [], modelId, answering)
      if (words) return words
    }
  }
  return modelId || ''
}

/** Shape-check before adopting an answer as a catalog. */
function isCatalog(body) {
  return Boolean(body && typeof body === 'object' && body.agents && typeof body.agents === 'object')
}

/**
 * Ask a server for its catalog. Safe to call repeatedly — a server already being
 * asked is skipped rather than asked again.
 *
 * Never throws and never rejects: a failure leaves that server with no models
 * offered, which is a working app, so there is nothing for a caller to handle.
 *
 * @param {string} [serverUrl] - defaults to the primary server.
 * @returns {Promise<object|null>} the catalog, or null if it could not be used.
 */
export async function loadModelCatalog(serverUrl) {
  const key = keyFor(serverUrl)
  // ENSURE, not re-fetch. Already answered, or being asked right now, means
  // there is nothing to do. This has to hold regardless of how carelessly a
  // caller invokes it: AppWithSidebar drives this from an effect whose
  // dependency is a freshly-built array, so without the cached check it fired a
  // request per server ON EVERY RENDER — and that component re-renders on every
  // streamed token. `refreshModelCatalog` is the deliberate "go and look again".
  if (catalogs.has(key)) return catalogs.get(key) ?? null
  return askCatalog(key)
}

/**
 * Ask AGAIN, discarding the cached answer — the (re)connect counterpart to
 * loadModelCatalog. See revalidateAgents in services/agents.js for the gap this
 * closes: a machine that gains an agent, or is updated so its server restarts,
 * otherwise kept serving whatever list was decided when the page loaded.
 *
 * This is the CHEAP re-ask (GET). refreshModelCatalog is the expensive one — it
 * POSTs and makes the server re-run its live agent queries, spawning CLIs — and
 * stays reserved for the user explicitly asking it to go and look.
 */
export async function revalidateModelCatalog(serverUrl) {
  return askCatalog(keyFor(serverUrl))
}

// The one request. `inFlight` collapses the pile-up when several projects on the
// same server connect at once — they all want the same answer, so they share one
// ask rather than making a request each.
function askCatalog(key) {
  if (!inFlight.has(key)) inFlight.set(key, fetchCatalog(key).finally(() => inFlight.delete(key)))
  return inFlight.get(key)
}

async function fetchCatalog(key) {
  try {
    const response = await fetch(`${key}/api/models`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const body = await response.json()
    // A proxy or captive portal answering 200 with HTML would otherwise install
    // a catalog with no agents in it, and every lookup would quietly fall back
    // forever with no explanation anywhere.
    if (!isCatalog(body)) throw new Error('malformed catalog: no agents')

    publish(key, body)
    return body
  } catch (error) {
    logger.warn('Model catalog unavailable — no models offered for this server', LOG_CATEGORIES.SERVER_INFRASTRUCTURE, 'models.catalog', {
      server: key,
      error: error.message
    })
    return null
  }
}

/**
 * Tell a server to re-read its models.json, then take the new catalog.
 *
 * WHY BOTH HALVES: refetching alone would get the same answer, because the
 * server caches the file (a GET must not be a disk read). The POST is what makes
 * "edit models.json, see the picker change" work with no server restart — it
 * mirrors /api/reload-projects exactly.
 *
 * Falls back to ASKING AGAIN if the POST fails (a server too old to have the
 * endpoint, or one restarting) - never to the list already held, which would
 * be announced as "refreshed" while it is the old one (2026-12-01).
 *
 * @param {string} [serverUrl] - defaults to the primary server.
 * @returns {Promise<boolean>} whether a catalog is now in place.
 */
export async function refreshModelCatalog(serverUrl) {
  const key = keyFor(serverUrl)

  try {
    const response = await fetch(`${key}/api/reload-models`, { method: 'POST' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const body = await response.json()
    if (!isCatalog(body?.catalog)) throw new Error('reload returned no catalog')

    publish(key, body.catalog)
    return true
  } catch (error) {
    logger.warn('Model catalog reload failed — refetching instead', LOG_CATEGORIES.SERVER_INFRASTRUCTURE, 'models.catalog', {
      server: key,
      error: error.message
    })
    return (await askCatalog(key)) !== null
  }
}

/** Test-only: drop every catalog so the next test starts with none. */
export function __resetModelCatalogForTests() {
  catalogs.clear()
  inFlight.clear()
  catalogVersion = 0
  listeners.clear()
}
