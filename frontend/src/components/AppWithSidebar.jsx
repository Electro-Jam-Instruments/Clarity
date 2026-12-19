import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import TreeView from './TreeView'
import Sidebar from './Sidebar'
import RootSessionUI from './RootSessionUI'
import CopilotSessionUI from './CopilotSessionUI'
import { announce as announceToLiveRegion, clear as clearLiveRegion, setActiveSession } from '../services/liveRegion'
import SettingsUI from './SettingsUI'
import { PairBrowserDialog } from './pairing/PairBrowserDialog.jsx'
import { ApproveRequestDialog } from './pairing/ApproveRequestDialog.jsx'
import VoiceSettingsPanel from './VoiceSettingsPanel'
import SessionContextMenu from './SessionContextMenu'
import ServerContextMenu from './ServerContextMenu'
import ActiveSessionsMenu from './ActiveSessionsMenu'
import { APP_VERSION } from '../services/appVersion.js'
import { START_NEW_PROMPT, RESUME_PROMPT } from '../config/sessionPrompts.js'

import { RemoveProjectDialog } from './dialogs/RemoveProjectDialog'
import { DeleteProjectDialog } from './dialogs/DeleteProjectDialog'
import { AddProjectDialog } from './dialogs/AddProjectDialog'
import { FocusTraceDialog } from './dialogs/FocusTraceDialog'
import { installFocusTrace } from '../services/focusTrace.js'
import { UpdateNotification } from './UpdateNotification'
import useClaudeCodeSession from '../hooks/useClaudeCodeSession'
import { useUpdateCheck } from '../hooks/useUpdateCheck'
import { useMultiServerManager } from '../hooks/useMultiServerManager'
import { useServerViewLog } from '../hooks/useServerViewLog.js'
import { useServerContext } from '../contexts/ServerContext'
import { Button, FluentProvider } from '@fluentui/react-components'
import { useAppearance, buildTheme, readingSize } from '../theme/appearance.js'
import { Navigation24Regular, Settings24Regular } from '@fluentui/react-icons'
import { getApiBase } from '../config/api'
import { getServerKey } from '../config/serverKeys.js'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { DEFAULT_ACP_SESSION_TYPE, getAgentDisplayName } from '@shared/config/sessionTypes.js'
import { isAcpSessionTypeOn, isKnownSessionTypeOn } from '../services/pluginSessionTypes.js'
import AgentUnavailable from './AgentUnavailable'
import { serverRefusal } from '@shared/config/serverState.js'
import { clearDraft } from '../utils/sessionStorage.js'
import { projectViewKey } from '../utils/projectViewKey.js'
import { buildRailItems, isSessionDisconnected } from '../utils/railItems.js'
import { useTabTitle } from '../hooks/useTabTitle.js'
import { loadQueue, useLoadStates, sayViewedLoad, LOAD_WORDS } from '../services/loadQueue.js'
import { stopWords, reconnectWords } from '../utils/sessionMenuWords.js'
import { createGlobalEscapeHandler } from '../utils/escapeOwnership.js'
import { returnFocusAfterMenu } from '../hooks/useMenuFocusOnOpen.js'
import { loadModelCatalog, getModelShortName } from '../services/modelCatalog.js'
import { serversNeedingRefetch } from '../utils/serverRefresh.js'
import { loadAgents, saveProjectSettings, saveProjectGroup } from '../services/agents.js'
import { removeServer as removeFleetServer, removalPreview } from '../services/fleet.js'
import { RemoveMemberDialog, ForgetDialog } from './Settings/RemoveServerDialogs.jsx'
import './AppWithSidebar.css'
import { useRailPrefs, setRailPrefs } from '../services/railPrefs.js'

/**
 * AppWithSidebar - Wrapper component that adds sidebar navigation
 * to the existing Claude API chat interface
 *
 * Features:
 * - Left sidebar with tree view (Current Chat + Root Session)
 * - Responsive design (drawer on mobile <640px)
 * - Session management with warning banner
 * - Preserves all existing App.jsx functionality
 *
 * @param {Object} props
 */

