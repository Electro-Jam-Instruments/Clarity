// frontend/src/hooks/useClaudeCodeSession.js
import { useState, useEffect, useCallback, useRef } from 'react';
import { ACCESS_NOTICE_EVENTS } from '../services/accessNotice.js';
import { PAIR_REQUEST_EVENTS } from '../services/pairRequests.js';
import { SESSION_CONTROL_EVENTS } from '../services/sessionControlNotice.js';
import { createSocket, subscribeToManager, releaseSocket, reviveSockets, holdSockets } from '../services/socketConnection.js';
import { revalidateServerCapabilities } from '../services/agents.js';
import { takeModelCatalog } from '../services/modelCatalog.js';
import { normalizeMessage, messagesOfEvent, isDoneEnoughMessage } from '../../../shared/utils/messageNormalizer.js';
import { announce as announceToLiveRegion } from '../services/liveRegion';
import { freeNowMessage } from '@shared/config/folderInUse.js';
import { restoreNoticeListener } from '../services/sessionsRestored.js';
import { loadQueue, stillLoading } from '../services/loadQueue.js';
import { keepRecent } from '../utils/messageLimit.js';
import { isSubagentStart } from '../../../shared/utils/rowKinds.js';
import { HISTORY_PAGE } from '@shared/config/historyPage.js';
import { getApiBase } from '../config/api';
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js';
import { emitAck, watchAck, connectionLostWords } from '../utils/socketAck.js';
import { createTransportMachine } from '../../../shared/lifecycle/transportMachine.js';
import { createSessionViewMachine } from '../../../shared/lifecycle/sessionViewMachine.js';
import { newClientMessageId, isOwnPromptEcho } from '../utils/ownMessage.js';

// Debug flag for socket pool verbose logging
// Set to true during development to see pool state logs
const SOCKET_POOL_DEBUG = false;

// ============================================================================
// MODULE-LEVEL SINGLETON SOCKET POOL
// ============================================================================
// Socket pool is a singleton to survive React StrictMode's unmount/remount.
// StrictMode creates TWO component instances (mount, unmount, mount again),
// and useRef would create separate Maps for each instance. By using a module-
// level Map, all hook instances share the same socket pool, preventing
// duplicate socket connections during development.

// Socket pool: Map<serverUrl, { socket, status, rooms, error, serverId }>
const globalSocketPool = new Map();

// A send to a session that ended while the page was disconnected (said; the text stays in the box)
export const NOT_SENT_STOPPED = 'Not sent: the session has stopped. Your message is still in the box.';

// The rooms the server has SAID this page is in (see ROOM MEMBERSHIP in the hook)
const globalJoinedRooms = new Set();
// Each freed claim said aloud (claim id + project name): two servers on one
// machine report the same one.
const heardFreed = new Set();

// Track cleanup timeout to prevent StrictMode cleanup race
let globalCleanupTimeout = null;

// Track number of active hook instances (for cleanup logic)
let activeHookInstances = 0;

// HMR (Hot Module Replacement) cleanup
// When Vite/webpack replaces this module during development, clean up orphaned sockets
// to prevent duplicate connections from the old module instance
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    logger.log(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      '🔥 HMR dispose: cleaning up socket pool'
    );
    globalSocketPool.forEach((entry, serverUrl) => {
      if (entry.socket) {
        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          `HMR: disconnecting socket for ${serverUrl}`
        );
        releaseSocket(entry.socket);
      }
    });
    globalSocketPool.clear();
    globalJoinedRooms.clear();
    activeHookInstances = 0;
    if (globalCleanupTimeout) {
      clearTimeout(globalCleanupTimeout);
      globalCleanupTimeout = null;
    }
  });
}

/**
 * Check if a message qualifies as a "reply" for session list sorting.
 * Only "done enough" messages trigger timestamp updates and reordering.
 *
 * Qualifying ("done enough"):
 * - SESSION:session_result (session complete message)
 * - Any message with SUMMARY heading (# BRIEF SUMMARY:, ## SUMMARY, # SUMMARY)
 *
 * NOT Qualifying:
 * - ASSISTANT:assistant_text (regular Claude replies) - NO LONGER triggers reorder
 * - TOOL:* (tool calls/results)
 * - SUBAGENT:* (sub-agent work)
 * - ASSISTANT:thinking (extended thinking)
 * - SYSTEM:* (notifications, errors)
 * - Other SESSION types (compact_summary, todo, etc.)
 *
 * @param {Object} message - Normalized message object
 * @returns {boolean} True if message should trigger lastReplyTimestamp update
 */
const isQualifyingReply = (message) => {
  // Use shared isDoneEnoughMessage helper for consistent behavior
  return isDoneEnoughMessage(message);
};

/**
 * Split a composite project key ("serverId:projectId") into { serverId, rawProjectId }.
 * A bare key (no colon) has no serverId and is itself the raw project id. Matches the
 * historical inline idiom `key.includes(':') ? key.split(':')[1] : key` (raw ids never contain ':').
 */
const splitCompositeKey = (key) => {
  if (!key || !key.includes(':')) return { serverId: null, rawProjectId: key };
  const parts = key.split(':');
  return { serverId: parts[0], rawProjectId: parts[1] };
};

/**
 * Custom React hook for managing Claude Code CLI sessions via WebSocket
 *
 * Features:
 * - MULTI-SERVER: Socket pool with connections to multiple servers
 * - Auto-connect to WebSocket servers on-demand
 * - Start/stop/restart/join Claude Code CLI sessions
 * - Send input to running sessions
 * - Stream output events in real-time
 * - Route session operations to correct server based on project ownership
 * - Maintain connection state per server
 * - Handle reconnection automatically
 * - Announce messages at parse time for screen readers
 *
 * @param {string} serverUrl - Primary WebSocket server URL (default: getApiBase() from config)
 * @param {string|null} projectId - Current project ID (null for no project selected)
 * @param {Function} onMessageAnnounce - Callback to announce messages (receives: message object, announceMessage function, announce function)
 * @param {string|null} activeProjectId - The session on screen
 * @param {((compositeKey: string) => string|null)|null} serverOf - The server a
 *   project is on, from the page's own project list (AppWithSidebar). Without
 *   one, every project is on serverUrl (one server).
 * @returns {Object} Session management API
 */
// Where a history page sits in the session's history, as an answer
// says it: { start, older, older_counts }; null from a server that sends no pages.
const pageOf = (answer) => Number.isInteger(answer?.start) && Number.isInteger(answer?.older)
  ? { start: answer.start, older: answer.older, older_counts: answer.older_counts || null } : null;

