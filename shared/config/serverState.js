// shared/config/serverState.js
//
// A SERVER'S STATE, IN WORDS - one source for the rail's server row, the row's
// tooltip, and GET /api/fleet/status, so what the rail says and what a script
// reads about a server never disagree.
//
//   connected   it answers and takes this browser (or, for the API, this server's key)
//   connecting  being tried: not answered yet, or retrying
//   not_answering  still being tried, and its last attempt failed
//   needs_key   it answers and refuses: no key, or a key it does not accept
//   refused     it answers and refuses THIS PAGE: an unlocked server whose list
//               does not hold the server that served it (HTTP 403 "Refused: a
//               page at ... may not use this server"). Not down, not trying
//   offline     it stopped answering, and the retries have given up
//   updating    an update is running: it is expected to go quiet and come back
//   needs_rejoin  it was away when its set changed (identity step 2): it works
//               alone until someone presses Approve on its row in Settings > Servers
//   different_version  it answers on another wire (shared/config/wireVersion.js):
//               this page cannot drive it, so it is left alone. Its words say
//               which side is older (Brett, 2026-11-18): an older server (a lower
//               wire_version, or none) "needs update"; a newer one says to reload
//               this page

import { WIRE_VERSION } from './wireVersion.js'
import { SET_WORDS } from './setWords.js'

export const SERVER_STATES = Object.freeze(['connected', 'connecting', 'not_answering', 'needs_key', 'refused', 'offline', 'updating', 'different_version', 'needs_rejoin'])

/** A server's answer that it will not take this page: the start of its 403 error. */
export const isPageRefusal = (error) => /^Refused:/.test(String(error || ''))

/** A server's answer that the request was meant for ANOTHER server (clarity-server lib/meantFor.js). */
export const isMeantForRefusal = (error) => /^Meant for /.test(String(error || ''))

/** A server on another wire that is NEWER than this page; none reported, or a lower one, is older. */
const isNewer = (wire_version) => Number.isInteger(wire_version) && wire_version > WIRE_VERSION

/**
 * The word the row says for a state. A refused key and a missing one are told
 * apart; another wire by which side is older.
 */
export function serverStateWord(state, { key_rejected = false, wire_version = null } = {}) {
    switch (state) {
        case 'connected': return 'connected'
        case 'needs_key': return key_rejected ? 'Key not accepted' : 'Needs pairing'
        case 'refused': return 'Refuses this page'
        case 'offline': return 'Offline'
        case 'updating': return 'updating'
        case 'not_answering': return 'not answering'
        case 'different_version': return isNewer(wire_version) ? 'newer version, reload this page' : 'needs update'
        case 'needs_rejoin': return SET_WORDS.stateWord
        default: return 'connecting'
    }
}

/**
 * ONE STATE PER SERVER ON A PAGE (2026-11-21: the rail said "Key not accepted"
 * while Settings > Servers said "Not checked yet" for the same server). Both
 * read a server's state here, from the same two facts.
 *
 * liveServerStatus: the live socket status when the socket knows something,
 * else the health check's (ServerContext). A server not checked yet is
 * 'connecting' - it is being tried - and so is one whose socket pool starts at
 * 'disconnected' before it has tried. A socket still DIALLING has learnt
 * nothing, so it never overrides a health answer; one that drops says
 * 'disconnected' or 'reconnecting', and that shows at once.
 *
 * A SERVER THAT ANSWERS AND WILL NOT TAKE THIS BROWSER ('needs-key'), or that
 * speaks another wire, has no socket BY DESIGN: the health answer is the state.
 * Its refused socket says 'error', and that used to win - a server installed
 * again at a known address read "not answering" on its own page, not "Needs
 * pairing" (the scenario2 run, 2026-11-21).
 */
export function liveServerStatus(socketStatus, healthStatus) {
    if (healthStatus === 'needs-key' || healthStatus === 'refused' || healthStatus === 'different_version') return healthStatus
    const socketKnows = socketStatus &&
        !(socketStatus === 'disconnected' && !healthStatus) &&
        !(socketStatus === 'connecting' && healthStatus)
    return socketKnows ? socketStatus : (healthStatus || 'connecting')
}

/**
 * The state (one of SERVER_STATES) for a live status. An update in progress
 * outranks every other state. 'error' is a failed attempt while still trying:
 * "not answering". Anything else that is not connected has settled: offline.
 */
export function serverStateOf(status, { updating = false, rejoin = false } = {}) {
    if (updating) return 'updating'
    if (rejoin) return 'needs_rejoin'   // the set's word on it, from this page's own server's list (identity step 2)
    if (status === 'needs-key') return 'needs_key'
    if (status === 'refused') return 'refused'
    if (status === 'different_version') return 'different_version'
    if (status === 'connected') return 'connected'
    if (status === 'error') return 'not_answering'
    if (status === 'connecting' || status === 'reconnecting') return 'connecting'
    return 'offline'
}

