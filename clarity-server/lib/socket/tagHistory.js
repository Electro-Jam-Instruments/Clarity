/**
 * tagHistory — THE one replay-tagging function (docs/research/011 inv5 / P6,
 * 2026-07-15; closes 009 M7).
 *
 * Every buffer replayed to a client MUST arrive tagged `isHistory: true`, or
 * the frontend treats it as realtime and the screen reader re-reads the whole
 * session buffer (005 D12). This was previously enforced by hand at each
 * replay site — and the start-session ack replay was still untagged. All
 * replay entry points now route through here:
 *  - lib/socket/handlers.js  join-project room replay
 *  - lib/socket/handlers.js  start-session ack history
 *  - lib/socket/handlers.js  join-session ack history
 *  - lib/socket/unified-handlers.js  unified:join-session bufferedEvents
 * (each of them sends a page, through pageAnswer below)
 *
 * @param {Object[]} events - buffered events to replay (may be null/undefined)
 * @param {Object} [extra] - additional fields merged onto every event
 *   (e.g. { project_id } for the room replay). isHistory always wins.
 * @returns {Object[]} new array of shallow-copied, tagged events
 */
export function tagHistory(events, extra = {}) {
    return (events || []).map(event => ({ ...event, ...extra, is_history: true }));
}

/**
 * A HISTORY PAGE AS A CLIENT IS SENT IT - every replay path's one shape:
 * the page's events tagged as history, with where it sits in the session's
 * history: start, older, older_counts, total (lib/historyCap.js historyPage).
 * Every path that hands a client a session's history sends its newest page
 * this way (join-project, start-session, join-session and their /unified
 * counterparts), and older pages come by get-history.
 * @param {Object} page - from getHistoryPage
 * @param {Object} [extra] - merged onto every event, as for tagHistory
 */
export function pageAnswer(page, extra = {}) {
    return { ...page, events: tagHistory(page.events, extra) };
}

export default { tagHistory, pageAnswer };
