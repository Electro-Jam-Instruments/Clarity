// clarity-server/lib/historyCap.js
//
// WHAT A SESSION KEEPS TO SHOW A PAGE THAT JOINS, REFRESHES OR RECONNECTS.
// Every tool call and thinking step is an entry, so a short limit lets one
// long tool-heavy turn push every earlier prompt and reply out.
//
// ONE limit for every family and every kind of entry, and a long one. Tools
// are not treated differently: with tool display on you expect to see them.
// Newest kept, oldest dropped, order unchanged.
//
// AND HOW IT IS HANDED OUT: A PAGE AT A TIME, NEWEST FIRST. The kept
// history stays an append-only array in memory; a page is a slice from its
// END, so serving one costs the page, never the whole history.

import { HISTORY_PAGE } from '../../shared/config/historyPage.js'
import { rowKind, isSubagentStart } from '../../shared/utils/rowKinds.js'

export const HISTORY_LIMIT = 2000

// HOW FAR THE NEWEST PAGE REACHES BACK FOR A RUNNING SUB-AGENT, in pages. A
// background agent whose finish never comes (its CLI restarted, the server
// updated) would otherwise make every join reach back to its launch, up to the
// whole kept history; past this only its launch comes, ahead of the page.
const SUBAGENT_REACH_PAGES = 4

/**
 * The newest HISTORY_LIMIT entries, oldest first. The same array when nothing
 * is dropped.
 * @param {Array} list - oldest first
 */
export function capHistory(list, limit = HISTORY_LIMIT) {
    return list.length > limit ? list.slice(-limit) : list
}

/**
 * Cap a session's kept history in place, counting what falls off its front
 * (session.history_dropped). An entry's PLACE - history_dropped plus its index
 * - never changes while it is kept, so a page asked for "before" a place is
 * the same page however much has arrived or dropped off since.
 * @param {Object} session
 * @param {string} field - the session's history array ('buffer', 'messageHistory')
 */
export function capKept(session, field) {
    const list = session[field]
    const kept = capHistory(list)
    session.history_dropped = (session.history_dropped || 0) + (list.length - kept.length)
    session[field] = kept
}

/** Empty a session's kept history; the places of what was in it are not reused. */
export function clearKept(session, field) {
    session.history_dropped = (session.history_dropped || 0) + session[field].length
    session[field] = []
}

// WHAT EACH KEPT ENTRY MAKES, worked out ONCE per entry and kept beside it -
// never on the entry itself, which is what clients are sent:
//   counts  its rows, by kind (shared/utils/rowKinds.js)
//   marks   what it does to a sub-agent's row: starts one (its launch), ends
//           one (its finish), says one runs in the background (its launch
//           acknowledgement), is one's own work (agent_work), or ends a turn
const entryKept = new WeakMap()
const isRowType = (m, type) => m.type === type || m.secondary_type === type
function keptOf(entry, rowsOf) {
    let kept = entryKept.get(entry)
    if (!kept) {
        kept = { counts: {}, marks: [] }
        for (const m of rowsOf(entry) || []) {   // none: an event that shows nothing
            const kind = rowKind(m)
            kept.counts[kind] = (kept.counts[kind] || 0) + 1
            if (isSubagentStart(m) && m.metadata?.tool_id) kept.marks.push({ start: m.metadata.tool_id, background: m.metadata?.tool_input?.run_in_background === true })
            else if (isRowType(m, 'subagent_complete') && m.metadata?.parent_tool_use_id) kept.marks.push({ end: m.metadata.parent_tool_use_id })
            else if (m.metadata?.launchAck && m.metadata?.parent_tool_use_id) kept.marks.push({ background: m.metadata.parent_tool_use_id })
            else if (m.metadata?.agent_work) kept.marks.push({ work: m.metadata.agent_work })
            else if (isRowType(m, 'session_result')) kept.marks.push({ turn_end: true })
        }
        if (entry && typeof entry === 'object') entryKept.set(entry, kept)
    }
    return kept
}

/**
 * THE LAUNCHES OF THE SUB-AGENTS STILL RUNNING, as indexes into `list`, oldest
 * first (taskreread, 2026-11-22). A sub-agent's launch is the row its tasks
 * belong to: a newest page that starts after it shows the tasks with no row,
 * and its task count restarts from what the page holds - so a page that joined
 * or reloaded during a long sub-agent heard nothing more of it, its finish
 * included. Running: launched and not finished; a foreground one also ends with
 * its turn (its finish never came: the turn was stopped), a background one only
 * with its own finish (system/task_notification) - and its own work after a
 * finish (woken again by its Monitors, tasks or a SendMessage) runs it
 * again until its next finish. Background: launched with
 * run_in_background, or acknowledged as launched ("Async agent launched", the
 * CLI's default with no flag).
 */
