import { useState, useEffect, useCallback, useRef } from 'react';
import { ACCESS_NOTICE_EVENTS } from '../services/accessNotice.js';
import { PAIR_REQUEST_EVENTS } from '../services/pairRequests.js';
import { SESSION_CONTROL_EVENTS } from '../services/sessionControlNotice.js';
import { createSocket, subscribeToManager, releaseSocket, reviveSockets, holdSockets } from '../services/socketConnection.js';
import { revalidateServerCapabilities } from '../services/agents.js';
import { takeModelCatalog } from '../services/modelCatalog.js';
import { announce as announceToLiveRegion } from '../services/liveRegion';
import { freeNowMessage } from '@shared/config/folderInUse.js';
import { restoreNoticeListener } from '../services/sessionsRestored.js';
import { loadQueue } from '../services/loadQueue.js';
import { getApiBase } from '../config/api';
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js';
import { createTransportMachine } from '../../../shared/lifecycle/transportMachine.js';
import { isSaid } from '../services/accessibilityPrefs.js';

// ============================================================================
// THE PAGE'S CONNECTION TO EACH SERVER
// ============================================================================
// One socket per server, on the default namespace, for what is SERVER-WIDE:
// the project list changing, updates, the voice add-on, access and pairing,
// sessions restored after a restart, the model catalog, the fleet. Sessions
// themselves - every agent's - are on /unified (hooks/useUnifiedSession.js).
//
// It also keeps the rail's per-project state (allProjectStates): each session
// view writes its own entry (updateProjectState), and the rail reads them.

// The pool is module-level so it survives React StrictMode's unmount/remount.
const globalSocketPool = new Map();
// A freed folder is said once per claim, however many servers report it.
const heardFreed = new Set();
// Module-level so a StrictMode remount can cancel the unmount's cleanup.
let globalCleanupTimeout = null;
let activeHookInstances = 0;

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    globalSocketPool.forEach((entry) => { if (entry.socket) releaseSocket(entry.socket); });
    globalSocketPool.clear();
    activeHookInstances = 0;
    if (globalCleanupTimeout) {
      clearTimeout(globalCleanupTimeout);
      globalCleanupTimeout = null;
    }
  });
}

// A project's rail state before its session view has said anything.
const getEmptyProjectState = () => ({
  sessionStatus: 'idle',
  held_status: null,       // Its status before its connection dropped, until its server answers; null: not dropped
  status_known: false,     // The session's own answer is in; until then the rail goes by the project list
  canResume: false,
  isDisconnected: false,   // The user disconnected this page from a session that still runs
  isCompacting: false,
  isWorking: false,
  usage: null,             // Context use { used, size, at } for the status bar
  background_agents: 0,    // Sub-agents still running after the turn's result
  lastReplyTimestamp: null, // Last "done enough" reply (rail sorting)
  hasUnreadResponse: false,
  isDeleting: false,       // Set by AppWithSidebar while a project is deleted
  deleteError: null
});

/**
 * @param {string} serverUrl - The primary server (connected on mount)
 * @param {((compositeKey: string) => string|null)|null} serverOf - The server a
 *   project is on, from the page's own project list. Without one, every
 *   project is on serverUrl.
 */