/** How to put a needs_key server right. */
export const NEEDS_KEY_FIX = 'open a pairing link from a browser that has the key, or right-click to pair this browser'

/** How to put a server that needs to rejoin right. */
export const REJOIN_FIX = 'press Approve on its row in Settings, Servers'

/** How to put a refused server right. */
export const REFUSED_FIX = "add the server this page came from to that server's list, or add this page's address to its CORS_ORIGINS"

/**
 * A SERVER THAT ANSWERS AND WILL NOT TAKE THIS PAGE, for a session on it: the
 * row's word and what a Send press says - or null when it is not refusing.
 * Such a server is there: its sessions are not "Offline" and Send is not greyed
 * out as if it were dead; a press says why nothing was sent.
 * @param {string} state  one of SERVER_STATES
 */
export function refusalOf(state, { key_rejected = false } = {}) {
    if (state === 'refused') return { word: serverStateWord(state), said: 'refuses this page' }
    if (state === 'needs_key') return { word: serverStateWord(state, { key_rejected }), said: key_rejected ? "does not accept this browser's key" : 'needs pairing' }
    return null
}

/** refusalOf for a server, from its live socket status and its health entry ({ status, key_status }). */
export function serverRefusal(socketStatus, health = null) {
    return refusalOf(serverStateOf(liveServerStatus(socketStatus, health?.status)), { key_rejected: health?.key_status === 'rejected' })
}

/** "1 session", "6 sessions" - as the row says it. */
export function sessionCountWords(n) {
    return `${n} session${n !== 1 ? 's' : ''}`
}

const clock = (iso) => {
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

/**
 * A SERVER'S STATE AS ONE PHRASE, the same in the rail's tooltip and in
 * Settings > Servers: its word, and since when it last answered when it
 * is not answering or offline - "Offline since 14:05", "not answering since 14:05".
 */
export function serverStateText(state, { key_rejected = false, wire_version = null, last_seen = null } = {}) {
    const since = (state === 'offline' || state === 'not_answering') && last_seen && clock(last_seen)
    return `${serverStateWord(state, { key_rejected, wire_version })}${since ? ` since ${since}` : ''}`
}

/**
 * The server row's tooltip: what the row says, then the detail behind it.
 * @param {object} s
 * @param {string} s.name
 * @param {string|null} [s.address] the server's own address - where its own page is
 * @param {string} s.state          one of SERVER_STATES
 * @param {boolean} [s.key_rejected]
 * @param {number|null} [s.wire_version] the server's wire, for different_version
 * @param {number} s.sessions       the sessions under the row (what the row counts)
 * @param {number} [s.running]      this server's sessions running, listed under Active sessions
 * @param {string|null} [s.version] the server's version, once known
 * @param {string|null} [s.app_version]
 * @param {string|null} [s.last_seen] when it last answered (ISO), for "Offline since"
 * @param {string|null} [s.updating_detail] e.g. "to 0.8.22, installing"
 * @param {string|null} [s.update_available] the version on offer
 * @param {{title: string, detail: string}|null} [s.notice] what the last action here ran into
 */
export function serverTooltipText({ name, address = null, state, key_rejected = false, wire_version = null, sessions, running = 0, version = null,
    app_version = null, last_seen = null, updating_detail = null, update_available = null, notice = null }) {
    const lines = [
        `Server: ${name}`,
        `State: ${serverStateText(state, { key_rejected, wire_version, last_seen })}${state === 'updating' && updating_detail ? ` ${updating_detail}` : ''}`
    ]
    if (state === 'needs_key') lines.push(`To fix: ${NEEDS_KEY_FIX}`)
    if (state === 'refused') lines.push(`To fix: ${REFUSED_FIX}`)
    if (state === 'needs_rejoin') lines.push(`To fix: ${REJOIN_FIX}`)
    if (state === 'different_version') {
        lines.push(isNewer(wire_version)
            ? `Runs a newer Clarity; reload this page${address ? `, or open its own page at ${address}` : ''}`
            : `Runs an older Clarity; ${address ? `open its own page at ${address}, or ` : ''}update it`)
    }
    lines.push(`Sessions: ${sessionCountWords(sessions)}${running ? `, ${running} running` : ''}`)
    if (update_available && state !== 'updating') lines.push(`Update available: ${update_available}`)
    if (notice) lines.push(`${notice.title}: ${notice.detail}`)
    if (version) lines.push(`Version: ${version} (this app ${app_version || 'development build'})`)
    return lines.join('\n')
}
