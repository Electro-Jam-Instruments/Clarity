// frontend/src/hooks/useMultiServerManager.js
// Hook for fetching and merging projects from multiple servers

import { useRef, useState, useEffect, useCallback } from 'react'
import { useServerContext } from '../contexts/ServerContext'
import { getServerKey, SERVER_KEYS_CHANGED } from '../config/serverKeys.js'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { fetchFromServer, SERVER_ANSWER_LIMIT_MS, pageRefusal } from '../services/socketConnection.js'
import { speaksOurWire } from '@shared/config/wireVersion.js'
import { answeredAsOther, memberAt } from '../services/fleet.js'
import { rememberSessionTypes } from '../services/pluginSessionTypes.js'

/**
 * Fetch projects from a single server (internal helper).
 *
 * Given up after SERVER_ANSWER_LIMIT_MS only while the server is not known to
 * be there: no socket to it connected AND no health answer from it
 * (fetchFromServer whileAnswering). The first socket to a server is opened only
 * once this list arrives, so on a first load a list slower than the limit was
 * given up and the server never connected (2026-11-18). A server that answers
 * its health check is waited for, until a check fails.
 */
async function fetchSingleServerProjects(url, servers = []) {
  try {
    const response = await fetchFromServer(url, `${url}/api/projects`, SERVER_ANSWER_LIMIT_MS, {}, { whileAnswering: true })
    // ANOTHER SERVER ANSWERS AT THIS MEMBER'S ADDRESS: it refused a request
    // meant for the member (421, clarity-server lib/meantFor.js), or - an older
    // build - sent its own list. Not the member's: its health check says what is there.
    const other = { success: false, other_server: true, error: 'another server answers at this address now' }
    if (response.status === 421) return other
    const memberFor = (answered) => memberAt(servers, url, answered)

    if (response.ok) {
      const data = await response.json()
      if (answeredAsOther(memberFor(data.server_id), data)) return other
      // Another build's server (shared/config/wireVersion.js): its sessions are
      // not loaded - this page could not drive them - and nothing is cached.
      if (!speaksOurWire(data.wire_version)) {
        return { success: false, different_version: true, wire_version: data.wire_version ?? null }
      }
      rememberSessionTypes(data.server_id || url, data.session_types, { capabilities: data.session_capabilities, url })
      return {
        success: true,
        server_id: data.server_id,
        server_name: data.server_name,
        projects: data.projects || []
      }
    } else {
      // It answered and will not take this browser's key (401), or this page (403):
      // either way it is there, not offline (ServerContext).
      const page_refused = await pageRefusal(response)
      return { success: false, error: page_refused || `HTTP ${response.status}`, refused: response.status === 401, page_refused }
    }
  } catch (e) {
    const error = e.name === 'AbortError' ? 'Connection timed out' : e.message
    return { success: false, error, unreached: true }
  }
}

/**
 * Cache projects per server in localStorage
 */
function cacheServerProjects(server_id, projects) {
  try {
    const cacheKey = `clarity_server_cache_${server_id}`
    localStorage.setItem(cacheKey, JSON.stringify({
      projects,
      timestamp: Date.now()
    }))
  } catch (e) {
    logger.warn(LOG_CATEGORIES.CONFIG, 'multi_server.cache_error', 'Failed to cache projects', { server_id, error: e.message })
  }
}

/**
 * Load cached projects for a server
 */
function loadCachedProjects(server_id) {
  try {
    const cacheKey = `clarity_server_cache_${server_id}`
    const cached = localStorage.getItem(cacheKey)
    if (cached) {
      const data = JSON.parse(cached)
      return data.projects || []
    }
  } catch (e) {
    logger.warn(LOG_CATEGORIES.CONFIG, 'multi_server.cache_load_error', 'Failed to load cached projects', { server_id, error: e.message })
  }
  return []
}

/**
 * Hook for managing multi-server project fetching and merging
 *
 * @param {Object} options
 * @param {Function} options.onProgress - Callback for progressive loading announcements
 *   Called with: { type: 'connecting'|'connected'|'offline', server_id, server_name, project_count, error }
 * @param {Function} options.onOtherWire - (url) => void: close this server's connections
 *   (the socket pool), once, when it is found speaking another wire
 * @returns {Object} { projects, isLoading, error, refresh, serverResults }
 *   - projects: Merged array with composite keys (server_id:project_id)
 *   - isLoading: Boolean indicating fetch in progress
 *   - error: Error message if all servers failed
 *   - refresh: Function to manually refresh all servers
 *   - listedServers: Set of the addresses whose own project list has arrived
 *   - serverResults: Array of per-server fetch results (for summary announcements)
 */
