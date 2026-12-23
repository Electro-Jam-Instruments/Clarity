/**
 * WHICH AGENTS CAN A GIVEN SERVER RUN? (docs/TODOs/017 Phase 6)
 *
 * The sibling of services/modelCatalog.js, and deliberately the same shape —
 * per-server cache, synchronous getters, a useSyncExternalStore subscription,
 * an explicit refresh. They answer adjacent questions ("which models does this
 * agent offer?" / "is this agent here and signed in?") and a reader should not
 * have to learn two idioms to use both.
 *
 * PER SERVER, NOT GLOBAL: this is a property of the machine the session runs on.
 * The work box may have Codex signed in while the laptop does not, and the
 * provider menu must offer what THAT server can actually start — not what the
 * browser happens to have seen somewhere else.
 *
 * FAILING OPEN IS THE RULE. A server that is old, down, or answers with rubbish
 * yields null, and every caller treats null as "offer everything" — the
 * behaviour before any of this existed. Being unable to learn what is available
 * must never be the reason a menu is empty; an empty menu reads as a broken app,
 * whereas an over-full one costs at most one clear error at session start.
 */

import { getApiBase } from '../config/api'
import { revalidateModelCatalog } from './modelCatalog.js'
import { SESSION_TYPES, getAgentDisplayName } from '@shared/config/sessionTypes.js'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'

// serverUrl -> { claude: {state, detail, account?}, copilot: {...}, ... }
const agentsByServer = new Map()

// Servers with a request in flight, so a re-render storm cannot become a request
// storm — the same trap loadModelCatalog documents, and for the same caller.
const inFlight = new Set()

let agentsVersion = 0
const listeners = new Set()

/** Normalise a server URL into a cache key (see modelCatalog.keyFor). */
function keyFor(serverUrl) {
  return String(serverUrl || getApiBase() || '').trim().replace(/\/+$/, '')
}

