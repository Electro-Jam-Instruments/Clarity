// frontend/src/services/pluginSessionTypes.js
//
// Agents a server's PLUGINS add (clarity-server/lib/plugins.js). The page is
// built without them, so each server sends its own with its project list
// (GET /api/projects `session_types`) and they are registered in the shared
// list (shared/config/sessionTypes.js registerSessionType) before its projects
// render. Kept per server and remembered in this browser, so projects shown
// from the cache before a server answers are already the agent they are - not
// taken for Claude Code - and a plugin no server has any more is dropped.
//
// The shared list is the union, for names and for code that does not know the
// server. Code that knows a project's server asks isAcpSessionTypeOn: a type
// only another server has is not this server's agent.
//
// CAPABILITIES. Each server also says what each agent's sessions can do
// (`session_capabilities`, shared/config/capabilities.js); sessionCapabilities
// answers for a type on a server, so controls follow what the agent supports,
// not its name.

import { registerSessionType, unregisterSessionType, pluginSessionTypes, isAcpSessionType, SESSION_TYPES } from '@shared/config/sessionTypes.js'
import { normalizeCapabilities } from '@shared/config/capabilities.js'

const STORAGE_KEY = 'clarity_plugin_session_types_by_server'
const CAPS_KEY = 'clarity_session_capabilities_by_server'

let current = {}

function saved() {
    try {
        const all = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}')
        return all && typeof all === 'object' && !Array.isArray(all) ? all : {}
    } catch {
        return {}
    }
}

function store(byServer) {
    apply(byServer)
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(byServer)) } catch { /* storage full or blocked */ }
}

/** Register every type some server has; remove the ones none has. */
function apply(byServer) {
    current = byServer
    const wanted = new Map()
    for (const types of Object.values(byServer)) {
        for (const t of Array.isArray(types) ? types : []) {
            if (t?.id && !wanted.has(t.id)) wanted.set(t.id, t)
        }
    }
    for (const t of pluginSessionTypes()) {
        if (!wanted.has(t.id)) unregisterSessionType(t.id)
    }
    for (const t of wanted.values()) registerSessionType(t)
}

const isPluginType = (type) => pluginSessionTypes().some(t => t.id === type)
const serverHas = (serverId, type) => (current[serverId] || []).some(t => t?.id === type)

/**
 * The session types one server sent with its project list: they replace what
 * that server sent before (none sent means it has none).
 * @param {string} serverId
 * @param {Array<{id: string, display_name?: string, transport?: string, capabilities?: object}>} [types]
 * @param {{capabilities?: Object<string, object>, url?: string}} [more] - the server's
 *   session_capabilities, and the address it was asked at (sessions know their server by it)
 */
export function rememberSessionTypes(serverId, types, { capabilities, url } = {}) {
    if (!serverId) return
    const byServer = saved()
    const list = (Array.isArray(types) ? types : [])
        .filter(t => t && typeof t.id === 'string')
        .map(t => ({ id: t.id, display_name: t.display_name, transport: t.transport,
            ...(t.capabilities && typeof t.capabilities === 'object' ? { capabilities: normalizeCapabilities(t.capabilities) } : {}) }))
    if (list.length) byServer[serverId] = list
    else delete byServer[serverId]
    store(byServer)
    rememberCapabilities([serverId, url], capabilities)
}

function savedCapabilities() {
    try {
        const all = JSON.parse(localStorage.getItem(CAPS_KEY) || '{}')
        return all && typeof all === 'object' && !Array.isArray(all) ? all : {}
    } catch {
        return {}
    }
}

function rememberCapabilities(keys, capabilities) {
    const all = savedCapabilities()
    const set = capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)
        ? Object.fromEntries(Object.entries(capabilities).map(([type, caps]) => [type, normalizeCapabilities(caps)]))
        : null
    for (const key of keys) {
        if (!key) continue
        if (set) all[key] = set
        else delete all[key]
    }
    try { localStorage.setItem(CAPS_KEY, JSON.stringify(all)) } catch { /* storage full or blocked */ }
}

/**
 * What a session of this type can do on this server (shared/config/capabilities.js):
 * what the server said, else what a server sent with the plugin type, else the
 * defaults (an older server says nothing; every control stays).
 * @param {string} [type]
 * @param {string} [server] - the server's id or address
 */
export function sessionCapabilities(type, server) {
    const said = server ? savedCapabilities()[server]?.[type] : null
    if (said) return normalizeCapabilities(said)
    const lists = server && current[server] ? [current[server]] : Object.values(current)
    for (const list of lists) {
        const t = (Array.isArray(list) ? list : []).find(x => x?.id === type && x.capabilities)
        if (t) return normalizeCapabilities(t.capabilities)
    }
    return normalizeCapabilities(null)
}

/**
 * Forget the types of servers no longer in the server list.
 * @param {Iterable<string>} serverIds - every id (or address) a listed server is known by
 */
export function forgetOtherServers(serverIds) {
    const keep = new Set(serverIds)
    const caps = savedCapabilities()
    const capsGone = Object.keys(caps).filter(id => !keep.has(id))
    if (capsGone.length) rememberCapabilities(capsGone, null)
    const byServer = saved()
    const gone = Object.keys(byServer).filter(id => !keep.has(id))
    if (!gone.length) return
    for (const id of gone) delete byServer[id]
    store(byServer)
}

/**
 * Does this type run on the ACP path ON THIS SERVER? A built-in ACP agent
 * always; a plugin's only when that server sent it. Without a server id, any
 * server's counts.
 * @param {string} [type]
 * @param {string} [serverId]
 */
export function isAcpSessionTypeOn(type, serverId) {
    if (!isAcpSessionType(type)) return false
    if (!serverId || !isPluginType(type)) return true
    return serverHas(serverId, type)
}

/**
 * Can this page show an agent for the type on this server? Claude Code (no
 * type is Claude Code), or an ACP agent that server has. Anything else - a
 * plugin type its server does not have - must not be shown as some other agent.
 * @param {string} [type]
 * @param {string} [serverId]
 */
export function isKnownSessionTypeOn(type, serverId) {
    if (!type || type === 'claude') return true
    return SESSION_TYPES.includes(type) && isAcpSessionTypeOn(type, serverId)
}

/**
 * What to say about a project whose agent its server does not have: what it
 * needs, and that nothing was started.
 * @param {{session_type?: string, server_name?: string}} project
 */
export function agentUnavailableText(project) {
    const where = project?.server_name || 'its server'
    return `Agent not available: this project runs "${project?.session_type}", which ${where} does not have. Its plugin is not installed there, or did not load. No session was started.`
}

// Before anything renders: the types this browser has been told about before.
try { localStorage.removeItem('clarity_plugin_session_types') } catch { /* blocked */ }
apply(saved())
