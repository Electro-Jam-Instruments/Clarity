// frontend/src/contexts/ServerContext.jsx
// Context for managing multi-server configuration and connection state

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { speaksOurWire } from '@shared/config/wireVersion.js'
import { isPageRefusal } from '@shared/config/serverState.js'
import { keyStatus, isKeyRefused, needsKeyMessage, refusedKeyStatus } from '../services/serverKeysApi.js'
import { SERVER_KEYS_CHANGED, dropServerKey, dropRevokedKey, noteAnsweredAs } from '../config/serverKeys.js'
import { announce, announceAfterDialogs } from '../services/liveRegion'
import { fleetServers, loadFleet, localServerUrl, moveOldList, findWorkingAddress, probeServer, answeredAsOther, memberAt, noteAnswerAt, FLEET_CHANGED } from '../services/fleet.js'
import { updatePhaseAnnouncement, describeAgents } from '../services/updatePhases.js'
import { describeAccessNotice, keySlotsToDrop } from '../services/accessNotice.js'
import { sessionControlSpeaker } from '../services/sessionControlNotice.js'
import { watchMemberKeys, keyMembersOf, notPairedText, notPairedToSay, sayJoined, forgetJoin } from '../services/recordCopy.js'
import { watchJoinResults } from '../services/joins.js'
import { controlNoticeSpeaker } from '../services/controlNotice.js'
import { noteOwnServerVersion } from '../services/appVersion.js'
import { pageMayWrite } from '../services/pageLoad.js'
import { rememberSessionTypes, forgetOtherServers } from '../services/pluginSessionTypes.js'
import { getApiBase } from '../config/api.js'
import { isServerConnected, fetchFromServer, SERVER_ANSWER_LIMIT_MS, reviveSockets, holdSockets, noteServerAnswer, SERVER_SOCKET_CONNECTED, SERVER_SOCKET_REFUSED, pageRefusal } from '../services/socketConnection.js'
import { isSaid } from '../services/accessibilityPrefs.js'

const STATUS_STORAGE_KEY = 'clarity_server_status'
// How long a check may take while NO socket to the server is connected. While
// one is, a slow check is a slow link, not a dead server (fetchFromServer).
const CONNECTION_TIMEOUT = SERVER_ANSWER_LIMIT_MS
const UPDATE_CHECK_TIMEOUT = 15000   // longer than the server's 8s limit for reaching GitHub
const HEALTH_POLL_INTERVAL = 30000  // 30 seconds
// After this many consecutive failed health checks a server is given up on: it goes 'stopped'
// (the rail says Offline) and "can't be reached" is said, once. It is STILL CHECKED at every
// poll - one light request each 30 seconds - so a server that comes back is noticed, its row
// recovers and its sockets are reopened, with no one pressing Connect (2026-11-18: the checks
// used to stop here for good, and a returning server stayed Offline). Only Stop retries stops them.
const HEALTH_STOP_AFTER = 3
// After this many failures in a row, try the server's OTHER addresses (017) -
// and again at every failure after, so a server back at another address is
// found by itself. Another server answering at its address: at once.
const TRY_OTHER_ADDRESS_AFTER = 2
// A server is LOCKED (each device holds its own key, given by pairing) or
// UNLOCKED (open, no keys). Its /health says which.
const isLocked = (health) => health.locked === true

/**
 * Server Context value shape:
 * {
 *   servers: Array<{ url, enabled, server_id, name, addresses, self }>  (services/fleet.js),
 *   serverStatus: Map<url, { status: string, server_id: string, server_name: string,
 *                           role?: 'prod'|'dev'|'test', label?: string, version?: string,
 *                           locked?: boolean,
 *                           key_status?: 'none'|'keyed'|'missing'|'rejected',
 *                           error?: string }>,
 *   refreshServers: () => void,
 *   getEnabledServers: () => Array,
 * }
 */
/**
 * HOW DID THE LAST UPDATE GO? Asked after a server comes back, because the
 * server that ran the update no longer exists to tell us. Its replacement
 * reads the file the updater left behind.
 */
async function readLastUpdateResult(url) {
  try {
    const response = await fetch(`${url}/api/update/last`)
    if (!response.ok) return null
    const data = await response.json()
    return data?.result || null
  } catch {
    return null
  }
}

const ServerContext = createContext(null)