export function useClaudeCodeSession(serverUrl = getApiBase(), projectId = null, onMessageAnnounce = null, activeProjectId = null, serverOf = null) {
  // ============================================================================
  // SOCKET POOL STATE (MULTI-SERVER SUPPORT)
  // ============================================================================

  // The socket pool is a module-level singleton, to survive React StrictMode's
  // unmount/remount behavior. See: globalSocketPool at module level

  // Local refs that point to the module-level globals
  // This pattern lets us use refs in callbacks (stable references) while
  // sharing state across component instances
  const socketPoolRef = useRef(globalSocketPool);
  const joinedRoomsRef = useRef(globalJoinedRooms);

  // WHICH SERVER A PROJECT IS ON is read from what the page shows, every time,
  // never from a side map that only a project's first join filled:
  // a join skipped (a project the user disconnected from), a connection
  // released (the server moving to another address) or the primary server
  // changing lost it while the rail still showed the session, and every send,
  // stop and rejoin then said "no connection to server" until a reload.
  const serverOfRef = useRef(serverOf);
  serverOfRef.current = serverOf;
  const serverUrlRef = useRef(serverUrl);
  serverUrlRef.current = serverUrl;
  const serverUrlOf = (compositeKey) =>
    (serverOfRef.current ? serverOfRef.current(compositeKey) : serverUrlRef.current) || null;

  // Track this hook instance lifecycle
  useEffect(() => {
    activeHookInstances++;
    logger.debug(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      `Hook instance mounted (total: ${activeHookInstances})`
    );

    return () => {
      activeHookInstances--;
      // Defensive check: instance count should never go negative
      // This would indicate an unmount without a corresponding mount
      if (activeHookInstances < 0) {
        logger.error(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          '⚠️ activeHookInstances went negative - possible unmount without mount, resetting to 0'
        );
        activeHookInstances = 0;
      } else {
        logger.debug(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          `Hook instance unmounted (remaining: ${activeHookInstances})`
        );
      }
    };
  }, []);

  // Aggregated server statuses for UI
  const [serverStatuses, setServerStatuses] = useState({});

  // Connection state (aggregated from all servers)
  const [isConnected, setIsConnected] = useState(false);
  const [connectionError, setConnectionError] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('disconnected'); // 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'disconnecting' | 'partial'
  const [socketReady, setSocketReady] = useState(false); // Track when at least one socket is ready

  // Track history loading state per project
  const isLoadingHistoryRef = useRef(new Set()); // Set of project IDs currently loading history
  // REPLAY REPLACES, NEVER APPENDS (2026-10-22, docs/research/020 H1). Every
  // join-project makes the server replay the whole buffered transcript; the
  // client used to APPEND it, so each reconnect added another full copy of every
  // live conversation (measured: 22 -> 33 -> 44 ... messages, never freed).
  // Counted per key, because one key can be joined twice in a row (on page load:
  // the direct join plus the rejoin when the connection comes up), and EACH join
  // brings its own full replay: the first replayed event after every join
  // REPLACES the transcript. A join with nothing to replay (the session has
  // ended) just ends at history-loaded and keeps what is shown.
  //   pendingJoins: key -> joins not yet answered by history-loaded
  //   replaceNext:  keys whose next replayed event starts a fresh copy
  const pendingJoinsRef = useRef(new Map());
  const replaceOnReplayRef = useRef(new Set());
  const markJoin = (compositeKey) => {
    pendingJoinsRef.current.set(compositeKey, (pendingJoinsRef.current.get(compositeKey) || 0) + 1);
    replaceOnReplayRef.current.add(compositeKey);
  };
  const historyLoadStartRef = useRef(new Map()); // compositeKey -> Date.now() for timing
  // EVERY JOIN BRINGS THE NEWEST PAGE OF MESSAGES (Brett, 2026-11-19). The
  // page joins every project, one at a time (loadQueue), and each join asks
  // for its session's newest page - so a session is ready before the
  // user visits it, and a rejoin replaces what is shown with the server's copy.
  // Joined, a session stays loaded for the page's life: visiting it asks for
  // nothing more; its room brings what is said live.
  // ROOM MEMBERSHIP (Brett, 2026-11-18: Disconnect, the page open overnight,
  // Reconnect, Stop, Resume - and nothing the server said reached the page
  // until a refresh). Two records, one job each:
  //   entry.rooms (per server)  the projects this page FOLLOWS: joined at every
  //                             'connect', and the only ones whose output it
  //                             takes. Disconnect stops following one.
  //   joinedRoomsRef            the rooms the server has SAID this page is in.
  //                             Set only by a join's answer; cleared by a
  //                             failed answer, a leave and a socket disconnect,
  //                             so a later join always really joins.
  // Reconnect used to mark a room joined before asking, and never undid it.
  const isFollowed = (compositeKey) =>
    !!socketPoolRef.current.get(serverUrlOf(compositeKey))?.rooms.has(compositeKey);

  // ONE JOIN AT A TIME (services/loadQueue.js, Brett 2026-11-17): every join
  // waits its turn - the session on screen first, then rail order - and the
  // next goes when the server answers this one (its ack, sent after the history,
  // success or failure). A join whose socket is down is passed over, keeping
  // its place; the socket's 'connect' asks again for all its rooms.
  // Only a followed project is joined. Resolves with the server's answer
  // (loadQueue.request); quiet: the caller says the outcome itself.
  const requestJoin = (compositeKey, { quiet = false } = {}) => {
    const socketOf = () => socketPoolRef.current.get(serverUrlOf(compositeKey))?.socket;
    if (!isFollowed(compositeKey)) return Promise.resolve({ ok: false, error: 'not followed here' });
    // A socket no longer trying (given up, or disconnected by hand) is not queued
    // for at all: its Connect brings 'connect', which asks again.
    const socket = socketOf();
    if (socket && !socket.connected && socket.active === false) {
      return Promise.resolve({ ok: false, error: connectionLostWords(serverUrlOf(compositeKey)) });
    }
    return loadQueue.request(compositeKey, { quiet, ready: () => !!socketOf()?.connected }, () => {
      isLoadingHistoryRef.current.add(compositeKey);
      historyLoadStartRef.current.set(compositeKey, Date.now());
      markJoin(compositeKey);   // the replay replaces what is shown
      socketOf().emit('join-project', { project_id: splitCompositeKey(compositeKey).rawProjectId, with_history: true }, (answer) => {
        const error = answer?.success === false ? (answer.error || 'the server could not join it') : null;
        // In the room only when the server says so, and only while still followed
        // (a leave sent after this join took the page out again).
        if (error || !isFollowed(compositeKey)) joinedRoomsRef.current.delete(compositeKey);
        else joinedRoomsRef.current.add(compositeKey);
        loadQueue.finish(compositeKey, error ? { error } : { answer });
      });
    });
  };

  // THE NEXT OLDER PAGE OF A SESSION'S HISTORY, put above what is shown.
  // Resolves true once it is in (or the list it was for has been replaced
  // meanwhile - nothing to say), false when it could not be had - including a
  // connection that drops before the answer: emitWithAck is rejected by the
  // disconnect itself, so the ask ends there and can go again once rejoined.
  const loadOlderHistory = (compositeKey) => {
    const page = projectStatesRef.current?.[compositeKey]?.history_page;
    const socket = socketPoolRef.current.get(serverUrlOf(compositeKey))?.socket;
    if (!page || page.older === 0 || !socket?.connected) return Promise.resolve(false);
    return socket.emitWithAck('get-history', { project_id: splitCompositeKey(compositeKey).rawProjectId, before: page.start, limit: HISTORY_PAGE }).then((answer) => {
      if (!answer?.success || !Array.isArray(answer.events)) return false;
      const older = answer.events.flatMap(event => messagesOfEvent(event) || []);
      // A running sub-agent's launch comes ahead of the newest page when it is
      // further back than the page reaches (clarity-server/lib/historyCap.js).
      // Its own page brings it again: that copy, in its place, takes over - the
      // event shown ahead goes, all of it.
      const arrived = new Set(older.filter(isSubagentStart).map(m => m.metadata?.tool_id));
      setProjectStates(prev => {
        const state = prev[compositeKey];
        if (state?.history_page?.start !== page.start) return prev;
        const eventOf = (m) => m.metadata?.parent_id ?? m.id;
        const ahead = new Set(state.messages.filter(m => isSubagentStart(m) && arrived.has(m.metadata?.tool_id)).map(eventOf));
        const shown = state.messages.filter(m => !ahead.has(eventOf(m)));
        return { ...prev, [compositeKey]: { ...state, messages: keepRecent([...older, ...shown]), history_page: pageOf(answer) } };
      });
      return true;
    }, () => false);
  };

  // Track which project is currently active/visible (to skip hasUnreadResponse for active session)
  const activeProjectIdRef = useRef(activeProjectId);
  useEffect(() => {
    activeProjectIdRef.current = activeProjectId;
  }, [activeProjectId]);

  // Per-project state (MULTI-PROJECT SUPPORT)
  const [projectStates, setProjectStates] = useState({}); // {projectId: {messages, status, session, ...}}

  // Derive current project's state from projectStates
  const getEmptyProjectState = () => ({
    currentSession: null,
    sessionStatus: 'idle',
    messages: [],
    sessionError: null,
    currentWorkingDir: null,
    isReconnecting: false,
    canResume: false,
    isDisconnected: false,  // Per-project disconnected state (session running but user wants UI disconnected)
    isCompacting: false,    // True when conversation is being compacted (manual or auto)
    usage: null,            // Context use { used, size, at } for the status bar
    background_agents: 0,    // Sub-agents still running after the turn's result (2026-11-11)
    status_known: false,     // The session's own answer is in; until then the rail goes by the project list
    isWorking: false,       // True when Claude is actively working (between session_init and done-enough message)
    lastReplyTimestamp: null,  // ISO timestamp of last qualifying Claude reply (for session list sorting)
    hasUnreadResponse: false,  // True when a "done enough" message arrived but user hasn't viewed session yet
    isDeleting: false,      // True when project deletion is in progress (set by AppWithSidebar)
    deleteError: null,       // Error message if delete failed (set by AppWithSidebar)
    // Where the oldest shown message sits in the session's history on the
    // server, { start, older, older_counts } (older_counts: the rows
    // before it, by kind); null: what is shown is not a page of it.
    history_page: null
  });

  const currentState = projectId ? (projectStates[projectId] || getEmptyProjectState()) : getEmptyProjectState();

  // The current project's fields, by name
  const currentSession = currentState.currentSession;
  const sessionStatus = currentState.sessionStatus;
  const messages = currentState.messages;
  const sessionError = currentState.sessionError;
  const currentWorkingDir = currentState.currentWorkingDir;
  const isReconnecting = currentState.isReconnecting;
  const canResume = currentState.canResume;
  const isCompacting = currentState.isCompacting;

  // ---------------------------------------------------------------------------
  // Clone-setter factory: every per-project field setter below used to be the
  // same hand-rolled "clone projectStates, merge ONE field into the target
  // project" wrapper. setProjectField is the single implementation; the named
  // setters keep their original signatures (plus the ref-mirroring / logging
  // some of them add). Accepts an updater function (receives the field's
  // current value) or a plain value.
  // ---------------------------------------------------------------------------
  const setProjectField = useCallback((field, valueOrUpdater, targetProjectId = null) => {
    const targetId = targetProjectId || projectId;
    if (!targetId) return;
    setProjectStates(prev => {
      const prevState = prev[targetId] || getEmptyProjectState();
      return {
        ...prev,
        [targetId]: {
          ...prevState,
          [field]: typeof valueOrUpdater === 'function' ? valueOrUpdater(prevState[field]) : valueOrUpdater
        }
      };
    });
  }, [projectId]);

  // Helper to set messages for a specific project (or current if not specified).
  // Every write keeps only the newest MESSAGE_LIMIT (020 M6).
  // A list set WHOLE (not updated) is not a page of the server's history: where
  // one sat is forgotten with it - the join's first page says it again.
  const setMessages = useCallback((updater, targetProjectId = null) => {
    if (typeof updater !== 'function') setProjectField('history_page', null, targetProjectId);
    setProjectField('messages', (prev) => keepRecent(typeof updater === 'function' ? updater(prev) : updater), targetProjectId);
  }, [setProjectField]);

  // ---------------------------------------------------------------------------
  // PER-PROJECT SESSION-VIEW MACHINES (docs/research/011 §3.4, round 3,
  // 2026-07-15). ONE machine per project slot is the SINGLE writer of
  // sessionStatus — the ~20 scattered `setSessionStatus(...)` writes became
  // machine events, so an illegal transition (late/duplicate terminal event,
  // double-start) is dropped and logged instead of silently clobbering state.
  // The Claude sidebar consumes the machine states verbatim
  // (idle|starting|active|stopping|restarting|error), so no projection map is
  // needed. Machines live in a ref: busy guards read them LIVE by
  // construction — the 010 F-1 projectStatesRef workaround is now structural.
  // ---------------------------------------------------------------------------
  const sessionMachinesRef = useRef(new Map()); // compositeKey -> machine

  const getSessionMachine = useCallback((compositeKey) => {
    let machine = sessionMachinesRef.current.get(compositeKey);
    if (!machine) {
      machine = createSessionViewMachine({
        name: `claude-view:${compositeKey}`,
        onIllegal: (name, state, event) => logger.debug(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.machine',
          `Ignored illegal lifecycle event ${event} in state ${state}`,
          { machine: name }
        )
      });
      sessionMachinesRef.current.set(compositeKey, machine);
    }
    return machine;
  }, []);

  /**
   * Fire a lifecycle event at a project's machine and mirror the resulting
   * state into projectStates[key].sessionStatus (the React render mirror).
   * Illegal events change nothing — the machine logs them.
   */
  const sendSessionEvent = useCallback((compositeKey, event, ctx) => {
    if (!compositeKey) return null;
    const machine = getSessionMachine(compositeKey);
    const legal = machine.can(event, ctx);
    const next = machine.send(event, ctx);
    if (legal) {
      // Project the machine state into the sidebar's pinned fields ATOMICALLY.
      // 'disconnected' is the ONE state that reads as a PAIR: the Claude sidebar
      // shows a user-disconnected session as sessionStatus 'active' + the derived
      // isDisconnected flag (byte-identical to the pre-machine shape its consumers
      // read). isDisconnected is now DERIVED from the machine here — the standalone
      // setIsDisconnected writer is retired, so the machine is the ONE source of
      // disconnect truth (no parallel flag).
      const disconnected = next === 'disconnected';
      setProjectStates(prev => {
        const prevState = prev[compositeKey] || getEmptyProjectState();
        return {
          ...prev,
          [compositeKey]: {
            ...prevState,
            sessionStatus: disconnected ? 'active' : next,
            isDisconnected: disconnected
          }
        };
      });
    }
    return next;
  }, [getSessionMachine]);

  // Helper to set current session for a specific project (or current if not specified)
  const setCurrentSession = useCallback((session, targetProjectId = null) =>
    setProjectField('currentSession', session, targetProjectId), [setProjectField]);

  // Helper to set session error for current project
  const setSessionError = useCallback((error, targetProjectId = null) =>
    setProjectField('sessionError', error, targetProjectId), [setProjectField]);

  // Helper to merge arbitrary properties into a project's state
  // Used by AppWithSidebar for isDeleting/deleteError during project deletion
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

  // Helper to set current working dir for current project or target project
  const setCurrentWorkingDir = useCallback((workingDir, targetProjectId = null) =>
    setProjectField('currentWorkingDir', workingDir, targetProjectId), [setProjectField]);

  // Helper to set canResume for current project or target project
  const setCanResume = useCallback((value, targetProjectId = null) =>
    setProjectField('canResume', value, targetProjectId), [setProjectField]);

  // Helper to set isReconnecting for current project
  const setIsReconnecting = useCallback((value, targetProjectId = null) =>
    setProjectField('isReconnecting', value, targetProjectId), [setProjectField]);

  // NOTE: isDisconnected is no longer written by a standalone setter. It is a
  // pure DERIVATION of the session-view machine's 'disconnected' state, written
  // atomically alongside sessionStatus in sendSessionEvent (2026-07-16). The
  // machine is the ONE source of disconnect truth; disconnect/reconnect drive
  // it via the DISCONNECT / RECONNECT events.

  // Helper to set isCompacting for a specific project (or current if not specified)
  // IMPORTANT: Updates both state (for React renders) AND ref (for socket event handlers)
  // The ref is needed because socket handlers capture projectStates at closure creation time
  const setIsCompacting = useCallback((value, targetProjectId = null) => {
    const targetId = targetProjectId || projectId;
    if (!targetId) return;
    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.compacting',
      `Setting isCompacting=${value} for project ${targetId}`
    );
    // Update ref first (synchronous, always current for event handlers)
    isCompactingRef.current.set(targetId, value);
    // Then update state (triggers re-render for UI)
    setProjectField('isCompacting', value, targetProjectId);
  }, [projectId, setProjectField]);

  // Helper to set isWorking for a specific project (or current if not specified)
  // IMPORTANT: Updates both state (for React renders) AND ref (for socket event handlers)
  // The ref is needed because socket handlers capture projectStates at closure creation time
  const setIsWorking = useCallback((value, targetProjectId = null) => {
    const targetId = targetProjectId || projectId;
    if (!targetId) return;
    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.working',
      `Setting isWorking=${value} for project ${targetId}`
    );
    // Update ref first (synchronous, always current for event handlers)
    isWorkingRef.current.set(targetId, value);
    // Then update state (triggers re-render for UI)
    setProjectField('isWorking', value, targetProjectId);
  }, [projectId, setProjectField]);

  // TOMBSTONE: the Claude family has NO token-level streaming (the streaming_start/
  // delta producer was retired with the API-key chat). setStreamingMessageId/
  // setStreamingContent were removed first (zero callers), then the permanently-null
  // streamingMessageId/streamingContent fields were dropped from the project state
  // and the hook contract (2026-07). Streaming state is an ACP-family concern —
  // see useUnifiedSession; SessionUI defaults these props for the Claude path.

  // Helper function to deduplicate messages (removes duplicate assistant messages before session_result)
  // THE HISTORY PAGE A START OR JOIN ANSWER CARRIES REPLACES what is
  // shown - each event made into messages as when it comes on its own - and
  // where it sits is kept, for the older pages. Returns the messages shown.
  const showHistoryPage = (compositeKey, answer) => {
    const shown = deduplicateMessages((answer.history || []).flatMap(event => messagesOfEvent(event) || []));
    setMessages(shown, compositeKey);
    setProjectField('history_page', pageOf(answer), compositeKey);
    return shown;
  };

  const deduplicateMessages = useCallback((messages) => {
    const deduplicated = [];

    for (let i = 0; i < messages.length; i++) {
      const currentMsg = messages[i];
      const nextMsg = messages[i + 1];

      // Check if current is text/assistant and next is session_result with same content
      if (currentMsg && nextMsg &&
          (currentMsg.type === 'text' || currentMsg.type === 'assistant') &&
          nextMsg.type === 'session_result' &&
          nextMsg.metadata?.is_final_result) {

        // Compare text content (normalize whitespace for comparison)
        const currentText = (currentMsg.text_content || '').trim();
        const nextText = (nextMsg.text_content || '').trim();

        if (currentText && nextText && currentText === nextText) {
          logger.log(
            LOG_CATEGORIES.MESSAGE_PIPELINE,
            'message_pipeline.deduplication',
            '🔄 Deduplicating history: Skipping duplicate assistant message before session_result'
          );
          // Skip current message (duplicate assistant), next iteration will add session_result
          continue;
        }
      }

      deduplicated.push(currentMsg);
    }

    return deduplicated;
  }, []);

  // Refs for values that need to be current in socket event handlers
  // These prevent stale closures when values change after handlers are wired
  const projectIdRef = useRef(projectId);
  const currentSessionRef = useRef(currentSession);
  const currentWorkingDirRef = useRef(currentWorkingDir);
  const projectStatesRef = useRef(projectStates);

  // Keep refs in sync with their values
  useEffect(() => { projectIdRef.current = projectId; }, [projectId]);
  useEffect(() => { currentSessionRef.current = currentSession; }, [currentSession]);
  useEffect(() => { currentWorkingDirRef.current = currentWorkingDir; }, [currentWorkingDir]);
  useEffect(() => { projectStatesRef.current = projectStates; }, [projectStates]);


  // Helper functions for project-specific storage keys
  const getSessionStorageKey = (key, targetProjectId = null) => `${key}_${targetProjectId || projectId}`;
  const getLocalStorageKey = (key, targetProjectId = null) => `${key}_${targetProjectId || projectId}`;

  // ============================================================================
  // SOCKET POOL HELPER FUNCTIONS (MULTI-SERVER SUPPORT)
  // ============================================================================

  /**
   * Log current socket pool state for debugging
   */
  const logPoolState = useCallback(() => {
    if (!SOCKET_POOL_DEBUG) return;

    const poolState = Array.from(socketPoolRef.current.entries()).map(([url, entry]) => ({
      url,
      status: entry.status,
      rooms: Array.from(entry.rooms || []),
      connected: entry.socket?.connected
    }));

    logger.log(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      '🔌 Socket pool state',
      { servers: poolState }
    );
  }, []);

  /**
   * Update aggregated connection status from all sockets
   */
  const updateAggregatedStatus = useCallback(() => {
    const statuses = Object.values(serverStatuses);

    if (statuses.length === 0) {
      setIsConnected(false);
      setConnectionStatus('disconnected');
      return;
    }

    const allConnected = statuses.every(s => s.status === 'connected');
    const anyConnected = statuses.some(s => s.status === 'connected');
    const anyConnecting = statuses.some(s => s.status === 'connecting');

    setIsConnected(anyConnected);

    if (allConnected) {
      setConnectionStatus('connected');
    } else if (anyConnecting) {
      setConnectionStatus('connecting');
    } else if (anyConnected) {
      setConnectionStatus('partial');
    } else {
      setConnectionStatus('disconnected');
    }
  }, [serverStatuses]);

  // Update aggregated status when serverStatuses changes
  useEffect(() => {
    updateAggregatedStatus();
  }, [serverStatuses, updateAggregatedStatus]);

  /**
   * Get the socket for a specific project
   * @param {string} compositeKey - Composite key (serverId:projectId or just projectId for single-server)
   * @returns {{ socket: Socket, serverUrl: string } | null}
   */
  const getSocketForProject = useCallback((compositeKey) => {
    // compositeKey is the project identity (serverId:projectId or just projectId for single-server)
    if (!compositeKey) {
      logger.error(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '❌ getSocketForProject called without compositeKey'
      );
      return null;
    }

    const targetServerUrl = serverUrlOf(compositeKey);

    if (!targetServerUrl) {
      logger.error(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '❌ No server known for project',
        { compositeKey }
      );
      return null;
    }

    const entry = socketPoolRef.current.get(targetServerUrl);

    if (!entry || !entry.socket) {
      logger.error(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '❌ No socket for server',
        { compositeKey, serverUrl: targetServerUrl }
      );
      return null;
    }

    // Return null if socket not connected instead of returning dead socket
    if (!entry.socket.connected) {
      logger.warn(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '⚠️ Socket not connected - returning null to prevent operations on dead socket',
        { compositeKey, serverUrl: targetServerUrl, status: entry.status }
      );
      return null;
    }

    return { socket: entry.socket, serverUrl: targetServerUrl, connected: true };
  }, []);

  /**
   * REACH A PROJECT: THE ONE WAY EVERY SESSION OPERATION GETS TO ITS SESSION
   *. The server is the one the page shows the project on (serverUrlOf);
   * a connection that is missing is made, one that is down is dialled now; the
   * project is followed again and its room joined when the page is not in it,
   * waiting for the server's answer. Only then does the operation go - so the
   * reply comes to this page, and nothing ever needs a reload.
   * A slot the user disconnected from comes back here too: joined, it is the
   * session the server runs now, or - ended while the page was away - stopped.
   * @returns {Promise<{success: true, socket, serverUrl: string,
   *   rejoined: {running: boolean, session_id: string|null}|null}
   *   | {success: false, error: string|null}>} rejoined: what the join found,
   *   for a slot that was disconnected. error null: no server shows the project.
   */
  const reachProject = async (compositeKey, { quiet = false } = {}) => {
    const url = serverUrlOf(compositeKey);
    if (!url) return { success: false, error: null };
    const had = socketPoolRef.current.get(url);
    if (!had) ensureConnection(url);
    else if (!had.socket.connected && had.status !== 'connecting') connectServer(url);
    const entry = socketPoolRef.current.get(url);
    entry.rooms.add(compositeKey);
    if (!entry.serverId) entry.serverId = splitCompositeKey(compositeKey).serverId;
    const machine = getSessionMachine(compositeKey);
    const wasDisconnected = machine.state === 'disconnected';
    let joinAnswer = null;
    if (!joinedRoomsRef.current.has(compositeKey)) {
      const answer = await requestJoin(compositeKey, { quiet });
      if (!answer.ok) {
        // Not joined: a disconnected slot stays as it was - disconnected, and not followed.
        if (machine.state === 'disconnected') entry.rooms.delete(compositeKey);
        return { success: false, error: answer.error || connectionLostWords(url) };
      }
      joinAnswer = answer.answer;
    }
    // Joined, still 'disconnected': no session runs - it ended while the page was away.
    if (machine.state === 'disconnected') {
      sendSessionEvent(compositeKey, 'SESSION_ENDED');
      setCurrentSession(null, compositeKey);
    }
    const running = machine.state !== 'idle';
    return {
      success: true,
      socket: socketPoolRef.current.get(url).socket,
      serverUrl: url,
      rejoined: wasDisconnected ? { running, session_id: running ? (joinAnswer?.session_id || null) : null } : null
    };
  };

  /**
   * Shared session-op preamble (start/stop/restart/join/reconnect/interrupt/
   * clear history/sendInput): null-key guard → composite state key + raw server
   * project id → the op's own guard (`beforeSocket`, run first; return an error
   * string to abort) → reachProject. Error words by op: `op` (gerund → "No
   * project specified for <op>"), `nullLogOp` (+`nullLogExtra` / `onNullKey`
   * override) for the null-key log, `noSocketLabel` ("Cannot <label> - no
   * connection to server for project: <key>" when no server shows the project),
   * `notReached` (words for a connection or join that failed), and
   * `setErrorOnNoSocket` (put either on the session's error banner).
   * @returns {Promise<{ok:true, inputKey, rawProjectId, compositeKey, socket, serverUrl, rejoined} | {ok:false, error}>}
   */
  const resolveSessionTarget = useCallback(async (targetProjectId, serverId, {
    op,
    nullLogOp = null,
    nullLogExtra = null,
    onNullKey = null,
    beforeSocket = null,
    noSocketLabel,
    notReached = (reason) => reason,
    setErrorOnNoSocket = true,
    quiet = false,
  } = {}) => {
    // targetProjectId may be a composite key (serverId:projectId) or raw projectId
    const inputKey = targetProjectId || projectId;

    // Guard against null inputKey - can't run a session op without knowing which project
    if (!inputKey) {
      const error = `No project specified for ${op}`;
      if (onNullKey) {
        onNullKey(error);
      } else if (nullLogOp) {
        logger.error(LOG_CATEGORIES.SESSION_LIFECYCLE, nullLogOp, error, {
          targetProjectId,
          hookProjectId: projectId,
          serverId,
          ...(nullLogExtra || {}),
          hint: 'Caller must pass projectId when using shared hook (projectId=null)'
        });
      }
      return { ok: false, error };
    }

    // Extract raw project_id from composite key (for server API)
    // Composite key format: "serverId:projectId" - server only knows projectId
    const { rawProjectId } = splitCompositeKey(inputKey);

    // Use composite key for internal state access (inputKey is already composite or will be built)
    const compositeKey = inputKey.includes(':') ? inputKey : (serverId ? `${serverId}:${inputKey}` : inputKey);

    // Site-specific guard (e.g. "is there a session to stop?")
    if (beforeSocket) {
      const guardError = beforeSocket({ inputKey, rawProjectId, compositeKey });
      if (guardError) return { ok: false, error: guardError };
    }

    const reached = await reachProject(compositeKey, { quiet });
    if (!reached.success) {
      const error = reached.error === null
        ? `Cannot ${noSocketLabel} - no connection to server for project: ${compositeKey}`
        : notReached(reached.error);
      logger.error(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool', error, { compositeKey });
      if (setErrorOnNoSocket) setSessionError(error, compositeKey);
      return { ok: false, error };
    }

    const { socket, serverUrl: targetServerUrl, rejoined } = reached;
    return { ok: true, inputKey, rawProjectId, compositeKey, socket, serverUrl: targetServerUrl, rejoined };
  }, [projectId, setSessionError]);

  /**
   * Shared ack wait for session-op emits (utils/socketAck.js). A slow answer is
   * never a failure: the request waits for it however long it takes, and the
   * user is told once that it is still coming (only for requests the user made:
   * `notice`). The failure is the socket disconnecting before the answer: then
   * warn (`warnCategory`/`warnOp`), fire a lifecycle `errorEvent` at the
   * project's machine, run `cleanup`, and resolve {success:false, error} with
   * the connection-lost words - but only if the project is still in
   * `pendingStatus` (null = act unconditionally). The socket's own disconnect
   * handler has already moved the machines and reported the lost connection.
   * Returns settle(), called in the emit's ack callback.
   */
  const watchSessionAck = useCallback(({
    socket,
    serverUrl,
    resolve,
    compositeKey,
    pendingStatus = null,
    warnCategory = LOG_CATEGORIES.SESSION_LIFECYCLE,
    warnOp,
    notice = true,
    errorEvent = null,
    cleanup = null,
  }) => watchAck(socket, {
    noticeFor: notice ? serverUrl : null,
    onLost: (reason) => {
      const error = connectionLostWords(serverUrl, reason);
      if (pendingStatus && compositeKey && getSessionMachine(compositeKey).state !== pendingStatus) {
        resolve({ success: false, error });
        return;
      }
      logger.warn(warnCategory, warnOp, 'Connection lost before the server answered', { compositeKey, reason });
      if (errorEvent) sendSessionEvent(compositeKey, errorEvent);
      if (cleanup) cleanup();
      resolve({ success: false, error });
    }
  }), [sendSessionEvent, getSessionMachine]);

  /**
   * Rejoin all rooms for a specific server after reconnection.
   * Also validates that any 'active' sessions still exist on the server.
   * @param {string} targetServerUrl - Server URL to rejoin rooms for
   * @param {Socket} socket - Socket instance to use
   */
  const rejoinRoomsForServer = useCallback((targetServerUrl, socket) => {
    const entry = socketPoolRef.current.get(targetServerUrl);
    if (!entry || !entry.rooms.size) return;

    logger.info(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      '🔄 Rejoining rooms after reconnect',
      { serverUrl: targetServerUrl, count: entry.rooms.size, rooms: Array.from(entry.rooms) }
    );

    entry.rooms.forEach(compositeKey => {
      // Extract raw project_id for backend communication (format: "serverId:projectId" or just "projectId")
      const { rawProjectId } = splitCompositeKey(compositeKey);

      requestJoin(compositeKey);
      logger.log(
        LOG_CATEGORIES.CONNECTION,
        'connection.room_management',
        `🔄 Rejoined room: project-${rawProjectId} on server ${targetServerUrl} (key: ${compositeKey})`
      );

      // Clear any connection-related errors on successful reconnect
      // This handles idle sessions that had errors from the disconnect
      setProjectStates(prev => {
        const currentState = prev[compositeKey];
        if (currentState?.sessionError) {
          logger.log(
            LOG_CATEGORIES.CONNECTION,
            'connection.error_cleared',
            `🧹 Cleared error on reconnect for ${compositeKey}`
          );
          return {
            ...prev,
            [compositeKey]: {
              ...currentState,
              sessionError: null
            }
          };
        }
        return prev;
      });

      // CRITICAL: Validate session after reconnect to detect server restart
      // If frontend thinks session is active but server has no session, reset state
      // Status read LIVE from the project's lifecycle machine (011 round 3)
      const projectState = projectStatesRef.current[compositeKey];
      const machineState = getSessionMachine(compositeKey).state;
      if (projectState && (machineState === 'active' || machineState === 'starting')) {
        const sessionId = projectState.currentSession?.session_id;

        logger.info(
          LOG_CATEGORIES.CONNECTION,
          'connection.session_validation',
          '🔍 Validating session after reconnect',
          { compositeKey, rawProjectId, session_id: sessionId, sessionStatus: machineState }
        );

        // Helper to reset session state to idle. The status flip goes through
        // the machine (SESSION_ENDED: the server told us the session is gone).
        const resetToIdle = () => {
          sendSessionEvent(compositeKey, 'SESSION_ENDED');
          setProjectStates(prev => ({
            ...prev,
            [compositeKey]: {
              ...(prev[compositeKey] || getEmptyProjectState()),
              currentSession: null,
              canResume: false,
              sessionError: null
            }
          }));
        };

        // No clock here: a slow answer is not a stale session. emitAck waits for
        // the answer and rejects only when the socket is not (or no longer)
        // connected - see the .catch below.
        emitAck(socket, 'validate-session', { project_id: rawProjectId, session_id: sessionId })
          .then(response => {
            if (response.success && !response.valid) {
              logger.warn(
                LOG_CATEGORIES.SESSION_LIFECYCLE,
                'session_lifecycle.stale_session',
                '⚠️ Session no longer exists on server (server may have restarted)',
                { compositeKey, rawProjectId, session_id: sessionId }
              );
              resetToIdle();
            } else if (response.success && response.valid) {
              logger.log(
                LOG_CATEGORIES.CONNECTION,
                'connection.session_validation',
                '✅ Session still valid on server',
                { compositeKey, rawProjectId, session_id: response.session_id, is_active: response.is_active }
              );
              // Note: Error already cleared above when rejoining room
            }
          })
          .catch(error => {
            // A rejection means the socket was not connected, or dropped before
            // the answer came. That must NEVER end the session: it says nothing
            // about whether the SERVER still has it - only that we couldn't ask
            // right now. Treating it as "stale" ran resetToIdle() -> SESSION_ENDED
            // and cleared currentSession for every live project, i.e. a
            // reconnect wiped the user's sessions. The next reconnect asks again.
            // Governing rule: never infer a session is dead from our own transport.
            logger.warn(
              LOG_CATEGORIES.CONNECTION,
              'connection.session_validation',
              '⏸️ Could not validate - socket not connected; leaving session state untouched',
              { compositeKey, rawProjectId, error: error.message }
            );
          });
      }
    });
  }, []); // No deps needed - uses refs for current values

  /**
   * Ensure a socket connection exists for the given server URL.
   * Creates new connection if needed, reuses existing if available.
   * @param {string} targetServerUrl - Server URL to connect to
   * @returns {Socket} The socket instance for this server
   */
  const ensureConnection = useCallback((targetServerUrl) => {
    // Check if we already have a socket in the pool
    if (socketPoolRef.current.has(targetServerUrl)) {
      const entry = socketPoolRef.current.get(targetServerUrl);

      // Socket connected - reuse it
      if (entry.socket && entry.socket.connected) {
        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          'Reusing existing connection',
          { serverUrl: targetServerUrl }
        );
        return entry.socket;
      }

      // Socket exists and is connecting - wait for it (don't create a duplicate)
      if (entry.socket && entry.status === 'connecting') {
        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          'Socket already connecting - reusing pending connection',
          { serverUrl: targetServerUrl }
        );
        return entry.socket;
      }

      // Socket exists but is disconnected - try to reconnect
      if (entry.socket && !entry.socket.connected) {
        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          'Socket disconnected, attempting reconnect',
          { serverUrl: targetServerUrl }
        );
        entry.machine.send('CONNECT'); // → connecting
        entry.socket.connect();
        return entry.socket;
      }
    }

    logger.info(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      '🔌 Creating new socket connection',
      { serverUrl: targetServerUrl }
    );

    // Create new socket. Reconnection is BOUNDED to prevent a multi-server reconnect storm:
    // the client fans out to every server in its (never-pruned) localStorage list, and dead or
    // stale entries used to retry FOREVER every ~10s — multiplied by every open client — which
    // piled connections onto live servers and wedged their event loop (incident 2026-07-05).
    // Now: cap attempts, back off further, then (in the reconnect_failed handler below) pause a
    // truly-dead server and re-probe it slowly, so a server that comes back still recovers on its
    // own without hammering.
    // Connection tuning lives in services/socketConnection.js (SOCKET_OPTIONS) so
    // every session family connects identically. It used to be declared here AND
    // in useUnifiedSession with DIFFERENT values — and because socket.io caches
    // one Manager per host (not per namespace), whichever family connected first
    // silently imposed its retry budget on the other.
    // createSocket also presents this server's access key (config/serverKeys.js).
    const socket = createSocket(targetServerUrl, '');

    // TRANSPORT MACHINE (011 §3.4 round 3, 2026-07-15): the SINGLE home for
    // this connection's status — the scattered `entry.status = ...` writes
    // became machine events; `entry.status` is a read-only projection.
    const transportMachine = createTransportMachine({
      name: `transport:${targetServerUrl}`,
      onIllegal: (name, state, event) => logger.debug(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        `Ignored illegal transport event ${event} in state ${state}`,
        { machine: name }
      )
    });
    transportMachine.send('CONNECT'); // → connecting

    // CRITICAL: Store in pool FIRST before wiring handlers
    // This prevents race condition where 'connect' handler tries to access non-existent entry
    socketPoolRef.current.set(targetServerUrl, {
      socket,
      machine: transportMachine,
      get status() { return transportMachine.state; },
      rooms: new Set(),
      error: null,
      serverId: null  // Set by joinProjectRoom - used to build composite keys in event handlers
    });

    // Wire up all event handlers AFTER pool entry exists
    wireSocketEventHandlers(socket, targetServerUrl);

    // Update status state
    setServerStatuses(prev => ({
      ...prev,
      [targetServerUrl]: { status: 'connecting', error: null }
    }));

    logPoolState();

    return socket;
  }, [logPoolState]);
  // Note: wireSocketEventHandlers intentionally omitted - it's defined after this
  // useCallback and is called synchronously within ensureConnection, not stored

  // Per-server connection controls for the left-rail right-click menu (user-in-control design):
  // Connect = (re)start a bounded reconnection cycle for a stopped/disconnected server;
  // Disconnect = stop the socket (also halts an in-flight retry cycle — covers "Stop retries").
  // Both act on EVERY socket to the server, Claude and /unified alike
  // (services/socketConnection.js: reviveSockets / holdSockets).
  const connectServer = useCallback((serverUrl) => {
    const entry = socketPoolRef.current.get(serverUrl);
    if (entry && entry.socket) {
      entry.machine.send('CONNECT'); // → connecting
      entry.error = null;
      setServerStatuses(prev => ({ ...prev, [serverUrl]: { status: 'connecting', error: null } }));
    } else {
      ensureConnection(serverUrl); // no socket yet — create one
    }
    reviveSockets({ serverUrl, userAsked: true }); // a fresh attempt budget, both families
    return socketPoolRef.current.get(serverUrl)?.socket;
  }, [ensureConnection]);

  const disconnectServer = useCallback((serverUrl) => {
    // Its queued joins will not be answered: ended here, so nothing waits on them
    // (Connect asks again for its rooms on 'connect').
    loadQueue.abort((key) => serverUrlOf(key) === serverUrl);
    // Every socket to it halts auto-reconnect and stays closed until Connect ("Stop retries").
    holdSockets(serverUrl);
    const entry = socketPoolRef.current.get(serverUrl);
    if (entry && entry.socket) {
      // The socket's 'disconnect' handler usually ran synchronously above and
      // already moved the machine to disconnected — this send is then a
      // silent idempotent no-op (pinned pre-machine ordering preserved).
      entry.machine.send('DISCONNECT');
      entry.error = null;
      setServerStatuses(prev => ({ ...prev, [serverUrl]: { status: 'disconnected', error: null } }));
    }
  }, []);

  /**
   * RELEASE A SERVER'S CONNECTION (a server removed, moved to another address,
   * no longer the primary). Released, its socket's own 'disconnect' never runs
   * (releaseSocket drops the handlers first), so what that handler would undo
   * is undone here: its rooms are not joined any more - a later join really
   * joins - and their joins will not be answered.
   * @param {string} serverUrl
   */
  const releaseConnection = useCallback((serverUrl) => {
    const entry = socketPoolRef.current.get(serverUrl);
    if (!entry) return;
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'socket_pool.disconnect', 'Disconnecting socket', { serverUrl });
    socketPoolRef.current.delete(serverUrl);
    for (const key of entry.rooms) joinedRoomsRef.current.delete(key);
    loadQueue.abort((key) => entry.rooms.has(key));
    releaseSocket(entry.socket);   // manager subscription, handlers, connection (020 M4/M5)
    setServerStatuses(prev => {
      if (!(serverUrl in prev)) return prev;
      const next = { ...prev };
      delete next[serverUrl];
      return next;
    });
  }, []);

  /**
   * Wire up all socket event handlers for a given socket.
   * Extracted from the original useEffect to allow reuse across multiple sockets.
   * @param {Socket} socket - Socket.IO socket instance
   * @param {string} targetServerUrl - Server URL this socket is connected to
   */
  const wireSocketEventHandlers = useCallback((socket, targetServerUrl) => {
    // Helper to build composite key for projectStates lookups
    // Uses serverId from pool entry + raw project_id to create unique key
    // FIX: Handle case where input is already a composite key (from projectIdRef fallback)
    const buildCompositeKey = (inputProjectId) => {
      if (!inputProjectId) return inputProjectId;

      // If input is already a composite key, return as-is
      if (inputProjectId.includes(':')) {
        return inputProjectId;
      }

      // Otherwise, build composite key from serverId + rawProjectId
      const entry = socketPoolRef.current.get(targetServerUrl);
      const serverId = entry?.serverId;
      return serverId ? `${serverId}:${inputProjectId}` : inputProjectId;
    };

    // Connection event handlers
    socket.on('connect', async () => {
      logger.info(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '✅ SOCKET CONNECTED',
        { serverUrl: targetServerUrl, socketId: socket.id }
      );

      // What this machine can run is not a constant, and this fires on RECONNECT
      // too — which usually means that server just restarted, i.e. exactly when a
      // newly installed agent would appear. See services/agents.js.
      revalidateServerCapabilities(targetServerUrl);

      // Update pool entry
      const entry = socketPoolRef.current.get(targetServerUrl);

      // FIX P2-3: Guard against double connect processing
      // If status is already 'connected', skip to prevent duplicate join-project emissions
      if (entry && entry.status === 'connected') {
        logger.debug(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          'Connect handler skipped - already connected',
          { serverUrl: targetServerUrl, socketId: socket.id }
        );
        return;
      }

      if (entry) {
        entry.machine.send('CONNECTED');
        entry.error = null;

        // Fallback restoration of serverId from room composite keys
        // serverId is now preserved on disconnect, but this handles edge cases where
        // entry exists but serverId is null (e.g., pool entry created but joinProjectRoom never called)
        if (!entry.serverId && entry.rooms.size > 0) {
          const firstRoom = Array.from(entry.rooms)[0];
          if (firstRoom && firstRoom.includes(':')) {
            entry.serverId = splitCompositeKey(firstRoom).serverId;
            logger.info(
              LOG_CATEGORIES.CONNECTION,
              'connection.socket_pool',
              '🔑 Restored serverId from room composite key on connect',
              { serverId: entry.serverId, room: firstRoom, serverUrl: targetServerUrl }
            );
          }
        }
      }

      // Update state
      setServerStatuses(prev => ({
        ...prev,
        [targetServerUrl]: { status: 'connected', error: null }
      }));

      // FIX: Clear connectionError on connect if all sockets are now connected
      // Use socket pool ref (always current) instead of stale serverStatuses state
      const allConnected = Array.from(socketPoolRef.current.values()).every(
        e => e.status === 'connected'
      );
      if (allConnected) {
        setConnectionError(null);
      }

      // Set socketReady if this is the first connected socket
      setSocketReady(true);

      // Rejoin rooms for this server
      rejoinRoomsForServer(targetServerUrl, socket);

      logPoolState();
    });

    socket.on('disconnect', (reason) => {
      // This server's joins will not be answered, and the server has forgotten
      // this socket's rooms: none is joined now. The reconnect asks again.
      const onThisServer = (key) => serverUrlOf(key) === targetServerUrl;
      for (const key of [...joinedRoomsRef.current]) if (onThisServer(key)) joinedRoomsRef.current.delete(key);
      loadQueue.abort(onThisServer);
      // Check if ANY room on this server has an intentional stop in progress
      const entry = socketPoolRef.current.get(targetServerUrl);
      const roomsWithIntentionalStop = entry
        ? Array.from(entry.rooms).filter(ck => isIntentionalStopRef.current[ck])
        : [];
      const hasAnyIntentionalStop = roomsWithIntentionalStop.length > 0;

      logger.warn(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '❌ SOCKET DISCONNECTED',
        { serverUrl: targetServerUrl, reason, hasAnyIntentionalStop, roomsWithIntentionalStop }
      );

      // FIX P2-2: Guard against double disconnect processing
      // If status is already 'disconnected' or 'error', cleanup has already run
      if (entry && (entry.status === 'disconnected' || entry.status === 'error')) {
        logger.debug(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          'Disconnect handler skipped - already processed',
          { serverUrl: targetServerUrl, currentStatus: entry.status, reason }
        );
        return;
      }

      if (entry) {
        entry.machine.send('DISCONNECT');
        // Keep serverId on disconnect - it's tied to server URL and doesn't change
        // Previously cleared here, but that caused issues if socket disconnected before any room was joined
        // The serverId can only be restored from entry.rooms, which would be empty in that case
        // Keeping serverId is safe because it's derived from server config, not connection state
      }

      setServerStatuses(prev => ({
        ...prev,
        [targetServerUrl]: { status: 'disconnected', error: reason }
      }));

      // TRANSPORT_LOST broadcast (011 §3.4 round 3): transport loss fans one
      // event into every transitional/active session machine on this server
      // (replaces the inline per-project reset writes). idle/error projects
      // are deliberately untouched — a disconnect must not clear a visible
      // error state (documented deviation from the 011 table).
      if (entry && entry.rooms.size > 0) {
        entry.rooms.forEach(compositeKey => {
          const machineState = getSessionMachine(compositeKey).state;
          if (machineState === 'active' || machineState === 'starting' || machineState === 'stopping' || machineState === 'restarting') {
            logger.warn(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.disconnect_cleanup',
              `Resetting session status for ${compositeKey} on disconnect`,
              { previousStatus: machineState, reason, intentional: hasAnyIntentionalStop }
            );
            sendSessionEvent(compositeKey, 'TRANSPORT_LOST');
            setCurrentSession(null, compositeKey);
            isIntentionalStopRef.current[compositeKey] = false;
          }
        });
      }

      // Show error only for unexpected disconnects
      if (reason !== 'io client disconnect' && !hasAnyIntentionalStop) {
        setConnectionError(connectionLostWords(targetServerUrl, reason));
      }
    });

    socket.on('connect_error', (error) => {
      // Not reached: its joins wait no longer (they would hold the load queue); the
      // 'connect' to come asks for all its rooms again.
      loadQueue.abort((key) => serverUrlOf(key) === targetServerUrl);
      logger.error(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '⚠️ SOCKET CONNECTION ERROR',
        { serverUrl: targetServerUrl, error: error.message }
      );

      const entry = socketPoolRef.current.get(targetServerUrl);
      if (entry) {
        entry.machine.send('CONNECT_ERROR');
        entry.error = error.message;
      }

      // STILL TRYING IS NOT AN ERROR (the admin agent for Brett, 2026-10-30): while
      // socket.io keeps retrying (socket.active), each failed attempt left the
      // server in 'error' between attempts, so the page never said it was
      // coming back - and the same "cannot be reached" was said again each time.
      // It stays 'reconnecting', with the reason kept for the banner.
      setServerStatuses(prev => ({
        ...prev,
        [targetServerUrl]: socket.active
          ? { status: 'reconnecting', error: prev[targetServerUrl]?.error || error.message }
          : { status: 'error', error: error.message }
      }));
    });

    // Reconnection event handlers.
    //
    // CRITICAL (socket.io v4): reconnect_attempt / reconnect / reconnect_error /
    // reconnect_failed are emitted by the MANAGER (socket.io), NOT by the socket.
    // These were registered on `socket` and therefore NEVER FIRED — which meant
    // the whole client reconnection state machine was dead: no 'reconnecting'
    // status, no 'stopped' status when the budget ran out, no rejoin-and-verify
    // on reconnect, and no reconnect logging at all. Registered on socket.io.*
    // below so they actually run.
    //
    // Manager-level events are owned by services/socketConnection.js — the single
    // owner for EVERY session family. It registers the real socket.io listeners
    // once per host and removes them when the last subscriber leaves, which is
    // what stops a torn-down socket's handlers from firing later and writing
    // ghost 'stopped' status for a healthy server.
    //
    // `manager` below is a thin collector, not the real Manager: it captures the
    // four handler bodies (which are long and stateful, so they stay put) into a
    // plain object that the shared layer fans out to. subscribeToManager reads
    // each handler at EMIT time, so subscribing before they are filled is fine.
    const managerHandlers = {}
    const MANAGER_EVENT_MAP = {
      reconnect_attempt: 'onAttempt',
      reconnect_error: 'onError',
      reconnect: 'onReconnect',
      reconnect_failed: 'onFailed'
    }
    const manager = { on: (event, fn) => { managerHandlers[MANAGER_EVENT_MAP[event]] = fn } }
    // Keep the unsubscribe ON the socket so every teardown path can release it.
    socket.__unsubscribeManager = subscribeToManager(socket, targetServerUrl, managerHandlers)

    manager.on('reconnect_attempt', (attemptNumber) => {
      logger.log(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '🔄 RECONNECTION ATTEMPT',
        { serverUrl: targetServerUrl, attempt: attemptNumber }
      );

      const entry = socketPoolRef.current.get(targetServerUrl);
      if (entry) {
        entry.machine.send('RECONNECT_ATTEMPT');
        entry.error = null; // Clear previous error when starting reconnection
      }

      setServerStatuses(prev => ({
        ...prev,
        [targetServerUrl]: { status: 'reconnecting', error: prev[targetServerUrl]?.error || null }
      }));
    });

    // Reconnection budget exhausted (20 attempts): STOP — do NOT silently keep retrying. Mark the
    // server 'stopped' (a distinct status the left rail renders with the offline/cloud icon) and
    // hand control to the user: right-click the server in the rail to 'Connect' (try again) or
    // 'Remove'. Visible status + user control, instead of a hidden retry loop that can storm.
    // Per-attempt failure detail — without this a reconnect cycle is silent
    // between 'reconnect_attempt' and the final 'reconnect'/'reconnect_failed',
    // so a night of failing retries left no record of WHY each one failed.
    manager.on('reconnect_error', (error) => {
      logger.warn(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '⚠️ RECONNECTION ATTEMPT FAILED',
        { serverUrl: targetServerUrl, error: error?.message || String(error) }
      );
    });

    manager.on('reconnect_failed', () => {
      logger.warn(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '🛑 Reconnection budget exhausted — server stopped (awaiting user: Connect / Remove)',
        { serverUrl: targetServerUrl }
      );
      const entry = socketPoolRef.current.get(targetServerUrl);
      if (entry) {
        entry.machine.send('RECONNECT_FAILED'); // → stopped
        entry.error = 'stopped after repeated failures — right-click to Connect or Remove';
      }
      setServerStatuses(prev => ({
        ...prev,
        [targetServerUrl]: { status: 'stopped', error: 'stopped — right-click to Connect or Remove' }
      }));
    });

    manager.on('reconnect', (attemptNumber) => {
      logger.info(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '🔄 Socket reconnected, rejoining rooms to verify backend...',
        { serverUrl: targetServerUrl, attempts: attemptNumber }
      );

      const entry = socketPoolRef.current.get(targetServerUrl);

      // FIX P2-3: Guard against double reconnect processing
      if (entry && entry.status === 'connected') {
        logger.debug(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          'Reconnect handler skipped - already connected',
          { serverUrl: targetServerUrl, attempts: attemptNumber }
        );
        return;
      }

      // Don't mark as connected yet — stay in 'reconnecting' state.
      // The room rejoin will attempt join-project events. When the first
      // history-loaded callback succeeds, THAT proves the backend is alive
      // and we mark as connected then. If no rooms rejoin, the offline
      // indicator stays visible.
      if (entry) {
        entry.machine.send('RECONNECT_ATTEMPT'); // stay/return to reconnecting
        entry.error = null;

        // Fallback restoration of serverId from room composite keys
        if (!entry.serverId && entry.rooms.size > 0) {
          const firstRoom = Array.from(entry.rooms)[0];
          if (firstRoom && firstRoom.includes(':')) {
            entry.serverId = splitCompositeKey(firstRoom).serverId;
            logger.info(
              LOG_CATEGORIES.CONNECTION,
              'connection.socket_pool',
              '🔑 Restored serverId from room composite key',
              { serverId: entry.serverId, room: firstRoom, serverUrl: targetServerUrl }
            );
          }
        }
      }

      // DO NOT rejoin rooms here. socket.io fires the manager's 'reconnect'
      // BEFORE the socket's 'connect' (the namespace CONNECT round-trip has not
      // happened yet), so at this point socket.connected === false:
      //   - join-project would be BUFFERED and then flushed again by the
      //     'connect' handler's own rejoin => the server replays the full history
      //     TWICE, and the client appends history with no id-based dedup
      //     (only optimistic USER messages are deduped) => duplicated transcript.
      //   - validate-session rejects immediately (SOCKET_NOT_CONNECTED).
      // The socket 'connect' handler owns the rejoin; it runs moments later with
      // a genuinely connected socket. This handler's job is status only.
    });

    // Session event handlers - these handle events from this specific server
    socket.on('session-started', (data) => {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.start_stop',
        'Session started:',
        { ...data, serverUrl: targetServerUrl }
      );

      const rawProjectId = data.project_id || projectIdRef.current;
      const compositeKey = buildCompositeKey(rawProjectId);

      // NO ATTACHMENT GATE (2026-08-02). Sessions live on the SERVER and every
      // client connects to every running session automatically — the session
      // list shows EVERYTHING RUNNING ANYWHERE, not just what was started here.
      // So a session-started that originated on another machine (or arrives as
      // the join-project replay of one) is adopted exactly like a local start;
      // it lands in projectStates[compositeKey], i.e. that project's own slot.
      //
      // This deliberately supersedes the 2026-07-20 local-attachment gate, which
      // dropped the server's answer unless this browser's storage already held
      // the sessionId — the reason a live session could show as idle after a
      // refresh, on a second machine, or the morning after.

      // Save session metadata for reconnection
      if (data.session_id) {
        logger.log(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.metadata',
          '💾 Saving session metadata for reconnection',
          {
            session_id: data.session_id,
            working_dir: data.working_dir,
            project_id: rawProjectId,
            compositeKey,
            serverUrl: targetServerUrl
          }
        );

        // THE MODEL THIS SESSION IS ACTUALLY RUNNING (2026-10-30), from the
        // server: a session started hours ago keeps the model it was launched
        // with, and the toolbar must say THAT - not the one a new session would
        // get. Brett saw "Opus 5.5 1M" in the toolbar while the session's own
        // start row said Opus 5.
        setCurrentSession({ session_id: data.session_id, model: data.model || null, effort: data.effort || null }, compositeKey);

        // Only save storage if this hook is managing the project
        // Use refs to avoid stale closure values
        // FIX: Compare using compositeKey (projectIdRef.current is compositeKey in multi-server mode)
        // Extract raw project ID from hook's projectId for comparison
        const { rawProjectId: hookRawProjectId } = splitCompositeKey(projectIdRef.current);
        if (hookRawProjectId && hookRawProjectId === rawProjectId) {
          // Use compositeKey for storage keys to ensure correct project isolation
          sessionStorage.setItem(getSessionStorageKey('claudeSessionId', compositeKey), data.session_id);
          localStorage.setItem(getLocalStorageKey('claudeLastSessionMetadata', compositeKey), JSON.stringify({
            sessionId: data.session_id,
            workingDir: data.working_dir || currentWorkingDirRef.current,
            timestamp: Date.now()
          }));
        }
      }

      // Check for session ID mismatch
      // Use refs to avoid stale closure values
      if (data.session_id && currentSessionRef.current && data.session_id !== currentSessionRef.current.session_id) {
        logger.warn(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.start_stop',
          '⚠️ Session ID mismatch detected!',
          { expected: currentSessionRef.current.session_id, actual: data.session_id }
        );
      }

      sendSessionEvent(compositeKey, 'SESSION_STARTED'); // → active (legal from every state — room broadcast)

      // FIX: Clear connectionError on session-started - proves connection is working
      // This is a safety net for any stale error that wasn't cleared by connect/reconnect
      setConnectionError(null);
    });

    // CONTEXT USED: the server's usage signal for this project's session -
    // each reply's request size and the model's context window. Last known value,
    // for the status bar.
    socket.on('session-usage', (data) => {
      const compositeKey = buildCompositeKey(data?.project_id || projectIdRef.current);
      setProjectField('usage', { used: data?.used ?? null, size: data?.size ?? null, at: data?.at || null }, compositeKey);
    });

    // THE SUB-AGENTS STILL RUNNING (Brett, 2026-11-11): a turn can end ("Session
    // completed") while background sub-agents carry on, so Ready alone is not the
    // whole truth. The server says the count on every change, and to every client
    // that joins (even when it is none), so an old count cannot stay.
    socket.on('session-tasks', (data) => {
      const compositeKey = buildCompositeKey(data?.project_id || projectIdRef.current);
      setProjectField('background_agents', Number.isFinite(data?.agents) ? data.agents : 0, compositeKey);
    });

    socket.on('session-restarted', (data) => {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.start_stop',
        'Session restarted:',
        { ...data, serverUrl: targetServerUrl }
      );

      const rawProjectId = data.project_id || projectIdRef.current;
      const compositeKey = buildCompositeKey(rawProjectId);
      isIntentionalStopRef.current[compositeKey] = false;
      sendSessionEvent(compositeKey, 'SESSION_STARTED'); // restart completed → active

      // FIX: Clear connectionError on session-restarted - proves connection is working
      setConnectionError(null);
    });

    const onSessionOutput = (event) => {
      // MULTI-PROJECT: Only process events for joined rooms
      // Check this server's rooms using composite key matching
      // (entry.rooms contains composite keys like 'serverId:projectId')
      const entry = socketPoolRef.current.get(targetServerUrl);
      const isJoined = entry && Array.from(entry.rooms).some(compositeKey =>
        compositeKey === event.project_id || compositeKey.endsWith(`:${event.project_id}`)
      );
      if (event.project_id && !isJoined) {
        return;
      }

      // COMPACTING STATE DETECTION
      const rawProjectId = event.project_id || projectIdRef.current;
      const compositeKey = buildCompositeKey(rawProjectId);

      // The first replayed event of a join REPLACES the transcript (H1, above).
      if (event.is_history && replaceOnReplayRef.current.has(compositeKey)) {
        replaceOnReplayRef.current.delete(compositeKey);
        setMessages([], compositeKey);
      }
      const isCompactingForProject = isCompactingRef.current.get(compositeKey) || false;

      if (event.type === 'system' && event.subtype === 'status' && event.status === 'compacting') {
        logger.log(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.compacting',
          `🗜️ COMPACTING STARTED for project ${compositeKey}`
        );
        setIsCompacting(true, compositeKey);
      } else if (isCompactingForProject) {
        // Only exit compacting when we receive an AGENT response, not user messages
        // User messages (type 'user' or 'input') should not end compacting state
        const isUserMessage = event.type === 'user' || event.type === 'input';
        if (!isUserMessage) {
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.compacting',
            `🗜️ COMPACTING ENDED for project ${compositeKey} (received ${event.type}/${event.subtype})`
          );
          setIsCompacting(false, compositeKey);
        }
      }

      // WORKING STATE DETECTION (session_init marks start of work)
      // session_init fires at the start of each user message exchange
      // Only set isWorking=true for live events, not history replay
      const isHistoryReplay = isLoadingHistoryRef.current.has(compositeKey);
      if (event.type === 'system' && event.subtype === 'init' && !isHistoryReplay) {
        logger.log(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.working',
          `🔄 WORKING STARTED for project ${compositeKey} (session_init received)`
        );
        setIsWorking(true, compositeKey);
      }

      // NOTE: the token-level streaming_start/delta/stop branch that used to live here
      // was DELETED (docs/research/008 C-1, decision 2026-07-15): its producer was the
      // API-key ClaudeCodeSessionManager, retired with the old Claude Chat surface. The
      // DirectCli path emits complete stream-json events per message block (no
      // --include-partial-messages), so Claude replies announce per finalized block via
      // useSessionView. ACP (Copilot/Grok) streaming is a separate, live path in
      // useUnifiedSession.

      // The messages this event makes (messagesOfEvent); none for an event that shows nothing.
      const made = messagesOfEvent(event);
      if (made === null) {
        return;
      }
      // A model switch stops the old session on purpose: its stop shows nothing.
      const validMessages = modelSwitchInProgressRef.current && event.type === 'session_stopped' ? [] : made;

      // Add messages to state (atomic update including lastReplyTimestamp for sorting)
      if (validMessages.length > 0) {
        setProjectStates(prev => {
          const currentState = prev[compositeKey] || getEmptyProjectState();
          const prevMessages = currentState.messages;

          const messagesToAdd = validMessages.filter(newMsg => {
            // Check for user messages - normalized messages have type='user' (not role)
            // FIX: Changed from newMsg.role to newMsg.type since normalizeMessage outputs type, not role
            if (newMsg.type === 'user') {
              // The server's copy of a prompt this view sent: shown already, at the send.
              if (isOwnPromptEcho(newMsg, prevMessages)) {
                logger.log(
                  LOG_CATEGORIES.MESSAGE_PIPELINE,
                  'message_pipeline.dedup',
                  '🔄 Skipping the server copy of a prompt this view sent',
                  { client_message_id: newMsg.metadata.client_message_id, compositeKey }
                );
                return false;
              }
            }
            return true;
          });

          if (messagesToAdd.length === 0) {
            return prev; // No change
          }

          // Check for qualifying replies AFTER dedup (skip history events)
          // Only update timestamp for NEW messages that pass dedup
          const hasQualifyingReply = messagesToAdd.some(msg =>
            isQualifyingReply(msg) && msg.is_history !== true
          );

          // Only set hasUnreadResponse if session is NOT currently active/visible
          // If user is already viewing this session, don't mark it as unread
          const isActiveSession = activeProjectIdRef.current === compositeKey;
          const shouldMarkUnread = hasQualifyingReply && !isActiveSession;

          if (hasQualifyingReply) {
            logger.debug(
              LOG_CATEGORIES.MESSAGE_PIPELINE,
              'message_pipeline.sort_timestamp',
              `Updated lastReplyTimestamp for ${compositeKey}${shouldMarkUnread ? ' (marking unread)' : ' (active session, not marking unread)'}`
            );
            // Also clear isWorking when we have a "done enough" reply
            // Update ref synchronously (for socket event handlers)
            isWorkingRef.current.set(compositeKey, false);
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.working',
              `✅ WORKING ENDED for project ${compositeKey} (done-enough message received)`
            );
          }

          return {
            ...prev,
            [compositeKey]: {
              ...currentState,
              messages: [...prevMessages, ...messagesToAdd],
              // Atomically update timestamp if qualifying reply ("done enough")
              // Only set hasUnreadResponse if NOT the currently active session
              // Also set isWorking=false when done
              ...(hasQualifyingReply ? {
                lastReplyTimestamp: new Date().toISOString(),
                isWorking: false,
                ...(shouldMarkUnread ? { hasUnreadResponse: true } : {})
              } : {})
            }
          };
        });
      }
    };
    socket.on('session-output', onSessionOutput);
    // A session's newest page, sent with every join (join-project with_history),
    // as one message: each event is taken exactly as if it had
    // come on its own. Tagged is_history by the server, so nothing is said.
    // Only the newest page comes: where it sits is kept, for the older ones.
    socket.on('session-history', (data) => {
      for (const event of data?.events || []) onSessionOutput(event);
      setProjectField('history_page', pageOf(data), buildCompositeKey(data?.project_id || projectIdRef.current));
    });

    socket.on('session-error', (data) => {
      const rawProjectId = data.project_id || projectIdRef.current;
      const compositeKey = buildCompositeKey(rawProjectId);

      // EPOCH GUARD (2026-07-15, 011 BUG-D1 class; ACTIVATED 2026-07-20): drop a
      // session-error from a PREVIOUS session generation so a dying old process
      // can't error-flip a NEW session (e.g. crash → auto-restart). The server
      // now includes sessionId in the session-error broadcast (handlers.js), so
      // this guard is live — a mismatch against the project's current session id
      // means the event is stale. (Was a no-op while the payload omitted it.)
      const errLiveSessionId = projectStatesRef.current?.[compositeKey]?.currentSession?.session_id;
      if (data.session_id && errLiveSessionId && data.session_id !== errLiveSessionId) {
        logger.warn(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.errors',
          '🛡️ Dropped stale session-error from previous session generation',
          { staleSessionId: data.session_id, currentSessionId: errLiveSessionId, compositeKey }
        );
        return;
      }

      // Skip error display during intentional stop — exit code 1 after /exit is normal
      if (isIntentionalStopRef.current[compositeKey]) {
        logger.info(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.errors',
          'Suppressing session error during intentional stop:',
          { error: data.error, compositeKey }
        );
        return;
      }

      logger.error(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.errors',
        '❌ Session error:',
        { ...data, serverUrl: targetServerUrl }
      );

      // Set error for the correct project using compositeKey
      setSessionError(data.error, compositeKey);
      // Transition to error state - fixes stuck 'active' state when session breaks.
      // (SESSION_ERROR is illegal in 'stopping' — suppressed by state; the
      // isIntentionalStopRef check above already covers today's stop flows.)
      sendSessionEvent(compositeKey, 'SESSION_ERROR');
      // Clear working AND compacting state on error (failsafe 2026-07-20: a
      // session that errored mid-compact left isCompacting stuck true, so the
      // sidebar showed "compacting" forever — getDisplayStatus shows it unguarded).
      setIsWorking(false, compositeKey);
      setIsCompacting(false, compositeKey);

      const errorEvent = {
        type: 'error',
        error: data.error,
        message: data.error
      };
      const normalizedMessages = normalizeMessage(errorEvent);
      const validMessages = normalizedMessages.filter(msg => msg !== null && msg !== undefined);
      if (validMessages.length > 0) {
        setMessages(prev => [...prev, ...validMessages], compositeKey);
      }
    });

    socket.on('session-ended', (data) => {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.start_stop',
        'Session ended:',
        { ...data, serverUrl: targetServerUrl }
      );

      const rawProjectId = data.project_id || projectIdRef.current;
      const compositeKey = buildCompositeKey(rawProjectId);

      // EPOCH GUARD (2026-07-15, 011 BUG-D1): a terminal event from an OLD
      // session generation (late/duplicate broadcast, multi-client stop, crash
      // drain racing a quick restart) must never wipe the CURRENT session's
      // transcript or reset its status. sessionId is a fresh uuid per start on
      // this path, so a mismatch against the project's live session means the
      // event is stale — drop it and log. No sessionId on either side falls
      // through to today's behavior (normal stop flow clears currentSession
      // on the ack before this event arrives).
      const liveSessionId = projectStatesRef.current?.[compositeKey]?.currentSession?.session_id;
      if (data.session_id && liveSessionId && data.session_id !== liveSessionId) {
        logger.warn(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.start_stop',
          '🛡️ Dropped stale session-ended from previous session generation',
          { staleSessionId: data.session_id, currentSessionId: liveSessionId, compositeKey }
        );
        return;
      }

      // Don't clear messages during model switch
      if (modelSwitchInProgressRef.current) {
        sendSessionEvent(compositeKey, 'SESSION_ENDED');
        setCurrentSession(null, compositeKey);
        setIsWorking(false, compositeKey);
        setIsCompacting(false, compositeKey); // failsafe: never leave 'compacting' stuck
        isIntentionalStopRef.current[compositeKey] = false;
        return;
      }

      setMessages([], compositeKey);
      setProjectField('usage', null, compositeKey);   // an ended session uses no context
      sendSessionEvent(compositeKey, 'SESSION_ENDED');
      setCurrentSession(null, compositeKey);
      setIsWorking(false, compositeKey);
      // Failsafe (2026-07-20): a session that ended mid-compact left isCompacting
      // stuck true → the sidebar showed "compacting" forever (getDisplayStatus
      // shows it unguarded). Clear it on every real ending.
      setIsCompacting(false, compositeKey);

      // Clear intentional stop flag immediately when session ends
      // This ensures consistent timing with stopSession timeout handling
      isIntentionalStopRef.current[compositeKey] = false;
    });

    socket.on('history-loaded', (data) => {
      const rawProjectId = data.project_id || projectIdRef.current;
      const compositeKey = buildCompositeKey(rawProjectId);
      const loadStart = historyLoadStartRef.current.get(compositeKey);
      const loadMs = loadStart ? Date.now() - loadStart : 0;
      historyLoadStartRef.current.delete(compositeKey);

      logger.log(
        LOG_CATEGORIES.MESSAGE_PIPELINE,
        'message_pipeline.history',
        `History loaded for ${compositeKey}:`,
        { eventCount: data.count, serverUrl: targetServerUrl, loadTimeMs: loadMs }
      );

      isLoadingHistoryRef.current.delete(compositeKey);
      // The session itself has answered: from now on the rail goes by its live
      // state, not by the server's project list (AppWithSidebar getDisplayStatus).
      setProjectField('status_known', true, compositeKey);
      // This join's replay is over. Another join still in flight brings another
      // full replay, which must replace this one rather than add to it.
      const left = (pendingJoinsRef.current.get(compositeKey) || 1) - 1;
      if (left > 0) { pendingJoinsRef.current.set(compositeKey, left); replaceOnReplayRef.current.add(compositeKey); }
      else { pendingJoinsRef.current.delete(compositeKey); replaceOnReplayRef.current.delete(compositeKey); }

      // If server was in 'reconnecting' state, this history-loaded event proves
      // the backend is alive and handling requests. Mark it as connected now.
      const poolEntry = socketPoolRef.current.get(targetServerUrl);
      if (poolEntry && poolEntry.status === 'reconnecting') {
        logger.info(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          '✅ RECONNECTED (verified via history-loaded)',
          { serverUrl: targetServerUrl, project: compositeKey }
        );
        poolEntry.machine.send('CONNECTED');
        poolEntry.error = null;

        setServerStatuses(prev => ({
          ...prev,
          [targetServerUrl]: { status: 'connected', error: null }
        }));

        const stillDisconnectedServers = Array.from(socketPoolRef.current.entries())
          .filter(([url, e]) => url !== targetServerUrl && e.status !== 'connected')
          .map(([url]) => url);

        if (stillDisconnectedServers.length === 0) {
          setConnectionError(null);
        } else {
          setConnectionError(connectionLostWords(stillDisconnectedServers.join(', ')));
        }
      }


      // WORKING AFTER A REPLAY: the server says (2026-10-29). It knows whether a
      // turn is running; the last message replayed does not - a notice after a
      // turn's result (session_title_changed) used to leave a session "Working"
      // for good. A server too old to say is still guessed at, as before.
      if (typeof data.working === 'boolean') {
        isWorkingRef.current.set(compositeKey, data.working);
        setIsWorking(data.working, compositeKey);
        return;
      }
      setProjectStates(prev => {
        const currentState = prev[compositeKey];
        if (!currentState) return prev;

        const messages = currentState.messages;
        const sessionStatus = currentState.sessionStatus;

        // Only set working if session is active
        if (sessionStatus !== 'active') return prev;

        // Check if last message indicates work is complete
        const lastMessage = messages[messages.length - 1];
        const isDone = !lastMessage || isDoneEnoughMessage(lastMessage);

        if (!isDone) {
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.working',
            `Restoring isWorking=true for ${compositeKey} after history replay`
          );
          isWorkingRef.current.set(compositeKey, true);
          return {
            ...prev,
            [compositeKey]: {
              ...currentState,
              isWorking: true
            }
          };
        }

        return prev;
      });
    });

    // WORKING, LIVE: the server announces each turn starting and ending.
    socket.on('session-working', (data) => {
      if (!data?.project_id || typeof data.working !== 'boolean') return;
      const compositeKey = buildCompositeKey(data.project_id);
      isWorkingRef.current.set(compositeKey, data.working);
      setIsWorking(data.working, compositeKey);
    });

    // Listen for projects.json config changes from server file watcher
    socket.on('projects-config-changed', (data) => {
      logger.info(
        LOG_CATEGORIES.CONFIG,
        'socket.projects_config_changed',
        'Server notified projects.json changed',
        { serverUrl: targetServerUrl, ...data }
      );

      // A PROJECT ANOTHER CLARITY SERVER ON ITS MACHINE RAN IS FREE NOW (rc20):
      // its server tells each page once, and the list read for the event below
      // clears its "In use on ..." state. Every server sharing those folders
      // sees the same claim go: said once per claim, not once per server.
      for (const { name, claim } of data?.freed || []) {
        const heard = `${claim}
${name}`;
        if (heardFreed.has(heard)) continue;
        heardFreed.add(heard);
        announceToLiveRegion(freeNowMessage(name));
      }

      // Dispatch a custom window event that AppWithSidebar can listen to
      window.dispatchEvent(new CustomEvent('clarity-projects-changed', {
        detail: { serverUrl: targetServerUrl, ...data }
      }));
    });

    // A SERVER UPDATING, OR ABOUT TO GO OFFLINE. Server-wide, like the
    // projects change above: relayed with this server's URL for ServerContext,
    // which owns the rail's per-server status.
    socket.on('server-update-state', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-server-update-state', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    // WHETHER THIS SERVER HAS THE KOKORO VOICE ADD-ON: said as the page
    // connects and at each change; services/tts/kokoroVoice.js keeps it.
    socket.on('kokoro-voice-state', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-kokoro-voice-state', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    socket.on('server-going-offline', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-server-going-offline', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    // SOMETHING OTHER THAN THE APP drove a session or this server: the
    // server tells every page; ServerContext says it.
    socket.on('control-by-unknown', (data) => {
      window.dispatchEvent(new CustomEvent('clarity-control-by-unknown', { detail: { serverUrl: targetServerUrl, ...data } }));
    });
    // WHO CAN USE A LOCKED SERVER changed, or a session acted with its pass
    // (TODO 023): ServerContext says it.
    for (const event of [...ACCESS_NOTICE_EVENTS, ...SESSION_CONTROL_EVENTS]) {
      socket.on(event, (data) => {
        window.dispatchEvent(new CustomEvent('clarity-access-notice', { detail: { serverUrl: targetServerUrl, event, data: data || {} } }));
      });
    }
    // A DEVICE ASKS TO PAIR with a locked server (TODO 023, 5.6): the approve dialog opens.
    for (const event of PAIR_REQUEST_EVENTS) {
      socket.on(event, (data) => {
        window.dispatchEvent(new CustomEvent('clarity-pair-request', { detail: { serverUrl: targetServerUrl, event, data: data || {} } }));
      });
    }
    // THE FLEET LIST CHANGED on a server (017): a server added or removed
    // anywhere. ServerContext re-reads the list from this machine's server.
    // BACK UP AFTER A RESTART: the server resumed what was running. Its
    // Claude sessions arrive as session-started in their project rooms, which
    // this client rejoined on reconnect; this is the one sentence that says so,
    // once per server restart in this browser (this is the server's one socket).
    const restoreNotice = restoreNoticeListener(announceToLiveRegion, `clarity_server_start:${targetServerUrl}`);
    // THE SERVER ASKED ITS AGENTS (2026-12-01): at its start, after an agent
    // update, on any reload. Its new lists, taken as they come (this is the
    // server's one socket, in its global-broadcast room).
    socket.on('models-changed', (data) => takeModelCatalog(targetServerUrl, data?.catalog));
    socket.on('disconnect', restoreNotice.disconnected);
    socket.on('sessions-restored', (data) => {
      restoreNotice.restored(data);
      // A resumed Claude session that this page shows NOTHING for - it reloaded
      // during the restart, or joined before the session was back - fetches the
      // history the server put back into it (2026-10-24). A page that still
      // shows the conversation keeps what it has.
      for (const r of data?.restored || []) {
        if (r.agent !== 'claude' || !r.project_id) continue;
        const compositeKey = buildCompositeKey(r.project_id);
        if ((projectStatesRef.current?.[compositeKey]?.messages || []).length) continue;
        requestJoin(compositeKey);
      }
    });
    socket.on('fleet-changed', () => {
      window.dispatchEvent(new CustomEvent('clarity-fleet-pushed', { detail: { serverUrl: targetServerUrl } }));
    });
    // The server asks its pages what they see of their servers (hooks/useServerViewLog.js).
    socket.on('report-view', () => {
      window.dispatchEvent(new CustomEvent('clarity-report-view', { detail: { serverUrl: targetServerUrl } }));
    });

    logger.log(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      '📡 Registered event handlers for socket',
      { serverUrl: targetServerUrl }
    );
  // Remove projectId from deps - use projectIdRef.current inside handlers to prevent stale closures
  // currentSession and currentWorkingDir also accessed via refs (projectStatesRef) inside handlers
  }, [rejoinRoomsForServer, logPoolState]);

  // MULTI-PROJECT: Fetch project info from backend to get working directory
  useEffect(() => {
    if (!projectId) return;

    // projectId may be a composite key (serverId:projectId) - extract raw project_id for server API
    const { rawProjectId } = splitCompositeKey(projectId);

    const fetchProjectInfo = async () => {
      try {
        // Fetch project info from backend (single source of truth)
        // Use serverUrl (the socket connection URL) for the current project's server
        // Use rawProjectId since server only knows raw project IDs
        const response = await fetch(`${serverUrl}/api/projects/${rawProjectId}`);
        if (!response.ok) {
          logger.error(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.project_fetch',
            '❌ Failed to fetch project',
            { status: response.status }
          );
          return;
        }

        const data = await response.json();

        if (data.success && data.project && data.project.working_dir) {
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.project_fetch',
            `Setting working directory for ${projectId}:`,
            data.project.working_dir
          );
          // Use projectId (compositeKey) for state, server returned data uses rawProjectId
          setCurrentWorkingDir(data.project.working_dir, projectId);

          // Validate localStorage session metadata against server config
          // If workingDir changed (project path updated in projects.json), clear stale session data
          const metadataKey = getLocalStorageKey('claudeLastSessionMetadata', projectId);
          const storedMetadata = localStorage.getItem(metadataKey);
          if (storedMetadata) {
            try {
              const metadata = JSON.parse(storedMetadata);
              const normalizedStored = metadata.workingDir?.replace(/\\/g, '/').toLowerCase();
              const normalizedServer = data.project.working_dir.replace(/\\/g, '/').toLowerCase();

              if (normalizedStored && normalizedStored !== normalizedServer) {
                logger.warn(
                  LOG_CATEGORIES.SESSION_LIFECYCLE,
                  'session_lifecycle.project_fetch',
                  '⚠️ Clearing stale session - project path changed',
                  { stored: metadata.workingDir, server: data.project.working_dir }
                );
                localStorage.removeItem(metadataKey);
                sessionStorage.removeItem(getSessionStorageKey('claudeSessionId', projectId));
              }
            } catch (e) {
              // Invalid JSON - clear it
              localStorage.removeItem(metadataKey);
            }
          }
        } else {
          logger.warn(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.project_fetch',
            `⚠️ No project found for ${projectId}`
          );
        }
      } catch (error) {
        logger.error(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.project_fetch',
          '❌ Error fetching project info',
          { error }
        );
      }
    };

    fetchProjectInfo();
  }, [projectId, serverUrl, setCurrentWorkingDir]);

  // Track intentional stop to distinguish from accidental disconnects
  // Per-project keying: { [compositeKey]: boolean }
  // Prevents race condition where stopping Project A then B could have late session-ended from A clear B's flag
  const isIntentionalStopRef = useRef({});

  // Track whether we've already attempted reconnection on mount (prevents infinite loops)
  const hasAttemptedReconnectionRef = useRef(false);

  // Track when a model switch is in progress (prevents session-ended handler from clearing messages)
  const modelSwitchInProgressRef = useRef(false);

  // Track pending model switch (deferred session start - preserves messages on next startSession)
  const pendingModelSwitchRef = useRef(false);

  // Track compacting state per-project using a ref (to avoid stale closure in socket event handlers)
  // The socket event handler closure captures projectStates at creation time, so we need a ref
  // to always read the current compacting state when events arrive
  const isCompactingRef = useRef(new Map()); // Map<projectId, boolean>

  // Track working state per-project using a ref (same pattern as isCompacting)
  // isWorking = true when Claude is actively processing (between session_init and done-enough)
  const isWorkingRef = useRef(new Map()); // Map<projectId, boolean>

  // Track previous serverUrl for cleanup logic
  // When serverUrl changes, only disconnect that server, not ALL servers in the pool
  const prevServerUrlRef = useRef(serverUrl);

  // Cleanup timeout uses module-level variable (globalCleanupTimeout)
  // This is critical for StrictMode: Mount #1 schedules cleanup, Mount #2 must cancel it
  // With a ref, each mount would have its own variable and couldn't cancel the other's cleanup

  // ============================================================================
  // CANRESUME INITIALIZATION
  // ============================================================================

  // Check for previous session metadata on mount
  useEffect(() => {
    if (!projectId) return; // Need projectId for storage keys

    // Use project-specific storage key (via helper for consistency)
    const storageKey = getLocalStorageKey('claudeLastSessionMetadata', projectId);
    const lastSessionMetadata = localStorage.getItem(storageKey);

    if (lastSessionMetadata) {
      try {
        const metadata = JSON.parse(lastSessionMetadata);
        // Check if we have valid metadata (sessionId and workingDir)
        if (metadata.sessionId && metadata.workingDir && metadata.timestamp) {
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.metadata',
            `Found previous session metadata for ${projectId}:`,
            metadata
          );
          setCanResume(true, projectId);
        } else {
          // Invalid metadata: clean up localStorage but still allow resume
          // User might be on a different system, backend might have session history
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.metadata',
            `Invalid session metadata for ${projectId}, clearing but allowing resume`
          );
          localStorage.removeItem(storageKey);
          setCanResume(true, projectId); // Still allow resume - backend might have history
        }
      } catch (error) {
        // Parse error: clean up localStorage but still allow resume
        logger.error(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.metadata',
          `❌ Failed to parse session metadata for ${projectId}, clearing but allowing resume`,
          { error }
        );
        localStorage.removeItem(storageKey);
        setCanResume(true, projectId); // Still allow resume - backend might have history
      }
    } else {
      // No localStorage: User might be on different system, default to resume
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.metadata',
        `No previous session metadata found for ${projectId}, defaulting to resume mode`
      );
      setCanResume(true, projectId); // Default to resume - backend might have history
    }
  }, [projectId]); // Run only on mount

  // Set canResume when we have current working directory (even without previous session metadata)
  useEffect(() => {
    if (currentWorkingDir && !canResume) {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.metadata',
        'Setting canResume=true from currentWorkingDir:',
        currentWorkingDir
      );
      // Use projectId (compositeKey) for state isolation
      setCanResume(true, projectId);
    }
  }, [currentWorkingDir, canResume, projectId]);

  // ============================================================================
  // SLEEP / WAKE AND THE NETWORK
  // ============================================================================
  // Coming back - the page waking, the browser online again - reopens every
  // socket to every server, Claude and /unified alike, in ONE place:
  // services/socketConnection.js (reviveSockets). Here only the loss is shown.

  useEffect(() => {
    const handleOffline = () => {
      logger.warn(
        LOG_CATEGORIES.CONNECTION,
        'connection.network',
        '⚠️ Browser went offline'
      );
      setConnectionError('Network connection lost');
    };
    window.addEventListener('offline', handleOffline);
    return () => window.removeEventListener('offline', handleOffline);
  }, []);

  // ============================================================================
  // WEBSOCKET CONNECTION MANAGEMENT (INITIAL CONNECTION VIA SOCKET POOL)
  // ============================================================================

  useEffect(() => {
    // STRICTMODE FIX: Cancel any pending cleanup from simulated unmount
    // React 18 StrictMode unmounts/remounts immediately, so this cancels the cleanup
    // that was scheduled during the simulated unmount, preventing socket disconnection
    // Uses module-level globalCleanupTimeout so Mount #2 can cancel cleanup from Mount #1
    if (globalCleanupTimeout) {
      logger.log(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '🔄 Cancelling pending cleanup (StrictMode remount detected)'
      );
      clearTimeout(globalCleanupTimeout);
      globalCleanupTimeout = null;
    }

    const prevServerUrl = prevServerUrlRef.current;

    // Check if this is a serverUrl CHANGE (not initial mount)
    if (prevServerUrl && prevServerUrl !== serverUrl) {
      logger.log(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        `🔄 Primary serverUrl changed: ${prevServerUrl} → ${serverUrl}`
      );

      // The previous server's connection goes only when no project the page
      // shows is on it: released under a project still shown, it took
      // that project's room, and every send to it said "no connection".
      const prevEntry = socketPoolRef.current.get(prevServerUrl);
      if (prevEntry && ![...prevEntry.rooms].some(key => serverUrlOf(key) === prevServerUrl)) {
        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          `Disconnecting previous server socket: ${prevServerUrl}`
        );
        releaseConnection(prevServerUrl);
      }
    }

    // Update the ref for next render
    prevServerUrlRef.current = serverUrl;

    // Initialize socket connection to the default server via socket pool
    // This ensures backward compatibility - the default server is connected on mount
    logger.log(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      'Initializing default socket connection via pool:',
      serverUrl
    );

    // Use ensureConnection to create/reuse socket for the default server
    // This handles all the Socket.IO setup and event wiring via wireSocketEventHandlers
    const socket = ensureConnection(serverUrl);

    // For shared hook (no projectId), fetch working directory from default server
    if (!projectId && socket) {
      // Wait for socket to connect, then fetch cwd
      const fetchCwdOnConnect = async () => {
        try {
          const response = await fetch(`${serverUrl}/api/cwd`);
          const data = await response.json();
          setCurrentWorkingDir(data.cwd);
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.metadata',
            'Current working directory (shared hook):',
            data.cwd
          );
        } catch (error) {
          logger.error(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.metadata',
            '❌ Failed to fetch working directory',
            { error }
          );
        }
      };

      // If socket is already connected, fetch immediately
      if (socket.connected) {
        fetchCwdOnConnect();
      } else {
        // Otherwise, wait for connect event
        socket.once('connect', fetchCwdOnConnect);
      }
    }

    // Cleanup on UNMOUNT ONLY (not on serverUrl change - that's handled above)
    // This prevents destroying ALL sockets when only the primary server changed
    return () => {
      // STRICTMODE FIX: Defer cleanup to allow quick remount to cancel it
      // React 18 StrictMode unmounts/remounts components immediately,
      // which would kill sockets before they connect without this delay.
      // Using setTimeout(0) pushes cleanup to the next event loop tick,
      // giving the remount effect a chance to cancel it first.
      // Uses module-level globalCleanupTimeout so Mount #2 can cancel this cleanup.

      // Cancel any previous pending cleanup (defensive - shouldn't happen)
      if (globalCleanupTimeout) {
        clearTimeout(globalCleanupTimeout);
      }

      // Schedule cleanup for next tick - gives remount a chance to cancel
      globalCleanupTimeout = setTimeout(() => {
        // Double-check we should still clean up (another hook might have started)
        if (activeHookInstances > 0) {
          logger.log(
            LOG_CATEGORIES.CONNECTION,
            'connection.socket_pool',
            '🔄 Cleanup cancelled - another hook instance is active'
          );
          globalCleanupTimeout = null;
          return;
        }

        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          '🔌 Component unmounting - cleaning up ALL socket pool connections'
        );
        setConnectionStatus('disconnecting');
        setSocketReady(false);

        // Disconnect all sockets in the pool (use global directly)
        globalSocketPool.forEach((poolEntry, poolServerUrl) => {
          if (poolEntry.socket) {
            logger.log(
              LOG_CATEGORIES.CONNECTION,
              'connection.socket_pool',
              `Disconnecting socket for ${poolServerUrl}`
            );
            releaseSocket(poolEntry.socket);
          }
        });

        // Clear the socket pool (global)
        globalSocketPool.clear();

        // Clear joined rooms - they need to be re-joined on new socket
        globalJoinedRooms.clear();
        // Clear history loading state - new server will send fresh history
        isLoadingHistoryRef.current.clear();
        // Clear compacting state ref - prevents stale compacting indicators
        isCompactingRef.current.clear();
        // Clear working state ref - prevents stale working indicators
        isWorkingRef.current.clear();
        // Clear per-project lifecycle machines - fresh sessions get fresh machines
        sessionMachinesRef.current.clear();
        // Clear all project states - messages will be reloaded from new server
        setProjectStates({});

        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.socket_pool',
          'Socket pool cleanup complete'
        );

        // Clear the timeout since cleanup is complete
        globalCleanupTimeout = null;
      }, 0);
    };
  }, [serverUrl]);

  // NOTE: All socket event handlers are now registered via wireSocketEventHandlers()
  // which is called by ensureConnection() when creating new socket connections.
  // This keeps socket event wiring centralized and server-specific.


  // ============================================================================
  // MULTI-PROJECT ROOM MANAGEMENT (MULTI-SERVER AWARE)
  // ============================================================================

  /**
   * Join a project room on the server the page shows it on (serverUrlOf).
   * Creates socket connection if needed.
   * @param {string} targetProjectId - Project ID to join (can be raw or composite key)
   * @param {string} serverId - Server ID for composite key building
   * @param {string} workingDir - The project's folder, from its server's project list
   * @returns {boolean} True if newly joined, false if already joined
   */
  const joinProjectRoom = useCallback((targetProjectId, serverId = null, workingDir = null) => {
    if (!targetProjectId) {
      logger.warn(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '⚠️ joinProjectRoom called without projectId'
      );
      return false;
    }

    // Handle case where targetProjectId is already a composite key (serverId:projectId)
    // Extract raw project ID for server API, and use composite key for internal tracking
    let rawProjectId = targetProjectId;
    let compositeKey;

    if (targetProjectId.includes(':')) {
      // Already a composite key - extract parts
      const parts = splitCompositeKey(targetProjectId);
      serverId = serverId || parts.serverId;
      rawProjectId = parts.rawProjectId;
      compositeKey = targetProjectId;
    } else {
      // Raw project ID - build composite key if serverId provided
      compositeKey = serverId ? `${serverId}:${targetProjectId}` : targetProjectId;
    }

    const targetServer = serverUrlOf(compositeKey);

    if (!targetServer) {
      logger.error(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        '❌ Cannot join room - no server URL provided',
        { project_id: rawProjectId, compositeKey }
      );
      return false;
    }

    // Joined, or its join on its way: nothing to do. A project the user
    // disconnected from is joined again only by the user (Reconnect, Resume,
    // New, Stop or a send: reachProject).
    if (joinedRoomsRef.current.has(compositeKey) || stillLoading(loadQueue.stateOf(compositeKey)) ||
        sessionMachinesRef.current.get(compositeKey)?.state === 'disconnected') {
      logger.log(
        LOG_CATEGORIES.CONNECTION,
        'connection.socket_pool',
        'Already joined room, or disconnected from it by the user',
        { rawProjectId, serverId, compositeKey, serverUrl: targetServer }
      );
      return false;
    }

    logger.info(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      '🚪 Joining project room',
      { rawProjectId, serverId, compositeKey, serverUrl: targetServer }
    );

    // Ensure we have a connection to this server
    ensureConnection(targetServer);

    // Track room membership (using composite key for uniqueness)
    const entry = socketPoolRef.current.get(targetServer);
    if (entry) {
      entry.rooms.add(compositeKey);
      // Store serverId for building composite keys in event handlers
      if (serverId && !entry.serverId) {
        entry.serverId = serverId;
      }
    }

    // Its turn comes in the load queue (requestJoin); a socket still connecting
    // holds it until the socket's 'connect' asks again.
    requestJoin(compositeKey);
    logger.log(
      LOG_CATEGORIES.CONNECTION,
      'connection.socket_pool',
      `⏳ Join asked for: project-${rawProjectId} on ${targetServer} (key: ${compositeKey})`
    );

    // Initialize project state with canResume=true (backend might have history)
    // MULTI-SERVER: Use composite key for state (serverId:projectId)
    if (!projectStates[compositeKey]) {
      setProjectStates(prev => ({
        ...prev,
        [compositeKey]: {
          ...getEmptyProjectState(),
          canResume: true
        }
      }));
    }

    // The folder comes with the project list: asking the server for each
    // project again cost a round trip per project at every load.
    if (workingDir) setCurrentWorkingDir(workingDir, compositeKey);

    logPoolState();
    return true;
  }, [projectStates, ensureConnection, logPoolState]);

  /**
   * Pre-initialize project states for multiple projects in a single setState call.
   * Prevents per-project re-renders when joining many rooms at once.
   * Idempotent: skips projects that already have state.
   *
   * @param {Array<{compositeKey: string}>} projectEntries - Array of { compositeKey } objects
   */
  const initializeProjectStates = useCallback((projectEntries) => {
    if (!projectEntries || projectEntries.length === 0) return;

    setProjectStates(prev => {
      let hasNew = false;
      const next = { ...prev };

      for (const entry of projectEntries) {
        if (!next[entry.compositeKey]) {
          next[entry.compositeKey] = {
            ...getEmptyProjectState(),
            canResume: true
          };
          hasNew = true;
        }
      }

      // Return same reference if nothing changed (avoids unnecessary re-render)
      return hasNew ? next : prev;
    });
  }, []);

  // Join/leave project rooms when projectId changes
  // MULTI-SERVER: This now uses joinProjectRoom which handles socket pool routing
  useEffect(() => {
    // Wait for socket to be ready (at least one socket connected)
    if (!projectId || !socketReady) {
      if (!socketReady && projectId) {
        logger.log(
          LOG_CATEGORIES.CONNECTION,
          'connection.room_management',
          `Waiting for socket to be ready before joining room for ${projectId}`
        );
      }
      return;
    }

    // MULTI-SERVER: Check if this project was already joined via AppWithSidebar
    // AppWithSidebar joins with full composite key (serverId:projectId)
    // This useEffect only has raw projectId, so check if already joined
    const alreadyJoined = Array.from(socketPoolRef.current.values()).some(entry => Array.from(entry.rooms).some(compositeKey =>
      compositeKey === projectId || compositeKey.endsWith(`:${projectId}`)
    ));

    if (alreadyJoined) {
      logger.log(
        LOG_CATEGORIES.CONNECTION,
        'connection.room_management',
        `Project ${projectId} already joined via composite key, skipping`
      );
      return;
    }

    // Join room using the socket pool (will connect to default serverUrl if needed)
    // NOTE: Without serverId, composite key falls back to raw projectId (single-server mode)
    // In multi-server mode, AppWithSidebar handles joining with proper serverId
    joinProjectRoom(projectId);

    // Note: We DON'T leave old rooms - stay subscribed to all projects
    // This allows background projects to update while user works on different project

  }, [projectId, socketReady, serverUrl, joinProjectRoom]);

  // ============================================================================
  // SESSION MANAGEMENT FUNCTIONS
  // ============================================================================

  /**
   * Start a new Claude Code CLI session
   * @param {string} workingDir - DEPRECATED - Backend now uses project store
   * @param {string} prompt - Initial prompt for Claude
   * @param {string} mode - Session mode: 'fresh' (default) or 'resume' (continue last session)
   * @param {string} targetProjectId - Optional target project ID (for multi-project management)
   * @param {string} serverId - Server ID (for correct routing when duplicate project_ids exist)
   * @param {{onSend?: () => void}} [options] - onSend: called as the prompt goes to the server
   *   (never for a start refused before it went)
   * @returns {Promise<Object>} Session metadata or error
   */
  const startSession = useCallback(async (workingDir, prompt, mode = 'fresh', targetProjectId = null, serverId = null, { onSend = null } = {}) => {
    // Shared preamble: keys + reach the project (see resolveSessionTarget)
    const target = await resolveSessionTarget(targetProjectId, serverId, {
      op: 'starting session',
      nullLogOp: 'session_lifecycle.start',
      noSocketLabel: 'start session'
    });
    if (!target.ok) return { success: false, error: target.error };
    const { inputKey, rawProjectId, compositeKey, socket: targetSocket, serverUrl, rejoined } = target;

    // FROM DISCONNECTED (Brett, 2026-11-18): the page left the room, and has
    // joined again (reachProject), or nothing the session says would reach it. A
    // session still running: Resume attaches (the server's own rule) and is
    // done; New is that live session's "Restart, new". One that ended goes on as
    // from idle.
    if (rejoined?.running) {
      return mode === 'resume' ? { success: true, attached: true }
        : restartSession(rejoined.session_id, prompt, 'fresh', compositeKey, null, { onSend });
    }

    // Busy guard over the project's lifecycle machine (011 round 3): machines
    // live in a ref, so the read is LIVE by construction — the 010 F-1/R-2
    // stale-render-snapshot wedge ("Session busy" forever after a stop) is
    // now structurally impossible. NOTE: 'active' still blocks — the shared
    // table allows START-while-active as replace (inv3), but the Claude
    // server has no same-id replace rule yet, so enabling it here would spawn
    // twin sessions. Deliberate family-specific policy ABOVE the table.
    const targetStatus = compositeKey ? getSessionMachine(compositeKey).state : 'idle';

    // Never 'disconnected' here: that slot was joined again above.
    if (targetStatus === 'active' || targetStatus === 'starting' || targetStatus === 'stopping' || targetStatus === 'restarting') {
      const error = 'Session busy - please wait';
      if (compositeKey) setSessionError(error, compositeKey);
      return { success: false, error };
    }

    logger.info(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'Starting session on server',
      { project_id: rawProjectId, compositeKey, serverUrl, mode }
    );
    sendSessionEvent(compositeKey, 'START'); // → starting

    // Only clear messages if NOT continuing from a model switch
    // Model switch preserves messages - backend has the buffer, frontend keeps UI state
    if (pendingModelSwitchRef.current) {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.model_switch',
        'Preserving messages - continuing from model switch'
      );
      pendingModelSwitchRef.current = false; // Clear the flag
    } else {
      setMessages([], compositeKey); // Clear previous messages for target project
    }
    if (compositeKey) setSessionError(null, compositeKey);

    // OPTIMISTIC UPDATE: Add user message immediately before server response
    // This prevents "nothing here yet" from showing while waiting for backend
    // Handle both string prompts and array content blocks (for images)
    const isArrayContent = Array.isArray(prompt);
    const hasContent = isArrayContent
      ? prompt.length > 0
      : (prompt && typeof prompt === 'string' && prompt.trim());
    let optimisticId = null;   // taken back if the start is refused as in use elsewhere

    if (hasContent) {
      // Create display-friendly content for arrays
      let displayContent;
      let imageCount = 0;
      if (isArrayContent) {
        imageCount = prompt.filter(block => block.type === 'image').length;
        displayContent = prompt.map(block => {
          if (block.type === 'text') return block.text;
          if (block.type === 'image') return '[Image]';
          return '';
        }).join(' ');
      } else {
        displayContent = prompt.trim();
      }

      const optimisticUserMessage = {
        id: `user-optimistic-${Date.now()}`,
        role: 'user',
        type: 'user',
        content: displayContent,
        has_images: isArrayContent && imageCount > 0,
        image_count: imageCount,
        timestamp: Date.now(),
        // The user's own prompt, the same kind as the server's copy: shown, never read aloud.
        primary_category: 'USER',
        secondary_type: 'user_text'
      };

      setMessages(prev => [...prev, optimisticUserMessage], compositeKey);
      optimisticId = optimisticUserMessage.id;
      logger.log(
        LOG_CATEGORIES.MESSAGE_PIPELINE,
        'message_pipeline.optimistic',
        '✨ Added optimistic user message (startSession)',
        { has_images: imageCount > 0, compositeKey }
      );
    }

    return new Promise((resolve) => {
      const settle = watchSessionAck({
        socket: targetSocket,
        serverUrl,
        resolve,
        compositeKey,
        pendingStatus: 'starting',
        warnOp: 'session_lifecycle.start_stop',
        errorEvent: 'START_FAIL'
      });

      // Send project_id, prompt and mode - the backend looks up the directory by
      // the raw project_id, and the model and effort are the project's saved
      // ones (projects.json, 2026-10-29): the app sends none of its own.
      const sessionData = { project_id: rawProjectId, prompt, mode };
      onSend?.();
      // MULTI-SERVER: Use the correct socket for this project
      targetSocket.emit('start-session', sessionData, (response) => {
        settle();
        if (response.success) {
          logger.info(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.start_stop',
            'Session started successfully:',
            response.session
          );
          setCurrentSession(response.session, compositeKey);
          sendSessionEvent(compositeKey, 'START_OK'); // → active (late acks recover from error too)

          // Store session ID for reconnection after page refresh (use composite key for storage too)
          if (response.session && response.session.session_id) {
            sessionStorage.setItem(getSessionStorageKey('claudeSessionId', compositeKey), response.session.session_id);
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.metadata',
              'Stored session ID for reconnection:',
              response.session.session_id
            );

            // Store session metadata for resume capability
            const metadata = {
              sessionId: response.session.session_id,
              workingDir: workingDir,
              timestamp: Date.now()
            };
            localStorage.setItem(getLocalStorageKey('claudeLastSessionMetadata', compositeKey), JSON.stringify(metadata));
            setCanResume(true, compositeKey);
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.metadata',
              'Stored session metadata for resume:',
              metadata
            );
          }

          // Its history, if any: the newest page.
          if (response.history && response.history.length > 0) {
            const shown = showHistoryPage(compositeKey, response);
            logger.log(LOG_CATEGORIES.MESSAGE_PIPELINE, 'message_pipeline.history', '📜 Loading history:', { count: shown.length, total: response.total });
          }

          resolve(response);
        } else if (response.in_use_elsewhere) {
          // ANOTHER CLARITY SERVER ON THIS MACHINE RUNS THE FOLDER (rc20): nothing
          // started and nothing was sent - not an error. The message comes off
          // the list (the caller gives the text back) and the project is idle.
          logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.start_stop', 'Not started: in use on another server', response.in_use_elsewhere);
          if (optimisticId) setMessages(prev => prev.filter(m => m.id !== optimisticId), compositeKey);
          sendSessionEvent(compositeKey, 'START_ABORT'); // → idle
          resolve(response);
        } else {
          logger.error(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.errors',
            '❌ Failed to start session:',
            { error: response.error }
          );
          sendSessionEvent(compositeKey, 'START_FAIL'); // → error
          setSessionError(response.error, compositeKey);
          resolve(response);
        }
      });
    });
  }, [isConnected, sessionStatus]);

  /**
   * Stop the current session
   * @param {string} targetProjectId - Optional target project ID (for multi-project management)
   * @param {string} serverId - Server ID (for correct routing when duplicate project_ids exist)
   * @returns {Promise<Object>} Success or error
   */
  // STOP THE CURRENT TURN, KEEP THE SESSION (2026-09-28). The toolbar Stop and
  // Ctrl+Shift+Enter. Unlike stopSession it clears nothing and changes no
  // lifecycle state: the session keeps running and takes the next message.
  // Resolves { success, interrupted } — interrupted:false means nothing was
  // running (not an error).
  const interruptSession = useCallback(async (targetProjectId = null, serverId = null) => {
    let target_session = null;
    const target = await resolveSessionTarget(targetProjectId, serverId, {
      op: 'interrupting session',
      nullLogOp: 'session_lifecycle.interrupt',
      beforeSocket: ({ compositeKey }) => {
        const targetState = compositeKey ? projectStates[compositeKey] : null;
        target_session = targetState?.currentSession || currentSession;
        return target_session ? null : 'No active session to interrupt';
      },
      noSocketLabel: 'interrupt session'
    });
    if (!target.ok) return { success: false, interrupted: false, error: target.error };
    const { socket: targetSocket, serverUrl } = target;
    return new Promise((resolve) => {
      const settle = watchAck(targetSocket, {
        noticeFor: serverUrl,
        onLost: (reason) => resolve({ success: false, interrupted: false, error: connectionLostWords(serverUrl, reason) })
      });
      targetSocket.emit('interrupt-session', { session_id: target_session.session_id }, (response) => {
        settle();
        resolve(response || { success: false, interrupted: false });
      });
    });
  }, [resolveSessionTarget, projectStates, currentSession]);

  const stopSession = useCallback(async (targetProjectId = null, serverId = null) => {
    // Shared preamble: keys + session guard + socket (see resolveSessionTarget)
    let sessionToStop = null;
    const target = await resolveSessionTarget(targetProjectId, serverId, {
      op: 'stopping session',
      nullLogOp: 'session_lifecycle.stop',
      // Get the session for the target project (use composite key) BEFORE the
      // socket lookup - preserves the original "No active session" precedence
      beforeSocket: ({ compositeKey }) => {
        const targetState = compositeKey ? projectStates[compositeKey] : null;
        sessionToStop = targetState?.currentSession || currentSession;
        if (!sessionToStop) {
          const error = 'No active session to stop';
          if (compositeKey) setSessionError(error, compositeKey);
          return error;
        }
        return null;
      },
      noSocketLabel: 'stop session',
      quiet: true   // a Stop says only its own outcome
    });
    if (!target.ok) return { success: false, error: target.error };
    const { compositeKey, socket: targetSocket, serverUrl, rejoined } = target;

    // FROM DISCONNECTED: joined again (reachProject), so the page is in the room
    // for whatever comes next (Resume, New) and stops the session the server runs
    // now - after a restart it is not the one this page last saw. One that
    // ended while away has nothing left to stop.
    if (rejoined) {
      if (!rejoined.running) return { success: true, stopped: false };
      if (rejoined.session_id) sessionToStop = { ...sessionToStop, session_id: rejoined.session_id };
    }

    logger.info(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'Stopping session on server',
      { session_id: sessionToStop.session_id, compositeKey, serverUrl }
    );

    // Clear messages BEFORE stopping the session (so UI clears immediately)
    setMessages([], compositeKey);
    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'Cleared messages for project:',
      compositeKey
    );

    sendSessionEvent(compositeKey, 'STOP'); // → stopping

    // Set flag to indicate this is an intentional stop
    // This prevents showing errors when the WebSocket disconnects after backend stops
    isIntentionalStopRef.current[compositeKey] = true;
    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'Set isIntentionalStop flag to prevent reconnection errors',
      { compositeKey }
    );

    return new Promise((resolve) => {
      const settle = watchSessionAck({
        socket: targetSocket,
        serverUrl,
        resolve,
        compositeKey,
        pendingStatus: 'stopping',
        warnOp: 'session_lifecycle.start_stop',
        errorEvent: 'STOP_FAIL',
        cleanup: () => { isIntentionalStopRef.current[compositeKey] = false; }
      });

      // MULTI-SERVER: Use the correct socket for this project
      targetSocket.emit('stop-session', { session_id: sessionToStop.session_id }, (response) => {
        settle();
        if (response.success) {
          logger.info(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.start_stop',
            '✅ Session stopped successfully'
          );

          // Remove session ID from storage (use composite key)
          sessionStorage.removeItem(getSessionStorageKey('claudeSessionId', compositeKey));
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.metadata',
            'Removed session ID from storage'
          );

          // CRITICAL: Immediately clear session state so handleSend sees no active session
          // Don't wait for 'session-ended' event - that arrives asynchronously and causes race conditions
          // The session-ended handler will be a no-op since we've already cleared the state
          sendSessionEvent(compositeKey, 'STOP_OK'); // → idle
          setCurrentSession(null, compositeKey);
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.start_stop',
            'Immediately set session to idle and cleared currentSession'
          );

          // Flag will be cleared in session-ended handler
          resolve(response);
        } else {
          logger.error(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.errors',
            '❌ Failed to stop session:',
            { error: response.error }
          );
          // Said by the caller, from what this resolves with (the menu's Stop),
          // as interruptSession's is - not a second time as a session error.
          if (compositeKey) sendSessionEvent(compositeKey, 'STOP_FAIL'); // → error
          // Clear flag on error since stop didn't succeed
          isIntentionalStopRef.current[compositeKey] = false;
          resolve(response);
        }
      });
    });
  }, [currentSession, projectStates, projectId]);

  /**
   * Restart the current session
   * @param {string} sessionId - Session ID to restart
   * @param {string} prompt - Prompt for the restarted session
   * @param {string} mode - Restart mode: 'fresh' (new context) or 'resume' (continue from last state)
   * @param {string} targetProjectId - Optional target project ID (for multi-project management)
   * @param {string} serverId - Server ID (for correct routing when duplicate project_ids exist)
   * @param {{onSend?: () => void}} [options] - onSend: called as the prompt goes to the server
   * @returns {Promise<Object>} Success or error
   */
  const restartSession = useCallback(async (sessionId, prompt, mode = 'fresh', targetProjectId = null, serverId = null, { onSend = null } = {}) => {
    // Shared preamble: keys + reach the project (see resolveSessionTarget)
    const target = await resolveSessionTarget(targetProjectId, serverId, {
      op: 'restarting session',
      nullLogOp: 'session_lifecycle.restart',
      nullLogExtra: { session_id: sessionId },
      noSocketLabel: 'restart session'
    });
    if (!target.ok) return { success: false, error: target.error };
    const { inputKey, rawProjectId, compositeKey, socket: targetSocket, serverUrl } = target;

    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'restartSession called:',
      {
        session_id: sessionId,
        prompt,
        mode,
        targetProjectId,
        rawProjectId,
        compositeKey,
        serverUrl,
        isConnected: targetSocket.connected,
        projectStatesKeys: Object.keys(projectStates),
        targetState: projectStates[compositeKey]
      }
    );

    // Get the session for the target project (use composite key)
    const targetState = compositeKey ? projectStates[compositeKey] : null;
    const sessionToRestart = targetState?.currentSession || currentSession;

    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'restartSession session lookup:',
      {
        targetState,
        sessionToRestart,
        currentSession
      }
    );

    if (!sessionToRestart) {
      const error = 'No active session to restart';
      logger.error(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.errors',
        '❌ restartSession early return:',
        { error }
      );
      if (compositeKey) setSessionError(error, compositeKey);
      return { success: false, error };
    }

    // Guard against busy states - prevent multiple concurrent restarts.
    // Reads the LIVE lifecycle machine (011 round 3) — the 010 F-1/R-2
    // stale-render-snapshot wedge is structurally impossible.
    const targetStatus = compositeKey ? getSessionMachine(compositeKey).state : 'idle';
    if (targetStatus === 'starting' || targetStatus === 'stopping' || targetStatus === 'restarting') {
      const error = 'Session busy - please wait';
      if (compositeKey) setSessionError(error, compositeKey);
      return { success: false, error };
    }

    logger.info(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'Restarting session on server',
      { session_id: sessionId, mode, compositeKey, serverUrl }
    );
    sendSessionEvent(compositeKey, 'RESTART'); // → restarting (dedicated status, not 'stopping')

    // Set flag to indicate this is an intentional restart
    // This prevents showing errors during the stop/restart cycle
    isIntentionalStopRef.current[compositeKey] = true;
    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.start_stop',
      'Set isIntentionalStop flag for restart operation',
      { compositeKey }
    );

    return new Promise((resolve) => {
      // The server answers once the new process has started (or failed to).
      const settle = watchSessionAck({
        socket: targetSocket,
        serverUrl,
        resolve,
        compositeKey,
        pendingStatus: 'restarting',
        warnOp: 'session_lifecycle.start_stop',
        errorEvent: 'START_FAIL',
        cleanup: () => { isIntentionalStopRef.current[compositeKey] = false; }
      });

      // MULTI-SERVER: Use the correct socket for this project. The server
      // restarts on the project's saved model and effort.
      onSend?.();
      targetSocket.emit('restart-session', { session_id: sessionId, prompt, mode }, (response) => {
        settle();
        if (response.success) {
          logger.info(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.start_stop',
            '✅ Session restarted successfully'
          );

          // Clear messages for fresh start
          if (mode === 'fresh') {
            setMessages([], compositeKey);
          }

          // Session will transition to 'active' via session-started event
          // Flag will be cleared in session-ended handler
          resolve(response);
        } else {
          logger.error(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.errors',
            '❌ Failed to restart session:',
            { error: response.error }
          );
          setSessionError(response.error, compositeKey);
          sendSessionEvent(compositeKey, 'START_FAIL'); // restarting → error
          // Clear flag on error since restart didn't succeed
          isIntentionalStopRef.current[compositeKey] = false;
          resolve(response);
        }
      });
    });
  }, [isConnected, currentSession, projectStates, projectId]);

  /**
   * Mark a session as "read" - clears the hasUnreadResponse flag
   * Called when user switches TO a session in the sidebar
   * @param {string} compositeKey - Composite key (serverId:projectId or just projectId for single-server)
   */
  const markSessionRead = useCallback((compositeKey) => {
    if (!compositeKey) return;

    setProjectStates(prev => {
      const currentState = prev[compositeKey];
      if (!currentState || !currentState.hasUnreadResponse) {
        return prev; // No change needed
      }

      logger.debug(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.mark_read',
        `Marking session as read: ${compositeKey}`
      );

      return {
        ...prev,
        [compositeKey]: {
          ...currentState,
          hasUnreadResponse: false
        }
      };
    });
  }, []);

  /**
   * Disconnect from a specific project's UI (session keeps running in background)
   * @param {string} compositeKey - Composite key (serverId:projectId or just projectId for single-server)
   * @returns {Object} Success or error
   */
  // Leave a project's room on the shared server socket — the symmetric counterpart
  // to joinProjectRoom. Stops the server broadcasting this project's session-output
  // to this client WITHOUT disconnecting the socket (other projects on the same
  // server keep flowing). Does NOT create a connection; if the socket is gone there
  // is nothing to leave. Drops local room tracking so a later reconnect re-joins.
  const leaveProjectRoom = useCallback((targetProjectId, serverId = null) => {
    if (!targetProjectId) return false;
    let rawProjectId = targetProjectId;
    let compositeKey = targetProjectId;
    if (targetProjectId.includes(':')) {
      const parts = splitCompositeKey(targetProjectId);
      rawProjectId = parts.rawProjectId;
      compositeKey = targetProjectId;
    } else {
      compositeKey = serverId ? `${serverId}:${targetProjectId}` : targetProjectId;
    }
    const targetServer = serverUrlOf(compositeKey);
    const entry = targetServer ? socketPoolRef.current.get(targetServer) : null;
    if (entry?.socket?.connected) {
      entry.socket.emit('leave-project', { project_id: rawProjectId });
      logger.info(LOG_CATEGORIES.CONNECTION, 'connection.socket_pool',
        '🚪 Left project room', { rawProjectId, compositeKey, serverUrl: targetServer });
    }
    joinedRoomsRef.current.delete(compositeKey);
    if (entry) entry.rooms.delete(compositeKey);
    loadQueue.abort(compositeKey);
    return true;
  }, []);

  const disconnectSession = useCallback((compositeKey) => {
    // compositeKey IS the project identity - no need to build it
    if (!compositeKey) {
      const error = 'No project specified for disconnect';
      logger.warn(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.disconnect',
        '⚠️ disconnectSession:',
        { error }
      );
      return { success: false, error };
    }

    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.disconnect',
      'Disconnecting project UI:',
      { compositeKey, message: '(client stops receiving; CLI session keeps running)' }
    );

    // Actually STOP receiving: leave this project's room so the server stops sending
    // its session-output to us. The shared server socket stays up for other projects
    // and the CLI keeps running server-side (docs bug 2026-07-16: "disconnected" was a
    // UI-only flag that still processed and announced events).
    leaveProjectRoom(compositeKey);

    // Drive the session-view machine into its first-class 'disconnected' state
    // (2026-07-16). The mirror derives sessionStatus 'active' + isDisconnected=true,
    // which the rail reads to move this session into the server list. No side flag.
    sendSessionEvent(compositeKey, 'DISCONNECT');

    // Keep session metadata so user can reconnect later
    // (sessionStorage.claudeSessionId and localStorage.claudeLastSessionMetadata stay intact)

    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.disconnect',
      'Disconnected - left the room; CLI session is still running and can be rejoined'
    );

    return { success: true };
  }, [sendSessionEvent, leaveProjectRoom]);

  /**
   * Join an existing session (for reconnection or multi-client viewing)
   * @param {string} sessionId - Session ID to join
   * @param {boolean} isAutoReconnect - Whether this is an auto-reconnect attempt
   * @param {string} targetProjectId - Optional target project ID (for multi-project management)
   * @param {string} serverId - Server ID (for correct routing when duplicate project_ids exist)
   * @returns {Promise<Object>} Session history or error
   */
  const joinSession = useCallback(async (sessionId, isAutoReconnect = false, targetProjectId = null, serverId = null) => {
    // Shared preamble: keys + reach the project (see resolveSessionTarget)
    const target = await resolveSessionTarget(targetProjectId, serverId, {
      op: 'joining session',
      nullLogOp: 'session_lifecycle.join',
      nullLogExtra: { session_id: sessionId, isAutoReconnect },
      noSocketLabel: 'join session'
    });
    if (!target.ok) return { success: false, error: target.error };
    const { compositeKey, socket: targetSocket, serverUrl } = target;

    // Guard against busy states - prevent joining during transitions.
    // Reads the LIVE lifecycle machine (011 round 3) — the 010 F-1/R-2
    // stale-snapshot wedge is structurally impossible. Join from 'active' is
    // legal (START while active = replace in the shared table).
    const targetStatus = compositeKey ? getSessionMachine(compositeKey).state : 'idle';
    if (targetStatus === 'starting' || targetStatus === 'stopping' || targetStatus === 'restarting') {
      const error = 'Session busy - please wait';
      if (compositeKey) setSessionError(error, compositeKey);
      return { success: false, error };
    }

    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.reconnect',
      'Joining session:',
      { session_id: sessionId, isAutoReconnect, compositeKey, serverUrl }
    );
    // Resuming a disconnected slot fires RECONNECT (the semantic reconnect event);
    // a plain join fires START. Both land in 'starting' → the mirror clears
    // isDisconnected (only 'disconnected' derives the flag). The busy guard above
    // already read targetStatus BEFORE this transition, so it's the prior state.
    sendSessionEvent(compositeKey, targetStatus === 'disconnected' ? 'RECONNECT' : 'START');

    return new Promise((resolve) => {
      // An automatic rejoin is not the user's request: it waits without a notice.
      const settle = watchSessionAck({
        socket: targetSocket,
        serverUrl,
        resolve,
        compositeKey,
        pendingStatus: 'starting',
        warnOp: 'session_lifecycle.reconnect',
        notice: !isAutoReconnect,
        errorEvent: 'START_ABORT' // starting → idle; the next reconnect rejoins
      });

      // MULTI-SERVER: Use the correct socket
      targetSocket.emit('join-session', { session_id: sessionId }, (response) => {
        settle();
        if (response.success) {
          logger.info(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.reconnect',
            '✅ Joined session successfully'
          );
          setCurrentSession({ session_id: sessionId }, compositeKey);
          sendSessionEvent(compositeKey, 'START_OK'); // → active

          // Its history: the newest page.
          if (response.history && response.history.length > 0) {
            const deduplicated = showHistoryPage(compositeKey, response);
            logger.log(LOG_CATEGORIES.MESSAGE_PIPELINE, 'message_pipeline.history', '📜 Joined with history:', { count: deduplicated.length, total: response.total });

            // Working: the server says when it can (see history-loaded above).
            const lastMessage = deduplicated[deduplicated.length - 1];
            const isDone = typeof response.working === 'boolean' ? !response.working : (!lastMessage || isDoneEnoughMessage(lastMessage));
            if (!isDone) {
              logger.log(
                LOG_CATEGORIES.SESSION_LIFECYCLE,
                'session_lifecycle.working',
                `Restoring isWorking=true for ${compositeKey} after joinSession history load`
              );
              isWorkingRef.current.set(compositeKey, true);
              setIsWorking(true, compositeKey);
            } else {
              // Explicitly set isWorking=false when session is done
              logger.log(
                LOG_CATEGORIES.SESSION_LIFECYCLE,
                'session_lifecycle.working',
                `Setting isWorking=false for ${compositeKey} - session history shows done state`
              );
              isWorkingRef.current.set(compositeKey, false);
              setIsWorking(false, compositeKey);
            }
          } else {
            // No history = not working
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.working',
              `Setting isWorking=false for ${compositeKey} - no history to restore`
            );
            isWorkingRef.current.set(compositeKey, false);
            setIsWorking(false, compositeKey);
          }

          resolve(response);
        } else {
          // Log level depends on whether this was auto-reconnect (expected) or manual (error)
          if (isAutoReconnect) {
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.reconnect',
              'Previous session expired (expected):',
              { error: response.error }
            );
            // Auto-reconnect failed = no session to rejoin, ready for new session
            sendSessionEvent(compositeKey, 'START_ABORT'); // starting → idle
          } else {
            logger.error(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.errors',
              '❌ Failed to join session:',
              { error: response.error }
            );
            setSessionError(response.error, compositeKey);
            sendSessionEvent(compositeKey, 'START_FAIL'); // starting → error
          }

          resolve(response);
        }
      });
    });
  }, [resolveSessionTarget, projectStates]);

  /**
   * RECONNECT after a Disconnect: follow the project again and join its room,
   * by project, with its history (reachProject). The menu says the outcome.
   * @param {string} targetProjectId - project id or composite key
   * @param {string} serverId - Server ID (for correct routing when duplicate project_ids exist)
   * @returns {Promise<{success: boolean, running?: boolean, error?: string}>}
   */
  const reconnectSession = useCallback(async (targetProjectId = null, serverId = null) => {
    const target = await resolveSessionTarget(targetProjectId, serverId, {
      op: 'reconnecting session',
      nullLogOp: 'session_lifecycle.reconnect',
      noSocketLabel: 'reconnect',
      setErrorOnNoSocket: false,
      quiet: true
    });
    if (!target.ok) return { success: false, error: target.error };
    const { compositeKey, rejoined } = target;
    const running = getSessionMachine(compositeKey).state !== 'idle';
    const result = rejoined
      ? { success: true, ...rejoined }
      : { success: true, running, session_id: running ? (projectStatesRef.current[compositeKey]?.currentSession?.session_id || null) : null };
    logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.reconnect', 'Reconnect answered', { compositeKey, ...result });
    return result;
  }, [resolveSessionTarget]);

  // ============================================================================
  // SESSION RECONNECTION ON PAGE LOAD
  // ============================================================================

  useEffect(() => {
    // Wait for currentWorkingDir to be available before attempting reconnection
    // This prevents the race condition where backend query runs with workdir=null
    if (!currentWorkingDir) {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.reconnect',
        'Waiting for currentWorkingDir before reconnection'
      );
      return;
    }

    // Only attempt reconnection once WebSocket is ACTUALLY connected
    // CRITICAL: Do NOT auto-rejoin if user just intentionally stopped the session
    // MULTI-SERVER: Check if we have any connected socket in the pool
    // CRITICAL: Only attempt reconnection ONCE per mount to prevent infinite loops
    const hasConnectedSocket = Array.from(socketPoolRef.current.values()).some(
      entry => entry.socket && entry.socket.connected
    );
    // Per-project intentional stop check: projectId is the hook parameter (compositeKey)
    const isIntentionalStopForProject = projectId && isIntentionalStopRef.current[projectId];
    if (!hasConnectedSocket || isReconnecting || currentSession || isIntentionalStopForProject || hasAttemptedReconnectionRef.current) {
      return;
    }

    // MULTI-SERVER: Get socket for current project
    // Note: projectId here is the hook parameter, which should be a compositeKey if set
    const socketInfo = getSocketForProject(projectId);
    if (!socketInfo || !socketInfo.socket.connected) {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.reconnect',
        'Waiting for socket connection before reconnection',
        { project_id: projectId }
      );
      return;
    }

    const { socket: targetSocket, serverUrl: targetServerUrl } = socketInfo;

    // Mark that we've attempted reconnection to prevent infinite loops
    hasAttemptedReconnectionRef.current = true;

    // Check for stored session ID (try both sessionStorage and localStorage)
    // Use projectId (compositeKey) for storage key isolation
    let storedSessionId = sessionStorage.getItem(getSessionStorageKey('claudeSessionId', projectId));

    // If not in sessionStorage, check localStorage metadata (survives page refresh)
    if (!storedSessionId) {
      const lastSessionMetadata = localStorage.getItem(getLocalStorageKey('claudeLastSessionMetadata', projectId));
      if (lastSessionMetadata) {
        try {
          const metadata = JSON.parse(lastSessionMetadata);
          storedSessionId = metadata.sessionId;
          logger.log(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.metadata',
            'Found session ID in localStorage metadata:',
            storedSessionId
          );
        } catch (error) {
          logger.error(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.errors',
            '❌ Failed to parse localStorage metadata',
            { error }
          );
        }
      }
    }

    // DEFENSE IN DEPTH: If no stored session, query backend for active sessions in this workdir
    if (!storedSessionId) {
      logger.log(
        LOG_CATEGORIES.SESSION_LIFECYCLE,
        'session_lifecycle.reconnect',
        'No stored session found - checking backend for active sessions...'
      );
      setIsReconnecting(true, projectId);

      // Query backend for active sessions in current working directory
      // MULTI-SERVER: Use the correct socket for this project
      // emitAck waits for the answer however slow, and rejects when the socket
      // is not connected or drops first: the .catch clears 'reconnecting' then,
      // so a lost answer never leaves the project stuck reconnecting.
      emitAck(targetSocket, 'get-sessions-by-workdir', { working_dir: currentWorkingDir })
        .then((response) => {
          if (response.success && response.sessions && response.sessions.length > 0) {
            // Found active session(s) - join the most recent one
            const mostRecentSession = response.sessions[0]; // Already sorted by backend
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.reconnect',
              '🔄 Found active session from backend query:',
              mostRecentSession.id
            );

            // FIX P1-2: Pass projectId (compositeKey) to joinSession for correct state isolation
            // If projectId is null (shared hook), joinSession will use the sessionId alone
            // which may work for single-server but breaks multi-server isolation
            joinSession(mostRecentSession.id, true, projectId)
              .then((joinResponse) => {
                if (joinResponse.success) {
                  logger.info(
                    LOG_CATEGORIES.SESSION_LIFECYCLE,
                    'session_lifecycle.reconnect',
                    '✅ Successfully recovered session from backend query'
                  );
                  setIsReconnecting(false, projectId);
                } else {
                  logger.log(
                    LOG_CATEGORIES.SESSION_LIFECYCLE,
                    'session_lifecycle.reconnect',
                    '❌ Failed to join session from backend query:',
                    { error: joinResponse.error }
                  );
                  setIsReconnecting(false, projectId);
                  // Don't show error here - this is a normal "no session" state
                }
              })
              .catch((error) => {
                // joinSession rejected — without this .catch the project would stay
                // 'reconnecting' forever. Clear the flag and log the exception.
                logger.error(
                  LOG_CATEGORIES.SESSION_LIFECYCLE,
                  'session_lifecycle.errors',
                  '❌ Exception joining session from backend query',
                  { error }
                );
                setIsReconnecting(false, projectId);
              });
          } else {
            // No active sessions found - this is NORMAL for first startup
            logger.info(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.reconnect',
              '✅ Ready to start - no previous session to resume'
            );
            setIsReconnecting(false, projectId);
            // Don't show error - this is the expected state for a fresh start
          }
        })
        .catch((error) => {
          logger.warn(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.errors',
            'get-sessions-by-workdir got no answer',
            { error: error.message }
          );
          setIsReconnecting(false, projectId);
        });

      return; // Exit early - backend query will handle reconnection
    }

    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.reconnect',
      '🔄 Socket connected and ready, attempting to rejoin session:',
      storedSessionId
    );
    setIsReconnecting(true, projectId);

    // Attempt to rejoin the session using stored sessionId
    // FIX P1-2: Pass projectId (compositeKey) for correct multi-server state isolation
    joinSession(storedSessionId, true, projectId)  // isAutoReconnect=true
      .then((response) => {
        if (response.success) {
          logger.info(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.reconnect',
            '✅ Successfully rejoined session'
          );
          setIsReconnecting(false, projectId);
        } else {
          // Failed to rejoin - check if normal expiration or error
          const errorMsg = response.error || '';
          const isSessionExpired = errorMsg.includes('Session not found') || errorMsg.includes('not found');

          // ALWAYS keep working_dir metadata (for Resume button)
          // But mark whether messages are valid

          if (isSessionExpired) {
            // SCENARIO A: Normal expiration - messages still valid
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.reconnect',
              '🔄 Session expired - keeping metadata AND messages'
            );

            sessionStorage.removeItem(getSessionStorageKey('claudeSessionId', projectId));
            // Keep localStorage - both metadata AND messages valid
            // Messages will be restored on Resume

            setIsReconnecting(false, projectId);
            logger.info(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.reconnect',
              '✅ Resume available with message restore'
            );

          } else {
            // SCENARIO B: Actual error - clear messages but keep working_dir
            logger.log(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.reconnect',
              '❌ Error - keeping working_dir, clearing messages'
            );

            sessionStorage.removeItem(getSessionStorageKey('claudeSessionId', projectId));

            // Get metadata to preserve working_dir
            const metadataStr = localStorage.getItem(getLocalStorageKey('claudeLastSessionMetadata', projectId));
            if (metadataStr) {
              try {
                const metadata = JSON.parse(metadataStr);
                // Keep working_dir, but mark messages as invalid
                const cleanMetadata = {
                  workingDir: metadata.workingDir,
                  timestamp: Date.now(),
                  messagesValid: false  // Flag: don't restore messages
                };
                localStorage.setItem(getLocalStorageKey('claudeLastSessionMetadata', projectId), JSON.stringify(cleanMetadata));
              } catch (e) {
                // Bad metadata, clear it
                localStorage.removeItem(getLocalStorageKey('claudeLastSessionMetadata', projectId));
              }
            }

            // Clear message history (unreliable)
            localStorage.removeItem(getLocalStorageKey('claudeSessionMessages', projectId));

            setIsReconnecting(false, projectId);
            logger.info(
              LOG_CATEGORIES.SESSION_LIFECYCLE,
              'session_lifecycle.reconnect',
              '✅ Resume available (fresh start in same dir)'
            );
          }
        }
      })
      .catch((error) => {
        // Catch block = actual error (SCENARIO B)
        logger.error(
          LOG_CATEGORIES.SESSION_LIFECYCLE,
          'session_lifecycle.errors',
          '❌ Exception during reconnect',
          { error }
        );

        sessionStorage.removeItem(getSessionStorageKey('claudeSessionId', projectId));

        // Keep working_dir, clear messages
        const metadataStr = localStorage.getItem(getLocalStorageKey('claudeLastSessionMetadata', projectId));
        if (metadataStr) {
          try {
            const metadata = JSON.parse(metadataStr);
            const cleanMetadata = {
              working_dir: metadata.working_dir,
              timestamp: Date.now(),
              messagesValid: false
            };
            localStorage.setItem(getLocalStorageKey('claudeLastSessionMetadata', projectId), JSON.stringify(cleanMetadata));
          } catch (e) {
            localStorage.removeItem(getLocalStorageKey('claudeLastSessionMetadata', projectId));
          }
        }

        localStorage.removeItem(getLocalStorageKey('claudeSessionMessages', projectId));
        setIsReconnecting(false, projectId);
      });
  }, [isConnected, currentSession, joinSession, currentWorkingDir]);

  /**
   * Send input to the current session
   * @param {string|Array} input - User input to send to Claude. Can be:
   *   - A string (text-only content)
   *   - An array of content blocks (with images): [{type: 'text', text: '...'}, {type: 'image', source: {...}}]
   * @param {string} [explicitSessionId] - Optional explicit sessionId (for multi-project support)
   * @param {string} [targetProjectId] - Optional target project ID
   * @param {string} [serverId] - Server ID (for correct routing when duplicate project_ids exist)
   * @param {{onSend?: () => void}} [options] - onSend: called as the input goes to the server
   *   (never for a send refused before it went)
   * @returns {Promise<Object>} Success or error
   */
  const sendInput = useCallback(async (input, explicitSessionId = null, targetProjectId = null, serverId = null, { onSend = null } = {}) => {
    // Use explicit sessionId if provided, otherwise fall back to current session
    let sessionIdToUse = explicitSessionId || currentSession?.session_id;

    // Shared preamble: keys + session guard + reach the project (see resolveSessionTarget)
    const target = await resolveSessionTarget(targetProjectId, serverId, {
      op: 'sending input',
      // sendInput's original null-key log had no details object and a different category
      onNullKey: (error) => logger.error(LOG_CATEGORIES.MESSAGE_PIPELINE, 'message_pipeline.send', error),
      beforeSocket: ({ compositeKey }) => {
        if (!sessionIdToUse) {
          const error = 'No active session to send input to';
          setSessionError(error, compositeKey);
          return error;
        }
        return null;
      },
      noSocketLabel: 'send input',
      notReached: (reason) => `Not sent: ${reason}`
    });
    if (!target.ok) return { success: false, error: target.error };
    const { compositeKey, socket: targetSocket, serverUrl, rejoined } = target;

    // SENT WHILE DISCONNECTED: joined again first (reachProject), then sent -
    // the reply comes to the room, and a page outside it never sees it. A
    // session that ended while away takes nothing: the send is refused, said,
    // and the text kept.
    if (rejoined) {
      if (!rejoined.running) {
        setSessionError(NOT_SENT_STOPPED, compositeKey);
        return { success: false, error: NOT_SENT_STOPPED };
      }
      if (rejoined.session_id) sessionIdToUse = rejoined.session_id;
    }

    // Determine if input has content (handles both string and array)
    const hasContent = typeof input === 'string'
      ? input.trim()
      : Array.isArray(input) && input.length > 0;

    const isArrayContent = Array.isArray(input);
    const imageCount = isArrayContent
      ? input.filter(block => block.type === 'image').length
      : 0;

    logger.log(
      LOG_CATEGORIES.MESSAGE_PIPELINE,
      'message_pipeline.send',
      'Sending input to session:',
      {
        is_array_content: isArrayContent,
        image_count: imageCount,
        session_id: sessionIdToUse,
        preview: isArrayContent
          ? `[${input.length} blocks]`
          : (input?.substring?.(0, 50) || '')
      }
    );

    // This view's own id for the prompt: on the copy shown now and on the send.
    const clientMessageId = newClientMessageId();

    // OPTIMISTIC UPDATE: Add user message immediately before server response
    if (hasContent) {
      // For display purposes, create a display-friendly content
      let displayContent;
      if (isArrayContent) {
        // Create display text with [Image] placeholders
        displayContent = input.map(block => {
          if (block.type === 'text') return block.text;
          if (block.type === 'image') return '[Image]';
          return '';
        }).join(' ');
      } else {
        displayContent = input.trim();
      }

      const optimisticUserMessage = {
        id: `user-optimistic-${Date.now()}`,
        role: 'user',
        type: 'user',
        content: displayContent,
        has_images: isArrayContent && imageCount > 0,
        image_count: imageCount,
        timestamp: Date.now(),
        // The user's own prompt, the same kind as the server's copy: shown, never read aloud.
        primary_category: 'USER',
        secondary_type: 'user_text',
        // The server's copy carries this id back, so it is known as this one (isOwnPromptEcho).
        metadata: { client_message_id: clientMessageId }
      };

      setMessages(prev => [...prev, optimisticUserMessage], compositeKey);
      logger.log(
        LOG_CATEGORIES.MESSAGE_PIPELINE,
        'message_pipeline.optimistic',
        '✨ Added optimistic user message (sendInput)',
        { has_images: imageCount > 0, compositeKey, client_message_id: clientMessageId }
      );
    }

    return new Promise((resolve) => {
      const settle = watchSessionAck({
        socket: targetSocket,
        serverUrl,
        resolve,
        compositeKey,
        warnCategory: LOG_CATEGORIES.MESSAGE_PIPELINE,
        warnOp: 'message_pipeline.send'
      });

      onSend?.();
      // MULTI-SERVER: Use the correct socket for this project
      targetSocket.emit('send-input', {
        session_id: sessionIdToUse,
        input,
        client_message_id: clientMessageId
      }, (response) => {
        settle();
        if (response.success) {
          logger.info(
            LOG_CATEGORIES.MESSAGE_PIPELINE,
            'message_pipeline.send',
            'Input sent successfully',
            { serverUrl }
          );
          resolve(response);
        } else {
          logger.error(
            LOG_CATEGORIES.MESSAGE_PIPELINE,
            'message_pipeline.send',
            '❌ Failed to send input:',
            { error: response.error, serverUrl }
          );
          setSessionError(response.error, compositeKey);
          resolve(response);
        }
      });
    });
  }, [currentSession, projectId, resolveSessionTarget]);

  /**
   * Clear messages (for UI reset)
   * @param {string} targetProjectId - Optional composite key (defaults to hook's projectId)
   */
  const clearMessages = useCallback((targetProjectId = null) => {
    setMessages([], targetProjectId || projectId);
  }, [projectId]);

  /**
   * Clear session history (both frontend and backend)
   * Keeps session running but clears message buffer
   *
   * @param {string} compositeKey - Project composite key (serverId:projectId)
   * @returns {Promise<{success: boolean, error?: string}>}
   */
  const clearSessionHistory = useCallback(async (compositeKey) => {
    // FIX P1-1: Accept compositeKey parameter instead of using hook's projectId
    // When called from shared hook (projectId=null), we need the caller to pass the key
    const targetKey = compositeKey || projectId;

    // Get project-specific state for session info
    const projectState = projectStatesRef.current[targetKey];
    const sessionToUse = projectState?.currentSession || currentSession;

    if (!sessionToUse) {
      const error = 'No active session to clear history';
      setSessionError(error, targetKey);
      return { success: false, error };
    }

    // Shared preamble: reach the project (see resolveSessionTarget)
    const target = await resolveSessionTarget(targetKey, null, { op: 'clearing history', noSocketLabel: 'clear history' });
    if (!target.ok) return { success: false, error: target.error };
    const { socket: targetSocket, serverUrl } = target;

    logger.log(
      LOG_CATEGORIES.SESSION_LIFECYCLE,
      'session_lifecycle.history_clear',
      'Clearing session history:',
      { session_id: sessionToUse.session_id, serverUrl, compositeKey: targetKey }
    );

    // Clear frontend messages immediately
    setMessages([], targetKey);

    return new Promise((resolve) => {
      const settle = watchSessionAck({
        socket: targetSocket,
        serverUrl,
        resolve,
        compositeKey: targetKey,
        warnOp: 'session_lifecycle.history_clear'
      });

      // MULTI-SERVER: Use the correct socket
      targetSocket.emit('clear-session-history', {
        session_id: sessionToUse.session_id
      }, (response) => {
        settle();
        if (response.success) {
          logger.info(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.history_clear',
            '✅ Session history cleared successfully'
          );
          resolve(response);
        } else {
          logger.error(
            LOG_CATEGORIES.SESSION_LIFECYCLE,
            'session_lifecycle.errors',
            '❌ Failed to clear session history:',
            { error: response.error }
          );
          setSessionError(response.error, targetKey);
          resolve(response);
        }
      });
    });
  }, [currentSession, projectId, resolveSessionTarget]);

  /**
   * Clear session error
   * @param {string} targetProjectId - Optional composite key (defaults to hook's projectId)
   */
  const clearError = useCallback((targetProjectId = null) => {
    const targetKey = targetProjectId || projectId;
    setSessionError(null, targetKey);
    setConnectionError(null);
  }, [projectId]);

  /**
   * FORGET PROJECTS (020 M5, L8): every per-project record this page keeps -
   * room, lifecycle machine, the per-project refs, the state -
   * for each project `isGone(compositeKey)` names. A removed server forgets all
   * of its projects; a project removed or deleted here forgets itself.
   * @param {(compositeKey: string) => boolean} isGone
   */
  const forgetProjects = useCallback((isGone) => {
    const gone = (k) => isGone(String(k));
    loadQueue.abort(gone);
    for (const key of [...joinedRoomsRef.current]) if (gone(key)) joinedRoomsRef.current.delete(key);
    for (const entry of socketPoolRef.current.values()) for (const key of [...entry.rooms]) if (gone(key)) entry.rooms.delete(key);
    for (const key of [...sessionMachinesRef.current.keys()]) if (gone(key)) sessionMachinesRef.current.delete(key);
    for (const ref of [isLoadingHistoryRef, replaceOnReplayRef, pendingJoinsRef, historyLoadStartRef, isCompactingRef, isWorkingRef]) {
      for (const k of [...ref.current.keys()]) if (gone(k)) ref.current.delete(k);
    }
    for (const k of Object.keys(isIntentionalStopRef.current)) if (gone(k)) delete isIntentionalStopRef.current[k];
    setProjectStates(prev => {
      const keys = Object.keys(prev).filter(gone);
      if (!keys.length) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  }, []);

  /**
   * Cleanup resources when a server is removed from settings
   * Called by: handleServerRemove in AppWithSidebar
   * @param {string} serverUrl - The server URL being removed
   * @param {string} serverId - The server ID (for composite key matching)
   */
  const cleanupServerResources = useCallback((serverUrl, serverId) => {
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'socket_pool.cleanup_start',
      'Starting cleanup for removed server', { serverUrl, serverId });

    // 1. Its connection goes.
    releaseConnection(serverUrl);

    // 2. Every project of this server goes with it (020 M5).
    if (serverId) {
      forgetProjects((key) => key.startsWith(`${serverId}:`));
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'socket_pool.cleanup_complete', 'Cleanup complete', { serverUrl, serverId });
    } else {
      logger.warn(LOG_CATEGORIES.APP_LIFECYCLE, 'socket_pool.cleanup_no_serverid',
        'No serverId provided, only socket cleaned up', { serverUrl });
    }
  }, [forgetProjects, releaseConnection]);

  // ============================================================================
  // RETURN API
  // ============================================================================

  return {
    // Connection state
    isConnected,
    connectionError,
    connectionStatus, // 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'disconnecting'
    serverStatuses, // Per-server connection status (live updates on disconnect)

    // Session state (current project)
    currentSession,
    sessionStatus,
    messages,
    sessionError,
    currentWorkingDir,
    isReconnecting, // True when attempting to rejoin session after page refresh
    canResume, // True if previous session metadata exists for resume
    isCompacting, // True when conversation is being compacted (manual or auto)

    // Multi-project state
    allProjectStates: projectStates, // All projects' states (for sidebar display)

    // History loading state (for UI message processing)
    isLoadingHistoryRef, // Ref to Set of project IDs currently loading history

    // Actions
    connectServer,     // rail right-click: Connect (resume a stopped/disconnected server)
    disconnectServer,  // rail right-click: Disconnect / Stop retries
    startSession,
    stopSession,
    interruptSession, // toolbar Stop: end the current turn, keep the session
    restartSession,
    disconnectSession,
    reconnectSession,
    joinSession,
    sendInput,
    clearMessages,
    clearSessionHistory,
    loadOlderHistory,
    clearError,
    setSessionError,  // Set client-side error (for validation errors, etc.)
    joinProjectRoom,
    initializeProjectStates, // Pre-batch state init for multiple projects (avoids per-project re-renders)
    cleanupServerResources,  // Cleanup socket, mappings, rooms, states when server removed
    forgetProjects,          // Forget everything kept for projects removed or deleted here
    markSessionRead,  // Clear hasUnreadResponse when user views session
    updateProjectState,  // Merge arbitrary properties into a project's state (for isDeleting/deleteError)
    getSocketForServer: (serverUrl) => socketPoolRef.current.get(serverUrl) || null
  };
}

export default useClaudeCodeSession;
