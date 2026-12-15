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
// Both ends import THIS. Adding a fifth agent is a one-line change here plus a
// provider class, a model list in ./models.js, and a probe in
// clarity-server/lib/agents/detect.js.

/**
 * Agents that speak the Agent Client Protocol over stdio and are served by the
 * /unified socket namespace. ORDER IS MEANINGFUL: it is the order the session
 * router checks providers in, so it must be stable.
 */
export const ACP_SESSION_TYPES = ['copilot', 'grok', 'codex']

/**
 * The ACP agent used when a session type is absent, unknown, or names an agent
 * this server has no provider registered for.
 *
 * Copilot, because it is the one every install has had since the /unified
 * namespace existed — the fallback should be the least surprising thing, not the
 * newest.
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
    copilot: 'Copilot',
    grok: 'Grok',
    codex: 'Codex'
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
