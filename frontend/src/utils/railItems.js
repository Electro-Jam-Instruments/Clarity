// THE RAIL'S ROWS. Everything the session rail shows, as an ordered
// list of rows with parent ids, built from the projects and their live states.
// Pure: TreeView draws it, AppWithSidebar feeds it, tests pin it. Moved here
// unchanged from AppWithSidebar's treeItems.
import { liveServerStatus, serverRefusal } from '@shared/config/serverState.js'
import { isKnownSessionTypeOn, agentUnavailableText } from '../services/pluginSessionTypes.js'
import { shortReason } from './sessionStatus.js'

// Tree-row icon per agent. Purely visual — the row's spoken text comes from its
// label and connectionStatus — but it is the only thing on screen that says
// which agent a project runs, so a new agent silently inheriting Copilot's robot
// (which is what `isGrok ? '✨' : isAcp ? '🤖' : '📁'` did) makes two different
// agents look identical. Anything not listed is a Claude Code project.
const AGENT_ICONS = {
  copilot: '🤖',
  grok: '✨',
  codex: '🧠',
}
const agentIcon = (sessionType) => AGENT_ICONS[sessionType] || '📁'

// SINGLE SOURCE OF TRUTH for "is this session disconnected?" (2026-07-20, audit
// 017-H2). The two families encode disconnected differently — ACP sets
// sessionStatus:'disconnected', Claude keeps its own sessionStatus — but BOTH set
// the isDisconnected FLAG when the user disconnects a running session. So the flag
// is the one representation every reader uses. Do NOT re-derive with
// `sessionStatus === 'active'` (the stale guard that caused the disconnected-menu
// and renders-as-not-running bugs) nor `sessionStatus === 'disconnected'` (misses
// Claude). One helper, one meaning — no consumer can get it wrong.
export const isSessionDisconnected = (state) => state?.isDisconnected === true

// A SERVER'S BAND IN THE RAIL (Brett, 2026-11-18: servers that are not usable go
// below the working ones). Only a SETTLED state moves a server down - by its
// health status, never a socket still dialling - so nothing jumps while the
// page loads: 0 connected, connecting, retrying or updating; 1 there but not
// usable here (another version, needs a key); 2 given up on (Offline).
const SETTLED_BAND = { different_version: 1, 'needs-key': 1, refused: 1, stopped: 2 }
export const settledBand = (healthStatus) => SETTLED_BAND[healthStatus] || 0

/**
 * @param {object} rail
 * @param {object[]} rail.projects - every server's projects (composite_key etc.)
 * @param {object} rail.allProjectStates - live state per composite key
 * @param {object} rail.serverStatuses - live socket status per server url
 * @param {object} rail.serverStatus - REST health status per server url
 * @param {object[]} rail.enabledServers - { url, name }
 * @param {'newest'|'name'} rail.activeSort
 * @param {string[]} [rail.pinned] - the pinned sessions' keys, in their order (services/railPrefs.js)
 * @param {object} [rail.loadStates] - key -> 'connecting' | 'loading' while a session waits its turn or loads (services/loadQueue.js)
 * @param {(key: string) => boolean} [rail.hasLoaded] - its session has answered; until then its row says Connecting
 * @param {boolean} rail.railLoaded - the servers' first answer is in
 * @param {Set<string>} rail.listedServers - the servers whose own project list has arrived
 * @param {Set} rail.seenLive - sessions seen running live (added to here)
 * @param {object[]} rail.railSnapshot - last time's pinned sessions and top list
 * @param {object} rail.rememberedReply - last reply time per key, from last time
 * @param {object} rail.railNames - each server's name from last time (updated here)
 * @param {(key: string) => string} rail.displayStatusOf - a session's display status
 * @param {string} rail.appVersion
 * @returns {{ items: object[], railTop: object[] }} the rows, and the pinned sessions and top list to remember
 */