export function ServerProvider({ children }) {
  // THE SERVER LIST: one entry per server identity, from the fleet list the
  // servers share (services/fleet.js; docs/features/017-SERVER_IDENTITY.md).
  // Starts from the cached copy so an offline start still shows the servers.
  const [servers, setServers] = useState(() => fleetServers())

  // Connection status per server URL — persisted so server_id/server_name survive restarts
  // Map<url, { status: 'connected'|'connecting'|'offline'|'error', server_id, server_name, error? }>
  const [serverStatus, setServerStatus] = useState(() => {
    try {
      const stored = localStorage.getItem(STATUS_STORAGE_KEY)
      if (stored) {
        const data = JSON.parse(stored)
        // Restored servers are 'connecting' until re-verified - they are about
        // to be tried. 'offline' showed "Offline" on every row for the first
        // moment of every load (2026-10-30).
        // An "Updating" is NOT restored (2026-10-29: every server in the rail
        // said "Updating" while none was): it is live state, and only an update
        // this page is following can be finished by it - a remembered one stayed
        // forever. A server still updating says so in its next health answer.
        const restored = {}
        for (const [url, { updating, ...status }] of Object.entries(data)) {
          restored[url] = { ...status, status: 'connecting', error: null }
        }
        return restored
      }
    } catch (e) {
      // Ignore parse errors
    }
    return {}
  })

  // FOLLOW THE FLEET: re-read when it changes - here (an add, a remove, a
  // shown/hidden choice, an address switch), in another tab, or pushed by a
  // server ('clarity-fleet-pushed', relayed from the socket).
  useEffect(() => {
    const sync = () => setServers(fleetServers())
    const onStorage = (e) => { if (e.key && e.key.startsWith('clarity_fleet')) sync() }
    const onPushed = () => { loadFleet() }
    window.addEventListener(FLEET_CHANGED, sync)
    // A key arriving for a member shows it (services/fleet.js fleetServers).
    window.addEventListener(SERVER_KEYS_CHANGED, sync)
    // ...and THE LIST IS READ AGAIN WITH THE NEW KEY (2026-11-21). A join
    // replaces this server's records: its 'fleet-changed' reached this page
    // while it still held the old key, the read was refused, and nothing read
    // again - the joining page did not show the set's servers until a reload.
    // One read in flight (loadFleet), so a burst of key changes is one read.
    window.addEventListener(SERVER_KEYS_CHANGED, onPushed)
    // ...and WHEN THIS PAGE'S OWN SERVER IS BACK (step 2): a change pushed while it
    // was down - a member removed on another server - was read from nowhere, and its own
    // server caught up when it started. Its socket connecting again is the moment to read.
    const onOwnBack = (e) => { if (e.detail?.serverUrl === localServerUrl()) loadFleet() }
    window.addEventListener(SERVER_SOCKET_CONNECTED, onOwnBack)
    window.addEventListener('storage', onStorage)
    window.addEventListener('clarity-fleet-pushed', onPushed)
    return () => {
      window.removeEventListener(SERVER_SOCKET_CONNECTED, onOwnBack)
      window.removeEventListener(FLEET_CHANGED, sync)
      window.removeEventListener(SERVER_KEYS_CHANGED, sync)
      window.removeEventListener(SERVER_KEYS_CHANGED, onPushed)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('clarity-fleet-pushed', onPushed)
    }
  }, [])

  // ON START: move the old per-browser list over (once), then read the fleet.
  // Duplicates in the old list collapse by identity on the server; say so once.
  // (A pairing link is the pairing gate's: components/pairing/PairingGate.jsx.)
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const moved = await moveOldList()
      if (!moved) await loadFleet()
      if (cancelled || !moved) return
      for (const d of moved.duplicates) {
        announce(`${d.server_id} was listed ${d.addresses.length} times, as ${d.addresses.join(' and ')}. It is one server now.`)
      }
    })()
    return () => { cancelled = true }
  }, [])

  // Get only enabled servers with non-empty URLs
  const getEnabledServers = useCallback(() => {
    return servers.filter(s => s.enabled && s.url && s.url.trim())
  }, [servers])

  // Stable ref for servers so the poll interval doesn't recreate on every render
  const serversRef = useRef(servers)
  useEffect(() => { serversRef.current = servers }, [servers])
  // Plugin agents of servers no longer listed are forgotten (services/pluginSessionTypes.js).
  useEffect(() => {
    if (!servers.length) return
    const ids = servers.flatMap(s => [s.server_id, s.url, statusRef.current[s.url]?.server_id]).filter(Boolean)
    forgetOtherServers(ids)
  }, [servers])
  // Consecutive failed health checks per server URL — drives "stop pinging a dead server".
  const healthFailuresRef = useRef({})
  // A check still waiting for its answer (a slow link): the next poll does not
  // pile another on top, and one dropped connection is one failure, not many.
  const healthInFlightRef = useRef({})
  // A stored key changed while that check was waiting: ask again when it ends.
  const healthAgainRef = useRef({})
  // Servers the user chose Stop retries on: not checked until Connect.
  const healthHeldRef = useRef({})

  // Update status for a specific server (persists server_id/server_name for cache lookups)
  const updateServerStatus = useCallback((url, status) => {
    setServerStatus(prev => {
      const merged = { ...prev[url], ...status }
      // A REMEMBERED "UPDATE AVAILABLE" GOES STALE THE MOMENT THE SERVER'S
      // VERSION CHANGES. It is persisted (below), so without this the rail kept
      // the download icon and the menu kept offering the update after the
      // server had already installed it - across page reloads, until someone
      // happened to check again, and clicking it restarted the server for
      // nothing (code review, 2026-10-18). If the version moved, the update
      // almost certainly happened; the next check gives the fresh answer.
      if (status.version && merged.update?.current && status.version !== merged.update.current) {
        merged.update = { ...merged.update, available: false, current: status.version }
      }
      // A REFUSAL IS ABOUT THE SERVER AS IT WAS (Brett, 2026-11-08: "Update refused"
      // stayed on a server he had since updated from the machine itself). It is
      // dropped the moment that server answers as a different build or a new boot -
      // the same rule as the remembered "update available" above.
      const n = merged.notice
      if (n && ((status.version && status.version !== n.version) || (status.boot_id && status.boot_id !== n.boot_id))) {
        merged.notice = null
      }
      const next = { ...prev, [url]: merged }
      // Persist to localStorage so server_id/server_name survive restarts
      try {
        localStorage.setItem(STATUS_STORAGE_KEY, JSON.stringify(next))
      } catch (e) { /* ignore quota errors */ }
      return next
    })
  }, [])

  // UPDATES IN PROGRESS, by server URL: { phase, to, message, started_at }.
  // Mirrored in a ref so the health poll can tell "updating" from "gone".
  const updatingRef = useRef({})
  const statusRef = useRef(serverStatus)
  useEffect(() => { statusRef.current = serverStatus }, [serverStatus])
  // The name a person knows it by: what it reported, else its name in the
  // server list - a server that refuses this browser never reports one.
  const nameOf = (url) => statusRef.current[url]?.server_name || serversRef.current.find(s => s.url === url)?.name || url

  // A server that will not take this browser - no key for it, or one it
  // refuses - is said ONCE when it starts refusing, and again only after
  // it has accepted us in between: "Not paired with LAPTOP yet. Pair it, or join
  // it to this group." SEVERAL AT ONCE ARE ONE SENTENCE (rc12: a page just
  // paired with one server of several, the others asked at the same moment):
  // each is held until no health check is open, then all are said together.
  // The checks ending is the signal; there is no timer.
  const saidNeedsKeyRef = useRef({})
  const removedIdsRef = useRef(new Set())   // servers this page's own server removed: dropped, never "not paired"
  const notPairedRef = useRef([])          // servers to say, when the checks open now have ended
  const checksOpenRef = useRef(0)
  const saidUnreachableRef = useRef({})   // "can't be reached", said once per outage
  const sayNotPaired = () => {
    if (checksOpenRef.current) return
    // Still refusing when it is said: one taken again meanwhile is not news. In the rail's order.
    const rail = serversRef.current.map(s => s.url)
    const idOf = (u) => statusRef.current[u]?.server_id || serversRef.current.find(s => s.url === u)?.server_id || null
    const urls = notPairedToSay(notPairedRef.current.splice(0).filter(u => saidNeedsKeyRef.current[u]), idOf, removedIdsRef.current).sort((x, y) => rail.indexOf(x) - rail.indexOf(y))
    if (urls.length) announce(notPairedText(urls.map(nameOf)))
  }
  const whileChecking = async (check) => {
    checksOpenRef.current++
    try { return await check() } finally { checksOpenRef.current--; sayNotPaired() }
  }
  const sayNeedsKey = (url) => {
    if (saidNeedsKeyRef.current[url]) return
    saidNeedsKeyRef.current[url] = true
    // This page's own server: the "needs pairing" page replaces the app and
    // says it (components/pairing). Only its own: another server refusing while
    // this page's own still read needs-key (just paired, its check not back) was
    // never said (CI run 2, realorigins).
    if (url === getApiBase()) return
    notPairedRef.current.push(url)
    sayNotPaired()
  }

  // A KEYED REQUEST OR SOCKET WAS REFUSED (Part B 3, 2026-11-21): the row says
  // "Needs pairing" (a member's key awaiting its copy, or none) or "Key not
  // accepted" - never "connected" because the keyless /health answered. The
  // project list's 401 and a socket's refused handshake both come here. The
  // server is then ASKED, now (checkServerHealth): that check is the one place
  // that settles how this browser stands with it - a refusal is noted there for
  // this load (the key is kept), a key it takes again puts the row right.
  const checkServerHealthRef = useRef(null)
  const noteKeyRefused = useCallback((url) => {
    const key_status = refusedKeyStatus(url)
    // The check first, so what this refusal says waits for it (sayNeedsKey).
    checkServerHealthRef.current?.(url, { fresh: true })
    sayNeedsKey(url)
    updateServerStatus(url, { status: 'needs-key', error: `This server ${needsKeyMessage(key_status)}`, key_status })
  }, [updateServerStatus])   // eslint-disable-line react-hooks/exhaustive-deps

  // A SERVER THAT REFUSES THIS PAGE (HTTP 403, or its socket handshake: "Refused:
  // a page at ... may not use this server"). It answered, so it is not down and
  // not being retried: the row says "Refuses this page", said once as it begins.
  // The usual health poll still asks it, so a server that starts taking this
  // page (the page's server added to its list) is connected again by itself.
  const saidRefusedRef = useRef({})
  const noteRefused = useCallback((url, error) => {
    healthFailuresRef.current[url] = 0
    if (!saidRefusedRef.current[url]) {
      saidRefusedRef.current[url] = true
      announce(`${nameOf(url)} refuses this page. Add the server this page came from to its server list.`)
    }
    updateServerStatus(url, { status: 'refused', error })
  }, [updateServerStatus])   // eslint-disable-line react-hooks/exhaustive-deps

  // Move a server to an update phase; say it once, on the phases that matter.
  const setUpdating = useCallback((url, update, { quiet = false } = {}) => {
    const before = updatingRef.current[url]?.phase || null
    const phase = update?.phase || null
    const live = phase && phase !== 'failed' && phase !== 'staged'
    const prev = updatingRef.current[url]
    // WHEN THIS PAGE FIRST KNEW OF IT. The server marks an update before it
    // answers the request that started it, so any health check SENT after this
    // moment that reports no update means the update is over - finished, failed,
    // or the updater died (see checkServerHealth).
    updatingRef.current[url] = live ? { ...update, known_at: prev?.known_at || Date.now() } : null
    updateServerStatus(url, { updating: live ? { phase, to: update.to || null, message: update.message || null, started_at: update.started_at || null } : null })
    if (phase === before || quiet) return
    const name = nameOf(url)
    // Each step is said once as it begins (services/updatePhases.js).
    const said = updatePhaseAnnouncement(name, phase, update)
    if (said && isSaid('server_updates')) announce(said)
  }, [updateServerStatus])

  // The server is back and no update is running: read how it went (the
  // server that ran it is gone; its replacement reads the updater's result
  // file) and say it once.
  const finishUpdate = useCallback(async (url, version) => {
    updatingRef.current[url] = null
    updateServerStatus(url, { updating: null })
    const name = nameOf(url)
    const result = await readLastUpdateResult(url)
    // What happened to each agent, when they were part of it (2026-10-28).
    const agents = describeAgents(result?.agents)
    const withAgents = (said) => (agents ? `${said}. ${agents}` : said)
    if (result && result.ok === false) {
      announce(withAgents(result.rolledBack
        ? `${name}: the update to ${result.toVersion || 'the new version'} failed and was rolled back to ${result.fromVersion || 'the previous version'}`
        : `${name}: the update failed - ${result.message || 'see the server log'}`))
    } else if (result && result.ok == null) {
      // The run's own "started" or "running" is all it left: it did not finish.
      announce(`${name} is back on ${version || 'its version'}; its update has not reported a result`)
    } else if (result?.phase === 'agents') {
      if (isSaid('server_updates')) announce(withAgents(`${name}: agents updated, still on ${result.fromVersion || version || 'the same version'}`))
    } else {
      if (isSaid('server_updates')) announce(withAgents(`${name} updated${(result?.toVersion || version) ? ` to ${result?.toVersion || version}` : ''}`))
    }
  }, [updateServerStatus])

  // Record a failed health check; after HEALTH_STOP_AFTER in a row, mark the server 'stopped'
  // (Offline). It is still checked at every poll; an answer, or a socket to it connecting, resets it.
  const switchingRef = useRef({})   // an address switch under way, per server URL: one at a time
  const markHealthFailure = useCallback((url, error, { otherAnswered = false } = {}) => {
    noteServerAnswer(url, false)   // a project list waiting on its answer waits no longer
    // A server whose socket is connected is there: a check that failed over a
    // slow or flaky link says nothing against it, so it never counts.
    if (isServerConnected(url)) return
    const n = (healthFailuresRef.current[url] || 0) + 1
    healthFailuresRef.current[url] = n
    // Below the give-up threshold we're still actively retrying → 'connecting' (rail shows a
    // SPINNER and the right-click menu offers "Stop retries"). At/after the threshold we give up →
    // 'stopped' (rail shows the CLOUD, menu offers "Connect"). This is what makes a trying server
    // look like it's trying instead of instantly reading as offline.
    // A server that is UPDATING is expected to be gone for a moment: never give
    // up on it, or the rail would not notice it come back.
    // ...unless it has been gone for ten minutes: then say so, and stop
    // calling it "updating".
    const upd = updatingRef.current[url]
    if (upd?.started_at && Date.now() - Date.parse(upd.started_at) > 10 * 60 * 1000) {
      updatingRef.current[url] = null
      updateServerStatus(url, { updating: null })
      announce(`${nameOf(url)} has not come back from its update. Check it before updating anything else.`)
    }
    const giveUp = n >= HEALTH_STOP_AFTER && !updatingRef.current[url]
    updateServerStatus(url, { status: giveUp ? 'stopped' : 'connecting', error })
    // A SERVER THAT CANNOT BE REACHED IS SAID, ONCE: only the rail's
    // icon showed it - nothing was said for a server that never answered. Said
    // when the retries give up; again only after it has answered in between.
    if (giveUp && !saidUnreachableRef.current[url]) {
      saidUnreachableRef.current[url] = true
      if (isSaid('server_unreachable')) announce(`${nameOf(url)} can't be reached. Connect from its menu to try again.`)
    }
    // ANOTHER ADDRESS (017): a server with several addresses may still answer
    // at another one (off the home network, the Tailscale name works when
    // server-c.local does not). Switch only to an address that answers as the SAME
    // server; the choice sticks, and is said once.
    const server = serversRef.current.find(s => s.url === url)
    if ((otherAnswered || n >= TRY_OTHER_ADDRESS_AFTER) && server?.server_id && server.addresses?.length > 1 && !updatingRef.current[url] && !switchingRef.current[url]) {
      switchingRef.current[url] = true
      findWorkingAddress(server).then(next => {
        if (next && isSaid('server_new_address')) announce(`${server.name || nameOf(url)} answers at ${next} now; using that address`)
      }).catch(() => {}).finally(() => { switchingRef.current[url] = false })
    }
  }, [updateServerStatus])

  // Resume health polling for a server the user asked to reconnect (clears the give-up counter).
  const resumeServerHealth = useCallback((url) => {
    healthFailuresRef.current[url] = 0
    healthHeldRef.current[url] = false
  }, [])

  // User asked to stop trying (menu: "Stop retries"): give up immediately so the poll skips it and
  // the rail settles to the cloud (stopped) — no waiting out the remaining retry budget.
  const stopServerHealth = useCallback((url) => {
    healthHeldRef.current[url] = true
    updateServerStatus(url, { status: 'stopped', error: null })
  }, [updateServerStatus])

  // Test connection to a single server
  const testServerConnection = useCallback(async (url) => {
    healthFailuresRef.current[url] = 0  // manual (re)connect: resume health polling for this server
    updateServerStatus(url, { status: 'connecting' })

    try {
      // Waited for while its health check answers: a slow list is not a dead server.
      const response = await fetchFromServer(url, `${url}/api/projects`, CONNECTION_TIMEOUT, {}, { whileAnswering: true })

      if (response.ok) {
        const data = await response.json()
        // ANOTHER SERVER'S LIST: not this member's - its health check says what is there.
        if (answeredAsOther(memberAt(serversRef.current, url, data.server_id), data)) {
          checkServerHealthRef.current?.(url, { fresh: true })
          return { success: false, error: `${data.server_id} answers at this address now` }
        }
        // A server of another build: left alone, as the health check leaves it.
        if (!speaksOurWire(data.wire_version)) {
          updateServerStatus(url, { status: 'different_version', wire_version: data.wire_version ?? null, error: null })
          return { success: false, error: 'a different version: open its own page' }
        }
        updateServerStatus(url, {
          status: 'connected',
          server_id: data.server_id,
          server_name: data.server_name,
          error: null
        })
        rememberSessionTypes(data.server_id || url, data.session_types, { capabilities: data.session_capabilities, url })
        return { success: true, data }
      } else if (response.status === 421) {
        // MEANT FOR ANOTHER SERVER (clarity-server lib/meantFor.js): someone else answers here.
        checkServerHealthRef.current?.(url, { fresh: true })
        return { success: false, error: 'another server answers at this address now' }
      } else if (response.status === 401) {
        // Reachable, and refusing this browser - not an error to retry.
        const key_status = refusedKeyStatus(url)
        sayNeedsKey(url)
        updateServerStatus(url, { status: 'needs-key', error: `This server ${needsKeyMessage(key_status)}`, key_status })
        return { success: false, error: needsKeyMessage(key_status) }
      } else {
        const refusal = await pageRefusal(response)
        if (refusal) {
          noteRefused(url, refusal)
          return { success: false, error: refusal }
        }
        updateServerStatus(url, {
          status: 'error',
          error: `HTTP ${response.status}`
        })
        return { success: false, error: `HTTP ${response.status}` }
      }
    } catch (e) {
      const error = e.name === 'AbortError' ? 'Connection timed out' : e.message
      // Count it toward the give-up budget so the rail reads 'connecting' (still trying, spinner)
      // rather than instantly 'offline'; it settles to 'stopped' (cloud) once the budget is spent.
      markHealthFailure(url, error)
      return { success: false, error }
    }
  }, [updateServerStatus, markHealthFailure])

  // ANOTHER BUILD'S WIRE (shared/config/wireVersion.js), decided HERE for a
  // health answer - the server's own, or its page's server's probe of it: this
  // page cannot drive it - its events and fields are named differently - so it
  // is not keyed, socketed or loaded (useMultiServerManager leaves it alone),
  // and the row says which side is older. An old server that reports no
  // wire_version is another build too. True when it is.
  const leaveOtherWire = useCallback((url, data) => {
    if (speaksOurWire(data.wire_version)) return false
    healthFailuresRef.current[url] = 0
    saidNeedsKeyRef.current[url] = null
    updateServerStatus(url, {
      status: 'different_version',
      error: null,
      wire_version: data.wire_version ?? null,
      role: data.role || 'prod',
      label: data.label || null,
      version: data.version || null,
      locked: isLocked(data),
      last_seen: new Date().toISOString()
    })
    return true
  }, [updateServerStatus])

  // ANOTHER SERVER ANSWERS AT THIS MEMBER'S ADDRESS (services/fleet.js
  // answeredAsOther). Its answer is not this member's: nothing of it is kept -
  // the row keeps the member's own name and id, never the other's - and the
  // member is not answering here. Its sockets at this address are closed, so
  // nothing meant for it reaches the other server, and its other addresses are
  // asked at once (markHealthFailure). Back here as itself, its sockets dial
  // again (checkHealthOnce). url -> the id that answered instead.
  const otherAtRef = useRef({})
  const noteOtherAnswer = useCallback((url, member, answer) => {
    // NEW AT THIS ADDRESS: it is that server's for the keys too, and this page's key
    // is offered to the set's members again - a machine installed again is a new
    // member at its old address, and gets the key there (joingap "reinstalled").
    if (otherAtRef.current[url] !== answer.server_id) {
      noteAnsweredAs(url, answer.server_id)
      keyMembersOf(localServerUrl(), { again: true })
    }
    otherAtRef.current[url] = answer.server_id
    holdSockets(url)
    noteAnswerAt(member.server_id, url, answer.server_id)   // the address is set aside for it, and its own server looks
    updateServerStatus(url, { server_id: member.server_id, server_name: member.name || null, version: null, boot_id: null, other_answered: answer.server_id })
    markHealthFailure(url, `${answer.server_id} answers at this address now`, { otherAnswered: true })
  }, [updateServerStatus, markHealthFailure])

  // Lightweight health check — hits /api/health instead of /api/projects
  const checkHealthOnce = useCallback(async (url) => {
    const sentAt = Date.now()
    try {
      const response = await fetchFromServer(url, `${url}/api/health`, CONNECTION_TIMEOUT)

      if (response.ok) {
        const data = await response.json()
        const member = memberAt(serversRef.current, url, data.server_id)
        if (data.status === 'ok' && answeredAsOther(member, data)) {
          noteOtherAnswer(url, member, data)
        } else if (data.status === 'ok') {
          healthFailuresRef.current[url] = 0
          noteServerAnswer(url, true)
          if (member && !member.self) noteAnswerAt(member.server_id, url, data.server_id)
          // AS ITSELF AGAIN after another server answered here: what was closed then dials again.
          if (otherAtRef.current[url]) {
            otherAtRef.current[url] = null
            updateServerStatus(url, { other_answered: null })
            reviveSockets({ serverUrl: url, userAsked: true })
          }
          // ITS RETURN IS ONE LINE, said once, as its loss was. A server
          // that restarted (a new boot_id) and resumes sessions says its own
          // "is back (restarted at ...): N sessions resumed" (sessionsRestored.js):
          // that is the line, never this one as well.
          if (saidUnreachableRef.current[url]) {
            const before = statusRef.current[url]?.boot_id
            const restarted = !!(before && data.boot_id && data.boot_id !== before)
            if (!(restarted && data.resumes_sessions) && isSaid('server_back')) announce(`${nameOf(url)} connected again`)
          }
          saidUnreachableRef.current[url] = false
          // ACCESS KEYS. /health is public, so "it answered" does not mean "it
          // accepts us". When the server is locked, ask how this browser stands
          // with it: a server refusing our key is not usable, and the rail must
          // not call it connected.
          // AN UPDATE: still running (a client connecting mid-update learns it
          // here), or over. OVER when a check sent AFTER this page knew of the
          // update reports none: the server marks an update before it answers
          // the request that started it, and the old process reports
          // "switching" until it dies. One rule (2026-10-29): the special cases
          // it replaces left a mark this page set itself, that the server never
          // confirmed, as "Updating" for good. A check sent BEFORE the update
          // began says nothing about it.
          const u = updatingRef.current[url]
          if (data.update) setUpdating(url, data.update)
          else if (u && sentAt > u.known_at) finishUpdate(url, data.version)
          // This machine's server, updated under a page it served.
          if (url === getApiBase()) noteOwnServerVersion(data.version, { say: announce })
          if (leaveOtherWire(url, data)) return
          const locked = isLocked(data)
          // Bounded like the health request itself (fetchFromServer), so a key
          // check that never answers cannot hold this check - and with it every
          // later poll of this server - open for good (code review, 2026-11-18).
          // A locked server names itself only to a key holder: another server there
          // is told by refusing what this page meant for the member.
          let other = null
          const key_status = await keyStatus(url, locked, data.server_id || null, { onOther: (id) => { other = id } })
          const meant = other && memberAt(serversRef.current, url, other)
          if (answeredAsOther(meant, { server_id: other })) { noteOtherAnswer(url, meant, { server_id: other }); return }
          const refused = isKeyRefused(key_status)
          // Locked, and how it stands with this browser could not be asked: not
          // known to take it, so not "connected" - the row stays as it was.
          const unknown = locked && key_status === null
          // WHAT KIND OF SERVER IS THIS (2026-10-18). Carried from /health so
          // the rail can say "prod" or "test" instead of leaving you to infer
          // it from a port number. A server too old to report a role is shown
          // as prod, the same careful default the server itself applies.
          // NEEDS PAIRING: it answered, so it is not offline and not
          // "connecting" - it is there and will not take this browser. Its own
          // state, said once when it begins (sayNeedsKey).
          if (refused) sayNeedsKey(url)
          else saidNeedsKeyRef.current[url] = null
          saidRefusedRef.current[url] = false
          updateServerStatus(url, {
            ...(unknown ? {} : { status: refused ? 'needs-key' : 'connected', error: refused ? `This server ${needsKeyMessage(key_status)}` : null }),
            // WHO ANSWERS HERE NOW. A locked server says its name to anyone, and
            // who it is to a key holder: a server installed again at this address
            // is shown as itself, not under the name of the one before it.
            ...(data.server_name ? { server_name: data.server_name } : {}),
            ...(data.server_id ? { server_id: data.server_id } : {}),
            role: data.role || 'prod',
            label: data.label || null,
            version: data.version || null,
            boot_id: data.boot_id || null,
            can_update_agents: data.can_update_agents === true,
            wire_version: data.wire_version,
            locked,
            key_status,
            // When it last answered: the tooltip of a server gone offline says since when.
            last_seen: new Date().toISOString()
          })
          // It is there: every socket to it whose retries ran out is dialled again.
          if (!refused && !unknown) {
            reviveSockets({ serverUrl: url })
            if (url === getApiBase()) pageMayWrite()
          }
        } else {
          markHealthFailure(url, `Health: ${data.status}`)
        }
      } else {
        const refusal = await pageRefusal(response)
        if (refusal) {
          noteServerAnswer(url, true)
          noteRefused(url, refusal)
        } else markHealthFailure(url, `HTTP ${response.status}`)
      }
    } catch (e) {
      // NO ANSWER THIS PAGE MAY READ. An older build answers without a CORS
      // header for this page, and that fails exactly as a dead server does - so
      // the page's own server asks it (GET /api/fleet/probe). Up, on another
      // wire: left alone, never Offline. Not up, or on ours: a failure, as before.
      // THIS BROWSER NOT REACHING IT IS NEVER A KEY REFUSAL, whatever the page's
      // server can reach: only the server's own 401 or its own refused socket
      // says "Needs pairing" or "Key not accepted" (noteKeyRefused). A failure
      // here counts, so the server's other addresses are tried (markHealthFailure):
      // away from home, the first address may be a home-only name.
      // A SERVER THAT REFUSES THIS PAGE answers its 403 without a CORS header
      // this page may read, so its health check fails here, though it answered.
      // Not a failure: the row stays "Refuses this page" until a health answer
      // or a socket to it connecting puts it right. A timeout still counts.
      if (e.name !== 'AbortError' && statusRef.current[url]?.status === 'refused') {
        noteServerAnswer(url, false)
        return
      }
      const server =e.name !== 'AbortError' && url !== getApiBase() && serversRef.current.find(s => s.url === url)
      const probe = server?.server_id ? await probeServer(server.server_id) : null
      if (probe?.ok && probe.reachable && leaveOtherWire(url, probe)) return
      markHealthFailure(url, e.name === 'AbortError' ? 'Connection timed out' : e.message)
    }
  }, [updateServerStatus, markHealthFailure, setUpdating, finishUpdate, leaveOtherWire, noteRefused, noteOtherAnswer])

  // ONE CHECK AT A TIME PER SERVER. A poll while one is waiting adds nothing (a
  // slow link: one dropped connection is one failure). A STORED KEY THAT CHANGED
  // while one was waiting ({ fresh: true }) is asked again as soon as it ends:
  // that check went out with the old key, and its answer is out of date (a page
  // paired at that moment read "needs pairing" until the next poll). Resolves
  // once the last check it waited for has answered.
  // Servers that have answered (or failed) a health check since this page loaded.
  const [checkedServers, setCheckedServers] = useState(() => new Set())
  const checkServerHealth = useCallback((url, { fresh = false } = {}) => {
    if (healthInFlightRef.current[url]) {
      if (fresh) healthAgainRef.current[url] = true
      return healthInFlightRef.current[url]
    }
    const run = whileChecking(async () => {
      do {
        healthAgainRef.current[url] = false
        await checkHealthOnce(url)
      } while (healthAgainRef.current[url])
      // No longer in flight THE MOMENT the last check is over: a fresh ask in the gap before
      // .finally ran was folded into a check that had already ended, and lost.
      healthInFlightRef.current[url] = null
    }).finally(() => {
      if (healthInFlightRef.current[url] === run) healthInFlightRef.current[url] = null
      setCheckedServers(prev => (prev.has(url) ? prev : new Set(prev).add(url)))
    })
    healthInFlightRef.current[url] = run
    return run
  }, [checkHealthOnce])
  checkServerHealthRef.current = checkServerHealth

  // PUSHED FROM THE SERVERS: update phases, and "going offline" sent as a
  // server shuts down - so the rail changes at once, not at the next poll.
  useEffect(() => {
    const onUpdate = (e) => { const { serverUrl, ...u } = e.detail || {}; if (serverUrl) setUpdating(serverUrl, u) }
    const onOffline = (e) => {
      const { serverUrl, reason } = e.detail || {}
      if (!serverUrl) return
      if (reason === 'update' || updatingRef.current[serverUrl]) {
        setUpdating(serverUrl, { ...(updatingRef.current[serverUrl] || {}), phase: 'switching' })
        updateServerStatus(serverUrl, { status: 'connecting', error: null })
      } else {
        updateServerStatus(serverUrl, { status: 'connecting', error: 'The server shut down' })
        if (isSaid('server_offline')) announce(`${nameOf(serverUrl)} went offline`)
      }
    }
    window.addEventListener('clarity-server-update-state', onUpdate)
    window.addEventListener('clarity-server-going-offline', onOffline)
    return () => {
      window.removeEventListener('clarity-server-update-state', onUpdate)
      window.removeEventListener('clarity-server-going-offline', onOffline)
    }
  }, [setUpdating, updateServerStatus])

  // SOMETHING OTHER THAN THE APP acted on a session or a server (stage 1).
  // Nothing is blocked yet. Which ones are said: services/controlNotice.js.
  useEffect(() => {
    const speak = controlNoticeSpeaker((text) => announce(text, { assertive: true }))
    const onControl = (e) => {
      const { serverUrl, ...notice } = e.detail || {}
      if (!serverUrl) return
      const text = speak(nameOf(serverUrl), notice)
      if (text) logger.warn(LOG_CATEGORIES.CONNECTION, 'server.control_by_unknown', text, { serverUrl, ...notice })
    }
    window.addEventListener('clarity-control-by-unknown', onControl)
    return () => window.removeEventListener('clarity-control-by-unknown', onControl)
  }, [])

  // WHO CAN USE A LOCKED SERVER changed (TODO 023): one sentence, never a focus move.
  // Clarity to Clarity control's notices are said politely, one per server notice (5.9).
  useEffect(() => {
    const sessionControl = sessionControlSpeaker((text) => announce(text))
    const onAccess = (e) => {
      const { serverUrl, event, data } = e.detail || {}
      // A server removed from the set: this browser stops offering its key there - only when its OWN
      // server signed the fresh set that removed it (identity step 2: that is final for that server).
      for (const id of keySlotsToDrop(serverUrl, event, data, localServerUrl())) { dropServerKey(id); removedIdsRef.current.add(id) }
      // This browser's own key removed on that server (its Remove, not a copy another member passed on): revoked.
      if (event === 'key-removed' && !data?.removed_by) dropRevokedKey(serverUrl, data?.key_id)
      if (!serverUrl || sessionControl(nameOf(serverUrl), event, data)) return
      if (event === 'member-removed') forgetJoin(data?.member_server_id)
      const notice = describeAccessNotice(nameOf(serverUrl), event, data)
      if (notice && event === 'member-merged') sayJoined(serverUrl, notice)
      // A finished Remove: its one sentence, once the Remove dialog it closes has gone (rc16 item 8).
      else if (notice && event === 'set-progress') announceAfterDialogs(notice.text, { assertive: notice.assertive })
      else if (notice) announce(notice.text, { assertive: notice.assertive })
    }
    window.addEventListener('clarity-access-notice', onAccess)
    return () => window.removeEventListener('clarity-access-notice', onAccess)
  }, [])

  // ONE PAIRING COVERS EVERY MEMBER, ONE THAT JOINS LATER TOO (services/recordCopy.js).
  useEffect(() => watchMemberKeys(), [])
  // THE JOIN THIS PAGE ASKED FOR: its result and key, collected from its server (services/joins.js).
  useEffect(() => watchJoinResults(), [])

  // ASK A SERVER WHETHER A NEWER ONE EXISTS, right now.
  //
  // force=1 skips the server's 24h cache. A background poll should use the
  // cache; a person who just asked should not be handed yesterday's answer,
  // because a stale "no update" looks exactly like a working check.
  // A person is waiting on this answer, so give the server longer than its
  // own limit for reaching GitHub (8s) - then its reason arrives instead of a
  // bare timeout - and try once more before reporting a failure: one network
  // blip should not make someone ask twice (2026-10-18).
  const checkServerForUpdate = useCallback(async (url) => {
    const once = async () => {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), UPDATE_CHECK_TIMEOUT)
      try {
        const response = await fetch(`${url}/api/updates?force=1`, { signal: controller.signal })
        if (!response.ok) return { ok: false, error: `the server answered HTTP ${response.status}` }
        return { ok: true, data: await response.json() }
      } catch (e) {
        return { ok: false, error: e.name === 'AbortError' ? 'the server did not answer in time' : `the server could not be reached (${e.message})` }
      } finally {
        clearTimeout(timeoutId)
      }
    }
    let r = await once()
    if (!r.ok || r.data?.checked === false) r = await once()
    if (!r.ok) return { ok: false, error: r.error }
    const data = r.data
    try {
      // "We could not tell" is a FAILURE, not "you are up to date". The server
      // says so with checked:false; storing that as an answer would put "Up to
      // date" in the menu and speak it, which is the silent wrong answer this
      // check exists to avoid.
      if (data.checked === false) {
        return { ok: false, error: data.error || 'The server could not check for updates' }
      }
      updateServerStatus(url, {
        update: {
          available: !!data.available,
          current: data.current || null,
          latest: data.latest || null,
          url: data.url || null,
          checkedAt: data.checked_at || new Date().toISOString()
        }
      })
      return { ok: true, ...data }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  }, [updateServerStatus])

  // START AN UPDATE ON ONE SERVER.
  //
  // Sends back the role we last read from /health. The server refuses if that
  // disagrees with what it actually is, so a stale client cannot update a
  // production machine it believes is a test one.
  // agents: 'update' also updates the agents Clarity runs; 'only' updates just
  // them, on the same version (2026-10-28).
  const startServerUpdate = useCallback(async (url, { agents = null } = {}) => {
    const role = serverStatus[url]?.role || 'prod'
    try {
      const response = await fetch(`${url}/api/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, when: 'now', ...(agents ? { agents } : {}) })
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) return refused(data.error || `HTTP ${response.status}`)
      updateServerStatus(url, { notice: null })
      // Show it at once; the server's own broadcast confirms the same phase.
      // Quiet: the menu action already said "Updating ... will restart".
      setUpdating(url, { phase: 'starting', started_at: new Date().toISOString() }, { quiet: true })
      return { ok: true, ...data }
    } catch (e) {
      return refused(e.message)
    }

    // A REFUSED UPDATE IS SHOWN, NOT ONLY SAID (Brett, 2026-10-30: "I heard it
    // on the screen reader side but there was no visual indication"). The
    // reason stays on the server's row until an update there starts, or the server
    // comes back as a different version or a new boot (updateServerStatus).
    function refused(error) {
      updateServerStatus(url, { notice: { title: 'Update refused', detail: error, version: serverStatus[url]?.version || null, boot_id: serverStatus[url]?.boot_id || null } })
      return { ok: false, error }
    }
  }, [serverStatus, setUpdating, updateServerStatus])

  const fetchLastUpdateResult = readLastUpdateResult

  // Refresh all server connections (full check with project data)
  const refreshServers = useCallback(async () => {
    const enabled = getEnabledServers()
    logger.info(LOG_CATEGORIES.CONFIG, 'server_context.refresh', 'Refreshing server connections', { count: enabled.length })

    // Test all servers in parallel
    await whileChecking(() => Promise.all(enabled.map(server => testServerConnection(server.url))))
  }, [getEnabledServers, testServerConnection])   // eslint-disable-line react-hooks/exhaustive-deps

  // Initial health check on mount + periodic polling
  useEffect(() => {
    const pollHealth = () => {
      const enabled = serversRef.current.filter(s => s.enabled && s.url && s.url.trim())
      for (const server of enabled) {
        // Skip only a server the user chose Stop retries on, until Connect.
        if (healthHeldRef.current[server.url]) continue
        checkServerHealth(server.url)
      }
    }
    // A SOCKET TO A SERVER CONNECTING clears its Offline state at once: it is
    // there, so it is checked now (which says its return) instead of at the next poll.
    const onSocketConnected = (e) => {
      const url = e.detail?.serverUrl
      if (!url || !(healthFailuresRef.current[url] > 0 || healthHeldRef.current[url] || statusRef.current[url]?.status === 'refused')) return
      healthFailuresRef.current[url] = 0
      healthHeldRef.current[url] = false
      checkServerHealth(url)
    }

    // Every 30 seconds (each server is first checked as it appears: below)
    const intervalId = setInterval(pollHealth, HEALTH_POLL_INTERVAL)
    // ...and at once when a stored access key changes (a pairing, a key
    // removed), so the rail reflects it now, not later -
    // again after a check that went out with the old key.
    const onKeysChanged = () => {
      for (const server of serversRef.current.filter(s => s.enabled && s.url && s.url.trim())) {
        if (!healthHeldRef.current[server.url]) checkServerHealth(server.url, { fresh: true })
      }
    }
    const onSocketRefused = (e) => {
      const url = e.detail?.serverUrl
      if (!url) return
      if (isPageRefusal(e.detail.error)) noteRefused(url, e.detail.error)
      else noteKeyRefused(url)
    }
    window.addEventListener(SERVER_KEYS_CHANGED, onKeysChanged)
    window.addEventListener(SERVER_SOCKET_CONNECTED, onSocketConnected)
    window.addEventListener(SERVER_SOCKET_REFUSED, onSocketRefused)
    return () => {
      clearInterval(intervalId)
      window.removeEventListener(SERVER_KEYS_CHANGED, onKeysChanged)
      window.removeEventListener(SERVER_SOCKET_CONNECTED, onSocketConnected)
      window.removeEventListener(SERVER_SOCKET_REFUSED, onSocketRefused)
    }
  }, [checkServerHealth, noteKeyRefused, noteRefused])

  // EACH SERVER IS CHECKED AS IT APPEARS - on mount, and when the fleet list
  // brings one after mount - not at the next poll. Its project list is asked for
  // at the same moment and waits on this answer (fetchFromServer whileAnswering):
  // with the next poll 30 seconds away, a slow list was given up at 5 and the
  // server never connected (outage harness, 2026-11-18).
  const firstCheckedRef = useRef(new Set())
  useEffect(() => {
    for (const s of servers) {
      if (!s.enabled || !s.url?.trim() || firstCheckedRef.current.has(s.url)) continue
      firstCheckedRef.current.add(s.url)
      checkServerHealth(s.url)
    }
  }, [servers, checkServerHealth])

  const value = {
    servers,
    serverStatus,
    noteKeyRefused,
    noteRefused,
    checkServerForUpdate,
    startServerUpdate,
    fetchLastUpdateResult,
    refreshServers,
    getEnabledServers,
    testServerConnection,
    checkServerHealth,    // ask one server how it stands with this browser, now (the "needs pairing" page's Check again)
    checkedServers,       // the servers checked at least once since this page loaded
    resumeServerHealth,   // reset the give-up counter, and check a server held by Stop retries again (menu: Connect)
    stopServerHealth,     // give up now so a retrying server settles to cloud (menu: Stop retries)
    updateServerStatus
  }

  return (
    <ServerContext.Provider value={value}>
      {children}
    </ServerContext.Provider>
  )
}

export function useServerContext() {
  const context = useContext(ServerContext)
  if (!context) {
    throw new Error('useServerContext must be used within a ServerProvider')
  }
  return context
}

export default ServerContext