export function openSubagentLaunches(list, rowsOf = (entry) => [entry]) {
    const open = new Map()   // tool id -> { at, background }
    const launched = new Map()   // tool id -> its launch's index
    list.forEach((entry, at) => {
        for (const mark of keptOf(entry, rowsOf).marks) {
            if (mark.start) { open.set(mark.start, { at, background: mark.background }); launched.set(mark.start, at) }
            else if (mark.end) open.delete(mark.end)
            // Its own work after its finish: woken again - running, until its next finish only.
            else if (mark.work) { if (!open.has(mark.work) && launched.has(mark.work)) open.set(mark.work, { at: launched.get(mark.work), background: true }) }
            else if (mark.background) { if (open.has(mark.background)) open.get(mark.background).background = true }
            else for (const [id, o] of open) if (!o.background) open.delete(id)
        }
    })
    return [...open.values()].map(({ at }) => at).sort((a, b) => a - b)
}

/**
 * ONE PAGE OF A KEPT HISTORY, read from the end: the `limit` entries just
 * before place `before` (none given: the newest). Only the page is sliced. With keepRunningSubagents
 * THE NEWEST PAGE reaches back to the launch of every sub-agent still running (openSubagentLaunches),
 * so its row and its whole task count come with it - at most SUBAGENT_REACH_PAGES pages back. A launch
 * further back than that comes on its own, ahead of the page, and is not counted among the rows still
 * to come (three sub-agents launched ~500 entries back, a newest page all their internals, and
 * nothing shown). Its own older page brings it again, in its place; the page that shows it then
 * takes that copy for it (useClaudeCodeSession loadOlderHistory).
 *
 * @param {Array} list - the kept history, oldest first
 * @param {Object} [at]
 * @param {number} [at.dropped] - session.history_dropped
 * @param {number} [at.before] - a place from an earlier page's `start`
 * @param {number} [at.limit] - entries wanted (default HISTORY_PAGE)
 * @param {Object} [at.tail] - one entry still being built, newest of all (ACP's open reply)
 * @param {boolean} [at.keepRunningSubagents] - Claude's buffer: the newest page
 *   reaches back to the launch of every sub-agent still running (openSubagentLaunches)
 * @param {Function} [at.rowsOf] - the messages an entry makes on the page (none
 *   given: the entry is one message, as ACP's are; Claude's are CLI events)
 * @returns {{ events: Array, start: number, older: number, older_counts: Object, total: number }}
 *   events: oldest first, after any running launch sent ahead; start: the place
 *   of the page's first entry (the next `before`);
 *   older: how many kept entries come before it (0: this is the oldest);
 *   older_counts: the ROWS those entries make, by kind (rowKinds.js), so the
 *   page can say each row's place in the whole session before it has them;
 *   total: how many entries are kept.
 */
export function historyPage(list, { dropped = 0, before, limit, tail = null, rowsOf = (entry) => [entry], keepRunningSubagents = false } = {}) {
    const n = Number.isInteger(limit) && limit > 0 ? Math.min(limit, HISTORY_LIMIT) : HISTORY_PAGE
    const total = list.length + (tail ? 1 : 0)
    const end = Number.isInteger(before) ? Math.min(total, Math.max(0, before - dropped)) : total
    const newest = !Number.isInteger(before)
    let from = Math.max(0, end - n)
    // Running launches before the page: sent ahead of the newest page, so never counted as to come.
    let ahead = []
    if (keepRunningSubagents) {
        const launches = openSubagentLaunches(list, rowsOf)
        const reach = launches.find(at => at < from && at >= end - SUBAGENT_REACH_PAGES * n)
        if (newest && reach !== undefined) from = reach
        ahead = launches.filter(at => at < from)
    }
    const events = [...(newest ? ahead.map(at => list[at]) : []), ...list.slice(from, Math.min(end, list.length))]
    if (tail && end > list.length) events.push(tail)
    const older_counts = {}
    const sent = new Set(ahead)
    for (let i = 0; i < from; i++) {
        if (sent.has(i)) continue
        for (const [kind, n] of Object.entries(keptOf(list[i], rowsOf).counts)) older_counts[kind] = (older_counts[kind] || 0) + n
    }
    return { events, start: dropped + from, older: from, older_counts, total }
}