/** Subscribe to availability changes; returns the unsubscribe function. */
export function subscribeToAgents(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The useSyncExternalStore snapshot. */
export function getAgentsVersion() {
  return agentsVersion
}

function publish(key, agents) {
  agentsByServer.set(key, agents)
  agentsVersion++
  listeners.forEach(listener => listener())
}

function isAgentMap(body) {
  return Boolean(body && typeof body === 'object' && body.agents && typeof body.agents === 'object')
}

/**
 * What this server said about its agents, or null if it has not said anything
 * usable. Synchronous — callers are render paths and click handlers.
 *
 * @param {string} [serverUrl]
 * @returns {object|null} sessionType -> { state, detail, account? }
 */
export function getAgentAvailability(serverUrl) {
  return agentsByServer.get(keyFor(serverUrl)) ?? null
}

/**
 * Is this agent worth offering on this server?
 *
 * Mirrors the server's own isOfferable: 'missing' is the only answer that hides
 * an agent. An installed-but-signed-out agent stays on the menu — signing in is
 * a few seconds' work, and hiding it means never finding out it is there.
 *
 * NO ANSWER IS OFFERABLE. No answer from the server (offline, failed fetch)
 * must not shrink the menu.
 *
 * AN AGENT THE ANSWER LEAVES OUT IS NOT (#71). The answer names every agent
 * the server knows, built-in and plugin, so one it leaves out is not there -
 * typically a plugin agent another server added to this page's list.
 *
 * @param {string} sessionType
 * @param {string} [serverUrl]
 */
export function isAgentOfferable(sessionType, serverUrl) {
  const agents = getAgentAvailability(serverUrl)
  if (!agents) return true
  const entry = agents[sessionType]
  return Boolean(entry) && entry.state !== 'missing'
}

/**
 * The agents a server has, in the app's order. NO AGENT IS ASSUMED (Brett,
 * 2026-11-21): a machine may have any one of them, or none, so a new project's
 * agent is chosen from this - never written in.
 * @param {string} [serverUrl]
 * @returns {string[]} session types
 */
export function offerableAgents(serverUrl) {
  return SESSION_TYPES.filter(type => isAgentOfferable(type, serverUrl))
}

/** What is said where an agent would be chosen, on a server that has none. */
export function noAgentMessage(serverName) {
  const names = SESSION_TYPES.map(getAgentDisplayName)
  return `No agent is installed on ${serverName}. Install ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]} there, then open this again.`
}

/**
 * Ask a server which agents it has, for a place a new project's agent is
 * chosen. A server that answers "none" is made to look again (it holds its
 * answer until asked to), so installing one and reopening is enough.
 * @param {string} [serverUrl]
 */
export async function loadAgentsForNewProject(serverUrl) {
  const agents = await loadAgents(serverUrl)
  if (agents && offerableAgents(serverUrl).length === 0) await refreshAgents(serverUrl)
}

/**
 * The remedy line for an agent that is present but not usable yet, or null when
 * there is nothing to say. This is what turns a menu entry from a dead end into
 * an instruction — it is the server's own `detail`, e.g. "Run `codex login`".
 *
 * @param {string} sessionType
 * @param {string} [serverUrl]
 * @returns {string|null}
 */
export function agentNeedsAttention(sessionType, serverUrl) {
  const entry = getAgentAvailability(serverUrl)?.[sessionType]
  if (!entry || entry.state === 'ready') return null
  return entry.detail || 'not available'
}

/**
 * Ask a server which agents it can run. Safe to call repeatedly — a server
 * already answered, or currently being asked, is skipped.
 *
 * Never throws: failure leaves "offer everything" in place, which is a working
 * app, so there is nothing for a caller to handle.
 *
 * @param {string} [serverUrl]
 * @returns {Promise<object|null>}
 */
export async function loadAgents(serverUrl) {
  const key = keyFor(serverUrl)
  if (agentsByServer.has(key)) return agentsByServer.get(key) ?? null
  return askAgents(key)
}

/**
 * Ask AGAIN, discarding the cached answer. For (re)connect: a server's answer is
 * not a constant.
 *
 * THE GAP THIS CLOSES (2026-10-02, found in use): the probe ran once per server
 * at startup and nothing ever re-ran it. Install an agent on a remote machine —
 * or update that box, so its server restarts — and the menu went on offering
 * whatever it had decided at page load for the rest of the session. That is at
 * its worst combined with failing open, the rule at the top of this file: a
 * machine nobody has heard from looks EXACTLY like a fully configured one, and
 * you only find out when the session fails to start.
 *
 * A socket fires 'connect' on every successful connection INCLUDING reconnects,
 * which is precisely when the answer may have changed — a reconnect usually
 * means that server just restarted.
 *
 * Never throws, and a failure keeps the previous answer rather than blanking the
 * menu of a server that is merely unreachable this second.
 *
 * @param {string} [serverUrl]
 * @returns {Promise<object|null>}
 */
export async function revalidateAgents(serverUrl) {
  return askAgents(keyFor(serverUrl))
}

/**
 * Re-ask a server BOTH questions the picker depends on: which agents it can run,
 * and what those agents offer. One call so the two cannot drift apart — a
 * refreshed agent list beside a stale model list would offer an agent while
 * showing the wrong models for it.
 *
 * Called from every socket family's 'connect' handler. Neither ask throws and
 * both keep the previous answer on failure, so this is safe to fire at a server
 * that is still coming up.
 *
 * @param {string} [serverUrl]
 */
export function revalidateServerCapabilities(serverUrl) {
  revalidateAgents(serverUrl)
  revalidateModelCatalog(serverUrl)
}

// The one request. `inFlight` collapses the pile-up when several projects on the
// same server connect at once — they all want the same answer, so they share one
// ask rather than making a request each.
async function askAgents(key) {
  if (inFlight.has(key)) return agentsByServer.get(key) ?? null
  inFlight.add(key)

  try {
    const response = await fetch(`${key}/api/agents`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const body = await response.json()
    if (!isAgentMap(body)) throw new Error('malformed response: no agents')

    publish(key, body.agents)
    return body.agents
  } catch (error) {
    logger.warn('Agent availability unavailable — offering every agent', LOG_CATEGORIES.SERVER_INFRASTRUCTURE, 'agents.load', {
      server: key,
      error: error.message
    })
    return null
  } finally {
    inFlight.delete(key)
  }
}

/**
 * Tell a server to probe its agents again, then take the new answer.
 *
 * The point of this existing: sign in to an agent on the server machine, hit
 * refresh here, and it becomes selectable — without restarting the server, which
 * would drop every running session.
 *
 * REPORTS ITS OUTCOME, not just its data. This used to return the previous
 * cached map on failure, which is the right thing to KEEP but the wrong thing to
 * RETURN: the caller could not tell "I re-probed and here is the answer" from "I
 * failed and this is what I already had", so it announced a confident
 * "agents checked, 3 ready" for a probe that never happened. Whether the check
 * ran is the entire question the user asked.
 *
 * @param {string} [serverUrl]
 * @returns {Promise<{ok: boolean, agents: object|null}>} agents is the freshest
 *          available map either way — stale on failure, never dropped.
 */
export async function refreshAgents(serverUrl) {
  const key = keyFor(serverUrl)

  try {
    const response = await fetch(`${key}/api/reload-agents`, { method: 'POST' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    const body = await response.json()
    if (!isAgentMap(body)) throw new Error('malformed response: no agents')

    publish(key, body.agents)
    return { ok: true, agents: body.agents }
  } catch (error) {
    logger.warn('Agent re-probe failed — keeping the previous answer', LOG_CATEGORIES.SERVER_INFRASTRUCTURE, 'agents.refresh', {
      server: key,
      error: error.message
    })
    return { ok: false, agents: agentsByServer.get(key) ?? null }
  }
}

/**
 * Change a project's agent, model or effort, on its own server.
 *
 * Writes through to projects.json (server-side) rather than to any client
 * storage: they are properties of the project, and the server owns sessions -
 * it starts and restarts them with these (2026-10-29: a choice kept in a
 * browser never reached another device). Every other connected client learns
 * about it from the server's config file watcher.
 *
 * A new agent ends that project's running session on the server; a new model
 * or effort does not (the caller restarts when the turn allows).
 *
 * @param {string} serverUrl - the server that owns the project
 * @param {string} projectId - the SERVER's project_id, not a composite key
 * @param {{session_type?: string, model?: string|null, effort?: string|null}} changes - null clears to the default
 * @returns {Promise<{ok: boolean, error?: string, effort_cleared?: boolean}>}
 */
export async function saveProjectSettings(serverUrl, projectId, changes) {
  const key = keyFor(serverUrl)

  try {
    const response = await fetch(`${key}/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(changes)
    })

    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.success) {
      // The server's message is the useful half — "not an entry in projects.json"
      // is a different problem from "server unreachable", and the user needs to
      // be told which. A generic failure string would hide that.
      return { ok: false, error: body?.message || `HTTP ${response.status}` }
    }
    return { ok: true, effort_cleared: !!body.effort_cleared }
  } catch (error) {
    logger.warn('Could not save project settings', LOG_CATEGORIES.SERVER_INFRASTRUCTURE, 'agents.save_settings', {
      server: key,
      project_id: projectId,
      error: error.message
    })
    return { ok: false, error: error.message }
  }
}

/**
 * AGENT GROUPS (docs/research/024): put a project under a lead, or take it out
 * (leadId null). The server checks the rules and tells every client.
 * @param {string} serverUrl
 * @param {string} projectId - the SERVER's project_id
 * @param {string|null} leadId - the lead's SERVER project_id, or null
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function saveProjectGroup(serverUrl, projectId, leadId) {
  const key = keyFor(serverUrl)
  try {
    const response = await fetch(`${key}/api/projects/${encodeURIComponent(projectId)}/group`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group_with: leadId })
    })
    const body = await response.json().catch(() => null)
    if (!response.ok || !body?.success) return { ok: false, error: body?.message || `HTTP ${response.status}` }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error.message }
  }
}

/** Test-only: forget every server, so the next test starts from "offer everything". */
export function __resetAgentsForTests() {
  agentsByServer.clear()
  inFlight.clear()
  agentsVersion = 0
  listeners.clear()
}