export function useMultiServerManager({ onProgress, onOtherWire } = {}) {
  const { getEnabledServers, serverStatus, updateServerStatus, noteKeyRefused, noteRefused, checkServerHealth } = useServerContext()
  // The fleet entries shown, which an answer at an address is checked against (services/fleet.js memberAt).
  const shownRef = useRef(null)
  shownRef.current = () => getEnabledServers()

  const [projects, setProjects] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState(null)
  const [serverResults, setServerResults] = useState([])
  // The servers whose own project list is in `projects`, by address: an empty list counts (#158).
  const [listedServers, setListedServers] = useState(() => new Set())
  // Servers whose list was refused for want of a key (401), asked again when one arrives.
  const refusedRef = useRef(new Set())
  const noteRefusal = (url, result) => { if (result.refused) refusedRef.current.add(url); else refusedRef.current.delete(url) }
  // Servers left alone for speaking another wire: loaded once one says it speaks ours (an update).
  const otherWireRef = useRef(new Set())
  const onOtherWireRef = useRef(onOtherWire)
  onOtherWireRef.current = onOtherWire
  // LEFT ALONE, IN ONE PLACE (code review, 2026-11-18): however a server is
  // found speaking another wire - its project list, or its health check while
  // this page is open (a server updated under it) - its connections are closed
  // and its projects leave the rail, so the row reads "different version, open
  // its own page" instead of a session this page can no longer drive.
  const leaveAlone = useCallback((url) => {
    if (otherWireRef.current.has(url)) return
    otherWireRef.current.add(url)
    setProjects(prev => prev.some(p => p.server_url === url) ? prev.filter(p => p.server_url !== url) : prev)
    onOtherWireRef.current?.(url)
  }, [])
  const noteOtherWire = (url, result) => {
    // A list this page could not read says nothing of the wire: an older build
    // refuses this page's CORS, and the health check learnt its wire through
    // this page's own server (ServerContext). Left alone, it stays so.
    const stillAlone = result.unreached && otherWireRef.current.has(url)
    if (!stillAlone && !result.different_version) { otherWireRef.current.delete(url); return false }
    leaveAlone(url)
    updateServerStatus(url, { status: 'different_version', ...(stillAlone ? {} : { wire_version: result.wire_version }), error: null })
    return true
  }

  // Fetch projects from all enabled servers and merge
  const fetchAllProjects = useCallback(async () => {
    const servers = getEnabledServers()

    if (servers.length === 0) {
      logger.warn(LOG_CATEGORIES.CONFIG, 'multi_server.no_servers', 'No enabled servers configured')
      setProjects([])
      setIsLoading(false)
      setError('No servers configured')
      return
    }

    setIsLoading(true)
    setError(null)

    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'multi_server.fetch_start', 'Fetching projects from servers', { count: servers.length })

    // Fetch from all servers in parallel
    const results = await Promise.all(
      servers.map(async (server) => {
        updateServerStatus(server.url, { status: 'connecting' })
        onProgress?.({ type: 'connecting', server_url: server.url })

        const result = await fetchSingleServerProjects(server.url, servers)
        noteRefusal(server.url, result)
        if (noteOtherWire(server.url, result)) return { url: server.url, success: false, different_version: true }

        if (result.success) {
          updateServerStatus(server.url, {
            status: 'connected',
            server_id: result.server_id,
            server_name: result.server_name,
            error: null
          })

          // Cache the projects
          cacheServerProjects(result.server_id, result.projects)

          onProgress?.({
            type: 'connected',
            server_id: result.server_id,
            server_name: result.server_name,
            project_count: result.projects.length
          })

          return {
            url: server.url,
            server_id: result.server_id,
            server_name: result.server_name,
            projects: result.projects,
            success: true
          }
        } else {
          // Refused for its key: it answers, so not offline - the row says which (Part B 3).
          if (result.refused) noteKeyRefused(server.url)
          else if (result.page_refused) noteRefused(server.url, result.page_refused)
          else if (result.other_server) checkServerHealth(server.url, { fresh: true })
          else updateServerStatus(server.url, { status: 'offline', error: result.error })

          // Try to load from cache
          const status = serverStatus[server.url]
          const cachedServerId = server.server_id || status?.server_id
          if (cachedServerId) {
            const cached = loadCachedProjects(cachedServerId)
            if (cached.length > 0) {
              logger.info(LOG_CATEGORIES.CONFIG, 'multi_server.using_cache', 'Using cached projects', { server_id: cachedServerId, count: cached.length })

              onProgress?.({
                type: 'offline',
                server_id: cachedServerId,
                server_name: status?.server_name || cachedServerId,
                project_count: cached.length,
                fromCache: true
              })

              return {
                url: server.url,
                server_id: cachedServerId,
                server_name: status?.server_name || cachedServerId,
                projects: cached,
                success: false,
                fromCache: true
              }
            }
          }

          onProgress?.({
            type: 'offline',
            server_url: server.url,
            error: result.error
          })

          return {
            url: server.url,
            success: false,
            error: result.error
          }
        }
      })
    )

    // Merge all projects with composite keys
    const mergedProjects = []
    let hasAnySuccess = false

    for (const result of results) {
      if (result.projects && result.projects.length > 0) {
        hasAnySuccess = true

        for (const project of result.projects) {
          mergedProjects.push({
            ...project,
            // Add composite key and server info
            composite_key: `${result.server_id}:${project.project_id}`,
            server_id: result.server_id,
            server_name: result.server_name,
            server_url: result.url,
            server_offline: !result.success,
            from_cache: result.fromCache || false
          })
        }
      }
    }

    if (!hasAnySuccess && results.every(r => !r.success)) {
      setError('All servers offline')
    }

    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'multi_server.fetch_complete', 'Projects merged', {
      totalProjects: mergedProjects.length,
      serversSucceeded: results.filter(r => r.success).length,
      serversFailed: results.filter(r => !r.success).length
    })

    setProjects(mergedProjects)
    setServerResults(results)
    setListedServers(new Set(results.filter(r => r.success).map(r => r.url)))
    setIsLoading(false)
  }, [getEnabledServers, serverStatus, updateServerStatus, noteKeyRefused, noteRefused, checkServerHealth, onProgress])

  // Initial fetch on mount
  useEffect(() => {
    fetchAllProjects()
  }, []) // Only on mount - manual refresh for subsequent updates

  // Refresh function for manual triggering
  const refresh = useCallback(() => {
    fetchAllProjects()
  }, [fetchAllProjects])

  // A SERVER LEFT THE RAIL: its rows go, and it is fetched again if it comes back. Never every server
  // fetched again: that marked each one - this page's own too - "connecting", and what was open for this
  // page's server closed with it (a Join dialog waiting for its answer, rc25 Pass A).
  const dropServerProjects = useCallback((url) => {
    seenUrlsRef.current?.delete(url)
    setListedServers(prev => new Set([...prev].filter(u => u !== url)))
    setProjects(prev => prev.some(p => p.server_url === url) ? prev.filter(p => p.server_url !== url) : prev)
  }, [])

  // Fetch projects from a single server and merge into existing list
  // Used by: Test button (new server), Reload button (existing server)
  const fetchServerProjects = useCallback(async (serverUrl) => {
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'multi_server.fetch_single_start',
      'Fetching projects from single server', { serverUrl })

    updateServerStatus(serverUrl, { status: 'connecting' })

    const result = await fetchSingleServerProjects(serverUrl, shownRef.current())
    noteRefusal(serverUrl, result)
    if (noteOtherWire(serverUrl, result)) return { success: false, different_version: true }

    if (result.success) {
      updateServerStatus(serverUrl, {
        status: 'connected',
        server_id: result.server_id,
        server_name: result.server_name,
        error: null
      })

      // Merge into existing projects - REPLACE this server's projects, matched
      // by the server's IDENTITY, never its address (017): the same server
      // reached at another address must replace its rows, not add a second set.
      // IMPORTANT: Maintain original server ordering to preserve sort stability
      const mine = (p) => p.server_id === result.server_id
      setProjects(prev => {
        // Find where this server's projects started in the original array
        const firstServerIndex = prev.findIndex(mine)

        // Build new projects list
        const newProjects = result.projects.map(p => ({
          ...p,
          composite_key: `${result.server_id}:${p.project_id}`,
          server_id: result.server_id,
          server_name: result.server_name,
          server_url: serverUrl,
          server_offline: false,
          from_cache: false
        }))

        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'multi_server.fetch_single_complete',
          'Single server fetch complete', {
            serverUrl,
            oldCount: prev.filter(mine).length,
            newCount: newProjects.length,
            firstServerIndex
          })

        // If this server had no projects before, append at end
        if (firstServerIndex === -1) {
          return [...prev, ...newProjects]
        }

        // Otherwise, insert new projects at the same position as the old ones
        // This preserves the server ordering (local servers before remote, etc.)
        const beforeServer = prev.slice(0, firstServerIndex).filter(p => !mine(p))
        const afterServer = prev.slice(firstServerIndex).filter(p => !mine(p))

        return [...beforeServer, ...newProjects, ...afterServer]
      })

      setListedServers(prev => new Set(prev).add(serverUrl))

      // Cache the projects
      cacheServerProjects(result.server_id, result.projects)

      return { success: true, server_id: result.server_id, project_count: result.projects.length }
    } else {
      if (result.refused) noteKeyRefused(serverUrl)
      else if (result.page_refused) noteRefused(serverUrl, result.page_refused)
      else if (result.other_server) checkServerHealth(serverUrl, { fresh: true })
      else updateServerStatus(serverUrl, { status: 'offline', error: result.error })

      logger.warn(LOG_CATEGORIES.APP_LIFECYCLE, 'multi_server.fetch_single_failed',
        'Single server fetch failed', { serverUrl, error: result.error })

      return { success: false, error: result.error }
    }
  }, [updateServerStatus, noteKeyRefused, noteRefused, checkServerHealth])

  // A SERVER ARRIVING LATER (017): the list comes from the fleet, which loads
  // after mount - on a new device the first list is only this machine's server.
  // A server that appears afterwards (the fleet loaded, a server was added or
  // shown, or the app switched to another of its addresses) has its projects
  // fetched then; fetchServerProjects replaces its rows by identity.
  const seenUrlsRef = useRef(null)
  useEffect(() => {
    const urls = getEnabledServers().map(s => s.url)
    if (seenUrlsRef.current === null) { seenUrlsRef.current = new Set(urls); return }   // the mount fetch covers these
    for (const url of urls) {
      if (seenUrlsRef.current.has(url)) continue
      seenUrlsRef.current.add(url)
      fetchServerProjects(url)
    }
  }, [getEnabledServers, fetchServerProjects])

  // A KEY ARRIVED FOR A SERVER THAT REFUSED US: its list is asked for again.
  // The mount fetch runs before a pairing link opened at this page's own
  // address is redeemed, so that server's list was refused and, with nothing
  // asking again, its row stayed empty until a reload.
  useEffect(() => {
    const onKeys = () => {
      for (const url of [...refusedRef.current]) {
        if (getServerKey(url)) fetchServerProjects(url)
      }
    }
    window.addEventListener(SERVER_KEYS_CHANGED, onKeys)
    return () => window.removeEventListener(SERVER_KEYS_CHANGED, onKeys)
  }, [fetchServerProjects])

  // The health check found a server speaking another wire (ServerContext).
  useEffect(() => {
    for (const [url, s] of Object.entries(serverStatus)) if (s?.status === 'different_version') leaveAlone(url)
  }, [serverStatus, leaveAlone])

  // A SERVER LEFT ALONE FOR ITS WIRE NOW SPEAKS OURS (it was updated): the
  // health check says so, and its list is loaded then.
  useEffect(() => {
    for (const url of [...otherWireRef.current]) {
      if (!speaksOurWire(serverStatus[url]?.wire_version)) continue
      otherWireRef.current.delete(url)   // asked once: its answer puts it back if it still differs
      fetchServerProjects(url)
    }
  }, [serverStatus, fetchServerProjects])

  return {
    projects,
    isLoading,
    error,
    refresh,
    fetchServerProjects,
    dropServerProjects,
    serverResults,
    listedServers
  }
}

export default useMultiServerManager