export function useServerConnections(serverUrl = getApiBase(), serverOf = null) {
  const socketPoolRef = useRef(globalSocketPool);

  // WHICH SERVER A PROJECT IS ON is read from what the page shows, every time.
  const serverOfRef = useRef(serverOf);
  serverOfRef.current = serverOf;
  const serverUrlRef = useRef(serverUrl);
  serverUrlRef.current = serverUrl;
  const serverUrlOf = (compositeKey) =>
    (serverOfRef.current ? serverOfRef.current(compositeKey) : serverUrlRef.current) || null;

  useEffect(() => {
    activeHookInstances++;
    return () => {
      activeHookInstances = Math.max(0, activeHookInstances - 1);
    };
  }, []);

  // Per-server connection status, live
  const [serverStatuses, setServerStatuses] = useState({});

  // Per-project rail state
  const [projectStates, setProjectStates] = useState({});
  const projectStatesRef = useRef(projectStates);
  projectStatesRef.current = projectStates;

  // Merge properties into a project's rail state (each session view's own,
  // and AppWithSidebar's isDeleting/deleteError).
  const updateProjectState = useCallback((targetProjectId, updates) => {
    if (!targetProjectId) return;
    setProjectStates(prev => ({
      ...prev,
      [targetProjectId]: {
        ...(prev[targetProjectId] || getEmptyProjectState()),
        ...updates
      }
    }));
  }, []);

  // ============================================================================
  // THE POOL
  // ============================================================================

  /**
   * Wire the server-wide events for one server's socket.
   */
  const wireSocketEventHandlers = useCallback((socket, targetServerUrl) => {
    socket.on('connect', () => {
      logger.info(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', '✅ SOCKET CONNECTED',
        { serverUrl: targetServerUrl, socketId: socket.id });

      // What this machine can run is not a constant, and this fires on RECONNECT
      // too - usually right after that server restarted, exactly when a newly
      // installed agent would appear. See services/agents.js.
      revalidateServerCapabilities(targetServerUrl);

      const entry = socketPoolRef.current.get(targetServerUrl);
      if (entry && entry.status === 'connected') return;
      if (entry) {
        entry.machine.send('CONNECTED');
        entry.error = null;
      }
      setServerStatuses(prev => ({ ...prev, [targetServerUrl]: { status: 'connected', error: null } }));
    });

    socket.on('disconnect', (reason) => {
      // This server's queued joins will not be answered; the reconnect asks again.
      loadQueue.abort((key) => serverUrlOf(key) === targetServerUrl);
      logger.warn(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', '❌ SOCKET DISCONNECTED',
        { serverUrl: targetServerUrl, reason });

      const entry = socketPoolRef.current.get(targetServerUrl);
      if (entry && (entry.status === 'disconnected' || entry.status === 'error')) return;
      if (entry) entry.machine.send('DISCONNECT');

      setServerStatuses(prev => ({ ...prev, [targetServerUrl]: { status: 'disconnected', error: reason } }));
    });

    socket.on('connect_error', (error) => {
      // Not reached: its joins wait no longer (they would hold the load queue).
      loadQueue.abort((key) => serverUrlOf(key) === targetServerUrl);
      logger.error(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', '⚠️ SOCKET CONNECTION ERROR',
        { serverUrl: targetServerUrl, error: error.message });

      const entry = socketPoolRef.current.get(targetServerUrl);
      if (entry) {
        entry.machine.send('CONNECT_ERROR');
        entry.error = error.message;
      }
      // STILL TRYING IS NOT AN ERROR: while socket.io keeps retrying
      // (socket.active) the server stays 'reconnecting', with the reason kept.
      setServerStatuses(prev => ({
        ...prev,
        [targetServerUrl]: socket.active
          ? { status: 'reconnecting', error: prev[targetServerUrl]?.error || error.message }
          : { status: 'error', error: error.message }
      }));
    });

    // RECONNECTION is reported by the socket.io MANAGER, not the socket. The
    // real listeners are owned by services/socketConnection.js, one set per host
    // for every session family; these handlers are what it fans out to.
    socket.__unsubscribeManager = subscribeToManager(socket, targetServerUrl, {
      onAttempt: (attemptNumber) => {
        logger.log(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', '🔄 RECONNECTION ATTEMPT',
          { serverUrl: targetServerUrl, attempt: attemptNumber });
        const entry = socketPoolRef.current.get(targetServerUrl);
        if (entry) {
          entry.machine.send('RECONNECT_ATTEMPT');
          entry.error = null;
        }
        setServerStatuses(prev => ({
          ...prev,
          [targetServerUrl]: { status: 'reconnecting', error: prev[targetServerUrl]?.error || null }
        }));
      },
      // Why each failed retry failed - otherwise a night of retries leaves no record.
      onError: (error) => {
        logger.warn(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', '⚠️ RECONNECTION ATTEMPT FAILED',
          { serverUrl: targetServerUrl, error: error?.message || String(error) });
      },
      // The retry budget ran out: the server is 'stopped' and the user decides
      // (right-click in the rail: Connect or Remove). No hidden retry loop.
      onFailed: () => {
        logger.warn(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool',
          '🛑 Reconnection budget exhausted — server stopped (awaiting user: Connect / Remove)',
          { serverUrl: targetServerUrl });
        const entry = socketPoolRef.current.get(targetServerUrl);
        if (entry) {
          entry.machine.send('RECONNECT_FAILED');
          entry.error = 'stopped after repeated failures — right-click to Connect or Remove';
        }
        setServerStatuses(prev => ({
          ...prev,
          [targetServerUrl]: { status: 'stopped', error: 'stopped — right-click to Connect or Remove' }
        }));
      },
      // socket.io fires this BEFORE the socket's own 'connect': the server is
      // still 'reconnecting' until that 'connect' says it is back.
      onReconnect: (attemptNumber) => {
        logger.info(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', '🔄 Socket reconnected',
          { serverUrl: targetServerUrl, attempts: attemptNumber });
        const entry = socketPoolRef.current.get(targetServerUrl);
        if (!entry || entry.status === 'connected') return;
        entry.machine.send('RECONNECT_ATTEMPT');
        entry.error = null;
      }
    });

    socket.on('projects-config-changed', (data) => {
      logger.info(LOG_CATEGORIES.CONFIG, 'socket.projects_config_changed', 'Server notified projects.json changed',
        { serverUrl: targetServerUrl, ...data });
      // A PROJECT ANOTHER CLARITY SERVER ON ITS MACHINE RAN IS FREE NOW: said
      // once per claim, not once per server sharing those folders.
      for (const { name, claim } of data?.freed || []) {
        const heard = `${claim}\n${name}`;
        if (heardFreed.has(heard)) continue;
        heardFreed.add(heard);
        if (isSaid('project_free')) announceToLiveRegion(freeNowMessage(name));
      }
      window.dispatchEvent(new CustomEvent('clarity-projects-changed', {
        detail: { serverUrl: targetServerUrl, ...data }
      }));
    });

    // Server-wide notices, relayed with this server's URL to whoever owns them
    // (ServerContext, services/tts/kokoroVoice.js, the pairing dialog).
    socket.on('server-update-state', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-server-update-state', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    socket.on('kokoro-voice-state', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-kokoro-voice-state', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    socket.on('server-going-offline', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-server-going-offline', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    socket.on('control-by-unknown', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-control-by-unknown', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    for (const event of [...ACCESS_NOTICE_EVENTS, ...SESSION_CONTROL_EVENTS]) {
      socket.on(event, (data) => {
        window.dispatchEvent(new CustomEvent('clarity-access-notice', { detail: { serverUrl: targetServerUrl, event, data: data || {} } }));
      });
    }
    for (const event of PAIR_REQUEST_EVENTS) {
      socket.on(event, (data) => {
        window.dispatchEvent(new CustomEvent('clarity-pair-request', { detail: { serverUrl: targetServerUrl, event, data: data || {} } }));
      });
    }

    // BACK UP AFTER A RESTART: the server resumed what was running; said once
    // per server restart in this browser. Each session view rejoins its own.
    const restoreNotice = restoreNoticeListener(announceToLiveRegion, `clarity_server_start:${targetServerUrl}`);
    socket.on('disconnect', restoreNotice.disconnected);
    socket.on('sessions-restored', (data) => restoreNotice.restored(data));

    // The server asked its agents for their models: its new lists.
    socket.on('models-changed', (data) => takeModelCatalog(targetServerUrl, data?.catalog));
    // A server added or removed anywhere: ServerContext re-reads the list.
    socket.on('fleet-changed', () => {
      window.dispatchEvent(new CustomEvent('clarity-fleet-pushed', { detail: { serverUrl: targetServerUrl } }));
    });
    // The server asks its pages what they see of their servers (hooks/useServerViewLog.js).
    socket.on('report-view', () => {
      window.dispatchEvent(new CustomEvent('clarity-report-view', { detail: { serverUrl: targetServerUrl } }));
    });
  }, []);

  /**
   * A connection to this server: the one in the pool, or a new one.
   * @param {string} targetServerUrl
   */
  const ensureConnection = useCallback((targetServerUrl) => {
    const existing = socketPoolRef.current.get(targetServerUrl);
    if (existing?.socket) {
      if (!existing.socket.connected && existing.status !== 'connecting') {
        existing.machine.send('CONNECT');
        existing.socket.connect();
      }
      return existing.socket;
    }

    logger.info(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', '🔌 Creating new socket connection',
      { serverUrl: targetServerUrl });

    // Connection tuning and the server's access key: services/socketConnection.js.
    const socket = createSocket(targetServerUrl, '');

    // The SINGLE home for this connection's status; `entry.status` reads it.
    const transportMachine = createTransportMachine({
      name: `transport:${targetServerUrl}`,
      onIllegal: (name, state, event) => logger.debug(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool',
        `Ignored illegal transport event ${event} in state ${state}`, { machine: name })
    });
    transportMachine.send('CONNECT');

    // In the pool BEFORE its handlers, which read it.
    socketPoolRef.current.set(targetServerUrl, {
      socket,
      machine: transportMachine,
      get status() { return transportMachine.state; },
      error: null
    });
    wireSocketEventHandlers(socket, targetServerUrl);
    setServerStatuses(prev => ({ ...prev, [targetServerUrl]: { status: 'connecting', error: null } }));
    return socket;
  }, [wireSocketEventHandlers]);

  // The rail's right-click on a server. Connect: a fresh, bounded retry cycle.
  // Disconnect: stop the socket, and any retries. Both act on EVERY socket to
  // the server (services/socketConnection.js: reviveSockets / holdSockets).
  const connectServer = useCallback((targetServerUrl) => {
    const entry = socketPoolRef.current.get(targetServerUrl);
    if (entry && entry.socket) {
      entry.machine.send('CONNECT');
      entry.error = null;
      setServerStatuses(prev => ({ ...prev, [targetServerUrl]: { status: 'connecting', error: null } }));
    } else {
      ensureConnection(targetServerUrl);
    }
    reviveSockets({ serverUrl: targetServerUrl, userAsked: true });
    return socketPoolRef.current.get(targetServerUrl)?.socket;
  }, [ensureConnection]);

  const disconnectServer = useCallback((targetServerUrl) => {
    // Its queued joins will not be answered: ended here, so nothing waits on them.
    loadQueue.abort((key) => serverUrlOf(key) === targetServerUrl);
    holdSockets(targetServerUrl);
    const entry = socketPoolRef.current.get(targetServerUrl);
    if (entry && entry.socket) {
      entry.machine.send('DISCONNECT');
      entry.error = null;
      setServerStatuses(prev => ({ ...prev, [targetServerUrl]: { status: 'disconnected', error: null } }));
    }
  }, []);

  /**
   * RELEASE A SERVER'S CONNECTION (removed, moved to another address, no
   * longer the primary).
   * @param {string} targetServerUrl
   */
  const releaseConnection = useCallback((targetServerUrl) => {
    const entry = socketPoolRef.current.get(targetServerUrl);
    if (!entry) return;
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'socket_pool.disconnect', 'Disconnecting socket', { serverUrl: targetServerUrl });
    socketPoolRef.current.delete(targetServerUrl);
    loadQueue.abort((key) => serverUrlOf(key) === targetServerUrl);
    releaseSocket(entry.socket);
    setServerStatuses(prev => {
      if (!(targetServerUrl in prev)) return prev;
      const next = { ...prev };
      delete next[targetServerUrl];
      return next;
    });
  }, []);

  // THE PRIMARY SERVER: connected on mount and when it changes. Every socket
  // goes on unmount - deferred a tick, so a StrictMode remount can cancel it.
  const prevServerUrlRef = useRef(serverUrl);
  useEffect(() => {
    if (globalCleanupTimeout) {
      clearTimeout(globalCleanupTimeout);
      globalCleanupTimeout = null;
    }
    const prevServerUrl = prevServerUrlRef.current;
    // The previous primary's connection goes only when no project the page
    // shows is on it.
    if (prevServerUrl && prevServerUrl !== serverUrl && socketPoolRef.current.has(prevServerUrl)) {
      const stillShown = Object.keys(projectStatesRef.current).some(key => serverUrlOf(key) === prevServerUrl);
      if (!stillShown) releaseConnection(prevServerUrl);
    }
    prevServerUrlRef.current = serverUrl;
    ensureConnection(serverUrl);

    return () => {
      if (globalCleanupTimeout) clearTimeout(globalCleanupTimeout);
      globalCleanupTimeout = setTimeout(() => {
        globalCleanupTimeout = null;
        if (activeHookInstances > 0) return;
        globalSocketPool.forEach((poolEntry) => { if (poolEntry.socket) releaseSocket(poolEntry.socket); });
        globalSocketPool.clear();
        setProjectStates({});
      }, 0);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverUrl]);

  /**
   * Every listed project gets a rail entry, in one render.
   * @param {Array<{compositeKey: string}>} projectEntries
   */
  const initializeProjectStates = useCallback((projectEntries) => {
    if (!projectEntries || projectEntries.length === 0) return;
    setProjectStates(prev => {
      let hasNew = false;
      const next = { ...prev };
      for (const entry of projectEntries) {
        if (!next[entry.compositeKey]) {
          next[entry.compositeKey] = { ...getEmptyProjectState(), canResume: true };
          hasNew = true;
        }
      }
      return hasNew ? next : prev;
    });
  }, []);

  /**
   * The user switched TO a session: its reply is read.
   * @param {string} compositeKey
   */
  const markSessionRead = useCallback((compositeKey) => {
    if (!compositeKey) return;
    setProjectStates(prev => {
      const currentState = prev[compositeKey];
      if (!currentState || !currentState.hasUnreadResponse) return prev;
      return { ...prev, [compositeKey]: { ...currentState, hasUnreadResponse: false } };
    });
  }, []);

  /**
   * FORGET PROJECTS: everything kept for each project `isGone(compositeKey)`
   * names. A removed server forgets all of its projects; a project removed or
   * deleted here forgets itself.
   * @param {(compositeKey: string) => boolean} isGone
   */
  const forgetProjects = useCallback((isGone) => {
    const gone = (k) => isGone(String(k));
    loadQueue.abort(gone);
    setProjectStates(prev => {
      const keys = Object.keys(prev).filter(gone);
      if (!keys.length) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  }, []);

  /**
   * A server removed from settings: its connection and all its projects go.
   * @param {string} targetServerUrl
   * @param {string|null} serverId - null: only the connection (an address switch)
   */
  const cleanupServerResources = useCallback((targetServerUrl, serverId) => {
    releaseConnection(targetServerUrl);
    if (serverId) forgetProjects((key) => key.startsWith(`${serverId}:`));
  }, [forgetProjects, releaseConnection]);

  return {
    serverStatuses,          // Per-server connection status (live)
    allProjectStates: projectStates,
    connectServer,           // rail right-click: Connect
    ensureConnection,        // a server the page lists projects from: its socket, opened once
    disconnectServer,        // rail right-click: Disconnect / Stop retries
    initializeProjectStates,
    cleanupServerResources,
    forgetProjects,
    markSessionRead,
    updateProjectState,
    getSocketForServer: (targetServerUrl) => socketPoolRef.current.get(targetServerUrl) || null
  };
}

export default useServerConnections;