export function buildRailItems({
  projects, allProjectStates, serverStatuses, serverStatus, enabledServers, activeSort, pinned = [], loadStates = {}, hasLoaded = () => true,
  railLoaded, listedServers = new Set(), seenLive, railSnapshot, rememberedReply, railNames, displayStatusOf, appVersion
}) {
  const items = []

  // Helper: Check if server is effectively offline (HTTP or WebSocket)
  const isEffectivelyOffline = (project) => {
    const liveStatus = serverStatuses?.[project.server_url]
    return project.server_offline ||
      liveStatus?.status === 'offline' ||
      liveStatus?.status === 'error' ||
      liveStatus?.status === 'disconnected' ||
      liveStatus?.status === 'reconnecting'
  }

  // Helper: Check if session is "active" (connected, working, etc.)
  // A user-disconnected session IS active (Brett, 2026-11-18: "it is active but
  // not connected"): it keeps running server-side, so it stays in Active sessions,
  // at the BOTTOM of it (sorted below), and is reconnected from its menu.
  // LAID OUT ONCE (Brett, 2026-10-30: sessions "pushed into the server" made
  // the rail jump as it loaded). A session is active when its live state
  // says so - or, until this page has seen it live, when its server's
  // project list says it is running (project.running). So running sessions
  // are in the top list from the first render instead of each moving up as
  // the page learns it; once seen live, the live state decides, and a
  // session that stops still moves down.
  // A dropped connection is no such word: until the session's server answers,
  // it stays where the status it had before the drop puts it (held_status, #170).
  const isSessionActive = (compositeKey, project) => {
    const state = allProjectStates[compositeKey]
    if (isSessionDisconnected(state)) { seenLive.add(compositeKey); return true }
    const status = state?.held_status ?? state?.sessionStatus
    if (status && status !== 'idle') {
      seenLive.add(compositeKey)
      return true
    }
    return !!project?.running && !seenLive.has(compositeKey)
  }

  // Helper: Create session item from project
  const createSessionItem = (project, parentId = null) => {
    const itemId = project.composite_key || project.project_id
    const projectState = allProjectStates[itemId]
    const liveStatus = serverStatuses?.[project.server_url]
    // ITS SERVER ANSWERS AND WILL NOT TAKE THIS BROWSER OR PAGE (needs pairing,
    // refuses this page): the server's words, never "Offline" - it is there.
    const refusal = serverRefusal(liveStatus?.status, serverStatus?.[project.server_url])
    const isOffline = !refusal && isEffectivelyOffline(project)
    // Its agent is a plugin its server does not have: never shown as another agent.
    const unavailable = !isKnownSessionTypeOn(project.session_type, project.server_id)
    // Its server is installing an update (Brett, 2026-11-08): away on purpose, so the
    // moving arrow - not the error mark the dropped connection would otherwise give.
    const serverUpdating = !!liveStatus?.updating

    return {
      id: itemId,
      label: project.name,
      icon: serverUpdating ? agentIcon(project.session_type) : (project.has_error || unavailable) ? '⚠️' : (isOffline ? '🔌' : agentIcon(project.session_type)),
      // While it loads, the load says (Brett, 2026-11-17): connecting, then loading.
      // A row from last time's list, its server not yet answered, is connecting too.
      connectionStatus: serverUpdating ? 'updating' :
        (project.has_error || unavailable) ? 'error' :
        refusal ? 'server-refuses' :
        isOffline ? 'offline' :
        // Another Clarity server on this machine runs it (rc20): a state of its
        // own, never "Error" - "In use on production, port 3001".
        project.elsewhere ? 'elsewhere' :
        // NO ROW WITHOUT A STATE BEFORE IT LOADS: until its session answers, Connecting.
        loadStates[itemId] || ((project._remembered || !hasLoaded(itemId)) ? 'connecting' : displayStatusOf(itemId)),
      elsewhere: project.elsewhere || null,
      type: 'session',
      hasError: project.has_error || unavailable,
      // Sub-agents still running while the session itself is free (Claude family).
      background_agents: projectState?.background_agents || 0,
      errorMessage: unavailable ? agentUnavailableText(project) : (project.error_message || liveStatus?.error),
      server_id: project.server_id,
      server_name: project.server_name,
      server_url: project.server_url,
      server_offline: isOffline,
      serverRefusal: refusal?.word || null,
      from_cache: project.from_cache,
      gitBranch: project.git_branch,
      gitRepo: project.git_repo,
      working_dir: project.working_dir,
      hasUnreadResponse: projectState?.hasUnreadResponse || false,
      parent_id: parentId, // For TreeView nesting
      lead_id: leadKeyOf(project), // The lead of its group, also when it is pinned out of its lead's row
      pinned: pinnedAt.has(itemId)
    }
  }

  // Count unique servers from enabled servers list
  const enabledServerUrls = enabledServers.map(s => s.url)
  const isMultiServer = enabledServerUrls.length > 1

  // Separate active and inactive sessions
  const activeSessions = []
  const inactiveSessions = []
  // THE PINNED SESSIONS (#169): first in the list, in the order they were given,
  // whatever their state. A pinned one brings the group it leads; a member
  // pinned by itself leaves its lead's row and still counts in it.
  const pinnedAt = new Map(pinned.map((key, i) => [key, i]))
  const pinnedSessions = []

  // AGENT GROUPS (Brett, 2026-11-01; docs/research/024). A member names its
  // lead (group_with, the lead's project id on the same server). The group
  // MOVES AS ONE: the lead's row stands for it - in Active sessions if ANY of
  // its agents is running, else in its server's section - with the members
  // inside it, never on their own anywhere else. A lead that is missing, or
  // is itself a member, leaves the project ungrouped.
  const keyOf = (p) => p.composite_key || p.project_id
  const byKey = new Map(projects.map(p => [keyOf(p), p]))
  // GROUPS INSIDE GROUPS (#111, Brett, 2026-12-23): a project in a group may
  // lead a group of its own. A project is drawn in its lead's group only when
  // following its leads upward reaches a top project: the server refuses a
  // loop, and a hand-edited file that holds one is drawn at the top instead.
  const leadOf = (p) => {
    if (!p.group_with) return null
    const k = p.server_id ? `${p.server_id}:${p.group_with}` : p.group_with
    return k !== keyOf(p) ? byKey.get(k) || null : null
  }
  const inLoop = (p) => {
    const seen = new Set([keyOf(p)])
    for (let l = leadOf(p); l; l = leadOf(l)) {
      if (seen.has(keyOf(l))) return true
      seen.add(keyOf(l))
    }
    return false
  }
  const leadKeyOf = (p) => (leadOf(p) && !inLoop(p) ? keyOf(leadOf(p)) : null)
  const membersOf = new Map()
  for (const p of projects) {
    const lk = leadKeyOf(p)
    if (lk) membersOf.set(lk, [...(membersOf.get(lk) || []), p])
  }
  for (const list of membersOf.values()) list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
  const isMember = (p) => !!leadKeyOf(p)
  // Everyone below a lead, at every level (Brett, 2026-12-23: "everyone below").
  const below = (p) => (membersOf.get(keyOf(p)) || []).flatMap(m => [m, ...below(m)])
  const unitActive = (p) => isSessionActive(keyOf(p), p) || below(p).some(m => isSessionActive(keyOf(m), m))

  projects.forEach((project, originalIndex) => {
    const active = unitActive(project)
    if (pinnedAt.has(keyOf(project))) { pinnedSessions.push({ ...project, _stopped: !active }); return }
    if (isMember(project)) return   // drawn inside its lead's row
    if (active) {
      activeSessions.push({ ...project, _originalIndex: originalIndex })
    } else {
      inactiveSessions.push({ ...project, _originalIndex: originalIndex })
    }
  })

  // A group's row: the lead, its members after it (parented to it), and the
  // group's state on the lead's row (Brett, 2026-11-01): what it says - only
  // what is there, most important first - "group, 3 of 4 running, 1 error,
  // 1 working, 1 unread in group"; its icon - an error anywhere, else working
  // anywhere, else the lead's own. UNREAD IN GROUP (Brett, 2026-12-01): the
  // lead's name is bold only for its own unread; "N unread in group" counts
  // the MEMBERS with unread (not the lead), and makes the "4 of 4" bold.
  // Each agent's running state is kept for the group menu (Start / Restart / Stop all).
  // Each row with its project: a member that leads a group brings its own rows,
  // so every count, error and unread below covers everyone below the lead.
  // `apart`: pinned by itself, so counted here and drawn with the pinned ones.
  const groupRows = (project, parentId = null, apart = false) => {
    const lead = createSessionItem(project, parentId)
    // RUNNING MEMBERS FIRST: inside the group, the
    // agents that are running (or have anything running below them), then the
    // stopped ones - each part in name order.
    const members = (membersOf.get(keyOf(project)) || []).slice()
      .sort((a, b) => unitActive(b) - unitActive(a))
    if (!members.length) return [{ r: lead, p: project, apart }]
    const pairs = [{ r: lead, p: project, apart }, ...members.flatMap(m => groupRows(m, lead.id, apart || pinnedAt.has(keyOf(m))))]
    const rows = pairs.map(x => x.r)
    const all = pairs.map(x => x.p)
    const runningFlags = all.map(p => isSessionActive(keyOf(p), p))
    const running = runningFlags.filter(Boolean).length
    // WHO FAILED, AND WHY IN SHORT (Brett, 2026-11-01: "the error should be
    // added to the tooltip - just a short version"): named in the summary,
    // and one short line each in the lead's tooltip and description. The full
    // text stays on the agent's own row and in its session's banner.
    const failing = pairs.filter(({ r }) => r.connectionStatus === 'error')
    const errors = failing.length
    lead.groupErrors = failing.map(({ r, p }) => ({ name: p.name, message: shortReason(r.errorMessage || allProjectStates[keyOf(p)]?.sessionError) }))
    // COMPACTING IS SAID, NOT FOLDED INTO WORKING (Brett, 2026-12-22): the lead
    // compacting while a member worked read only "Working".
    const working = rows.filter(r => r.connectionStatus === 'working').length
    const compacting = rows.filter(r => r.connectionStatus === 'compacting').length
    const unread = all.slice(1).filter(p => allProjectStates[keyOf(p)]?.hasUnreadResponse).length
    lead.isGroupLead = true
    lead.groupSummary = [`group, ${running} of ${all.length} running`,
      errors && `${errors} error${errors > 1 ? 's' : ''}: ${failing.map(({ p }) => p.name).join(', ')}`, working && `${working} working`,
      compacting && `${compacting} compacting`, unread && `${unread} unread in group`].filter(Boolean).join(', ')
    // The lead compacting leads the row; then any member working; then any compacting.
    lead.groupStatus = errors ? 'error' : lead.connectionStatus === 'compacting' ? 'compacting' : working ? 'working' : compacting ? 'compacting' : null
    lead.groupAgents = all.map((p, i) => ({ key: keyOf(p), running: runningFlags[i] }))
    lead.groupUnread = unread > 0
    return pairs
  }
  const groupItems = (project, parentId = null) => groupRows(project, parentId).filter(x => !x.apart).map(x => x.r)

  // LAST TIME'S TOP LIST, UNTIL ITS SERVERS ANSWER (Brett, 2026-10-30:
  // smooth, no jumping). A session that was in the top list last time is
  // drawn there now, by its remembered name, while its server has not yet
  // sent its projects; when it does, the same row (same id) fills in. A
  // server given up on (or refusing this browser) drops its remembered rows,
  // except the pinned ones: they keep their place, and say what their server says.
  const known = new Set(projects.map(p => p.composite_key || p.project_id))
  const enabledUrlSet = new Set(enabledServerUrls)
  // Its server's own list is in and it is not there: archived or removed (#158).
  for (const snap of railSnapshot) {
    const settled = settledBand(serverStatus[snap.server_url]?.status) > 0
    if (!known.has(snap.composite_key) && enabledUrlSet.has(snap.server_url) && !listedServers.has(snap.server_url)) {
      if (pinnedAt.has(snap.composite_key)) pinnedSessions.push({ ...snap, _remembered: true, _stopped: !!snap.stopped, server_offline: settled })
      else if (!settled && !snap.stopped) activeSessions.push({ ...snap, _remembered: true, _originalIndex: Number.MAX_SAFE_INTEGER })
    }
  }

  pinnedSessions.sort((a, b) => pinnedAt.get(keyOf(a)) - pinnedAt.get(keyOf(b)))

  // NEWEST REPLY FIRST, WITHOUT THE STARTUP SHUFFLE (Brett, 2026-10-31: "I do
  // want that feature back"). The top list keeps the session that spoke last
  // at the top. On 2026-10-30 it was made alphabetical, because sorting by
  // reply time reshuffled it on every load as each session's history arrived.
  // Now each session's last reply time is remembered with the list, and used
  // until its live one arrives - so the first frame is already in last time's
  // order, and only a session that really replies moves. Name breaks ties.
  const replyOf = (p) => {
    const key = p.composite_key || p.project_id
    const live = allProjectStates[key]?.lastReplyTimestamp
    const t = live ? new Date(live).getTime() : rememberedReply[key]
    return Number.isFinite(t) ? t : 0
  }
  // A group sorts by its most recent reply - any of its agents'.
  const lastReplyOf = (p) => Math.max(replyOf(p), ...below(p).map(replyOf))
  // Or by name, if chosen from the header's menu (ActiveSessionsMenu).
  // Disconnected ones last: running, but not connected to this page.
  const disconnectedOf = (p) => (isSessionDisconnected(allProjectStates[keyOf(p)]) ? 1 : 0)
  activeSessions.sort((a, b) => (disconnectedOf(a) - disconnectedOf(b))
    || (activeSort === 'name' ? 0 : lastReplyOf(b) - lastReplyOf(a))
    || String(a.name || '').localeCompare(String(b.name || ''))
    || a._originalIndex - b._originalIndex)
  // The sessions above the servers: the pinned ones, then the running ones.
  const topSessions = [...pinnedSessions, ...activeSessions]
  // Remembered for next time (written below, after the render).
  const railTop = topSessions.map(p => ({
    composite_key: p.composite_key || p.project_id, project_id: p.project_id, name: p.name,
    server_url: p.server_url, server_id: p.server_id, session_type: p.session_type,
    last_reply_at: lastReplyOf(p) || null,
    ...(p._stopped && { stopped: true })
  }))

  // Check for name collisions among them
  const topNameCounts = {}
  topSessions.forEach(p => {
    topNameCounts[p.name] = (topNameCounts[p.name] || 0) + 1
  })

  // Add them at the top (with name collision handling in multi-server mode)
  topSessions.forEach(project => {
    const [item, ...members] = groupItems(project)
    // Append server name if there's a name collision
    if (isMultiServer && topNameCounts[project.name] > 1 && project.server_name) {
      item.label = `${project.name} (${project.server_name})`
    }
    items.push(item, ...members)
  })

  // Build server groups for inactive sessions - ALWAYS, even for one server
  // One shape of list however many servers there
  // are, and every server has its row and its menu (update, connect, pair).
  //
  // THE GROUPS COME IN ONE PIECE (Brett, 2026-10-31: "get the # then do the
  // rendering work"). Drawn before their sessions arrived, the server rows
  // were pushed down as each group filled in. Every server's list is asked
  // for at once and answers together (useMultiServerManager; a dead server
  // gives up after 5s), so the groups wait for that answer and arrive as one
  // block below the top list - nothing already shown moves.
  if (railLoaded) {
    // Group inactive sessions by server
    const serverGroups = {}

    // Pre-populate server groups from enabled servers (ensures headers appear even if empty)
    enabledServers.forEach(server => {
      // ONE ROW PER FLEET ENTRY, KEYED BY ITS OWN ID - never by whoever
      // answered at its address: another server answering there (a DHCP address
      // handed on) gave two entries one key, and the second row overwrote the first.
      // An entry not identified yet (no fleet list read) goes by what answered, else its address.
      const serverId = server.server_id || serverStatus[server.url]?.server_id
      // A server found on the tailnet carries its own name, already saying
      // "(dev)" / "(test)"; one added by hand is named by the server itself.
      // NAMES FROM LAST TIME (2026-10-31): until a server says its name the
      // row used the address, then changed - and the groups are ordered by
      // name, so the change could move it. The name it gave last time stands in.
      // Only a name THIS server gave: never another's that answered at its address.
      const said = serverStatus[server.url]
      const ownWord = said?.server_name && (!server.server_id || !said.server_id || said.server_id === server.server_id) ? said.server_name : null
      const nameKey = serverId || server.url
      const reportedName = ownWord || railNames[nameKey]
      if (ownWord) railNames[nameKey] = ownWord
      // SAY WHEN A SERVER IS NOT PRODUCTION (2026-10-18). Most servers are
      // prod, so labelling every row "prod" would be noise read aloud on every
      // pass; the exceptions are what you need to notice before you act on the
      // wrong machine. A server too old to report a role reads as prod, which
      // is the same careful default the server and the tooling both apply.
      const serverRole = serverStatus[server.url]?.role
      const serverName = reportedName
        ? ((serverRole && serverRole !== 'prod') ? `${reportedName} (${serverRole})` : reportedName)
        : (server.name || server.url)
      // The ROW stays short - the rail is narrow, and "update 0.7.28
      // available" in the label truncates for the eye and becomes a mouthful
      // read aloud on every pass. The fact travels as data instead: an icon
      // for scanning, the version in the row's aria-label and tooltip, and
      // the short label in the context menu where the action is.
      const serverUpdate = serverStatus[server.url]?.update
      // Real per-server status drives the rail icon + right-click menu: the live socket status,
      // else the health check's - one rule, shared with Settings > Servers
      // (shared/config/serverState.js liveServerStatus).
      const healthStatus = serverStatus[server.url]?.status
      const liveStatus = liveServerStatus(serverStatuses?.[server.url]?.status, healthStatus)
      // Key by serverId when known, else by URL so a never-connected server still appears.
      const groupKey = serverId || `url:${server.url}`
      serverGroups[groupKey] = {
        id: serverId ? `server-${serverId}` : `server-url-${server.url}`,
        label: serverName,
        url: server.url,
        serverId: serverId || null,
        status: liveStatus,
        isOffline: liveStatus !== 'connected',
        band: serverStatus[server.url]?.updating ? 0 : settledBand(healthStatus),
        hasUpdate: !!(serverUpdate && serverUpdate.available),
        updateVersion: serverUpdate?.latest || null,
        // An update in progress: { phase, to, message } or null.
        updating: serverStatus[server.url]?.updating || null,
        keyStatus: serverStatus[server.url]?.key_status || null,
        // For the tooltip: when it last answered ("Offline since"), and how many
        // of its sessions are running - those are listed above the servers.
        lastSeen: serverStatus[server.url]?.last_seen || null,
        running: topSessions.filter(p => !p._stopped && p.server_url === server.url).length,
        // What the last action on this server ran into ("Update refused", why).
        notice: serverStatus[server.url]?.notice || null,
        rejoin: !!server.rejoin,
        sessions: []
      }
    })

    // Assign inactive sessions to their server groups
    inactiveSessions.forEach(project => {
      // By the server's id; a server not yet identified is grouped by address.
      const group = (project.server_id && serverGroups[project.server_id]) || serverGroups[`url:${project.server_url}`]
      if (group) group.sessions.push(project)
    })

    // Server groups by name within their band (settledBand): never online first
    // (2026-10-30) - a server that connected late was sorted above the ones
    // already shown and pushed the whole rail down - but one that has SETTLED
    // as not usable goes below the working ones (2026-11-18). Its state is on its row.
    const sortedGroups = Object.values(serverGroups).sort((a, b) => a.band - b.band || a.label.localeCompare(b.label))

    // Add server headers and their sessions
    sortedGroups.forEach(group => {
      // Add server header (branch item)
      items.push({
        id: group.id,
        label: group.label,
        type: 'server-header',
        isOffline: group.isOffline,
        status: group.status,   // connected | connecting | reconnecting | disconnected | stopped | error | needs-key | different_version
        keyStatus: group.keyStatus,
        lastSeen: group.lastSeen,
        running: group.running,
        notice: group.notice,
        hasUpdate: group.hasUpdate,
        updateVersion: group.updateVersion,
        updating: group.updating,
        rejoin: group.rejoin,   // it needs to rejoin the set (identity step 2): "needs to rejoin"
        serverUrl: group.url,
        serverId: group.serverId,   // with serverUrl, what remembers it closed (TreeView collapsedServers)
        version: serverStatus[group.url]?.version || null,
        wireVersion: serverStatus[group.url]?.wire_version ?? null,   // which side is older, for different_version
        appVersion: appVersion
      })

      // Add sessions under this server (leaf items)
      group.sessions.forEach(project => {
        items.push(...groupItems(project, group.id))
      })
    })
  }

  return { items, railTop }
}
