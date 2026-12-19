// shared/config/sessionTypes.js
//
// SINGLE SOURCE OF TRUTH for "what kinds of agent are there?".
//
// This list was previously written out by hand in a dozen places on both ends —
// `t === 'copilot' || t === 'grok'` in the frontend, `['claude','copilot','grok']`
// in the model catalog, `sessionType === 'grok' ? grok : copilot` in the socket
// router. Every one of those was a two-way choice, so adding a THIRD ACP agent
// (Codex, docs/TODOs/017 C2) meant finding all of them and getting all of them
// right. Missing one does not fail loudly: it silently routes the new agent to
// Copilot, which then starts a Copilot session under a Codex name.
//
// Both ends import THIS. A new agent is a plugin (clarity-server/lib/plugins.js):
// shipped ones are listed in ./builtinPlugins.js and live in
// clarity-server/plugins/<id>; others are added at run time (below).

import { BUILTIN_PLUGINS } from './builtinPlugins.js'

/**
 * Agents that speak the Agent Client Protocol over stdio and are served by the
 * /unified socket namespace. ORDER IS MEANINGFUL: it is the order the session
 * router checks providers in, so it must be stable.
 */
export const ACP_SESSION_TYPES = BUILTIN_PLUGINS.filter(p => p.transport === 'acp').map(p => p.id)

/**
 * The ACP agent used when a session type is absent, unknown, or names an agent
 * this server has no provider registered for.
 *
 * Copilot, because it is the one every install has had since the /unified
 * namespace existed — the fallback should be the least surprising thing, not the
 * newest. It is a shipped plugin (./builtinPlugins.js), so it is always there.
 */
export const DEFAULT_ACP_SESSION_TYPE = 'copilot'

/**
 * Every session type, including Claude Code ('claude'), which does NOT speak
 * ACP — it runs on the default socket namespace with its own handlers. That is
 * why 'claude' is separated out rather than being one of the four. It is one
 * value everywhere: projects.json, the wire, and the model catalog.
 */
export const SESSION_TYPES = ['claude', ...ACP_SESSION_TYPES]

/**
 * Does this session type run on the /unified (ACP) path?
 *
 * The question every `=== 'copilot' || === 'grok'` in the codebase was really
 * asking. Undefined/null are Claude Code, matching the projects.json default.
 *
 * @param {string} [sessionType]
 * @returns {boolean}
 */
export function isAcpSessionType(sessionType) {
    return ACP_SESSION_TYPES.includes(sessionType)
}

/**
 * What to CALL an agent in the interface.
 *
 * Kept here rather than in each component because these strings are spoken, not
 * just displayed: the toolbar label, the "Ask <agent>" placeholder and the
 * "Starting <agent> session..." status all reach a screen reader. A Codex
 * session that announced itself as "Copilot" — which is exactly what the old
 * `sessionType === 'grok' ? 'Grok' : 'Copilot'` ternaries would have done —
 * is a lie told out loud, and harder to catch than a wrong icon.
 */
const DISPLAY_NAMES = {
    claude: 'Claude Code',
    ...Object.fromEntries(BUILTIN_PLUGINS.map(p => [p.id, p.display_name]))
}

/**
 * An UNKNOWN type returns itself, and that is deliberate.
 *
 * Falling back to the default agent's name would announce any session type
 * this table has missed as "Copilot". A plausible wrong name is the worst
 * outcome for something that is read aloud — returning the raw type is
 * obviously wrong instead, and shows up the moment it is heard.
 *
 * @param {string} [sessionType]
 * @returns {string} human name, or the type itself when unrecognised
 */
export function getAgentDisplayName(sessionType) {
    return DISPLAY_NAMES[sessionType] || sessionType || DISPLAY_NAMES[DEFAULT_ACP_SESSION_TYPE]
}

/**
 * SESSION TYPES ADDED BY PLUGINS (clarity-server/lib/plugins.js).
 *
 * A plugin's agent is not known when this file is written, so it is added at run
 * time: on the server when the plugin loads, and in the page from the
 * `session_types` a server sends with its project list. Added to the same lists
 * the built-in agents are in, so every `isAcpSessionType`, every loop over
 * SESSION_TYPES and every spoken name treats it exactly like one of them.
 *
 * Only ACP agents can be added: the Claude Code path is not open to plugins.
 * Shipped plugins (./builtinPlugins.js) are not added here: they are in the
 * lists from the start, and no plugin added at run time can take their id.
 */
const PLUGIN_TYPES = new Map()
const SESSION_TYPE_ID = /^[a-z][a-z0-9-]{1,31}$/
const BUILTIN_DISPLAY_NAMES = Object.values(DISPLAY_NAMES)

/**
 * The built-in agent's name `name` would be taken for (compared without case
 * or surrounding space), or null. A plugin must not be announced as one.
 *
 * @param {string} [name]
 * @returns {string|null}
 */
export function builtinDisplayNameLike(name) {
    if (typeof name !== 'string' || !name.trim()) return null
    const key = name.trim().toLowerCase()
    return BUILTIN_DISPLAY_NAMES.find(n => n.toLowerCase() === key) || null
}

/**
 * Add a plugin's session type. A built-in type, a malformed id, a display name
 * a built-in agent has, or a transport other than 'acp' is refused (returns
 * false); the same plugin type again is a no-op that may update its display
 * name (true).
 *
 * @param {{id: string, display_name?: string, transport?: string}} type
 * @returns {boolean} whether the type is now registered as a plugin type
 */
export function registerSessionType({ id, display_name: displayName, transport = 'acp' } = {}) {
    if (typeof id !== 'string' || !SESSION_TYPE_ID.test(id) || transport !== 'acp') return false
    if (SESSION_TYPES.includes(id) && !PLUGIN_TYPES.has(id)) return false
    const name = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : id
    if (builtinDisplayNameLike(name)) return false
    if (!PLUGIN_TYPES.has(id)) {
        ACP_SESSION_TYPES.push(id)
        SESSION_TYPES.push(id)
    }
    PLUGIN_TYPES.set(id, { id, display_name: name, transport })
    DISPLAY_NAMES[id] = name
    return true
}

/** The session types plugins have added, as sent to the page. */
export function pluginSessionTypes() {
    return [...PLUGIN_TYPES.values()].map(t => ({ ...t }))
}

/**
 * Remove a plugin's session type (a plugin no longer installed). Built-in types
 * are never removed; returns whether one was.
 */
export function unregisterSessionType(id) {
    if (!PLUGIN_TYPES.has(id)) return false
    PLUGIN_TYPES.delete(id)
    for (const list of [ACP_SESSION_TYPES, SESSION_TYPES]) {
        const at = list.indexOf(id)
        if (at >= 0) list.splice(at, 1)
    }
    delete DISPLAY_NAMES[id]
    return true
}