export const AppWithSidebar = () => {
  // APPEARANCE: theme, font and text sizes, live. The page behind the app
  // (body) takes the theme's background and text too, so no strip of the old
  // colours shows around it.
  const appearance = useAppearance()
  const appearanceTheme = useMemo(() => buildTheme(appearance), [appearance])
  const appearanceReading = useMemo(() => readingSize(appearance, appearanceTheme), [appearance, appearanceTheme])
  // The theme's values are also set as CSS variables on the page root, so things
  // drawn OUTSIDE the FluentProvider (the editor's suggestion menu, portaled to
  // <body> by Lexical) follow the theme too.
  // WHAT THE LAST THEME SET IS TAKEN AWAY (Brett, 2026-10-30: "Clarity does not
  // set the background back to what it was after I switch through some other
  // themes"). Every theme but Clarity defines nine message colours Clarity does
  // not (colorPaletteBlue*/Purple* 3 and Border), and these were only ever SET -
  // so they kept the other theme's values, and the message bubbles are drawn
  // from exactly these variables (components/messages/messagePalette.js).
  const appliedVarsRef = useRef([])
  useEffect(() => {
    const root = document.documentElement
    const names = Object.keys(appearanceTheme)
    for (const name of appliedVarsRef.current) if (!(name in appearanceTheme)) root.style.removeProperty(`--${name}`)
    appliedVarsRef.current = names
    for (const [name, value] of Object.entries(appearanceTheme)) root.style.setProperty(`--${name}`, String(value))
    root.style.setProperty('--clarity-reading-size', appearanceReading)
    root.dataset.focusRing = appearance.focus   // one focus outline everywhere (styles.css)
    root.dataset.lineWidth = appearance.line_width   // full, or a reading width (styles.css)
    document.body.style.backgroundColor = appearanceTheme.colorNeutralBackground1
    document.body.style.color = appearanceTheme.colorNeutralForeground1
    document.body.style.fontFamily = appearanceTheme.fontFamilyBase
  }, [appearanceTheme, appearanceReading, appearance.focus, appearance.line_width])
  // UI state management - track which item is selected (settings, or a project session)
  const [selectedItem, setSelectedItem] = useState(() => {
    const saved = localStorage.getItem('selectedSession')
    // Restore a saved project session; otherwise start null and let the resolver
    // effect below pick the first project (or settings) once projects load.
    if (saved && saved !== 'settings' && saved !== 'current-chat') {
      return saved
    }
    return null
  })

  // Track previous session for returning from Settings
  const [previousSession, setPreviousSession] = useState(null)
  // The control that opened Settings (the rail's gear, ...), where Escape returns.
  const settingsOpenerRef = useRef(null)

  // Clear the shared live region whenever the ACTIVE session changes (but NOT on
  // initial mount, so we don't wipe the startup "loading" announcement). This stops
  // lines the previous session queued — but the screen reader hasn't spoken yet —
  // from bleeding into the newly-selected session. Removing nodes is silent
  // (aria-relevant="additions"), so the clear itself never announces anything.
  const didSelectMountRef = useRef(false)
  useEffect(() => {
    setActiveSession(selectedItem)          // funnel gates session announcements on this
    if (!didSelectMountRef.current) { didSelectMountRef.current = true; return }
    clearLiveRegion()                        // clear only on actual switches, not on mount
  }, [selectedItem])

  // Multi-server project management
  // Note: This must come before sharedHook so we can get the server URL
  // onProgress callback is set up after announce() is defined (see below)
  const serverProgressRef = useRef(null)
  // A server found speaking another wire: its connections close (set below, once sharedHook exists).
  const closeOtherWireRef = useRef(null)
  const {
    projects: multiServerProjects,
    isLoading: projectsLoading,
    refresh: refreshProjects,
    fetchServerProjects,
    dropServerProjects
  } = useMultiServerManager({
    onProgress: (...args) => serverProgressRef.current?.(...args),
    onOtherWire: (url) => closeOtherWireRef.current?.(url)
  })
  const { servers, serverStatus, getEnabledServers, resumeServerHealth, stopServerHealth, testServerConnection, checkServerForUpdate, startServerUpdate, checkedServers } = useServerContext()

  // Get the first enabled server URL for socket connection
  // In Phase 2, we use a single socket connection to the first/primary server
  // Full multi-server socket support will be added in a future phase
  const enabledServers = getEnabledServers()
  const primaryServerUrl = enabledServers.length > 0 ? enabledServers[0].url : getApiBase()

  // Track current server URL for dynamic switching
  const [currentServerUrl, setCurrentServerUrl] = useState(primaryServerUrl)

  // Ask EVERY enabled server for its model catalog, not just the primary (017).
  // Lists are per machine, so a session running on the work box has to be able to
  // show the work box's models. loadModelCatalog is idempotent — a server already
  // answered or already being asked is skipped — so re-running this on every
  // server-list change costs nothing.
  // Keyed on the URL SET, not the array: getEnabledServers() builds a new array
  // every call, so depending on it directly re-runs this on every render.
  const enabledServerUrlKey = enabledServers.map(s => s.url).join('|')
  useEffect(() => {
    enabledServerUrlKey.split('|').forEach(url => {
      if (!url) return
      loadModelCatalog(url)
      // Which agents that server can run, for the toolbar's agent submenu.
      // Same ensure-once contract as the catalog, so this effect re-running is
      // free — which matters, because this component re-renders per streamed token.
      loadAgents(url)
    })
  }, [enabledServerUrlKey])

  // Update currentServerUrl when primary server changes
  useEffect(() => {
    if (primaryServerUrl !== currentServerUrl) {
      setCurrentServerUrl(primaryServerUrl)
      logger.info(LOG_CATEGORIES.CONFIG, 'app_lifecycle.server_url_changed', 'Primary server URL changed', { from: currentServerUrl, to: primaryServerUrl })
    }
  }, [primaryServerUrl, currentServerUrl])

  // MULTI-PROJECT: Single shared hook for ALL projects
  // CRITICAL: This is the ONLY hook instance - shared by all RootSessionUI components
  // One socket connection joins multiple rooms for perfect isolation via Socket.IO rooms
  // This pattern eliminates cross-contamination and simplifies state management
  // Pass selectedItem as activeProjectId so hook knows which session is currently visible
  // This prevents marking the active session as "unread" when new messages arrive
  const activeProjectId = (selectedItem === 'settings') ? null : selectedItem
  // Which server each project is on, as the rail shows it: the hook reads it
  // here for every join, send, stop and rejoin, never from a copy of its own.
  const projectServers = useMemo(
    () => new Map(multiServerProjects.map(p => [p.composite_key || p.project_id, p.server_url])),
    [multiServerProjects])
  const serverOfProject = useCallback((key) => projectServers.get(key) || null, [projectServers])
  const sharedHook = useClaudeCodeSession(currentServerUrl, null, null, activeProjectId, serverOfProject)
  closeOtherWireRef.current = (url) => sharedHook.cleanupServerResources?.(url, serverStatus[url]?.server_id)

  // Update check - calls /api/updates on mount, dismissible per-version
  const updateCheck = useUpdateCheck()

  // Extract allProjectStates and connection info for building tree items
  // serverStatuses: live socket connection status per server (updates on disconnect/reconnect)
  const { allProjectStates, joinProjectRoom, initializeProjectStates, connectionStatus, updateProjectState, serverStatuses, connectServer, disconnectServer } = sharedHook
  // What this page sees of its servers, in its server's log as it changes.
  useServerViewLog({ servers, serverStatus, socketStatuses: serverStatuses, app_version: APP_VERSION })

  // A SERVER THAT COMES BACK GETS ITS PROJECT LIST AGAIN.
  //
  // Rows were drawn offline if the live socket said so OR the project list said
  // so when it was fetched — and that list is fetched once, at page load. So a
  // server that was down at load kept `server_offline: true` on every project
  // for good: the live status recovered, the rows stayed offline, and only a
  // full page refresh fixed it. Fetching that server's list at the moment it
  // reconnects clears the stale flag. See utils/serverRefresh.js for exactly when.
  const previousServerStatusesRef = useRef({})
  useEffect(() => {
    // Not while the first load is still in flight: its list is empty, which
    // reads as "stale", and it would fetch everything twice. The ref is NOT
    // advanced either, so a reconnect that happened meanwhile is still seen as
    // one when loading finishes.
    if (projectsLoading) return
    // multiServerProjects, NOT `projects`: that alias is declared further down
    // this component, and reading a const before its declaration throws. That
    // exact mistake shipped in 0.7.25 and crashed the whole app on load.
    const urls = serversNeedingRefetch(previousServerStatusesRef.current, serverStatuses, multiServerProjects)
    previousServerStatusesRef.current = serverStatuses || {}
    for (const url of urls) {
      logger.info(LOG_CATEGORIES.CONFIG, 'multi_server.refetch_on_reconnect',
        'Server came back with a stale project list — fetching it again', { serverUrl: url })
      fetchServerProjects(url)
    }
  }, [serverStatuses, multiServerProjects, projectsLoading, fetchServerProjects])

  // Use multi-server projects (already merged with composite keys)
  const projects = multiServerProjects

  // When a session successfully starts/becomes active for a project that was
  // marked has_error (e.g. user fixed the missing directory after the initial
  // server scan cached has_error=true), tell each affected server to RELOAD
  // its projects.json (re-runs fs.existsSync per project) and then re-fetch.
  // GET /api/projects just returns the cached projectStore so it cannot clear
  // a stale has_error on its own — POST /api/reload-projects is required.
  // The ref prevents repeated reload calls for the same project.
  const erroredProjectsRefreshedRef = useRef(new Set())
  useEffect(() => {
    if (!projects || projects.length === 0) return
    const candidates = projects.filter(p => {
      if (!p.has_error) return false
      const key = p.composite_key || p.project_id
      if (erroredProjectsRefreshedRef.current.has(key)) return false
      const state = allProjectStates[key]
      const status = state?.sessionStatus
      return status === 'active' || status === 'starting'
    })
    if (candidates.length === 0) return
    const serverUrlsToReload = new Set()
    for (const p of candidates) {
      erroredProjectsRefreshedRef.current.add(p.composite_key || p.project_id)
      if (p.server_url) serverUrlsToReload.add(p.server_url)
    }
    Promise.allSettled(
      Array.from(serverUrlsToReload).map(url =>
        fetch(`${url}/api/reload-projects`, { method: 'POST' })
      )
    ).then(() => refreshProjects())
  }, [projects, allProjectStates, refreshProjects])

  // Ref for the announcements live region element

  // Screen reader announcement helper
  // Pass assertive=true for immediate announcements (e.g., delete confirmation, errors)
  const announce = useCallback((message, { assertive = false } = {}) => {
    // Single funnel — see services/liveRegion.js. Never write the region directly.
    announceToLiveRegion(message, { assertive })
  }, [])

  // WHAT THE PROJECT LIST FOUND, said ONCE, when it first arrives (Brett,
  // 2026-11-17): "N sessions found" - found, not loaded; the sessions load after
  // it, one at a time, and only the one on screen is said (sayViewedLoad below).
  // A browser with no key for its own server says it only once that server has
  // first answered (TODO 023, 5.5): a locked one replaces the app with "This
  // server needs pairing", and nothing found there is said first.
  const foundRef = useRef({ loading: false, said: false })
  const ownAnswered = !!getServerKey(getApiBase()) || checkedServers.has(getApiBase())
  useEffect(() => {
    const found = foundRef.current
    if (projectsLoading) { found.loading = true; return }
    if (!found.loading || found.said || !ownAnswered) return
    found.said = true
    announce(LOAD_WORDS.found(projects.length))
  }, [projectsLoading, projects.length, announce, ownAnswered])

  // Resolve null selectedItem once projects finish loading — pick the first project,
  // or the settings panel when there are no projects.
  useEffect(() => {
    if (selectedItem !== null || projectsLoading) return

    if (projects.length > 0) {
      const firstProject = projects[0]
      const firstKey = firstProject.composite_key || firstProject.project_id
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.resolve_null_selection',
        'Resolving null selectedItem to first project', { firstKey })
      setSelectedItem(firstKey)
      localStorage.setItem('selectedSession', firstKey)
    } else {
      setSelectedItem('settings')
    }
  }, [selectedItem, projects, projectsLoading])

  // Validate selectedItem against available projects
  // If selected project no longer exists (deleted on server), fall back gracefully
  // Fixes P1-3: Stale selection causes broken UI
  useEffect(() => {
    // Skip validation for special items
    if (selectedItem === 'settings') {
      return
    }

    // Skip while projects are loading
    if (projectsLoading) {
      return
    }

    // Skip if no projects at all (initial load or all servers offline)
    if (projects.length === 0) {
      return
    }

    // Check if selected project still exists
    const selectedProject = projects.find(p => (p.composite_key || p.project_id) === selectedItem)
    if (!selectedProject) {
      // Selected project no longer exists - fall back to first project
      const firstProject = projects[0]
      const fallbackKey = firstProject.composite_key || firstProject.project_id
      logger.warn(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.stale_selection',
        'Selected project no longer exists, falling back', {
          was: selectedItem,
          fallbackTo: fallbackKey
        })
      setSelectedItem(fallbackKey)
      localStorage.setItem('selectedSession', fallbackKey)
    }
  }, [selectedItem, projects, projectsLoading])

  // Helper: Find project by item ID (handles both composite_key and project_id)
  const findProjectById = (itemId) => {
    return projects.find(p => (p.composite_key || p.project_id) === itemId)
  }

  // Helper: Get project_id from item ID (extracts from composite key if needed)
  const getProjectIdFromItemId = (itemId) => {
    const project = findProjectById(itemId)
    return project?.project_id || itemId
  }

  // Handler for successful server test - fetch projects for that server
  const handleServerTest = async (serverUrl, testResult) => {
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.server_tested',
      'Server test succeeded, fetching projects', {
        serverUrl,
        server_id: testResult.server_id,
        server_name: testResult.server_name,
        project_count: testResult.project_count
      })

    // Fetch projects for just this server
    await fetchServerProjects(serverUrl)
  }

  // Handler for server removal - cleanup socket, cache, and project states
  const handleServerRemove = (serverUrl) => {
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.server_removed',
      'Cleaning up resources for removed server', { serverUrl })

    // Get serverId from serverStatus before cleanup
    const status = serverStatus[serverUrl]
    const serverId = status?.server_id

    // Cleanup socket pool entry and project states
    sharedHook.cleanupServerResources?.(serverUrl, serverId)

    // Clear localStorage cache for this server
    if (serverId) {
      localStorage.removeItem(`clarity_server_cache_${serverId}`)
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.cache_cleared',
        'Cleared localStorage cache', { serverId })
    }

    // Its projects leave the rail; every other server is left as it is.
    dropServerProjects(serverUrl)
  }

  // A SERVER LEAVING THE LIST - however it left (removed here, removed on another
  // device and synced, hidden) - releases what this tab holds for it (docs/research
  // 020 M5). By IDENTITY: the same server moving to another address only closes
  // the old connection; its projects stay. AN ADDRESS STILL SHOWN is left as it
  // is: the server that left was an earlier install of the one that answers there
  // now (rc25 Pass A) - its connection and projects are that one's, and tearing
  // them down refetched every server, the page's own too.
  const prevServersRef = useRef(servers)
  useEffect(() => {
    const before = prevServersRef.current || []
    prevServersRef.current = servers
    const shown = servers.filter(s => s.enabled !== false)
    const byId = new Map(shown.filter(s => s.server_id).map(s => [s.server_id, s.url]))
    const urls = new Set(shown.map(s => s.url))
    for (const old of before.filter(s => s.enabled !== false)) {
      if (urls.has(old.url)) continue
      // Before the fleet has loaded, a server is known by its address alone.
      if (!old.server_id) { handleServerRemove(old.url); continue }
      if (!byId.has(old.server_id)) handleServerRemove(old.url)
      else if (byId.get(old.server_id) !== old.url) sharedHook.cleanupServerResources?.(old.url, null)   // address switch: connection only
    }
  }, [servers]) // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for projects.json config changes from server file watcher
  // This auto-refreshes the project list when projects.json is edited manually
  // IMPORTANT: Only refresh the specific server that changed, not ALL servers
  // This prevents dropping projects from other servers if they're slow to respond
  useEffect(() => {
    const handleConfigChanged = (e) => {
      const changedServerUrl = e.detail?.serverUrl
      logger.info(LOG_CATEGORIES.CONFIG, 'app.projects_config_changed',
        'Received projects-changed event from server file watcher', e.detail)

      if (changedServerUrl) {
        // Refresh only the server that reported the change
        fetchServerProjects(changedServerUrl)
      } else {
        // Fallback to full refresh if no serverUrl provided (shouldn't happen)
        refreshProjects()
      }
    }

    window.addEventListener('clarity-projects-changed', handleConfigChanged)
    return () => window.removeEventListener('clarity-projects-changed', handleConfigChanged)
  }, [fetchServerProjects, refreshProjects])

  // Helper function: Get display status for a project from allProjectStates
  // Note: compositeKey is the project identity (serverId:projectId or just projectId for single-server)
  const projectByKey = useMemo(() => new Map(projects.map(p => [p.composite_key || p.project_id, p])), [projects])
  const getDisplayStatus = (compositeKey) => {
    const projectState = allProjectStates[compositeKey]
    // UNTIL THE SESSION ITSELF ANSWERS, ITS SERVER'S PROJECT LIST SAYS (running,
    // working): one request per server, so the rail is right as soon as that
    // answers, not after a round trip per project. status_known: the session's
    // own answer is in (its join, or its ACP view's).
    if (!projectState?.status_known) {
      const project = projectByKey.get(compositeKey)
      if (project?.running) return project.working ? 'working' : 'connected'
    }
    if (!projectState) return 'unknown'

    const sessionStatus = projectState.sessionStatus
    const isDisconnected = isSessionDisconnected(projectState)
    const isCompacting = projectState.isCompacting || false
    const isDeleting = projectState.isDeleting || false
    const deleteError = projectState.deleteError || null

    // HIGHEST PRIORITY: If deleting, always show 'deleting'
    if (isDeleting) {
      return 'deleting'
    }

    // If delete failed, show error state
    if (deleteError) {
      return 'delete-error'
    }

    // If user intentionally disconnected this project's UI, show 'disconnected' —
    // the session KEEPS RUNNING server-side and must not render as a bare idle
    // project (bug 2026-07-20: the old `&& sessionStatus === 'active'` guard was
    // stale — since the machine refactor the ACP family reports
    // sessionStatus 'disconnected' verbatim, so the check never matched and the
    // status fell through to 'unknown' = no indicator at all).
    if (isDisconnected) {
      return 'disconnected'
    }

    // If compacting is in progress, show 'compacting' (overrides connected status)
    if (isCompacting) {
      return 'compacting'
    }

    // If working is in progress, show 'working' (overrides connected status)
    const isWorking = projectState.isWorking || false
    if (isWorking && sessionStatus === 'active') {
      return 'working'
    }

    return sessionStatus === 'idle' ? 'idle' :
      sessionStatus === 'starting' ? 'starting' :
      sessionStatus === 'active' ? 'connected' :
      sessionStatus === 'stopping' ? 'stopping' :
      sessionStatus === 'restarting' ? 'restarting' :
      sessionStatus === 'error' ? 'error' :
      sessionStatus === 'disconnected' ? 'disconnected' :
      'unknown'
  }
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false)
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false)
  const [isMobile, setIsMobile] = useState(false)
  const [isZoomedIn, setIsZoomedIn] = useState(false)
  const [showSidebarOverlay, setShowSidebarOverlay] = useState(false)

  // Context menu state
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [contextMenuPosition, setContextMenuPosition] = useState({ x: 0, y: 0 })
  const [contextMenuTargetId, setContextMenuTargetId] = useState(null)

  // A SERVER ROW's menu returns focus to that row when it closes - Escape, a
  // click away, or any of its actions (which close it directly, not through
  // onOpenChange) - the same as a session row's menu does; not when the
  // action opened a dialog (returnFocusAfterMenu).
  const serverMenuWasOpenRef = useRef(false)
  useEffect(() => {
    // (The Active sessions header's menu likewise.)
    const isHeader = !!contextMenuTargetId?.startsWith('server-') || contextMenuTargetId === 'active-sessions'
    const serverMenuOpen = contextMenuOpen && isHeader
    if (serverMenuWasOpenRef.current && !serverMenuOpen && isHeader) {
      const target = contextMenuTargetId
      returnFocusAfterMenu(() => treeViewRef.current?.focusTree(target))
    }
    serverMenuWasOpenRef.current = serverMenuOpen
  }, [contextMenuOpen, contextMenuTargetId])

  // Voice settings panel state - stores projectId when panel is open
  const [voiceSettingsProjectId, setVoiceSettingsProjectId] = useState(null)

  // Remove/Delete dialog state
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false)
  // ADD PROJECT (Brett, 2026-11-12): from the button above the rail (the server you are on) and from
  // a server's right-click menu (that server). { serverUrl } while the dialog is open.
  const [addProjectFor, setAddProjectFor] = useState(null)
  // PAIR THIS BROWSER with a LOCKED server, from its row (TODO 023, 5.7): { url, name }
  // while the dialog is open; then focus goes back to the row once it reads connected.
  const [pairBrowserFor, setPairBrowserFor] = useState(null)
  const [removeFor, setRemoveFor] = useState(null)   // { s, preview }: Remove pressed on a group member's row in the rail
  const [approveOpen, setApproveOpen] = useState(false)   // the approve dialog (TODO 023, 5.6) owns Escape while open
  const [pairedRowUrl, setPairedRowUrl] = useState(null)
  const addProjectReturnRef = useRef(null)       // puts focus back where it was opened from, if it is cancelled
  const pendingFocusProjectRef = useRef(null)    // a project just made: focus its row once the list has it
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteDialogStatus, setDeleteDialogStatus] = useState('confirming') // confirming | deleting | success | partial | error
  const [deleteDialogError, setDeleteDialogError] = useState(null)
  const [dialogTargetProject, setDialogTargetProject] = useState(null) // { compositeKey, projectId, serverId, serverUrl, name }
  // Deferred project refresh: stores serverUrl to refresh AFTER dialog closes
  // Refreshing while dialog is open updates `projects`, which triggers re-renders
  // in TreeView and the auto-focus effect, causing focus to leave the dialog button
  const pendingProjectRefreshRef = useRef(null)

  // Refs for focus management
  const treeViewRef = useRef(null)

  // The servers a project can be made on: connected and in use.
  const addProjectServers = (servers || [])
    .filter(srv => srv.enabled !== false && serverStatus[srv.url]?.status === 'connected')
    .map(srv => ({ url: srv.url, name: serverStatus[srv.url]?.server_name || srv.name || srv.url }))

  // "Add project": on the server of the session you are on; else the first one that is connected.
  // Cancelled, focus goes back to what opened it: returnFocus (a menu's row), else the focused element.
  const openAddProject = (serverUrl = null, returnFocus = null) => {
    const onNow = projects.find(p => (p.composite_key || p.project_id) === selectedItem)?.server_url
    const url = serverUrl || (addProjectServers.some(x => x.url === onNow) ? onNow : null) || addProjectServers[0]?.url
    if (!url) {
      announceToLiveRegion('No server is connected to add a project to.', { assertive: true })
      return
    }
    const opener = document.activeElement
    addProjectReturnRef.current = returnFocus || (() => opener?.focus?.())
    setAddProjectFor({ serverUrl: url })
  }
  const settingsRef = useRef(null)
  const voiceSettingsPanelRef = useRef(null)
  // Dynamic project refs map (projectId -> ref)
  const projectRefsMap = useRef({})

  // Detect mobile/desktop breakpoint
  useEffect(() => {
    const checkMobile = () => {
      setIsMobile(window.innerWidth <= 480)
    }

    checkMobile()
    window.addEventListener('resize', checkMobile)
    return () => window.removeEventListener('resize', checkMobile)
  }, [])

  // Detect viewport width and auto-hide sidebar when narrow
  useEffect(() => {
    const checkViewport = () => {
      // Use effective viewport width (CSS pixels) for consistent behavior across devices
      const viewportWidth = window.innerWidth

      // Auto-hide sidebar when viewport is narrow (between 481px-640px)
      // Below 480px triggers mobile mode with hamburger menu
      const shouldAutoHide = viewportWidth < 640 && viewportWidth > 480

      setIsZoomedIn(shouldAutoHide)

      // If auto-hide triggered, hide overlay unless sidebar has focus
      if (shouldAutoHide && !showSidebarOverlay) {
        // Check if sidebar TreeView has focus
        const treeHasFocus = document.querySelector('[role="tree"]')?.contains(document.activeElement)
        if (!treeHasFocus) {
          setShowSidebarOverlay(false)
        }
      }

      logger.log(LOG_CATEGORIES.RENDERING, 'rendering.viewport_check', 'Viewport check', {
        viewportWidth,
        shouldAutoHide,
        showSidebarOverlay
      })
    }

    checkViewport()
    window.addEventListener('resize', checkViewport)
    return () => window.removeEventListener('resize', checkViewport)
  }, [showSidebarOverlay])

  // Auto-focus input when session changes.
  // A PROJECT LIST ARRIVING NEVER MOVES FOCUS. This runs again whenever a
  // server's list comes in - while servers answer one by one, or after the
  // network comes back - and it used to send focus to the prompt box (or the
  // top of the rail) on each arrival, out from under someone reading the rail.
  // Focus moves for a new selection; an arrival only
  // finishes a selection still waiting for its session to be listed - and only
  // if focus is still where that selection left it.
  const autoFocusForRef = useRef(null)            // the selection last seen
  const selectionFocusDueRef = useRef(false)      // they changed: focus not yet decided
  const waitingFocusRef = useRef(null)            // { at } - the selection was not listed yet
  useEffect(() => {
    // Not for a dialog closing: its close puts focus back on its row - this
    // sent it to the prompt box after it.
    const seen = selectedItem
    if (autoFocusForRef.current !== seen) {
      autoFocusForRef.current = seen
      selectionFocusDueRef.current = true
      waitingFocusRef.current = null
    }
    // Small delay to ensure component is rendered
    const timer = setTimeout(() => {
      const bySelection = selectionFocusDueRef.current
      selectionFocusDueRef.current = false
      // Skip auto-focus if Space was used (focus already handled by handleFocusLatestMessage)
      if (skipAutoFocusRef.current) {
        skipAutoFocusRef.current = false
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.skip_auto_focus', 'Skipping auto-focus - Space key handled focus')
        return
      }

      // A PROJECT JUST MADE (rail's "Add project"): its row takes focus once the list has it -
      // not the prompt box of whatever session was on screen.
      const justMade = pendingFocusProjectRef.current
      if (justMade) {
        const found = projects.find(p => p.project_id === justMade.project_id && (!justMade.server_url || p.server_url === justMade.server_url))
        if (found) {
          pendingFocusProjectRef.current = null
          treeViewRef.current?.focusTree(found.composite_key || found.project_id)
          // The list is refreshed once more right after (git information): that must not
          // pull focus into a prompt box either.
          skipAutoFocusRef.current = true
        }
        return
      }

      // Skip auto-focus when a modal dialog is open - dialogs manage their own focus
      if (deleteDialogOpen || removeDialogOpen) {
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.skip_auto_focus_dialog', 'Skipping auto-focus - modal dialog is open')
        return
      }

      if (!bySelection) {
        const waiting = waitingFocusRef.current
        if (!waiting) return
        if (document.activeElement !== waiting.at) { waitingFocusRef.current = null; return }   // the user moved on
        if (!findProjectById(selectedItem)) return
      }
      waitingFocusRef.current = null

      if (selectedItem === 'settings' && settingsRef.current) {
        settingsRef.current.focusFirstRow()
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.focus_settings', 'Auto-focused Voice Settings first row')
      } else {
        // Dynamic project focus - with validation and error state handling
        const selectedProject = findProjectById(selectedItem)

        if (selectedProject) {
          // Session exists - check for errors
          if (selectedProject.has_error) {
            // Focus on TreeView instead of textarea for error state
            if (treeViewRef.current) {
              treeViewRef.current.focusTree()
              logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.focus_tree_error', 'Session has error - focused TreeView', { selectedItem })
            }
          } else {
            // Normal: focus textarea
            const projectRef = projectRefsMap.current[selectedItem]
            if (projectRef) {
              projectRef.focusInput()
              logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.focus_project_input', 'Auto-focused project input', { selectedItem })
            }
          }
        } else if (selectedItem && selectedItem !== 'settings') {
          // Session no longer valid - focus top of TreeView
          if (treeViewRef.current) {
            treeViewRef.current.focusTree()
            logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.focus_tree_invalid', 'Session no longer valid - focused TreeView', { selectedItem })
          }
          // Its server may not have answered yet: when it does, its session takes focus.
          waitingFocusRef.current = { at: document.activeElement }
        }
      }
    }, 100)

    return () => clearTimeout(timer)
  }, [selectedItem, projects, deleteDialogOpen, removeDialogOpen])

  // Auto-focus VoiceSettingsPanel dropdown when it opens
  useEffect(() => {
    if (voiceSettingsProjectId && voiceSettingsPanelRef.current) {
      const timer = setTimeout(() => {
        voiceSettingsPanelRef.current.focusFirstRow()
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.focus_voice_panel', 'Auto-focused VoiceSettingsPanel dropdown')
      }, 100)
      return () => clearTimeout(timer)
    }
  }, [voiceSettingsProjectId])

  // ESC key handler to return focus to TreeView. The decision (document mode and
  // open menus/listboxes keep their own Escape) lives in utils/escapeOwnership.js,
  // shared with the tests that drive the real model menu by keyboard.
  useEffect(() => {
    const handleKeyDown = createGlobalEscapeHandler({
      isBlocked: () => contextMenuOpen || deleteDialogOpen || removeDialogOpen || !!addProjectFor || !!pairBrowserFor || approveOpen,
      focusTree: () => {
        if (!treeViewRef.current) return false
        treeViewRef.current.focusTree()
        // Show sidebar overlay when TreeView gets focus via ESC
        if (isZoomedIn) {
          setShowSidebarOverlay(true)
        }
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.esc_focus_tree', 'ESC pressed - focused TreeView')
        return true
      }
    })

    // Use capture phase to intercept before other handlers
    document.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => {
      document.removeEventListener('keydown', handleKeyDown, { capture: true })
    }
  }, [contextMenuOpen, isZoomedIn, deleteDialogOpen, removeDialogOpen, addProjectFor, pairBrowserFor, approveOpen])

  // Detect when sidebar TreeView gains/loses focus to show/hide overlay
  useEffect(() => {
    const handleFocusIn = (e) => {
      // Check if focus moved into the sidebar
      const sidebar = document.querySelector('.sidebar-desktop')
      if (sidebar && sidebar.contains(e.target)) {
        if (isZoomedIn) {
          setShowSidebarOverlay(true)
          logger.log(LOG_CATEGORIES.RENDERING, 'rendering.sidebar_focused', 'Sidebar focused - showing overlay')
        }
      }
    }

    const handleFocusOut = (e) => {
      // Check if focus moved out of the sidebar
      const sidebar = document.querySelector('.sidebar-desktop')
      if (sidebar && !sidebar.contains(e.relatedTarget)) {
        if (isZoomedIn) {
          setShowSidebarOverlay(false)
          logger.log(LOG_CATEGORIES.RENDERING, 'rendering.sidebar_unfocused', 'Sidebar lost focus - hiding overlay')
        }
      }
    }

    document.addEventListener('focusin', handleFocusIn)
    document.addEventListener('focusout', handleFocusOut)
    return () => {
      document.removeEventListener('focusin', handleFocusIn)
      document.removeEventListener('focusout', handleFocusOut)
    }
  }, [isZoomedIn])

  // Tree items configuration - dynamically build from projects array
  // Implements server grouping per docs/TODOs/server-grouping-sidebar.md
  // Sessions this page has seen running live (see isSessionActive below).
  const seenLiveRef = useRef(new Set())
  // The top list as built this render, saved after it (see below).
  const railTopRef = useRef([])
  // The rail's top list as it was last time (see "LAST TIME'S TOP LIST").
  const railSnapshotRef = useRef((() => {
    try { const v = JSON.parse(localStorage.getItem('clarity_rail_top') || '[]'); return Array.isArray(v) ? v : [] } catch { return [] }
  })())
  // The rail's choices (services/railPrefs.js): whether the Active sessions
  // section is shown, and how it is ordered - set in Settings > Appearance, or
  // the order from the Active sessions header's menu (ActiveSessionsMenu).
  const { show_active: showActive, active_sort: activeSort } = useRailPrefs()
  // Each top-list session's last reply time as it was last time (see "NEWEST REPLY FIRST").
  const rememberedReplyRef = useRef(Object.fromEntries(railSnapshotRef.current.filter(r => r.last_reply_at).map(r => [r.composite_key, r.last_reply_at])))
  // Each server's own name as it was last time, by address (see "NAMES FROM LAST TIME").
  const railNamesRef = useRef((() => {
    try { const v = JSON.parse(localStorage.getItem('clarity_rail_names') || '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} }
  })())
  // The servers' groups wait for the FIRST load only (see "THE GROUPS COME IN
  // ONE PIECE"); a later refresh leaves them where they are.
  const railLoadedRef = useRef(false)
  if (!projectsLoading) railLoadedRef.current = true
  // Each session's load, while it waits its turn or loads (services/loadQueue.js).
  const loadStates = useLoadStates()
  const treeItems = React.useMemo(() => {
    const { items, railTop } = buildRailItems({
      projects, allProjectStates, serverStatuses, serverStatus, enabledServers, activeSort, loadStates,
      railLoaded: railLoadedRef.current,
      seenLive: seenLiveRef.current,
      railSnapshot: railSnapshotRef.current,
      rememberedReply: rememberedReplyRef.current,
      railNames: railNamesRef.current,
      displayStatusOf: getDisplayStatus,
      appVersion: APP_VERSION
    })
    // Remembered for next time (written below, after the render).
    railTopRef.current = railTop
    return items
  }, [projects, allProjectStates, serverStatuses, enabledServers, serverStatus, projectsLoading, activeSort, loadStates])
  // The tab says which session and server it is on (hooks/useTabTitle.js).
  useTabTitle(treeItems, activeProjectId, getApiBase())

  // SESSIONS LOAD ONE AT A TIME, IN RAIL ORDER (Brett, 2026-11-17; services/
  // loadQueue.js). The session on screen goes first - Enter on a row opens it,
  // and only the session on screen can be tabbed into - then the rail, top
  // first. These two run before the joins below, so the first pick knows both.
  useEffect(() => { loadQueue.setFront(activeProjectId) }, [activeProjectId])
  useEffect(() => {
    loadQueue.setOrder(treeItems.filter(i => i.type === 'cli-session' || i.type === 'copilot-session').map(i => i.id))
  }, [treeItems])

  // Every Claude project's room is joined, with its newest page of messages;
  // the queue decides when each join goes. ACP views ask through the same queue
  // (useUnifiedSession). Every project gets a state entry first, in one render.
  useEffect(() => {
    if (projects.length === 0) return
    initializeProjectStates(projects.map(p => ({ compositeKey: p.composite_key || p.project_id })))
    for (const project of projects) {
      const type = project.session_type
      if (type && type !== 'claude') continue
      joinProjectRoom(project.project_id, project.server_id, project.working_dir)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects])

  // Said while sessions load: only "Loading <name>" and "<name> ready", for the
  // session on screen (sayViewedLoad).
  const loadSayRef = useRef({ viewed: null, names: new Map() })
  loadSayRef.current = { viewed: activeProjectId, names: projectByKey }
  useEffect(() => sayViewedLoad(loadQueue, {
    viewed: () => loadSayRef.current.viewed,
    nameOf: (key) => loadSayRef.current.names.get(key)?.name || key,
    announce: (words) => announceToLiveRegion(words)
  }), [])

  // Keep the top list and the servers' names for the next load.
  useEffect(() => {
    try {
      localStorage.setItem('clarity_rail_top', JSON.stringify(railTopRef.current))
      localStorage.setItem('clarity_rail_names', JSON.stringify(railNamesRef.current))
    } catch { /* quota */ }
  }, [treeItems])

  // The server row the context menu was opened on - looked up ONCE, rather than
  // the same linear scan of the tree three times per render for its status,
  // its URL and its update info.
  const serverMenuTarget = treeItems.find(i => i.id === contextMenuTargetId)

  // A server's row, as the rail names it (utils/railItems.js).
  const serverRowId = (url) => (serverStatus[url]?.server_id ? `server-${serverStatus[url].server_id}` : `server-url-${url}`)
  // PAIRED FROM ITS ROW (TODO 023, 5.7): focus goes back to the row once it reads
  // connected, under the name it keeps (its id, once the server has said it).
  useEffect(() => {
    const st = pairedRowUrl && serverStatus[pairedRowUrl]
    if (!st || st.status !== 'connected' || !st.server_id) return
    setPairedRowUrl(null)
    treeViewRef.current?.focusTree(serverRowId(pairedRowUrl))
  }, [pairedRowUrl, serverStatus])   // eslint-disable-line react-hooks/exhaustive-deps

  // Handle item selection
  const handleSelect = (id) => {
    setSelectedItem(id)
    localStorage.setItem('selectedSession', id)

    // Mark session as read when user switches to it (clears bold/unread indicator)
    // Only for CLI sessions (not settings)
    if (id !== 'settings') {
      sharedHook.markSessionRead?.(id)
    }

    // Close Voice Settings panel when selecting a different session
    if (voiceSettingsProjectId) {
      setVoiceSettingsProjectId(null)
      logger.log(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.voice_settings_closed_by_selection', 'Closed voice settings panel on session selection', { selectedId: id })
    }

    if (isMobile) {
      setIsMobileDrawerOpen(false)
    }
  }

  // Handle focus content request (Enter on tree item) - focuses prompt input
  const handleFocusContent = (id) => {
    // Directly focus the input field for the given session ID
    if (id === 'settings' && settingsRef.current) {
      settingsRef.current.focusFirstRow()
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.enter_focus_settings', 'Enter pressed - focused Voice Settings first row')
    } else {
      // Dynamic project focus
      const projectRef = projectRefsMap.current[id]
      if (projectRef) {
        projectRef.focusInput()
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.enter_focus_project', 'Enter pressed - focused project input', { id })
      }
    }
  }

  // Track if Space was used to focus messages (to skip auto-focus)
  const skipAutoFocusRef = useRef(false)

  // Handle focus latest message request (Space on tree item) - focuses latest message in list
  const handleFocusLatestMessage = (id) => {
    // Set flag to skip auto-focus since we're handling focus ourselves
    skipAutoFocusRef.current = true
    if (id === 'settings') {
      // Settings doesn't have messages, fall back to first row
      if (settingsRef.current) {
        settingsRef.current.focusFirstRow()
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.space_focus_settings', 'Space pressed - focused Voice Settings first row')
      }
    } else {
      // Dynamic project focus
      const projectRef = projectRefsMap.current[id]
      if (projectRef) {
        projectRef.focusLatestMessage()
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.space_focus_project', 'Space pressed - focused project latest message', { id })
      }
    }
  }

  // Resolve project state with key-mismatch tolerance.
  // Tree items always use composite keys ("serverId:projectId"), but state is
  // sometimes stored under just the raw project id when buildCompositeKey() in
  // useClaudeCodeSession runs before entry.serverId has been populated (race).
  // Try composite key first, then fall back to the raw part after the colon.
  const resolveProjectState = (targetId) => {
    if (!targetId) return null
    const direct = allProjectStates[targetId]
    if (direct) return direct
    if (targetId.includes(':')) {
      const rawId = targetId.split(':').slice(1).join(':')
      return allProjectStates[rawId] || null
    }
    return null
  }

  // Map technical states to simple user state (MULTI-PROJECT)
  const getUserState = () => {
    if (!contextMenuTargetId) return 'waiting'

    // Get project state from allProjectStates (with key-mismatch tolerance)
    const projectState = resolveProjectState(contextMenuTargetId)
    if (!projectState) return 'waiting'

    // Per-project connection status. The global sharedHook.connectionStatus is
    // an aggregate that becomes 'partial' when ANY enabled server is down —
    // that value matches none of the branches below and would poison the menu
    // for projects on healthy servers. Look up this project's OWN server in
    // serverStatuses. Normalize 'offline'/'error' to 'disconnected'. Fall back
    // to 'disconnected' (NOT the aggregate) when server_url is missing.
    const project = findProjectById(contextMenuTargetId)
    const rawServerStatus = project?.server_url
      ? serverStatuses?.[project.server_url]?.status
      : null
    const connectionStatus =
      rawServerStatus === 'offline' || rawServerStatus === 'error'
        ? 'disconnected'
        : (rawServerStatus || 'disconnected')
    const sessionStatus = projectState.sessionStatus || 'idle'
    const isDisconnected = isSessionDisconnected(projectState)

    // disconnected: User intentionally disconnected this project's UI (session still running).
    // isDisconnected alone is authoritative (bug fix 2026-07-20, same stale guard as the
    // getDisplayStatus:391 fix): the ACP family reports sessionStatus 'disconnected' verbatim
    // — never 'active' — so `&& sessionStatus === 'active'` never matched for Copilot/Grok,
    // and a disconnected ACP session got the "waiting" context menu (Resume/New) instead of
    // the disconnected one (Reconnect/Stop) — leaving a screen-reader user with no Reconnect.
    if (isDisconnected) {
      return 'disconnected'
    }

    // disconnected: WebSocket closed but CLI session still running (user disconnected intentionally)
    // Check if there's a stored session ID (meaning CLI is still running).
    // Also handle the raw-projectId fallback used elsewhere for key-mismatch tolerance.
    const rawIdForStorage = contextMenuTargetId.includes(':')
      ? contextMenuTargetId.split(':').slice(1).join(':')
      : null
    const storedSessionId =
      sessionStorage.getItem(`claudeSessionId_${contextMenuTargetId}`)
      || (rawIdForStorage && sessionStorage.getItem(`claudeSessionId_${rawIdForStorage}`))
    if (connectionStatus === 'disconnected' && sessionStatus === 'idle' && storedSessionId) {
      return 'disconnected'
    }

    // ZOMBIE-SESSION RECOVERY: After a clarity-server restart, the in-memory
    // session map is wiped so the server never re-emits 'session-started' for
    // CLI processes that survived. The frontend's sessionStatus stays 'idle'
    // even though the user is actively chatting with the session. If we have a
    // stored sessionId AND the websocket is up, treat it as a live session
    // ('connected') instead of falling through to the waiting menu.
    if (connectionStatus === 'connected' && sessionStatus === 'idle' && storedSessionId) {
      return 'connected'
    }

    // waiting: No session running
    if ((connectionStatus === 'disconnected' || connectionStatus === 'connecting' || connectionStatus === 'connected') && sessionStatus === 'idle') {
      return 'waiting'
    }

    // starting: Session launching
    if (connectionStatus === 'connected' && sessionStatus === 'starting') {
      return 'starting'
    }

    // connected: Session active
    if (connectionStatus === 'connected' && sessionStatus === 'active') {
      return 'connected'
    }

    // stopping: Session stopping
    if (sessionStatus === 'stopping') {
      return 'stopping'
    }

    // restarting: Session restarting (new status - keeps UI responsive)
    if (sessionStatus === 'restarting') {
      return 'restarting'
    }

    // reconnecting: Trying to reconnect
    if ((connectionStatus === 'reconnecting' || connectionStatus === 'disconnecting') && sessionStatus === 'active') {
      return 'reconnecting'
    }

    // error: Something failed
    if (sessionStatus === 'error') {
      return 'error'
    }

    // Default to waiting
    return 'waiting'
  }

  // Helper: Get ACP session ref for context menu operations
  const getCopilotRef = (itemId) => {
    const project = findProjectById(itemId)
    if (!isAcpSessionTypeOn(project?.session_type, project?.server_id)) return null
    return projectRefsMap.current[itemId]
  }

  // Handle context menu
  const handleContextMenu = (itemId, position) => {
    // Server-header rows (id starts with "server-") aren't projects but still get their own
    // context menu (Connect/Disconnect/Stop retries/Remove). Only bail for a non-server id that
    // also isn't a project — this early-return is why the server menu never opened before.
    const isServer = itemId?.startsWith('server-') || itemId === 'active-sessions'
    if (!isServer && !findProjectById(itemId)) {
      return
    }

    setContextMenuTargetId(itemId)
    setContextMenuPosition(position)
    setContextMenuOpen(true)
  }

  // Context menu action handlers (MULTI-PROJECT with single hook)
  // Note: Context menu actions need to operate on the right-clicked project,
  // not necessarily the currently selected project. We need to temporarily
  // switch context or pass projectId to hook methods.

  // Helper: Get project state for context menu target
  // MULTI-SERVER: contextMenuTargetId IS the composite key, use it directly
  // allProjectStates is keyed by composite key (serverId:projectId), but uses
  // resolveProjectState to tolerate the buildCompositeKey serverId race.
  const getTargetProjectState = () => {
    return resolveProjectState(contextMenuTargetId)
  }

  // Helper: Get the real project_id for context menu operations
  const getTargetProjectId = () => {
    return getProjectIdFromItemId(contextMenuTargetId)
  }

  // Helper: Get the server_id for context menu operations
  // Returns server_id from the project object, or extracts from composite key
  const getTargetServerId = () => {
    const project = findProjectById(contextMenuTargetId)
    return project?.server_id || null
  }

  // TO THE PROMPT BOX AFTER NEW, RESTART OR RESUME. Closing a session's
  // menu puts focus back on its row - right for Escape or a click away, wrong
  // when you have just started a session and want to type. These actions mark
  // the menu's close to go to that session's prompt box instead.
  const focusPromptAfterMenuRef = useRef(null)

  // THE FOCUS RECORDING (Ctrl+Alt+Shift+F to start, again to stop;
  // services/focusTrace.js): what took focus out of the prompt box, recorded in
  // one user's own browser. Remove once that is found.
  const [focusTraceText, setFocusTraceText] = useState(null)
  useEffect(() => installFocusTrace({ say: (t) => announceToLiveRegion(t, { assertive: true }), show: setFocusTraceText }), [])

  // WHICH BUILD AM I ON (Brett via the admin agent, 2026-10-31): Ctrl+Alt+V says this
  // app's build and every server's version - "Clarity app 0.8.5. Servers:
  // server-a 0.8.5, server-c 0.8.4." Each server row's tooltip shows the same.
  const versionWordsRef = useRef('')
  versionWordsRef.current = (() => {
    const servers = treeItems.filter(i => i.type === 'server-header')
      .map(i => `${i.label} ${serverStatus[i.serverUrl]?.version || 'version not known'}`)
    return `Clarity app ${APP_VERSION || 'development build'}. ${servers.length ? `Server${servers.length > 1 ? 's' : ''}: ${servers.join(', ')}.` : 'No servers.'}`
  })()
  useEffect(() => {
    const onKey = (e) => {
      if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey || e.key.toLowerCase() !== 'v') return
      e.preventDefault()
      announceToLiveRegion(versionWordsRef.current)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handleNewSession = async () => {
    focusPromptAfterMenuRef.current = contextMenuTargetId
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    // Copilot session: use ref methods
    const copilotRef = getCopilotRef(contextMenuTargetId)
    if (copilotRef?.isCopilotSession) {
      setSelectedItem(contextMenuTargetId)
      await copilotRef.startNewSession()
      return
    }

    const projectState = getTargetProjectState()
    if (!projectState) return

    const projectId = getTargetProjectId()
    const serverId = getTargetServerId()

    // Use the project's current working directory
    const workingDir = projectState.currentWorkingDir
    if (!workingDir) {
      logger.error(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.no_working_dir', 'No working directory available', { project_id: projectId })
      return
    }

    // Switch to target project visually (use composite key for UI)
    setSelectedItem(contextMenuTargetId)

    // Start session for the target project (use project_id and server_id for hook)
    await sharedHook.startSession(workingDir, START_NEW_PROMPT, 'fresh', projectId, serverId)
  }

  const handleResumeSession = async () => {
    focusPromptAfterMenuRef.current = contextMenuTargetId
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    // Copilot session: resume via --continue flag
    const copilotRef = getCopilotRef(contextMenuTargetId)
    if (copilotRef?.isCopilotSession) {
      setSelectedItem(contextMenuTargetId)
      await copilotRef.resumeSession()
      return
    }

    const projectState = getTargetProjectState()
    if (!projectState) return

    const projectId = getTargetProjectId()
    const serverId = getTargetServerId()
    const workingDir = projectState.currentWorkingDir
    if (!workingDir) {
      logger.error(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.no_working_dir_resume', 'No working directory available', { project_id: projectId })
      return
    }

    logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.resuming', '🔄 Resuming session', { working_dir: workingDir, project_id: projectId })

    // Switch to target project visually (use composite key for UI)
    setSelectedItem(contextMenuTargetId)

    // Resume session for the target project (use project_id and server_id for hook)
    await sharedHook.startSession(workingDir, RESUME_PROMPT, 'resume', projectId, serverId)
    logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.session_resumed', '✅ Session resumed')
  }

  const handleStopSession = async () => {
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    const serverId = getTargetServerId()
    const copilotRef = getCopilotRef(contextMenuTargetId)
    if (copilotRef?.isCopilotSession) {
      // ACP (Codex, Grok, Copilot): stopped through its own view.
      skipAutoFocusRef.current = true
      setSelectedItem(contextMenuTargetId)
      announce(stopWords(await copilotRef.stopCopilotSession()))
    } else {
      const projectState = getTargetProjectState()
      // Check if session is active (not just if currentSession exists)
      if (!projectState || projectState.sessionStatus !== 'active') return

      const projectId = getTargetProjectId()

      // Skip auto-focus - context menu will restore focus to tree
      skipAutoFocusRef.current = true

      // Switch to target project visually (use composite key for UI)
      setSelectedItem(contextMenuTargetId)

      // Stop session for the target project (use project_id and server_id for hook),
      // and say what the server answered - never "stopped" for a stop that failed.
      announce(stopWords(await sharedHook.stopSession(projectId, serverId)))
    }

    // FOCUS FOLLOWS THE SESSION, for every agent (Brett, 2026-11-19: stopping
    // Grok's photo-sorter from its menu lost focus - the ACP branch returned before
    // this). A stopped session leaves Active sessions for its server's section;
    // focus goes to it there once the state settles.
    requestAnimationFrame(() => {
      if (serverId && treeViewRef.current) {
        treeViewRef.current.focusItemWithPeek(
          contextMenuTargetId,
          `server-${serverId}`
        )
      }
    })
  }

  /**
   * Change which AGENT a project runs on, from the toolbar's brain menu.
   *
   * This replaces hand-editing projects.json, so it has to do everything that
   * edit implied, in order:
   *
   *   1. WRITE IT SERVER-SIDE, FIRST. session_type belongs to the project, not
   *      to this browser; the server owns sessions and every client connects to
   *      every one of them. The server's config watcher then tells the other
   *      clients, which is why there is nothing here to broadcast by hand.
   *   2. STOP whatever is running, only once that write SUCCEEDED. Switching
   *      agent cannot preserve the conversation — a Copilot session is not
   *      resumable as Grok — and leaving it running would strand a live agent
   *      under a project that no longer claims to be that type.
   *   3. SAY WHAT HAPPENED. The whole view swaps component (RootSessionUI <->
   *      CopilotSessionUI) and the session is gone. Silently re-rendering that
   *      is disorienting when you cannot see it, so both halves are spoken —
   *      including "the session was stopped", which is the destructive part.
   *
   * THE ORDER IS THE POINT. Stopping first looked natural — end the session,
   * then repoint the project — but it puts an IRREVERSIBLE step before one that
   * can fail. Against a server too old to have PATCH /api/projects/:id the write
   * 404s, so stop-first killed a live session and then refused to switch: purely
   * destructive, no benefit. Writing first makes a failure a no-op.
   *
   * The window this opens is the harmless direction: for a moment the config
   * says one agent while the old session still runs. That resolves in the next
   * line, and a brief mismatch is worth far less than a destroyed conversation.
   */
  // nextModel is OPTIONAL and comes from picking a model inside the agent's own
  // submenu — "switch to Codex AND run GPT-6 Astra" as one action. Without it the
  // change took two passes through the menu, and in between the new agent had
  // already started on a model nobody chose.
  const handleProviderChange = async (itemId, nextSessionType, nextModel = null) => {
    const project = findProjectById(itemId)
    if (!project) return

    const current = project.session_type || 'claude'
    if (current === nextSessionType) return

    const agentName = getAgentDisplayName(nextSessionType)

    // Read the RAW sessionStatus, not getDisplayStatus: that maps 'active' to
    // 'connected' for the tree, so comparing it against 'active' is always false.
    // 'stopping'/'restarting' count as running — there is still a child process
    // to end. A session the user disconnected from is also still alive on the
    // server, which is exactly why this must not be judged from the UI's status.
    const statusBefore = resolveProjectState(itemId)?.sessionStatus
    const wasRunning = ['active', 'starting', 'stopping', 'restarting', 'disconnected'].includes(statusBefore)

    // 1. Write through to projects.json on the server that owns the project -
    //    the agent and, when one was picked with it, its model, in one write
    //    (without one the server starts the new agent on its own default).
    //    NOTHING destructive has happened yet, so a refusal here costs nothing.
    announce(`Switching to ${agentName}`, { assertive: true })
    const result = await saveProjectSettings(
      project.server_url || currentServerUrl,
      project.project_id,
      { session_type: nextSessionType, ...(nextModel ? { model: nextModel } : {}) }
    )

    if (!result.ok) {
      // The server's own message, not a generic one: "not an entry in
      // projects.json" needs a different response from "server unreachable",
      // and an older server with no such endpoint answers 404 — which is how a
      // client newer than its server ends up here. The session is untouched.
      announce(`Could not switch to ${agentName}. ${result.error}`, { assertive: true })
      return
    }

    // 2. THE SERVER ALREADY ENDED THE SESSION as part of the write — see the
    //    PATCH route. It used to be stopped from here, which was wrong twice
    //    over: the stop travelled on a socket that the config change was about
    //    to tear down (so it could be lost outright), and it raced the reload —
    //    the new view could ask "what is running here?" while the old session
    //    was still dying, attach to it, and stall. It also did nothing for a
    //    session another machine was holding.
    //
    //    Only the Claude family is stopped from the client, because it is not
    //    an ACP session and the server-side stopper does not own it.
    if ((!current || current === 'claude') && wasRunning) {
      await sharedHook.stopSession(project.project_id, project.server_id)
    }

    // 3. Take the new config now rather than waiting on the file watcher, so the
    //    view has already swapped by the time the announcement is read.
    await fetchServerProjects(project.server_url || currentServerUrl)

    // Say the model only when one was chosen — announcing it on a plain switch
    // would be reporting a decision the user did not make.
    const modelSuffix = nextModel ? ` with ${getModelShortName(nextModel, project.server_url || currentServerUrl)}` : ''
    announce(
      wasRunning
        ? `Now using ${agentName}${modelSuffix}. The previous session was stopped.`
        : `Now using ${agentName}${modelSuffix}.`,
      { assertive: true }
    )
  }

  // SAVE A PROJECT'S MODEL OR EFFORT on the server that owns it (2026-10-29),
  // then take the new config at once rather than waiting on the file watcher,
  // so the picker shows the saved value by the time anything is said. Every
  // other device hears of it from that server.
  const saveSettingsFor = async (project, changes) => {
    const url = project.server_url || currentServerUrl
    const result = await saveProjectSettings(url, project.project_id, changes)
    if (result.ok) await fetchServerProjects(url)
    return result
  }

  const handleRestartNew = async () => {
    focusPromptAfterMenuRef.current = contextMenuTargetId
    setContextMenuOpen(false)
    if (!contextMenuTargetId) {
      logger.log(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.restart_no_target', 'handleRestartNew: No contextMenuTargetId')
      return
    }

    // Copilot session: stop then start new
    const copilotRef = getCopilotRef(contextMenuTargetId)
    if (copilotRef?.isCopilotSession) {
      setSelectedItem(contextMenuTargetId)
      clearDraft(contextMenuTargetId)
      copilotRef.stopCopilotSession()
      await copilotRef.startNewSession()
      return
    }

    const projectState = getTargetProjectState()
    const projectId = getTargetProjectId()
    const serverId = getTargetServerId()
    logger.log(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.restart_new', 'handleRestartNew', {
      contextMenuTargetId,
      project_id: projectId,
      serverId,
      projectState: !!projectState,
      sessionStatus: projectState?.sessionStatus,
      hasSession: !!projectState?.currentSession,
      session_id: projectState?.currentSession?.session_id
    })

    // Check session is active AND has currentSession with sessionId
    if (!projectState || projectState.sessionStatus !== 'active' || !projectState.currentSession) {
      logger.log(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.restart_conditions_not_met', 'handleRestartNew: Conditions not met, returning early')
      return
    }

    // Switch to target project visually (use composite key for UI)
    setSelectedItem(contextMenuTargetId)

    // Clear saved draft when restarting fresh
    clearDraft(contextMenuTargetId)

    // Restart session for the target project (use project_id and server_id for hook)
    logger.log(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.calling_restart', 'handleRestartNew: Calling restartSession')
    await sharedHook.restartSession(
      projectState.currentSession.session_id,
      START_NEW_PROMPT,
      'fresh',
      projectId,
      serverId
    )
  }

  const handleRestartResume = async () => {
    focusPromptAfterMenuRef.current = contextMenuTargetId
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    // Copilot session: restart with resume via --continue flag
    const copilotRef = getCopilotRef(contextMenuTargetId)
    if (copilotRef?.isCopilotSession) {
      setSelectedItem(contextMenuTargetId)
      clearDraft(contextMenuTargetId)
      copilotRef.stopCopilotSession()
      await copilotRef.resumeSession()
      return
    }

    const projectState = getTargetProjectState()
    // Check session is active AND has currentSession with sessionId
    if (!projectState || projectState.sessionStatus !== 'active' || !projectState.currentSession) return

    const projectId = getTargetProjectId()
    const serverId = getTargetServerId()

    // Switch to target project visually (use composite key for UI)
    setSelectedItem(contextMenuTargetId)

    // Clear saved draft when restarting (resume also starts fresh prompt)
    clearDraft(contextMenuTargetId)

    // Restart session for the target project (use project_id and server_id for hook)
    await sharedHook.restartSession(
      projectState.currentSession.session_id,
      RESUME_PROMPT,
      'resume',
      projectId,
      serverId
    )
  }

  const handleCancelStartup = async () => {
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    // Copilot session: cancel = stop
    const copilotRef = getCopilotRef(contextMenuTargetId)
    if (copilotRef?.isCopilotSession) {
      skipAutoFocusRef.current = true
      setSelectedItem(contextMenuTargetId)
      copilotRef.stopCopilotSession()
      return
    }

    const projectState = getTargetProjectState()
    // Check if session is starting/active (can be cancelled during startup)
    if (!projectState || (projectState.sessionStatus !== 'starting' && projectState.sessionStatus !== 'active')) return

    const projectId = getTargetProjectId()
    const serverId = getTargetServerId()

    // Skip auto-focus - context menu will restore focus to tree
    skipAutoFocusRef.current = true

    // Switch to target project visually (use composite key for UI)
    setSelectedItem(contextMenuTargetId)

    // Stop session for the target project (use project_id and server_id for hook)
    await sharedHook.stopSession(projectId, serverId)
  }

  const handleDisconnect = async () => {
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    const copilotRef = getCopilotRef(contextMenuTargetId)
    if (copilotRef?.isCopilotSession) {
      skipAutoFocusRef.current = true
      setSelectedItem(contextMenuTargetId)
      copilotRef.disconnectCopilotSession()
      return
    }

    // Skip auto-focus - context menu will restore focus to tree
    skipAutoFocusRef.current = true

    // Switch to target project visually
    setSelectedItem(contextMenuTargetId)

    // Disconnect this project's UI - contextMenuTargetId IS the composite key
    sharedHook.disconnectSession(contextMenuTargetId)
  }

  const handleReconnect = async () => {
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    const key = contextMenuTargetId
    const name = findProjectById(key)?.name || key
    // Switch to target project visually (use composite key for UI)
    setSelectedItem(key)

    // Rejoin by project, with its history; the outcome is said once, here.
    const copilotRef = getCopilotRef(key)
    const result = copilotRef?.isCopilotSession
      ? await copilotRef.reconnectCopilotSession()
      : await sharedHook.reconnectSession(getTargetProjectId(), getTargetServerId())
    announce(reconnectWords(name, result))
  }

  // Open voice settings panel for the context menu target project
  const handleVoiceSettings = () => {
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    // Open voice settings panel for this project
    setVoiceSettingsProjectId(contextMenuTargetId)
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.open_voice_settings', 'Opening voice settings', { project_id: contextMenuTargetId })
  }

  // Open project folder in system file explorer
  const handleOpenFolder = () => {
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return

    const projectId = getProjectIdFromItemId(contextMenuTargetId)
    const project = findProjectById(contextMenuTargetId)
    const serverUrl = project?.server_url

    if (!serverUrl) return

    // Get the socket for this server and emit open-folder
    const socketEntry = sharedHook.getSocketForServer?.(serverUrl)
    if (socketEntry?.socket) {
      socketEntry.socket.emit('open-folder', { project_id: projectId }, (response) => {
        if (response?.success) {
          logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.open_folder', 'Opened folder', { project_id: projectId, path: response.path })
        } else {
          logger.error(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.open_folder', 'Failed to open folder', { project_id: projectId, error: response?.error })
        }
      })
    }
  }

  // Close voice settings panel and return to session
  const handleVoiceSettingsBack = () => {
    const projectIdToFocus = voiceSettingsProjectId
    setVoiceSettingsProjectId(null)
    // Restore focus to the session tree item
    if (projectIdToFocus && treeViewRef.current) {
      setTimeout(() => {
        treeViewRef.current.focusTree(projectIdToFocus)
        logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.close_voice_settings', 'Closing voice settings - focused tree item', { project_id: projectIdToFocus })
      }, 50)
    }
  }

  // Wire up the server progress callback
  useEffect(() => {
    serverProgressRef.current = (progress) => {
      if (progress.type === 'connecting') {
        let label
        try {
          const url = new URL(progress.server_url)
          label = `${url.hostname}${url.port ? ':' + url.port : ''}`
        } catch {
          label = 'server'
        }
        announce(`Loading sessions from ${label}...`)
      }
    }
  }, [announce])

  // Check if current context menu target can be removed/deleted
  const canRemoveTarget = () => {
    if (!contextMenuTargetId) return false
    // Cannot remove non-project items
    if (contextMenuTargetId === 'settings') return false
    const project = findProjectById(contextMenuTargetId)
    if (!project) return false
    // Cannot remove root project (relative_path === null)
    if (project.relative_path === null) return false
    // Cannot remove project with active session
    const projectState = allProjectStates[contextMenuTargetId]
    if (projectState && projectState.sessionStatus && projectState.sessionStatus !== 'idle') return false
    // Cannot remove/delete project while deletion is in progress
    if (projectState && projectState.isDeleting) return false
    return true
  }

  // Find next project to select after removal (adjacent in list)
  const findNextProject = (compositeKey) => {
    const defaultFallback = 'settings'
    const idx = projects.findIndex(p => (p.composite_key || p.project_id) === compositeKey)
    if (idx === -1) return defaultFallback
    // Try next project, then previous, then fallback
    if (idx + 1 < projects.length) return projects[idx + 1].composite_key || projects[idx + 1].project_id
    if (idx - 1 >= 0) return projects[idx - 1].composite_key || projects[idx - 1].project_id
    return defaultFallback
  }

  // Open Remove dialog from context menu
  // AGENT GROUPS (Brett, 2026-11-01; docs/research/024): the right-clicked
  // agent's "Group with" choices - the other agents on its server that can lead
  // (not in a group themselves) - unless it leads a group itself (one level).
  const groupMenu = (() => {
    const target = findProjectById(contextMenuTargetId)
    if (!target || !target.server_url) return { candidates: [], groupedWith: null, target: null }
    const sameServer = projects.filter(p => p.server_url === target.server_url)
    const leads = sameServer.some(p => p.group_with === target.project_id)
    const candidates = leads ? [] : sameServer
      .filter(p => p.project_id !== target.project_id && !p.group_with && p.project_id !== target.group_with)
      .map(p => ({ id: p.project_id, name: p.name }))
      .sort((a, b) => a.name.localeCompare(b.name))
    const lead = target.group_with ? sameServer.find(p => p.project_id === target.group_with) : null
    return { candidates, groupedWith: lead ? lead.name : (target.group_with || null), target }
  })()
  const setGroup = async (leadId) => {
    const { target } = groupMenu
    setContextMenuOpen(false)
    if (!target) return
    const leadName = leadId ? (projects.find(p => p.server_url === target.server_url && p.project_id === leadId)?.name || leadId) : groupMenu.groupedWith
    const r = await saveProjectGroup(target.server_url, target.project_id, leadId)
    announceToLiveRegion(r.ok
      ? (leadId ? `${target.name} grouped with ${leadName}` : `${target.name} taken out of the ${leadName} group`)
      : `Could not change the group of ${target.name}: ${r.error}`)
    if (r.ok) fetchServerProjects(target.server_url)
  }

  // GROUP ACTIONS (Brett, 2026-11-01; docs/research/024): on a group's lead -
  // Start (only the agents not running; resume, or new), Restart all (the
  // running ones; resume or new), Stop all (the running ones). Never touches a
  // running agent when starting. One line says what happened.
  const groupLead = treeItems.find(i => i.id === contextMenuTargetId && i.isGroupLead) || null
  const groupCounts = groupLead ? { total: groupLead.groupAgents.length, running: groupLead.groupAgents.filter(a => a.running).length } : null
  const agentOp = async (key, op, mode = 'resume') => {
    const p = findProjectById(key)
    if (!p) throw new Error('not found')
    const ref = getCopilotRef(key)
    if (ref?.isCopilotSession) {
      if (op !== 'start') ref.stopCopilotSession()
      if (op !== 'stop') await (mode === 'new' ? ref.startNewSession() : ref.resumeSession())
      return
    }
    const state = resolveProjectState(key)
    const prompt = mode === 'new' ? START_NEW_PROMPT : RESUME_PROMPT
    const how = mode === 'new' ? 'fresh' : 'resume'
    if (op === 'stop') return sharedHook.stopSession(p.project_id, p.server_id)
    if (op === 'restart' && state?.currentSession?.session_id) return sharedHook.restartSession(state.currentSession.session_id, prompt, how, p.project_id, p.server_id)
    if (!state?.currentWorkingDir) throw new Error('no folder')
    return sharedHook.startSession(state.currentWorkingDir, prompt, how, p.project_id, p.server_id)
  }
  const runGroup = async (op, mode = 'resume') => {
    setContextMenuOpen(false)
    if (!groupLead) return
    const agents = groupLead.groupAgents
    const targets = agents.filter(a => (op === 'start' ? !a.running : a.running))
    const results = await Promise.allSettled(targets.map(a => agentOp(a.key, op, mode)))
    const failed = targets.filter((a, i) => results[i].status === 'rejected').map(a => findProjectById(a.key)?.name || a.key)
    const done = targets.length - failed.length
    const verb = { start: 'started', restart: 'restarted', stop: 'stopped' }[op]
    const already = op === 'start' ? agents.length - targets.length : 0
    announceToLiveRegion(`${groupLead.label} group: ${done} ${verb}${already ? `, ${already} ${already === 1 ? 'was' : 'were'} already running` : ''}${failed.length ? `; could not ${op} ${failed.join(', ')}` : ''}`)
  }

  const handleRemoveProject = () => {
    setContextMenuOpen(false)
    if (!contextMenuTargetId) return
    const project = findProjectById(contextMenuTargetId)
    if (!project) return

    setDialogTargetProject({
      compositeKey: contextMenuTargetId,
      project_id: project.project_id,
      serverId: project.server_id,
      serverUrl: project.server_url,
      name: project.name
    })
    setRemoveDialogOpen(true)
  }

  // Open Delete dialog from context menu
  // The one way to ask "delete this project?" - from a session's menu, or from
  // Settings > Projects (its tree's Delete).
  const openDeleteDialog = (itemId) => {
    if (!itemId) return
    const project = findProjectById(itemId)
    if (!project) return

    setDialogTargetProject({
      compositeKey: itemId,
      project_id: project.project_id,
      serverId: project.server_id,
      serverUrl: project.server_url,
      name: project.name
    })
    setDeleteDialogStatus('confirming')
    setDeleteDialogError(null)
    setDeleteDialogOpen(true)
  }
  const handleDeleteProject = () => {
    setContextMenuOpen(false)
    openDeleteDialog(contextMenuTargetId)
  }

  // Execute Remove (close dialog, API call, announce)
  const handleConfirmRemove = async () => {
    if (!dialogTargetProject) return
    const { project_id: projectId, serverUrl, name, compositeKey } = dialogTargetProject

    // Determine next selection before the API call
    const nextItem = selectedItem === compositeKey ? findNextProject(compositeKey) : selectedItem

    setRemoveDialogOpen(false)

    try {
      const response = await fetch(`${serverUrl}/api/projects/${projectId}`, {
        method: 'DELETE'
      })
      const data = await response.json()

      if (response.ok && data.success) {
        // Update selection if needed
        if (selectedItem === compositeKey) {
          setSelectedItem(nextItem)
          localStorage.setItem('selectedSession', nextItem)
        }

        // Refresh only the affected server, and forget what this page kept for it (020 L8)
        await fetchServerProjects(serverUrl)
        sharedHook.forgetProjects?.((key) => key === compositeKey)
        announce(`Project ${name} removed`)

        // Focus tree at new selection
        requestAnimationFrame(() => {
          if (treeViewRef.current) {
            treeViewRef.current.focusTree(nextItem)
          }
        })
      } else {
        announce(`Error removing project: ${data.message || 'Unknown error'}`)
      }
    } catch (err) {
      announce(`Error removing project: ${err.message}`)
    }

    setDialogTargetProject(null)
  }

  // Cancel Remove
  const handleCancelRemove = () => {
    setRemoveDialogOpen(false)
    setDialogTargetProject(null)
    announce('Remove cancelled')
    if (contextMenuTargetId && treeViewRef.current) {
      requestAnimationFrame(() => {
        treeViewRef.current.focusTree(contextMenuTargetId)
      })
    }
  }

  // Execute Delete (dialog stays open, shows progress)
  const handleConfirmDelete = async () => {
    if (!dialogTargetProject) return
    const { project_id: projectId, serverUrl, name, compositeKey } = dialogTargetProject

    // Determine next selection before the API call
    const nextItem = selectedItem === compositeKey ? findNextProject(compositeKey) : selectedItem

    // Mark project as deleting in session list tree
    updateProjectState(compositeKey, { isDeleting: true, deleteError: null })
    setDeleteDialogStatus('deleting')

    try {
      const response = await fetch(`${serverUrl}/api/projects/${projectId}?deleteFiles=true`, {
        method: 'DELETE'
      })

      // Handle non-JSON responses (e.g., 404 HTML page when route not registered)
      let data
      try {
        data = await response.json()
      } catch {
        updateProjectState(compositeKey, { isDeleting: false, deleteError: `Server returned ${response.status} ${response.statusText}` })
        setDeleteDialogStatus('error')
        setDeleteDialogError(`Server returned ${response.status} ${response.statusText}`)
        return
      }

      if (response.ok && data.success) {
        // Update selection if needed
        if (selectedItem === compositeKey) {
          setSelectedItem(nextItem)
          localStorage.setItem('selectedSession', nextItem)
        }

        // DEFER project list refresh until dialog closes.
        // Calling fetchServerProjects here updates `projects` state, which triggers
        // TreeView re-renders and the auto-focus effect — stealing focus from the
        // dialog's action button. The refresh will run in handleCloseDeleteDialog.
        pendingProjectRefreshRef.current = serverUrl

        if (data.file_error) {
          // Partial success: removed from list but files not deleted
          setDeleteDialogStatus('partial')
          setDeleteDialogError(data.file_error)
        } else {
          setDeleteDialogStatus('success')
        }
      } else {
        updateProjectState(compositeKey, { isDeleting: false, deleteError: data.message || `Server error (${response.status})` })
        setDeleteDialogStatus('error')
        setDeleteDialogError(data.message || `Server error (${response.status})`)
      }
    } catch (err) {
      updateProjectState(compositeKey, { isDeleting: false, deleteError: err.message || 'Network error - could not reach server' })
      setDeleteDialogStatus('error')
      setDeleteDialogError(err.message || 'Network error - could not reach server')
    }
  }

  // Cancel Delete (Phase 1 only)
  const handleCancelDelete = () => {
    // deleteError persists in tree — only cleared by successful delete or remove
    setDeleteDialogOpen(false)
    setDeleteDialogStatus('confirming')
    setDeleteDialogError(null)
    setDialogTargetProject(null)
    announce('Delete cancelled')
    if (contextMenuTargetId && treeViewRef.current) {
      requestAnimationFrame(() => {
        treeViewRef.current.focusTree(contextMenuTargetId)
      })
    }
  }

  // Close Delete dialog after result phase
  const handleCloseDeleteDialog = () => {
    // On error, project still exists - focus back to the item user right-clicked
    // On success/partial, project is gone - focus next item or fall back to selected
    const focusTarget = deleteDialogStatus === 'error'
      ? (dialogTargetProject?.compositeKey || contextMenuTargetId || selectedItem)
      : dialogTargetProject
        ? (selectedItem === dialogTargetProject.compositeKey ? findNextProject(dialogTargetProject.compositeKey) : selectedItem)
        : selectedItem

    // deleteError persists in tree — only cleared by successful delete or remove

    // Close dialog - do NOT reset status here
    // Status will be reset when dialog opens next time (in handleDeleteProject)
    // This prevents screen reader from re-announcing the warning message
    setDeleteDialogOpen(false)
    setDialogTargetProject(null)

    // Execute deferred project list refresh now that dialog is closed
    // This was deferred from handleConfirmDelete to prevent re-renders from
    // stealing focus away from the dialog's action button
    const pendingRefreshUrl = pendingProjectRefreshRef.current
    if (pendingRefreshUrl) {
      pendingProjectRefreshRef.current = null
      fetchServerProjects(pendingRefreshUrl)
      // The project is gone: forget what this page kept for it (020 L8)
      const deletedKey = dialogTargetProject?.compositeKey
      if (deletedKey) sharedHook.forgetProjects?.((key) => key === deletedKey)
    }

    // Focus tree at appropriate item
    requestAnimationFrame(() => {
      if (treeViewRef.current) {
        treeViewRef.current.focusTree(focusTarget)
      }
    })
  }

  // Reload projects from all configured servers
  // In multi-server mode, this refreshes projects from all enabled servers
  const handleReloadProjects = async () => {
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.reload_projects', 'Reloading projects from all servers...')

    // Use the multi-server refresh function
    refreshProjects()

    // Note: The hook will update the projects state automatically
    // and join rooms will happen via the useEffect when projects change
  }

  return (
    <FluentProvider theme={appearanceTheme} style={{ '--clarity-reading-size': appearanceReading }}>
      <div className="app-with-sidebar" role="application">
        {/* Mobile: Header Bar with Hamburger and Settings */}
        {isMobile && (
          <div className="mobile-header-bar">
            <Button
              appearance="subtle"
              icon={<Navigation24Regular />}
              onClick={() => setIsMobileDrawerOpen(true)}
              className="hamburger-button"
              aria-label="Open navigation drawer"
            />
            <Button
              appearance="subtle"
              icon={<Settings24Regular />}
              onClick={() => {
                // Close drawer if open
                setIsMobileDrawerOpen(false)
                if (selectedItem !== 'settings') {
                  setPreviousSession(selectedItem)
                  settingsOpenerRef.current = document.activeElement
                }
                setSelectedItem('settings')
              }}
              className="mobile-settings-button"
              aria-label="Open settings"
            />
          </div>
        )}

        {/* Sidebar Component */}
        <Sidebar
          onAddProject={() => openAddProject()}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={() => setIsSidebarCollapsed(!isSidebarCollapsed)}
          isMobileDrawerOpen={isMobileDrawerOpen}
          onCloseMobileDrawer={() => setIsMobileDrawerOpen(false)}
          isMobile={isMobile}
          isZoomedIn={isZoomedIn}
          showOverlay={showSidebarOverlay}
          onSettings={() => {
            // Save current session before switching to settings - and the
            // control that opened them, where Escape brings you back.
            if (selectedItem !== 'settings') {
              setPreviousSession(selectedItem)
              settingsOpenerRef.current = document.activeElement
            }
            setSelectedItem('settings')
          }}
        >
          <TreeView
            ref={treeViewRef}
            items={treeItems}
            selectedId={selectedItem}
            onSelect={handleSelect}
            onFocusContent={handleFocusContent}
            onFocusLatestMessage={handleFocusLatestMessage}
            onContextMenu={handleContextMenu}
            showActive={showActive}
          />
        </Sidebar>

        {/* Main Content Area */}
        <div className="main-content-area">
          {/* Update Notification Banner */}
          {updateCheck.updateAvailable && !updateCheck.dismissed && !updateCheck.loading && (
            <UpdateNotification
              currentVersion={updateCheck.currentVersion}
              latestVersion={updateCheck.latestVersion}
              releaseUrl={updateCheck.releaseUrl}
              releaseName={updateCheck.releaseName}
              onDismiss={updateCheck.dismiss}
            />
          )}

          {/* Dynamic Projects - All projects from configured servers */}
          {projects.map(project => {
            // Use composite_key for selection matching (same as tree item ID)
            const itemId = project.composite_key || project.project_id
            const isVisible = selectedItem === itemId
            const isAcp = isAcpSessionTypeOn(project.session_type, project.server_id)
            // A plugin's agent its server does not have: never shown as Claude Code.
            const unavailable = !isKnownSessionTypeOn(project.session_type, project.server_id)
            // Already known to be an ACP type when isAcp; the fallback only
            // matters for the branch that does not render CopilotSessionUI.
            const acpSessionType = isAcp ? project.session_type : DEFAULT_ACP_SESSION_TYPE

            return (
              <div
                // Includes the AGENT — see utils/projectViewKey.js for why, and
                // for the live failure that proved it.
                key={projectViewKey(project)}
                className={`project-view ${isVisible ? 'session-visible' : 'session-hidden'}`}
                aria-hidden={!isVisible}
                aria-keyshortcuts="Escape"
              >
                {unavailable ? (
                  <AgentUnavailable
                    ref={el => {
                      if (el) {
                        projectRefsMap.current[itemId] = el
                      } else {
                        delete projectRefsMap.current[itemId]
                      }
                    }}
                    projectId={itemId}
                    sessionName={project.name}
                    project={project}
                  />
                ) : isAcp ? (
                  <CopilotSessionUI
                    ref={el => {
                      if (el) {
                        projectRefsMap.current[itemId] = el
                      } else {
                        delete projectRefsMap.current[itemId]
                      }
                    }}
                    projectId={itemId}
                    sessionName={project.name}
                    serverUrl={project.server_url || currentServerUrl}
                    isVisible={isVisible}
                    hasError={project.has_error}
                    errorMessage={project.error_message}
                    serverRefusal={serverRefusal(serverStatuses?.[project.server_url]?.status, serverStatus[project.server_url])}
                    elsewhere={project.elsewhere || null}
                    serverProjectId={project.project_id}
                    serverConnectionStatus={serverStatuses?.[project.server_url || currentServerUrl]?.status || null}
                    updateProjectState={sharedHook.updateProjectState}
                    sessionType={acpSessionType}
                    savedModel={project.model || null}
                    savedEffort={project.effort || null}
                    onSaveSettings={(changes) => saveSettingsFor(project, changes)}
                    onProviderChange={(next, model) => handleProviderChange(itemId, next, model)}
                  />
                ) : (
                  <RootSessionUI
                    ref={el => {
                      if (el) {
                        projectRefsMap.current[itemId] = el
                      } else {
                        delete projectRefsMap.current[itemId]
                      }
                    }}
                    projectId={itemId}
                    sessionName={project.name}
                    hook={sharedHook}
                    isVisible={isVisible}
                    isProjectsLoading={projectsLoading}
                    hasError={project.has_error}
                    errorMessage={project.error_message}
                    // Its server answers and will not take this browser or page: Send
                    // stays pressable, and a press says why nothing was sent.
                    serverRefusal={serverRefusal(serverStatuses?.[project.server_url]?.status, serverStatus[project.server_url])}
                    // Another Clarity server on its machine runs it (rc20): the status and settings say so.
                    elsewhere={project.elsewhere || null}
                    serverProjectId={project.project_id}
                    // The project's OWN server, not the primary one. This drives
                    // both the model list and which agents the
                    // menu offers and where a switch is written. Passing the
                    // primary here meant a Claude Code project on a second box
                    // was offered the PRIMARY box's agents while the switch was
                    // written to the second box: it could offer Grok on a
                    // machine with no Grok, and hide Codex on a machine that has
                    // it. CopilotSessionUI above always had this right.
                    serverName={project.server_name}
                    serverUrl={project.server_url || currentServerUrl}
                    savedModel={project.model || null}
                    savedEffort={project.effort || null}
                    onSaveSettings={(changes) => saveSettingsFor(project, changes)}
                    onProviderChange={(next, model) => handleProviderChange(itemId, next, model)}
                  />
                )}
              </div>
            )
          })}

          {/* Settings Panel - Overlay when open (keeps session list visible) */}
          {selectedItem === 'settings' && (
            <div
              className="settings-panel-overlay"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: 'var(--colorNeutralBackground1)',
                zIndex: 100,
                overflow: 'auto'
              }}
            >
              <SettingsUI
                ref={settingsRef}
                onBack={() => {
                  // ESCAPE RETURNS TO WHERE YOU WERE (Brett, 2026-10-30): the
                  // control that opened Settings, else the session's row - and
                  // STAYS there. Switching back to the session used to run the
                  // "focus the prompt box" step after it, so focus landed on
                  // the rail and then jumped to the prompt box.
                  skipAutoFocusRef.current = true
                  const opener = settingsOpenerRef.current
                  settingsOpenerRef.current = null
                  setSelectedItem(previousSession)
                  requestAnimationFrame(() => {
                    if (opener && opener.isConnected) opener.focus()
                    else treeViewRef.current?.focusTree(previousSession)
                  })
                }}
                isVisible={true}
                localServerUrl={getApiBase()}
                onServerTest={handleServerTest}
                onServerRemove={handleServerRemove}
                serverStatuses={serverStatuses}
                onReloadProjects={handleReloadProjects}
                connectedServers={Object.entries(serverStatus)
                  .filter(([url, status]) => status?.status === 'connected')
                  .map(([url, status]) => ({
                    url,
                    server_id: status.server_id,
                    server_name: status.server_name || url
                  }))}
                // Settings > Voice: the active sessions, and the one chosen in
                // the rail when Settings opened (Brett, 2026-11-04).
                voiceSessions={(() => {
                  const list = railTopRef.current.map(p => ({ id: p.composite_key, name: p.name || p.project_id, server_id: p.server_id }))
                  const chosen = previousSession && findProjectById(previousSession)
                  if (chosen && !list.some(x => x.id === previousSession)) list.unshift({ id: previousSession, name: chosen.name || chosen.project_id, server_id: chosen.server_id })
                  const twice = new Set(list.map(x => x.name).filter((n, i, all) => all.indexOf(n) !== i))
                  return list.map(x => ({ id: x.id, name: twice.has(x.name) && x.server_id ? `${x.name} (${x.server_id})` : x.name }))
                })()}
                voiceSessionId={previousSession}
                projects={projects}
                onDeleteProject={openDeleteDialog}
                onProjectCreated={(project, serverUrl) => {
                  // Skip auto-focus - AddProjectForm handles focus back to Add button
                  skipAutoFocusRef.current = true
                  logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.project_created',
                    'New project created via settings', { project_id: project?.project_id, server: serverUrl })
                }}
              />
            </div>
          )}

          {/* Voice Settings Panel - Overlay when open */}
          {voiceSettingsProjectId && (
            <div
              className="voice-settings-panel-overlay"
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: 'var(--colorNeutralBackground1)',
                zIndex: 100,
                overflow: 'auto'
              }}
            >
              <VoiceSettingsPanel
                ref={voiceSettingsPanelRef}
                projectId={voiceSettingsProjectId}
                sessionName={findProjectById(voiceSettingsProjectId)?.name || voiceSettingsProjectId}
                isVisible={true}
                onBack={handleVoiceSettingsBack}
              />
            </div>
          )}
        </div>

        {/* The Active sessions header's menu: how its sessions are ordered. */}
        <ActiveSessionsMenu
          open={contextMenuOpen && contextMenuTargetId === 'active-sessions'}
          onOpenChange={(e, data) => setContextMenuOpen(data.open)}
          position={contextMenuPosition}
          sort={activeSort}
          onSort={(id) => {
            setRailPrefs({ active_sort: id })
            setContextMenuOpen(false)
            announceToLiveRegion(`Active sessions ${id === 'name' ? 'sorted by name' : 'sorted by newest reply'}`)
          }}
        />

        {/* Server row right-click menu — ALWAYS mounted (same pattern as SessionContextMenu),
            open only when the right-clicked row is a server-header. */}
        <ServerContextMenu
          open={contextMenuOpen && !!contextMenuTargetId?.startsWith('server-')}
          onOpenChange={(e, data) => setContextMenuOpen(data.open)}
          position={contextMenuPosition}
          label={serverMenuTarget?.label || null}
          status={serverMenuTarget?.status}
          serverUrl={serverMenuTarget?.serverUrl}
          onConnect={(url) => { setContextMenuOpen(false); resumeServerHealth?.(url); connectServer?.(url); testServerConnection?.(url) }}
          onDisconnect={(url) => { setContextMenuOpen(false); disconnectServer?.(url); stopServerHealth?.(url) }}
          onPairBrowser={(url) => {
            setContextMenuOpen(false)
            // Its own dialog (TODO 023, 5.7): "Pair this browser with HOME-SERVER".
            setPairBrowserFor({ url, name: serverStatus[url]?.server_name || servers.find(x => x.url === url)?.name || serverMenuTarget?.label || url })
          }}
          onRemove={async (url) => {
            setContextMenuOpen(false)
            const s = servers.find(x => x.url === url)
            // A MEMBER OF THIS GROUP, or one that needs to rejoin: the same Remove dialog as Settings > Servers,
            // with its progress at once and one sentence when it is done - never "removed from the list"
            // while the group has not changed yet (rc16 item 8).
            const preview = s?.server_id && !s.self ? await removalPreview(s.server_id) : null
            if (preview?.ok && preview.member) { setRemoveFor({ s, preview }); return }
            // Out of the shared list - on every device (017) - then clean up here.
            if (s?.server_id && !s.self) {
              const r = await removeFleetServer(s.server_id)
              if (!r.ok) { announceToLiveRegion(`Could not remove ${s.name || url}: ${r.error}`); return }
              announceToLiveRegion(`${s.name || url} removed from the list on every device`)
            }
            handleServerRemove(url)
          }}
          onAddProject={(url) => { const row = contextMenuTargetId; setContextMenuOpen(false); openAddProject(url, () => treeViewRef.current?.focusTree(row)) }}
          updateInfo={serverStatus[serverMenuTarget?.serverUrl]?.update}
          notice={serverStatus[serverMenuTarget?.serverUrl]?.notice || null}
          updating={serverStatus[serverMenuTarget?.serverUrl]?.updating || null}
          canUpdateAgents={serverStatus[serverMenuTarget?.serverUrl]?.can_update_agents === true}
          onUpdate={async (url, { agents = null } = {}) => {
            setContextMenuOpen(false)
            const name = serverStatus[url]?.server_name || url
            const target = serverStatus[url]?.update?.latest || 'the new version'
            // No dialog, by design - the announcement IS the confirmation, and
            // it names the consequence before it happens.
            const what = agents === 'only' ? `Updating the agents on ${name}`
              : `Updating ${name} to ${target}${agents ? ' and its agents' : ''}`
            announceToLiveRegion(`${what}. The server will restart, and running sessions will pick up again when it's back.`, { assertive: true })
            const started = await startServerUpdate?.(url, { agents })
            if (!started?.ok) {
              announceToLiveRegion(`Could not start the update on ${name}: ${started?.error || 'no answer'}.`, { assertive: true })
              return
            }
            // From here ServerContext follows it for EVERY client: the
            // server's own progress, "restarting", and the result once it is
            // back - one path, so nothing is said twice.
          }}
          onCheckUpdate={async (url) => {
            setContextMenuOpen(false)
            // SPEAK THE ANSWER. A check whose result only appears as an icon is
            // useless to someone who asked out loud; and "no update" has to be
            // as audible as "update available", or a silent check is
            // indistinguishable from one that failed.
            const name = serverStatus[url]?.server_name || url
            announceToLiveRegion(`Checking ${name} for a new version.`)
            const result = await checkServerForUpdate?.(url)
            if (!result?.ok) {
              announceToLiveRegion(`Could not check ${name}: ${result?.error || 'no answer'}.`, { assertive: true })
            } else if (result.available) {
              announceToLiveRegion(`${name} can update from ${result.current} to ${result.latest}.`, { assertive: true })
            } else {
              announceToLiveRegion(`${name} is up to date on ${result.current}.`)
            }
          }}
        />

        {/* Context Menu - Updated for multi-project with single hook */}
        <SessionContextMenu
          open={contextMenuOpen && !contextMenuTargetId?.startsWith('server-') && contextMenuTargetId !== 'active-sessions'}
          onOpenChange={(e, data) => {
            setContextMenuOpen(data.open)
            // Restore focus to the tree item that triggered the context menu when
            // closing - not when the item opened a dialog (Remove, Delete)
            if (!data.open && contextMenuTargetId && treeViewRef.current) {
              returnFocusAfterMenu(() => {
                // New / Restart / Resume: to the session's prompt box.
                const toPrompt = focusPromptAfterMenuRef.current
                focusPromptAfterMenuRef.current = null
                if (toPrompt && projectRefsMap.current[toPrompt]) {
                  projectRefsMap.current[toPrompt].focusInput()
                  return
                }
                treeViewRef.current.focusTree(contextMenuTargetId)
              })
            }
          }}
          position={contextMenuPosition}
          label={findProjectById(contextMenuTargetId)?.name || null}
          userState={getUserState()}
          canResume={getTargetProjectState()?.canResume || false}
          onNew={handleNewSession}
          onResume={handleResumeSession}
          onStop={handleStopSession}
          onRestartNew={handleRestartNew}
          onRestartResume={handleRestartResume}
          onCancel={handleCancelStartup}
          onDisconnect={handleDisconnect}
          onReconnect={handleReconnect}
          onVoiceSettings={handleVoiceSettings}
          onOpenFolder={handleOpenFolder}
          canRemove={canRemoveTarget()}
          onRemove={handleRemoveProject}
          onDelete={handleDeleteProject}
          groupCandidates={groupMenu.candidates}
          groupedWith={groupMenu.groupedWith}
          onGroupWith={(id) => setGroup(id)}
          onUngroup={() => setGroup(null)}
          groupCounts={groupCounts}
          onGroupStart={(mode) => runGroup('start', mode)}
          onGroupRestart={(mode) => runGroup('restart', mode)}
          onGroupStop={() => runGroup('stop')}
        />

        <FocusTraceDialog text={focusTraceText} onClose={() => setFocusTraceText(null)} />

        {/* Pair this browser with a locked server (TODO 023, 5.7) */}
        {/* A device asks to pair with a locked server: opens at once (TODO 023, 5.6) */}
        <ApproveRequestDialog
          nameOf={(url) => serverStatus[url]?.server_name || servers.find(x => x.url === url)?.name || url}
          onOpenChange={setApproveOpen}
        />
        {removeFor && !removeFor.preview.away && (
          <RemoveMemberDialog gone={removeFor.s.name || removeFor.s.url} here={servers.find(x => x.self)?.name || 'This server'} preview={removeFor.preview}
            onPreview={async () => { const p = await removalPreview(removeFor.s.server_id); if (p.ok) setRemoveFor(r => (r ? { ...r, preview: p } : r)) }}
            onClose={(done) => { const url = removeFor.s.url; setRemoveFor(null); if (done) handleServerRemove(url) }} />
        )}
        {removeFor?.preview.away && (
          <ForgetDialog name={removeFor.s.name || removeFor.s.url} preview={removeFor.preview}
            onClose={(done) => { const url = removeFor.s.url; setRemoveFor(null); if (done) handleServerRemove(url) }} />
        )}

        <PairBrowserDialog
          url={pairBrowserFor?.url || null}
          serverName={pairBrowserFor?.name || null}
          onClose={() => {
            const url = pairBrowserFor?.url
            setPairBrowserFor(null)
            requestAnimationFrame(() => treeViewRef.current?.focusTree(serverRowId(url)))
          }}
          onPaired={() => {
            setPairedRowUrl(pairBrowserFor?.url || null)
            setPairBrowserFor(null)
          }}
        />

        {/* Add Project Dialog: a name and a model */}
        <AddProjectDialog
          open={!!addProjectFor}
          servers={addProjectServers}
          serverUrl={addProjectFor?.serverUrl}
          onCancel={() => {
            setAddProjectFor(null)
            requestAnimationFrame(() => addProjectReturnRef.current?.())
          }}
          onCreated={async (project, serverUrl) => {
            setAddProjectFor(null)
            pendingFocusProjectRef.current = { project_id: project?.project_id, server_url: serverUrl }
            logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.project_created',
              'New project created from the rail', { project_id: project?.project_id, server: serverUrl })
            await handleReloadProjects()
          }}
        />

        {/* Remove Project Dialog */}
        <RemoveProjectDialog
          open={removeDialogOpen}
          projectName={dialogTargetProject?.name || ''}
          onConfirm={handleConfirmRemove}
          onCancel={handleCancelRemove}
        />

        {/* Delete Project Dialog */}
        <DeleteProjectDialog
          open={deleteDialogOpen}
          projectName={dialogTargetProject?.name || ''}
          status={deleteDialogStatus}
          errorMessage={deleteDialogError}
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
          onClose={handleCloseDeleteDialog}
          onAnnounce={announce}
        />
      </div>
    </FluentProvider>
  )
}

export default AppWithSidebar
