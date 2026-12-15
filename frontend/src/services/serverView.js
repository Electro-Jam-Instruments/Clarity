// frontend/src/services/serverView.js
//
// WHAT THIS PAGE SEES OF ITS SERVERS, AS ONE DESCRIPTION, so
// what the page holds can be seen without DevTools. One description, used three ways:
//   - a "[CLIENT] server-list {...}" line in the page's own server log for each
//     change (useServerViewLog) - ON IN PRODUCTION TOO: changes are rare, and
//     they hold only names, ids and addresses the servers already log; the
//     server caps the log at 120 lines a minute, 2000 characters a line;
//   - "Copy server info" in Settings > Servers;
//   - a "[CLIENT] server-view {...}" line when a server asks its pages for
//     their view (POST /api/client-view/request, clarity-server routes/clientLog.js).
// It never carries a key, or a key's mark.

import { serverStateOf, liveServerStatus } from '@shared/config/serverState.js'

/**
 * One view of the page's server list.
 * @param {object} o
 * @param {Array} o.servers        the fleet entries (contexts/ServerContext.jsx servers)
 * @param {object} o.serverStatus  url -> the health check's status
 * @param {object} [o.socketStatuses] url -> { status } of the live sockets, as the rail has them
 * @param {string|null} [o.app_version]
 */
export function describeServerView({ servers = [], serverStatus = {}, socketStatuses = {}, app_version = null }) {
  return {
    at: new Date().toISOString(),
    page: typeof location !== 'undefined' ? location.origin : null,
    app_version,
    servers: servers.map((s) => {
      const st = serverStatus[s.url] || {}
      const socket = socketStatuses[s.url]?.status || null
      const row = !!(s.enabled && s.url)
      return {
        server_id: s.server_id || null,
        name: s.name || null,
        self: !!s.self,
        shown: !!s.enabled,
        ...(s.not_shown ? { not_shown: s.not_shown } : {}),
        address: s.url || null,
        other_addresses: (s.addresses || []).filter(a => a !== s.url).length,
        state: serverStateOf(liveServerStatus(socket, st.status), { updating: !!st.updating, rejoin: !!s.rejoin }),
        health: st.status || null,
        socket,
        answered_as: st.server_id || null,
        ...(st.other_answered ? { other_answered: st.other_answered } : {}),
        last_seen: st.last_seen || null,
        error: st.error || null,
        rail_row: row,
        ...(row ? {} : { no_row: !s.url ? 'no address' : (s.not_shown || 'not shown') })
      }
    })
  }
}

/**
 * What changed between two views, one item per change, by fleet entry:
 * added, removed, shown, hidden, address, state, other_answered.
 */
export function viewChanges(before, after) {
  const key = (s) => s.server_id || `url:${s.address}`
  const was = new Map((before?.servers || []).map(s => [key(s), s]))
  const now = new Map((after?.servers || []).map(s => [key(s), s]))
  const out = []
  const brief = (s) => ({ server_id: s.server_id, name: s.name, address: s.address })
  for (const [k, s] of now) {
    const p = was.get(k)
    if (!p) { out.push({ change: 'added', ...brief(s), shown: s.shown, state: s.state }); continue }
    if (p.shown !== s.shown) out.push({ change: s.shown ? 'shown' : 'hidden', ...brief(s), ...(s.not_shown ? { why: s.not_shown } : {}) })
    if (p.address !== s.address) out.push({ change: 'address', ...brief(s), from: p.address })
    if (p.state !== s.state) out.push({ change: 'state', ...brief(s), from: p.state, to: s.state, health: s.health, socket: s.socket, error: s.error, last_seen: s.last_seen })
    if ((p.other_answered || null) !== (s.other_answered || null)) out.push({ change: 'other_answered', ...brief(s), other: s.other_answered || null })
  }
  for (const [k, p] of was) if (!now.has(k)) out.push({ change: 'removed', ...brief(p) })
  return out
}

/** The view as text, for Copy server info. */
export const serverViewText = (view) => JSON.stringify(view, null, 2)
