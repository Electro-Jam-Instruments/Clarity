/**
 * useUnifiedSession - React hook for Copilot CLI sessions
 *
 * Connects to the /unified socket namespace and manages session state.
 * Outputs the same state shape expected by UnifiedMessageDisplay,
 * enabling reuse of all existing accessible UI components.
 *
 * State shape:
 * - messages[]           - Normalized messages array (completed messages)
 * - streamingMessageId   - ID of the message currently being streamed
 * - streamingContent     - Accumulated text content for the streaming message
 * - isStreaming           - Whether a prompt is in progress
 * - error                - Current error message (null if none)
 * - sessionState         - 'disconnected' | 'connected' | 'starting' | 'ready' | 'streaming'
 *                          (a pure projection of the lifecycle machines — see below)
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { createSocket, subscribeToManager, releaseSocket as closeSocketForGood, isHeld, SERVER_SOCKET_CONNECTED } from '../services/socketConnection.js';
import { revalidateServerCapabilities } from '../services/agents.js';
import { extractNextPhrase } from '../../../shared/utils/streamingPhraseBreaker.js';
import { createTransportMachine } from '../../../shared/lifecycle/transportMachine.js';
import { createSessionViewMachine } from '../../../shared/lifecycle/sessionViewMachine.js';
import { keepRecent, canLoadOlder } from '../utils/messageLimit.js';
import { HISTORY_PAGE } from '@shared/config/historyPage.js';
import { isSubagentStart } from '@shared/utils/rowKinds.js';
import { isUnattended } from '@shared/config/sentBy.js';
import { newClientMessageId } from '../utils/ownMessage.js';
import { loadQueue } from '../services/loadQueue.js';
import { watchAck, connectionLostWords } from '../utils/socketAck.js';

// ROUND 3 (docs/research/011 §3.4, 2026-07-15): lifecycle state lives in TWO
// machines — a transport machine (this hook's /unified socket) and the shared
// session-view machine (ONE definition for both session families). The
// machines are the single writers; the exposed `sessionState` string is a
// pure PROJECTION into this hook's pinned vocabulary
// ('disconnected' | 'connected' | 'starting' | 'ready' | 'streaming') so the
// external contract (SessionView + the useUnifiedSession fence) is
// unchanged. Transport states without a projection entry (connecting,
// reconnecting, stopped) write nothing — exactly the sites that never wrote
// sessionState before.
const TRANSPORT_PROJECTION = {
  connected: 'connected',
  disconnected: 'disconnected',
  error: 'disconnected'
};
const VIEW_PROJECTION = {
  idle: 'connected',
  starting: 'starting',
  active: 'ready',
  turn: 'streaming',
  stopping: 'connected', // pinned: the local stop reset is synchronous
  restarting: 'starting',
  error: 'connected', // pinned: a failed start recovers to 'connected'
  disconnected: 'disconnected' // user disconnect — matches the transport projection
};

// THE SERVER CLOSES EVERY STREAM AND ENDS EVERY TURN (WP4). This hook used to
// guess both: a watchdog timer closed a stream opened outside a turn, two quiet
// usage pulses closed a bubble, a change of kind closed the last one, and the
// send's ack ended the turn - for the device that sent it only. Now:
//   - a streamed message ends when the server sends its last piece, with
//     metadata.is_final (AcpProviderBase._closeStream) - and only then;
//   - a turn starts and ends on 'unified:working' - and only then;
//   - the send's ack says only whether the prompt was accepted.
// The device that sent a prompt and every other device run the same code: each
// sees the prompt when the server sends it, and the turn when the server says.

// ============================================================================
// MODULE-LEVEL /unified SOCKET REGISTRY (StrictMode / HMR socket dedup)
// ============================================================================
// useUnifiedSession opens ONE /unified socket per (serverUrl + projectId). React
// StrictMode mounts every component twice (mount → unmount → mount) and Vite HMR
// replaces this module on save; without a shared registry each of those churns
// would open a SECOND socket into the same session room. Two live sockets both
// receive the server's streamed phrases and BOTH drive the screen-reader
// announcer, so the blind user hears every phrase twice ("the same thing over and
// over"). This module-level Map lets a remount REUSE the socket a prior mount
// created instead of opening a duplicate — the ACP-family counterpart to
// useServerConnections' globalSocketPool + globalCleanupTimeout hardening,
// adapted to this hook's single-socket-per-project architecture.
//
// KEYED ON THE PROJECT, not the session (2026-08-02). The server now names each
// RUN uniquely, so a session name is no longer stable across a restart — keying
// on it would strand the socket the moment a session was replaced. The project
// view is the thing that owns one connection.
//
// Key:   `<serverUrl>/unified::<projectId>`
// Entry: { socket, disposeTimer }
const unifiedSocketRegistry = new Map();

const unifiedRegistryKey = (serverUrl, projectId) => `${serverUrl}/unified::${projectId ?? ''}`;

// NO local-attachment marker (2026-08-02). The 2026-07-20 marker recorded, per
// tab, which ACP sessions "this client opened", and gated every promotion path
// (connect-rejoin, session-started broadcast) on it. That contradicts the
// governing rule: sessions live on the SERVER, every client connects to every
// running session, and the list shows EVERYTHING RUNNING ANYWHERE.
//
// Its removal also fixes the stranding bug: after another machine pressed New,
// the replace fired session-ended (clearing this tab's marker), so the
// REPLACEMENT's session-started was rejected and this client sat idle forever
// while still receiving that very session's output.

// Cancel a pending deferred teardown (a remount is reclaiming the socket).
function cancelUnifiedDispose(key) {
  const entry = unifiedSocketRegistry.get(key);
  if (entry && entry.disposeTimer) {
    clearTimeout(entry.disposeTimer);
    entry.disposeTimer = null;
  }
}

// Defer a socket's teardown by one macrotask. A StrictMode remount runs its
// connect() synchronously BEFORE this fires and cancels it (reclaiming the live
// socket, so nothing is stranded and the socket is never needlessly dropped). If
// no remount happens, the timer tears the socket down and drops the entry. This
// is the useUnifiedSession analogue of the Claude hook's globalCleanupTimeout
// "StrictMode cleanup race" guard.
function scheduleUnifiedDispose(key) {
  const entry = unifiedSocketRegistry.get(key);
  if (!entry) return;
  if (entry.disposeTimer) clearTimeout(entry.disposeTimer);
  entry.disposeTimer = setTimeout(() => {
    const live = unifiedSocketRegistry.get(key);
    if (!live || live.disposeTimer === null) return; // reclaimed by a remount, or reset
    closeSocketForGood(live.socket);   // the one teardown path (services/socketConnection.js)
    unifiedSocketRegistry.delete(key);
  }, 0);
}

// HMR: when Vite hot-replaces this module, disconnect every registered socket so a
// reload never strands the old module's live sockets (which would then double the
// transcript AND the announcements). Mirrors useServerConnections' HMR dispose.
// `import.meta.hot` is undefined under jest (see babel-plugin-import-meta), so this
// block is inert in tests.
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unifiedSocketRegistry.forEach((entry) => {
      if (entry.disposeTimer) clearTimeout(entry.disposeTimer);
      closeSocketForGood(entry.socket);
    });
    unifiedSocketRegistry.clear();
  });
}

// Test-only: clear the registry between tests so a socket registered by one test is
// never reused by the next (module state persists across a file's tests). No
// production path calls this.
export function __resetUnifiedSocketRegistry() {
  unifiedSocketRegistry.forEach((entry) => {
    if (entry.disposeTimer) clearTimeout(entry.disposeTimer);
  });
  unifiedSocketRegistry.clear();
}

/**
 * @param {Object} options
 * @param {string} options.serverUrl - Clarity server URL
 * @param {string} options.projectId - Project this view is for. The client asks
 *   the server what is running for THIS project; it does not name sessions.
 * @param {string} options.sessionType - 'copilot' | 'grok' | 'codex' (declared, not sniffed)
 * @param {boolean} options.autoConnect - Connect on mount (default: true)
 * @param {Function} options.onPromptSent - called once when a prompt THIS view
 *   sent reaches the agent, with the messages that arrived and are not drawn yet,
 *   oldest first (the caller says those, then "sent")
 */
// A replayed entry as shown: history, never said, never copied to the box.
const asHistory = (e) => ({ ...e, is_history: true, context: [...(e.context || []), 'history'] });

export function useUnifiedSession({
  serverUrl,
  project_id: projectId,
  session_type: sessionType,
  autoConnect = true,
  onPromptSent = null
} = {}) {
  const [messages, setMessagesState] = useState([]);
  // Every write keeps only the newest MESSAGE_LIMIT (020 M6): a long-open view
  // used to keep every message of every session for good.
  const setMessages = useCallback((next) => setMessagesState(prev => keepRecent(typeof next === 'function' ? next(prev) : next)), []);
  // OLDER HISTORY ON REQUEST: where the oldest shown entry sits on the
  // server, { start, older, older_counts } (older_counts: the rows before it,
  // by kind), from the join's first page and each older page since. null: what is shown is not a page of it (a whole replay, a cleared
  // list, or a server that sends no pages).
  const [historyPage, setHistoryPageState] = useState(null);
  const historyPageRef = useRef(null);
  const setHistoryPage = useCallback((page) => {
    const next = Number.isInteger(page?.start) && Number.isInteger(page?.older)
      ? { start: page.start, older: page.older, older_counts: page.older_counts || null } : null;
    historyPageRef.current = next;
    setHistoryPageState(next);
  }, []);
  const [isStreaming, _setIsStreaming] = useState(false);
  // Compacting now, as the server says it ('unified:compacting' and the join answer, #151).
  const [compacting, setCompacting] = useState(false);
  // THE MODEL THE SESSION IS REALLY RUNNING, as the server says - an
  // agent can refuse the one asked for (Codex: "Internal error") and run its
  // own default. modelRefused: the model it refused, said once by the view.
  const [runningModel, setRunningModel] = useState(null);
  const [modelRefused, setModelRefused] = useState(null);
  const [error, setError] = useState(null);
  // A TURN THAT FAILED while its session lives on (the server's 'prompt'
  // error: its lifecycle went back to ready, not to ended). Said and shown like
  // any error, but it does not make the session's status 'error' - a broken
  // session is told by its session-ended.
  const [turnError, setTurnError] = useState(null);
  const [sessionState, setSessionState] = useState('disconnected');
  const [streamingMessageId, setStreamingMessageId] = useState(null);
  const [streamingContent, setStreamingContent] = useState('');

  const socketRef = useRef(null);
  // EVERY ASK BRINGS THE NEWEST PAGE OF MESSAGES (Brett, 2026-11-19). Every
  // ACP project's view is mounted and asks what is running, in turn (loadQueue),
  // with its session's newest page - so it is ready before the user visits it,
  // and stays loaded: visiting it asks for nothing more.
  // The server has answered what is running here (the rail goes by it from then on).
  const [statusKnown, setStatusKnown] = useState(false);
  // THE CONNECTION DROPPED, AND THE SERVER HAS NOT SAID SINCE WHAT RUNS (issue
  // #170). A drop says nothing about the session: until the join's answer, or
  // any other word on it (sendView), the rail keeps what it last knew.
  const [awaitingServer, setAwaitingServer] = useState(false);
  // The view machine's state, as rendered. State, not the machine read at
  // render: a render between a drop and its state updates mixed the two.
  const [viewState, setViewState] = useState('idle');
  // THE SERVER NAMES SESSIONS (2026-08-02). This was a PROP the browser computed
  // as `${sessionType}-${projectId}` so it could work out what to join without
  // asking. That name identified a project SLOT rather than a RUN, so every
  // session ever run in a project shared it and a replaced session could not be
  // told from its replacement. It is now learned from the server — via
  // unified:join-project on connect, or the start ack — and changes per run.
  const [sessionId, setSessionId] = useState(null);
  const sessionIdRef = useRef(null);
  const adoptSessionId = useCallback((id) => {
    sessionIdRef.current = id ?? null;
    setSessionId(id ?? null);
  }, []);
  // THE NAME OF WHAT RUNS, IF THIS VIEW LACKS IT: a send needs it, and a start
  // in its place would replace a running session. Asks the server and adopts
  // its answer. True when the name is known.
  const joinRunning = useCallback(async () => {
    if (sessionIdRef.current) return true;
    const socket = socketRef.current;
    if (!socket?.connected) return false;
    const answer = await socket.emitWithAck('unified:join-project', { project_id: projectId, session_type: sessionType }).catch(() => null);
    if (answer?.ok && answer.running && answer.session_id && !sessionIdRef.current) adoptSessionId(answer.session_id);
    return !!sessionIdRef.current;
  }, [projectId, sessionType, adoptSessionId]);
  const messagesRef = useRef(messages);
  const isStreamingRef = useRef(false);
  const streamingMessageIdRef = useRef(null);
  const streamingContentRef = useRef('');
  const streamingTypeRef = useRef(null);
  // Stores: { type, role, primaryCategory, secondaryType, messageType }

  // Incremental screen-reader / TTS streaming announcement.
  // The announcer is driven by refs directly from the socket handler so phrase
  // extraction runs synchronously per delta — this bypasses React 18 automatic
  // batching, which collapses rapid intermediate state updates and made a
  // useEffect-based reader silently drop short/fast replies.
  const streamingAnnouncerRef = useRef(null);   // callback(phrase, typeInfo)
  const announcedLengthRef = useRef(0);          // how much of streamingContentRef has been spoken

  // SessionView registers its voice-routed announcer here so the hook can
  // speak phrases as they stream in, without going through React state.
  const registerStreamingAnnouncer = useCallback((callback) => {
    streamingAnnouncerRef.current = callback;
  }, []);

  const unregisterStreamingAnnouncer = useCallback(() => {
    streamingAnnouncerRef.current = null;
  }, []);

  // Flush any not-yet-spoken tail of the current stream to the announcer.
  // Must run BEFORE streaming refs are cleared (reads content + type).
  function flushStreamingAnnounce() {
    if (isUnattended(streamingTypeRef.current?.turn_sent_by)) return;
    const announcer = streamingAnnouncerRef.current;
    if (!announcer) return;
    const full = streamingContentRef.current || '';
    const remaining = full.substring(announcedLengthRef.current).trim();
    if (remaining) {
      announcer(remaining, streamingTypeRef.current);
    }
  }

  // "SENT": the ids this view put on the prompts it sent, until the server
  // hands each to the agent. The server carries the id back on the prompt
  // (metadata.client_message_id), so only the device that sent a prompt says
  // "sent" - every other device just shows it. A queued prompt comes back
  // marked queued first ("queued" was said on the press), and "sent" when the
  // server sends it again as its turn starts.
  const pendingSentRef = useRef(new Set());
  const onPromptSentRef = useRef(onPromptSent);
  onPromptSentRef.current = onPromptSent;
  // ARRIVED, NOT DRAWN YET: what the last render does not hold, oldest first. A
  // message is said once it is drawn, and "sent" as its event arrives, so "sent"
  // needs these to be said in its turn (issue #131). Not read off messagesRef: a
  // render between two events can set that one back (see appendMessages).
  const arrivedRef = useRef([]);
  useEffect(() => {
    if (arrivedRef.current.length === 0) return;
    const drawn = new Set(messages.map(m => m.id));
    arrivedRef.current = arrivedRef.current.slice(arrivedRef.current.findLastIndex(m => drawn.has(m.id)) + 1);
  }, [messages]);

  // NO PROMPT QUEUE HERE. A prompt sent during a turn goes to the server at
  // once, and the server's queue - the one queue - holds it until the turn is
  // over, and says it is queued (metadata.queued on the prompt it sends back).

  // Context use from the agent's last usage pulse { used, size, at } - kept after
  // the turn ends, for the status bar.
  const [usage, setUsage] = useState(null);
  // A TURN TO TELL OF HAS RUN since the view last said a reply was in (#168): one
  // that a person started, or that failed. The server says whose each turn is;
  // a turn of an agent or a program that ends well leaves this as it is.
  const turnToTellRef = useRef(false);
  const droppedInTurnRef = useRef(false);   // the connection dropped while a turn ran
  const noteTurnSender = useCallback((sender) => {
    if (!isUnattended(sender)) turnToTellRef.current = true;
  }, []);
  const takeTurnToTell = useCallback(() => {
    const due = turnToTellRef.current;
    turnToTellRef.current = false;
    return due;
  }, []);
  // Sub-agents still running while the session itself is free (2026-11-11).
  const [backgroundAgents, setBackgroundAgents] = useState(0);

  // ORDER-INDEPENDENCE GUARD (2026-07-16). An intentional disconnect() drives the
  // view machine to 'disconnected' AND tears the socket down, whose 'disconnect'
  // handler would otherwise fire TRANSPORT_LOST (which means idle from 'active').
  // Relying on DISCONNECT landing before that event is a timing assumption. This ref
  // is set before teardown and checked in the handler so TRANSPORT_LOST is skipped on
  // the intentional path — the outcome is 'disconnected' regardless of handler
  // ordering or sync-vs-async. Future agents: keep this; it is the belt to the
  // disconnected×TRANSPORT_LOST self-loop's suspenders (see sessionViewMachine).
  const intentionalDisconnectRef = useRef(false);

  // Lifecycle machines (011 §3.4 round 3) — the single writers of lifecycle
  // state. Illegal (late/duplicate) events are logged and ignored by design.
  const transportRef = useRef(null);
  if (!transportRef.current) {
    transportRef.current = createTransportMachine({
      name: `unified-transport:${projectId}`,
      onIllegal: (name, state, event) =>
        console.debug(`[useUnifiedSession] ignored illegal transport event ${event} in state ${state}`, { machine: name })
    });
  }
  const viewRef = useRef(null);
  if (!viewRef.current) {
    viewRef.current = createSessionViewMachine({
      name: `unified-view:${projectId}`,
      onIllegal: (name, state, event) =>
        console.debug(`[useUnifiedSession] ignored illegal session event ${event} in state ${state}`, { machine: name })
    });
  }

  // Fire a machine event and project the resulting state into sessionState.
  // Illegal events change nothing (the machine logs them), so they write no
  // projection — the pre-machine code had no write at those points either.
  const sendTransport = useCallback((event, ctx) => {
    const machine = transportRef.current;
    const legal = machine.can(event, ctx);
    const state = machine.send(event, ctx);
    if (legal) {
      const projected = TRANSPORT_PROJECTION[state];
      if (projected) setSessionState(projected);
    }
    return state;
  }, []);

  const sendView = useCallback((event, ctx) => {
    const machine = viewRef.current;
    const legal = machine.can(event, ctx);
    const state = machine.send(event, ctx);
    if (legal) setSessionState(VIEW_PROJECTION[state]);
    setViewState(state);
    if (event !== 'TRANSPORT_LOST') setAwaitingServer(false);
    return state;
  }, []);

  // Keep refs in sync
  sessionIdRef.current = sessionId;
  messagesRef.current = messages;

  // Wrapper to keep isStreamingRef in sync with state
  const setIsStreaming = useCallback((val) => {
    isStreamingRef.current = val;
    _setIsStreaming(val);
  }, []);

  // Build a finalized message from the current streaming refs
  function buildFinalizedMessage() {
    const typeInfo = streamingTypeRef.current || {
      type: 'text', role: 'assistant',
      primary_category: 'ASSISTANT', secondary_type: 'assistant_text',
      message_type: 'ASSISTANT:assistant_text'
    };
    return {
      id: streamingMessageIdRef.current,
      type: typeInfo.type,
      role: typeInfo.role,
      content: streamingContentRef.current,
      text_content: streamingContentRef.current,
      timestamp: new Date().toISOString(),
      primary_category: typeInfo.primary_category,
      secondary_type: typeInfo.secondary_type,
      message_type: typeInfo.message_type,
      context: [],
      wasStreamed: true,
      is_history: false,
      ...(typeInfo.turn_sent_by ? { turn_sent_by: typeInfo.turn_sent_by } : {}),
      metadata: { source: 'copilot-cli' }
    };
  }

  // Add to the transcript. The STATE is written as an update of what it holds
  // (prev => ...), never as a list built from the ref: a higher-priority render
  // (the user typing) can land between two messages and reset the ref to a
  // list without the first, and a list built from that ref would drop it. The
  // ref is moved too, for the checks that read it before the next render (the
  // echo and duplicate checks).
  function appendMessages(...msgs) {
    messagesRef.current = [...messagesRef.current, ...msgs];
    arrivedRef.current = [...arrivedRef.current, ...msgs];
    setMessages(prev => [...prev, ...msgs]);
  }

  // A replay from the server REPLACES what is shown - every one is the newest
  // page of the session's history; `page` (the answer) says where it sits.
  function showHistory(events, page = null) {
    const restored = events.map(asHistory);
    setMessages(restored);
    messagesRef.current = restored;
    arrivedRef.current = [];
    setHistoryPage(page);
  }

  // Reset streaming refs to clean state.
  // Flushes the remaining un-spoken tail first so the end of a phrase that
  // never got a terminal break (e.g. the final sentence of a short reply) is
  // still announced before the stream is torn down.
  function resetStreamingRefs() {
    flushStreamingAnnounce();
    streamingContentRef.current = '';
    streamingMessageIdRef.current = null;
    streamingTypeRef.current = null;
    announcedLengthRef.current = 0;
    setStreamingContent('');
    setStreamingMessageId(null);
  }

  // WHEN THE SERVER CAN NO LONGER CLOSE IT. A stream normally ends on the
  // server's is_final and nowhere else. This is for the few ends where that
  // last piece can never come: the session ended, the socket dropped, or the
  // user stopped and cleared the view. What was streamed is kept as a message
  // (its tail spoken), so nothing on screen is lost. No-op when nothing is open.
  const finalizeStreamingContent = useCallback(() => {
    if (streamingContentRef.current && streamingMessageIdRef.current) {
      appendMessages(buildFinalizedMessage());
    }
    resetStreamingRefs();
  }, []);

  /**
   * ASK WHAT IS RUNNING FOR THIS PROJECT (2026-08-02).
   *
   * The client used to compute a session name (`${sessionType}-${projectId}`)
   * and join it, so it could only ever find a session whose name it had already
   * guessed. It now asks, and the server answers with the name it gave the run —
   * the same model the Claude family has always used (join-project).
   *
   * A FUNCTION, not an inline block in the connect handler, because it has TWO
   * callers and having only one was a bug (2026-09-07): it lived inside
   * socket.on('connect'), and the socket pool is keyed on serverUrl + projectId,
   * which does NOT change when the agent does. Switching Grok -> Codex remounted
   * the view, adopted the still-connected socket, never fired 'connect' again,
   * and so never asked. The view sat there with no session — the server log
   * showed the old session stopped and the config written, then silence.
   */
  const askWhatIsRunning = useCallback((socket, { replaceShown = false } = {}) => {
    if (!socket || !projectId) return;

    // sessionType is sent so the server can refuse a session belonging to a
    // DIFFERENT agent. A project's agent can change while a session is live, and
    // "something is running for this project" is not the same question as
    // "a session of the agent this project now uses is running".
    socket.emit('unified:join-project', { project_id: projectId, session_type: sessionType, with_history: true }, (response) => {
      // Answered: the next session in the load queue goes (a failure shows on its row).
      loadQueue.finish(projectId, response?.ok ? {} : { error: response?.error || 'the server could not join it' });
      if (!response?.ok) return;
      setStatusKnown(true);
      setAwaitingServer(false);

      // Adopt the name the server gave this run. Every later send/stop/cancel
      // uses it; it changes whenever the session is replaced.
      adoptSessionId(response.session_id);
      // The last known context use, so the status bar has it at once.
      setUsage(response.running ? (response.usage || null) : null);
      setBackgroundAgents(response.running ? (response.background_agents || 0) : 0);
      setRunningModel(response.running ? (response.model || null) : null);

      // Restore history if there is any to restore — independent of whether the
      // session is live (a page refresh mid-session has both; a quiet session
      // that has not spoken yet has neither).
      //
      // ON A RECONNECT THE SERVER'S COPY REPLACES WHAT IS SHOWN (Brett,
      // 2026-10-31: away from a Codex session overnight, Server-C showed it far
      // behind until a page refresh). It was restored only into an EMPTY view,
      // so everything said while this socket was down never arrived. The Claude
      // family has always replaced on rejoin (the old Claude hook's markJoin).
      // Only the newest page comes; the answer says where it sits.
      if (response.buffered_events?.length > 0 && (replaceShown || messagesRef.current.length === 0)) {
        showHistory(response.buffered_events, response);
      }

      // Liveness comes from the SERVER SAYING SO (2026-08-02), never from "did
      // any output arrive?". Promoting on buffer length left a running but quiet
      // session — just started, or waiting on the user — looking idle, which is
      // how a live conversation got destroyed by a New.
      if (response.running) {
        sendView('SESSION_STARTED'); // → active (projection 'ready')
      } else if (viewRef.current.state === 'disconnected') {
        // Ended while this page was disconnected: it shows as stopped, never
        // as "Disconnected, session running" (Brett, 2026-11-18).
        sendView('SESSION_ENDED');
      }
      if (response.working || droppedInTurnRef.current) noteTurnSender(response.turn_sent_by);
      droppedInTurnRef.current = false;
      // Nothing running is nothing working: a turn this view saw start before
      // its connection dropped is over if its session is gone.
      applyServerWorkingRef.current(response.running ? response.working : false);
      setCompacting(!!response.compacting);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, sessionType, adoptSessionId, sendView]);

  // A TURN STARTS AND ENDS WHEN THE SERVER SAYS (2026-10-29, and WP4). Only the
  // client that sent a prompt used to know a turn was running; everyone else -
  // a reload, another device - showed "Ready" for the whole turn. Then the
  // sender still ended its turn on its own send's answer. Now every device
  // starts and ends the turn on 'unified:working' (and the join answer), and
  // on nothing else. The stream is not closed here: the server sends the last
  // piece of every message before it says the turn is over.
  const applyServerWorking = useCallback((working) => {
    if (typeof working !== 'boolean' || working === isStreamingRef.current) return;
    setIsStreaming(working);
    sendView(working ? 'SEND' : 'TURN_DONE'); // → 'streaming' / → 'ready'
  }, [sendView]);
  const applyServerWorkingRef = useRef(applyServerWorking);
  applyServerWorkingRef.current = applyServerWorking;

  // Connect to /unified namespace
  const connect = useCallback(() => {
    if (!serverUrl) return;

    const key = unifiedRegistryKey(serverUrl, projectId);

    // (1) TEARDOWN GUARD (bug fix 2026-07-15, research 010 F-4/R-6): in-place
    // reconnect while THIS instance still holds a socket (e.g. a Reconnect click).
    // Never stack a second socket + handler set on one instance — every event
    // would then be processed twice (doubled transcript AND doubled announcements).
    // Reuse a still-connected socket; tear a dead one down first, then recreate.
    const existing = socketRef.current;
    if (existing) {
      if (existing.connected) return existing;
      // Release the shared-manager subscription BEFORE dropping the socket —
      // removeAllListeners() acts on the SOCKET, never on socket.io (the Manager),
      // so without this the subscription is orphaned forever: subs.size never
      // reaches 0, the real manager listeners are never removed, and stale
      // handlers keep firing for a socket that no longer exists.
      closeSocketForGood(existing);
      socketRef.current = null;
      cancelUnifiedDispose(key);
      unifiedSocketRegistry.delete(key); // this dead socket was ours — drop it, recreate below
    }

    // (2) GET A SOCKET — adopt the live one a PRIOR mount parked in the module
    // registry for the SAME (serverUrl + projectId), or open a fresh one.
    // Reclaiming rather than opening a second /unified socket in the same room is
    // what stops the screen reader hearing every streamed phrase twice.
    //
    // EITHER WAY IT IS WIRED BELOW BY THE SAME CODE. That is the fix, and it is
    // the whole reason this is one path instead of two (bug fix 2026-09-08).
    //
    // THE BUG: an adopted socket kept the handlers the PREVIOUS mount put on it,
    // justified by "the remount is the SAME component instance (same
    // refs/setters), so its handlers are still the live ones". True of a
    // StrictMode double-invoke, which reuses the fiber. FALSE of a key change:
    // changing a project's agent DELETES the view and CREATES a new one, with
    // new refs and new setState functions. So every reply for the new agent was
    // handed to the component React had already thrown away — and setState on an
    // unmounted component is a silent no-op, so the transcript never grew, the
    // announcer never spoke, and nothing anywhere reported an error.
    //
    // This only ever bit an ACP -> ACP switch. Coming from Claude Code there is
    // no /unified socket for that project yet, so a fresh one is opened and
    // 'connect' fires normally — which is exactly why switching to or from
    // Claude Code always appeared to work.
    const pooled = unifiedSocketRegistry.get(key);
    const adopted = Boolean(pooled && pooled.socket);
    let socket;

    if (adopted) {
      cancelUnifiedDispose(key);
      socket = pooled.socket;
      // Drop the previous instance's wiring before we lay down ours. BOTH halves
      // matter, because both are re-made below for every socket we return:
      //   - removeAllListeners() drops the socket's own event handlers.
      //   - __unsubscribeManager() releases the shared-Manager subscription, which
      //     is a PROPERTY rather than a listener and so survives the line above.
      // Skipping the second one leaks: services/socketConnection.js counts
      // subscribers in a Set and only removes the real Manager listeners when that
      // Set empties, so re-subscribing without releasing first orphans the previous
      // entry and the count can never reach zero again — one more permanent
      // subscriber for every agent switch.
      socket.removeAllListeners?.();
      try { socket.__unsubscribeManager?.(); } catch { /* noop */ }
    } else {
      // Connection tuning comes from services/socketConnection.js (SOCKET_OPTIONS)
      // so this family connects EXACTLY like the Claude family. These options used
      // to be declared here with different values (10 attempts / 5s cap vs 20 /
      // 30s) — and because socket.io caches one Manager per HOST rather than per
      // namespace, whichever family connected first silently imposed its budget on
      // the other. Unified-first meant Claude gave up after ~42s instead of ~10min.
      // createSocket also presents this server's access key (config/serverKeys.js).
      socket = createSocket(serverUrl, '/unified');
      unifiedSocketRegistry.set(key, { socket, disposeTimer: null });
    }

    socketRef.current = socket;
    // Clear the intent guard, in case a prior intentional disconnect set it but its
    // 'disconnect' handler never ran (socket already dead). Otherwise a real drop
    // could be misread as intentional.
    intentionalDisconnectRef.current = false;
    sendTransport('CONNECT'); // → connecting (no projection write — pinned)

    socket.on('connect', () => {
      sendTransport('CONNECTED');
      setError(null);
      // 'connect' fires on every REconnect: what was said meanwhile is in the
      // server's copy, not here.
      askInTurnRef.current({ replaceShown: true });
      // What this machine can run is not a constant, and 'connect' fires on
      // RECONNECT too — which usually means that server just restarted, i.e.
      // exactly when a newly installed agent would appear. See
      // services/agents.js revalidateAgents.
      revalidateServerCapabilities(serverUrl);
    });

    // BACK UP AFTER A RESTART: the server resumed its sessions, perhaps
    // after this client reconnected and was told nothing was running. Ask
    // again. (useServerConnections says it once per server.)
    socket.on('sessions-restored', () => askInTurnRef.current());

    socket.on('disconnect', (reason) => {
      // Log WHY before anything else — this handler took no `reason` argument at
      // all, so every ACP/Copilot disconnect was recorded as an anonymous event.
      console.warn(`[Unified] socket disconnected reason="${reason}"`);
      loadQueue.abort(projectId);   // its ask will not be answered; the reconnect asks again
      // Transport loss broadcasts into the session machine (011 §3.4): an
      // UNINTENTIONAL drop lands the view in idle; the transport write below wins
      // the projection ('disconnected'), matching the pinned pre-machine behavior.
      // On an INTENTIONAL disconnect() the intent guard is set — skip TRANSPORT_LOST
      // (the DISCONNECT already put the view in 'disconnected'; firing it here would
      // depend on ordering). Consume the guard so a later real drop is handled normally.
      if (intentionalDisconnectRef.current) {
        intentionalDisconnectRef.current = false;
      } else {
        sendView('TRANSPORT_LOST');
        // Not when the user chose Disconnect for the whole server.
        if (!isHeld(socket)) setAwaitingServer(true);
      }
      sendTransport('DISCONNECT');

      // The turn can no longer be followed: the view machine has dropped to idle,
      // so the turn goes with it, and what was streamed is kept as it stands (the
      // server cannot send this socket its last piece). On reconnect the server
      // says what is running and whether it is working, and replaces what is shown.
      finalizeStreamingContent();
      droppedInTurnRef.current = droppedInTurnRef.current || isStreamingRef.current;
      setIsStreaming(false);
    });

    socket.on('connect_error', (err) => {
      console.warn(`[Unified] connect_error: ${err?.message || err}`);
      loadQueue.abort(projectId);   // not reached yet; the 'connect' to come asks
      setError(`Connection error: ${err.message}`);
      sendTransport('CONNECT_ERROR'); // → error (projection 'disconnected')
    });

    // RECONNECTION VISIBILITY — this path had NONE at all. Manager-level events
    // are owned by services/socketConnection.js (the single owner for every
    // session family), which registers the real listeners once per host and
    // removes them when the last subscriber leaves. Registering them here per
    // hook is what leaked handlers onto the shared Manager and let a torn-down
    // socket write ghost status for a healthy server.
    socket.__unsubscribeManager = subscribeToManager(socket, serverUrl, {
      onAttempt: (n) => console.warn(`[Unified] reconnect attempt ${n}`),
      onError: (err) => console.warn(`[Unified] reconnect error: ${err?.message || err}`),
      onReconnect: (n) => console.warn(`[Unified] reconnected after ${n} attempt(s)`),
      onFailed: () => console.warn('[Unified] reconnect FAILED — budget exhausted; reopened by a wake, a health answer or Connect (reviveSockets)')
    });

    // EVERYTHING THE SERVER SAYS IN A SESSION: the prompts it accepted, the
    // stream, and whole messages. Each streamed message ends on the server's
    // last piece (is_final), and on nothing else.
    socket.on('unified:message', (event) => {
      // Self-heal stale error: a live message proves the session is alive again,
      // so clear any error left over from a prior transient unified:error. This is
      // a no-op (no re-render) when error is already null. Fixes the sidebar getting
      // stuck on 'error' (via SessionView's error→sessionStatus mapping) after a
      // failed tool/prompt, even when the session keeps working.
      setError(null);
      setTurnError(null);

      // A PROMPT THE SERVER ACCEPTED - this device's or another's, shown the same
      // way. Marked queued by the server when it waits behind a running turn.
      // The same prompt again is the same line, updated in place (a queued
      // prompt is sent again, no longer queued, as its turn starts).
      if (event?.metadata?.source === 'user') {
        if (messagesRef.current.some(m => m.id === event.id)) {
          messagesRef.current = messagesRef.current.map(m => (m.id === event.id ? event : m));
          setMessages(prev => prev.map(m => (m.id === event.id ? event : m)));
        } else {
          appendMessages(event);
        }
        const own = event.metadata.client_message_id;
        if (own && !event.metadata.queued && pendingSentRef.current.delete(own)) {
          onPromptSentRef.current?.(arrivedRef.current);
        }
        return;
      }

      // The agent's own echo of a prompt (user_message_chunk): the server drops
      // the echo of the prompt it recorded; this drops any other copy already
      // shown. Grok may also echo a huge continue/history blob - never show that
      // in the transcript or let it look like the compose box content.
      const isUserEcho =
        event?.primary_category === 'USER' ||
        event?.secondary_type === 'user_text' ||
        event?.message_type === 'USER:user_text' ||
        event?.role === 'user';
      if (isUserEcho && !event.metadata?.is_delta) {
        const echoText = String(event.text_content ?? event.content ?? '').trim();
        if (echoText) {
          if (echoText.length > 4000) {
            return;
          }
          const alreadyShown = messagesRef.current.some((m) => {
            if (m.secondary_type !== 'user_text' && m.message_type !== 'USER:user_text' && m.role !== 'user') {
              return false;
            }
            const existing = String(
              typeof m.text_content === 'string' ? m.text_content
                : Array.isArray(m.content)
                  ? m.content.filter(b => b?.type === 'text').map(b => b.text).join('\n')
                  : m.content ?? ''
            ).trim();
            return existing === echoText;
          });
          if (alreadyShown) {
            return;
          }
        }
      }

      if (event.metadata?.is_final) {
        // THE LAST PIECE OF A MESSAGE: its whole text, from the server, which
        // replaces what was put together here. Closing speaks the tail the
        // phrase breaker was still holding.
        const hadStream = !!streamingContentRef.current;
        resetStreamingRefs();
        // Whole on arrival - nothing of it was streamed here (a chunk the agent
        // sent after its turn, or a message whose stream this view joined after
        // it ended): say it all now. The message carries wasStreamed:true, so
        // decideAnnouncement's streaming dedup does not read it a second time.
        if (!hadStream && event.content) {
          const announcer = streamingAnnouncerRef.current;
          if (announcer && !isUnattended(event.turn_sent_by)) {
            announcer(event.content, {
              type: event.type || 'text',
              role: event.role || 'assistant',
              primary_category: event.primary_category || 'ASSISTANT',
              secondary_type: event.secondary_type || 'assistant_text',
              message_type: event.message_type || `${event.primary_category}:${event.secondary_type}`
            });
          }
        }
        // The row it ends is the row it streamed in: the same id (the server's,
        // from its first piece), so the list keeps that row - and focus on it.
        // Already in the list (the history a reconnect showed while it streamed):
        // that entry is replaced where it is.
        const done = { ...event, wasStreamed: true, is_history: false };
        if (messagesRef.current.some(m => m.id === event.id)) {
          messagesRef.current = messagesRef.current.map(m => (m.id === event.id ? done : m));
          setMessages(prev => prev.map(m => (m.id === event.id ? done : m)));
        } else {
          appendMessages(done);
        }
      } else if (event.metadata?.is_delta) {
        // Start a stream if none is open. One open is this message's: the server
        // closes it (is_final) before anything of another kind is sent. Its id
        // is the SERVER'S - every piece and the last one carry it - so the row
        // keeps one key from the first word to the end.
        if (!streamingMessageIdRef.current) {
          const id = event.id;
          streamingMessageIdRef.current = id;
          setStreamingMessageId(id);
          // Joined mid-stream (a reconnect's history holds what came before):
          // carry on from that text, which was history - never said again.
          const before = messagesRef.current.find(m => m.id === id);
          streamingContentRef.current = before ? String(before.text_content ?? before.content ?? '') : '';
          announcedLengthRef.current = streamingContentRef.current.length;
          streamingTypeRef.current = {
            type: event.type || 'text',
            role: event.role || 'assistant',
            primary_category: event.primary_category || 'ASSISTANT',
            secondary_type: event.secondary_type || 'assistant_text',
            message_type: event.message_type || `${event.primary_category}:${event.secondary_type}`
          };
        }

        // Not told (#168): what comes while it isn't is never read later either.
        const unattended = isUnattended(event.turn_sent_by);
        streamingTypeRef.current.turn_sent_by = event.turn_sent_by;
        streamingContentRef.current += (event.content || '');
        if (unattended) announcedLengthRef.current = streamingContentRef.current.length;
        setStreamingContent(streamingContentRef.current);

        // Ref-driven phrase announcement — runs synchronously here in the socket
        // handler so every delta is processed, bypassing React 18 batching (a
        // useEffect would only observe the latest committed state and drop the
        // intermediate phrases of short/fast replies). The blind user hears the
        // reply build phrase-by-phrase as it streams, not all at once at the end.
        const announcer = streamingAnnouncerRef.current;
        if (announcer && !unattended) {
          let safety = 0;
          while (safety < 50) {
            safety++;
            const result = extractNextPhrase(streamingContentRef.current, announcedLengthRef.current);
            if (!result.phrase) {
              if (result.newAnnouncedLength > announcedLengthRef.current) {
                announcedLengthRef.current = result.newAnnouncedLength;
                continue;
              }
              break;
            }
            announcer(result.phrase, streamingTypeRef.current);
            announcedLengthRef.current = result.newAnnouncedLength;
          }

          // Thinking streams rarely include . ! ? so phrase-breaker stays quiet.
          // Eager word-boundary chunks for thinking ONLY — announcedLength advances
          // so the closing flush (on the server's last piece) speaks only the
          // tail, never the same text twice.
          const isThinking = streamingTypeRef.current?.secondary_type === 'thinking'
            || streamingTypeRef.current?.message_type === 'ASSISTANT:thinking';
          if (isThinking) {
            const full = streamingContentRef.current || '';
            const pending = full.substring(announcedLengthRef.current);
            // Need a clear word boundary and enough new content; leave a short
            // tail for the end-of-stream flush so we don't chop mid-thought twice.
            if (pending.length >= 56) {
              const cut = pending.lastIndexOf(' ', pending.length - 8);
              if (cut >= 28) {
                const chunk = pending.substring(0, cut).trim();
                if (chunk) {
                  announcer(chunk, streamingTypeRef.current);
                  announcedLengthRef.current += cut + 1;
                }
              }
            }
          }
        }
      } else {
        // A whole message (tool call, plan, session_result, …). The server has
        // already closed any stream before it.
        appendMessages(event);
      }
    });

    // Stop took queued prompts back (the server's queue): their lines go, on
    // every device. The one that pressed Stop gets their text back to edit.
    socket.on('unified:prompts-withdrawn', (data) => {
      if (data?.session_id && data.session_id !== sessionIdRef.current) return;
      const ids = new Set(data?.message_ids || []);
      messagesRef.current = messagesRef.current.filter(m => !ids.has(m.id));
      setMessages(prev => prev.filter(m => !ids.has(m.id)));
    });

    // A picture that came without alt text has some now (#140): it is shown and
    // read with it from here on. Nothing is announced.
    socket.on('unified:picture', (data) => {
      if (data?.session_id !== sessionIdRef.current) return;
      const named = (m) => (m.images?.some(p => p.id === data.picture_id && !p.alt)
        ? { ...m, images: m.images.map(p => (p.id === data.picture_id && !p.alt ? { ...p, alt: data.alt } : p)) } : m);
      messagesRef.current = messagesRef.current.map(named);
      setMessages(prev => prev.map(named));
    });

    // Session started. Gated (2026-07-20): this is a ROOM broadcast — with the
    // deterministic session id, another client starting "the same" session slot
    // would otherwise promote this idle tab to active. Accept it only when this
    // tab has a start in flight (its own START_OK races this broadcast) or is
    // already attached.
    // A LIVE MODEL CHANGE, on any page: the toolbar names the model now running.
    socket.on('unified:session-model', (data) => {
      if (data?.session_id && data.session_id === sessionIdRef.current) setRunningModel(data.model || null);
    });

    socket.on('unified:session-started', (data) => {
      // Promote UNCONDITIONALLY (plan 016 task 1.3, decided 2026-08-02). A
      // session-started for this slot means a session is running — connect to it
      // and show it, regardless of which machine started it.
      //
      // This is also what stops a client being stranded after another machine
      // presses New: the replace fires session-ended, and the REPLACEMENT's
      // session-started is now accepted, so every other client FOLLOWS to the new
      // session instead of sitting idle while its output streams in.
      if (data?.session_id) adoptSessionId(data.session_id); // the run the server named
      setRunningModel(data?.model || null);
      setModelRefused(data?.model_refused || null);
      sendView('SESSION_STARTED'); // → active (projection 'ready')
    });

    // A QUIET TURN IS STILL WORKING. No content, nothing announced — the
    // agent is spending tokens and we now say so instead of looking hung.
    socket.on('unified:activity', (data) => {
      // EPOCH GUARD, as everywhere else: a pulse for another run is not ours.
      if (data?.session_id && data.session_id !== sessionIdRef.current) return;

      setUsage({
        at: data?.at || new Date().toISOString(),
        used: typeof data?.used === 'number' ? data.used : null,
        size: typeof data?.size === 'number' ? data.size : null
      });

      // Spending tokens is all it says: closing what it last streamed is the
      // server's to do (is_final), not a count of pulses.
    });

    // A turn starting or ending, whoever sent it.
    socket.on('unified:working', (data) => {
      if (data?.session_id && data.session_id !== sessionIdRef.current) return;
      noteTurnSender(data?.turn_sent_by);
      applyServerWorkingRef.current(data?.working);
    });

    socket.on('unified:compacting', (data) => {
      if (data?.session_id && data.session_id !== sessionIdRef.current) return;
      setCompacting(!!data?.compacting);
    });

    // The sub-agents still running after the turn ended (Brett, 2026-11-11).
    socket.on('unified:tasks', (data) => {
      if (data?.session_id && data.session_id !== sessionIdRef.current) return;
      setBackgroundAgents(Number.isFinite(data?.agents) ? data.agents : 0);
    });

    // Session ended (real ending: crashed, stopped, idle timeout)
    socket.on('unified:session-ended', (data) => {
      // EPOCH GUARD (2026-07-15, 011 §3.4): an event carrying a DIFFERENT
      // sessionId is for another session (room overlap / foreign broadcast) — it
      // must never finalize this session's stream or knock its state back to
      // 'connected'. Since 2026-08-02 the server names every RUN uniquely, so
      // this now also separates a replaced session from its replacement; it used
      // to be blind to that, because both shared one per-project name.
      if (data?.session_id && data.session_id !== sessionIdRef.current) {
        console.warn('[useUnifiedSession] Dropped stale unified:session-ended for foreign session', {
          staleSessionId: data.session_id, currentSessionId: sessionIdRef.current
        });
        return;
      }
      setRunningModel(null);

      // A REPLACED RUN'S ENDING IS NOW SELF-IDENTIFYING (2026-08-02).
      //
      // The epoch check above is the whole guard: the server names each run
      // uniquely, so an ending for anything other than our current session is a
      // different run and is already dropped. This used to need guesswork —
      // names were per-project, so a replaced session and its replacement were
      // indistinguishable and the client inferred from arrival order, stranding
      // itself when it guessed wrong.
      //
      // One window still needs care: our own start is in flight and has not yet
      // told us the new name, so sessionIdRef still holds the run the server is
      // replacing — and its ending epoch-matches. Dropping to idle here is fatal
      // (START_OK is illegal from idle, so the start could never complete and the
      // running session would strand — the 2026-07-20 bug). While a start is in
      // flight, that start owns the transition.
      if (viewRef.current.state === 'starting') {
        return;
      }

      // An ended session sends no last piece: keep what was streamed as it
      // stands. Its turn ended with it ('working: false' came first).
      finalizeStreamingContent();

      if (data.stop_reason === 'crashed') turnToTellRef.current = true;   // a failure is told, whoever's turn it was (#168)
      setIsStreaming(false);
      setUsage(null);   // a session that has ended uses no context
      setBackgroundAgents(0);   // ...and has no sub-agents running
      // Reset to idle (projection 'connected') so next send triggers a new startSession
      sendView('SESSION_ENDED');
      if (data.stop_reason === 'crashed') {
        setError('Session crashed unexpectedly');
      }
    });

    // Errors — suppressed BY STATE during an intentional stop (011 RACE-C3):
    // while the machine is in 'stopping' (until the stop ack), errors from the
    // teardown are not news. The server no longer reports a stopped session's
    // dying turn or process at all, so no clock window backs this up.
    //
    // An error neither closes a stream nor ends a turn: a failed turn's last
    // piece and its 'working: false' come from the server before the error.
    // 'prompt' is a turn that failed - the session lives on (its lifecycle
    // went back to ready), so it is a turn error, not the session's status.
    socket.on('unified:error', (data) => {
      if (viewRef.current.state === 'stopping') return;
      // Prefer the server message as-is (Grok startup errors are already humanized).
      // Avoid dumping raw multi-line protocol noise into the banner.
      let msg = data.error || 'Unknown error';
      if (typeof msg === 'string' && msg.length > 600) {
        msg = msg.slice(0, 600) + '…';
      }
      if (data.type === 'prompt') setTurnError(msg);
      else setError(msg);
    });

    // AN ADOPTED SOCKET IS ALREADY UP, so 'connect' will never fire again — this
    // instance has to say so itself. ('disconnected' accepts CONNECTED directly;
    // see shared/lifecycle/transportMachine.js.)
    //
    // Without this the switched-to view stayed 'disconnected' forever, and that
    // ONE value is what made the switch look like a hang: Send is disabled while
    // it holds (SessionUI), the resume probe never runs, and the error-announce
    // path stays muted because it had never seen a connection — so the failure
    // could not even report itself.
    if (adopted && socket.connected) {
      sendTransport('CONNECTED');
      setError(null);
      askInTurnRef.current();
    }

    return socket;
  }, [serverUrl]);

  // ONE ASK AT A TIME (services/loadQueue.js, Brett 2026-11-17): this view's
  // ask - and, the first time, the connection it rides on - waits its turn with
  // every other session's join; its answer lets the next go. Asked from inside
  // its own turn (the connection it opened has come up): ask now.
  const askInTurnRef = useRef(null);
  askInTurnRef.current = (opts = {}) => {
    if (loadQueue.isRunning(projectId)) {
      if (socketRef.current?.connected) askWhatIsRunning(socketRef.current, opts);
      return null;                             // its connection is coming up; its 'connect' asks
    }
    // Resolves with the answer (loadQueue.request); quiet: the caller says it.
    return loadQueue.request(projectId, { quiet: !!opts.quiet }, () => {
      const s = socketRef.current;
      if (s?.connected) askWhatIsRunning(s, opts);
      else if (!s) connect();                  // its 'connect' asks, still in this turn
      else loadQueue.abort(projectId);         // still reaching the server: its 'connect' asks again
    });
  };

  // RECONNECT after a Disconnect (Brett, 2026-11-18): a new socket, and the
  // server asked what is running for this project, in turn, with the history
  // (askWhatIsRunning adopts it, or settles a session that ended as stopped).
  // Resolves when it has answered, for the menu to say the outcome once.
  const reconnect = useCallback(async () => {
    const answer = await (askInTurnRef.current({ replaceShown: true, quiet: true }) || Promise.resolve({ ok: false, error: 'already connecting' }));
    if (!answer.ok) return { success: false, error: answer.error || connectionLostWords(serverUrl) };
    return { success: true, running: viewRef.current.state !== 'idle' };
  }, [serverUrl]);

  // Disconnect — an INTENTIONAL teardown (user "Disconnect" or unmount). Drive
  // the shared session-view machine into its first-class 'disconnected' state
  // BEFORE tearing the socket down (2026-07-16): the socket's own 'disconnect'
  // handler fires TRANSPORT_LOST, which is a self-loop from 'disconnected', so
  // the view lands and stays 'disconnected'. The sidebar sync effect derives
  // sessionStatus + isDisconnected from viewState — no foreign write. This is the
  // ACP family expressing disconnect through the SAME machine as Claude.
  const disconnect = useCallback(() => {
    if (socketRef.current) {
      // Mark this teardown intentional BEFORE anything else, so the socket's
      // 'disconnect' handler skips TRANSPORT_LOST no matter when it runs (see the
      // intentionalDisconnectRef comment). Order-independent by construction.
      intentionalDisconnectRef.current = true;
      sendView('DISCONNECT'); // active/turn → disconnected (illegal-elsewhere = no-op)
      sendTransport('DISCONNECT');
      // REAL teardown (user "Disconnect" / hard close — NOT a StrictMode blip):
      // purge the reuse registry and cancel any deferred dispose so no remount can
      // adopt a user-disconnected socket. (The unmount path uses releaseSocket()
      // below, which instead PARKS the socket for a possible StrictMode remount.)
      const key = unifiedRegistryKey(serverUrl, projectId);
      cancelUnifiedDispose(key);
      unifiedSocketRegistry.delete(key);
      // Closed first, so its own 'disconnect' handler runs (intentional), then
      // released for good (services/socketConnection.js): its shared-manager
      // subscription, and its place among the sockets a wake or a health answer
      // reopens. This path deletes the registry entry, so nothing else would -
      // and a wake would dial an orphan no view holds.
      socketRef.current.disconnect();
      closeSocketForGood(socketRef.current);
      socketRef.current = null;
    }
  }, [serverUrl, sendView, sendTransport]);

  // Unmount teardown — the reuse-friendly counterpart to disconnect(). React
  // StrictMode unmounts every component once immediately after mount; if that
  // transient unmount hard-closed the socket, the paired remount would have to open
  // a fresh one (a duplicate /unified socket = doubled announcements). Instead PARK
  // the socket in the module registry and DEFER its teardown one macrotask: a
  // synchronous remount reclaims it (connect() cancels the timer); a real unmount
  // with no remount lets the timer close it. Mirrors useServerConnections' deferred
  // globalCleanupTimeout. A user "Disconnect" does NOT come through here — that is
  // disconnect() above, a real immediate teardown.
  const releaseSocket = useCallback(() => {
    if (!socketRef.current) return;
    const key = unifiedRegistryKey(serverUrl, projectId);
    socketRef.current = null; // this instance lets go; the registry keeps the socket alive
    scheduleUnifiedDispose(key);
  }, [serverUrl]);

  // Start session — auto-resumes if a previous session exists (unless fresh=true)
  const startSession = useCallback(async (options = {}) => {
    // FROM DISCONNECTED: this view's socket is gone; come back first, so the
    // start reaches the server and what the session says reaches this view.
    if (viewRef.current.state === 'disconnected') {
      const back = await reconnect();
      if (!back.success) throw new Error(back.error);
    }
    return new Promise((resolve, reject) => {
      const socket = socketRef.current;
      if (!socket?.connected) {
        reject(new Error('Socket not connected'));
        return;
      }

      sendView('START'); // → starting (a START while active is the replace rule)

      // A failed start - refused, or the connection lost before the answer.
      // Recover the state machine (bug fix 2026-07-15): a failed start
      // previously left sessionState stuck on 'starting' forever, which
      // blocked every later stop/start decision. START_FAIL lands in the
      // machine's error state, whose pinned projection is 'connected'.
      const fail = (message) => {
        setError(message);
        sendView('START_FAIL');
        reject(new Error(message));
      };
      // THE CONNECTION DROPPING IS THE ANSWER THAT IS NOT COMING (utils/socketAck.js,
      // code review 2026-11-18): socket.io drops a pending ack on disconnect, so
      // without this the start never settled, the edit box never got its text
      // back, and every later send waited on it.
      const lost = (reason) => fail(connectionLostWords(serverUrl, reason));

      // If resume is explicitly set, use it. Otherwise, check server for resumable session.
      const doStart = (resume) => {
        const settle = watchAck(socket, { noticeFor: serverUrl, onLost: lost });
        socket.emit('unified:start-session', {
          project_id: projectId,   // the server finds/replaces by PROJECT …
          resume
          // Nothing else: the server takes the folder, the agent, the model and
          // the effort from the project itself.
        }, (response) => {         // … then tells us the name it gave the run.
          settle();
          if (response.ok) {
            // Adopt the name the server gave this run BEFORE anything else —
            // every later send/stop/cancel addresses the session by it.
            if (response.session_id) adoptSessionId(response.session_id);
            // ATTACHED (not started): the session was ALREADY RUNNING and this was
            // a Resume, so the server left the agent alone and handed back its
            // history instead of replacing it. Render that history so the user
            // lands in the live conversation — otherwise attaching looks like an
            // empty session and invites them to press New, which IS destructive.
            // Events are server-tagged isHistory, so they never re-enter the
            // announce path as realtime.
            // The same for a RESUMED session: the agent's replay of the prior
            // conversation comes back here as history (2026-10-23) and REPLACES
            // the transcript - it used to stream in as new messages on top of it.
            if (response.model !== undefined) setRunningModel(response.model || null);
            if (Array.isArray(response.buffered_events) && response.buffered_events.length > 0) {
              showHistory(response.buffered_events, response);
            }
            sendView('START_OK'); // → active (projection 'ready')
            resolve(response);
          } else if (response.in_use_elsewhere) {
            // ANOTHER CLARITY SERVER ON THIS MACHINE RUNS THE FOLDER (rc20): nothing
            // started, and not an error - the view goes back to idle, no banner.
            sendView('START_ABORT');
            reject(Object.assign(new Error(response.error), { in_use_elsewhere: response.in_use_elsewhere }));
          } else {
            fail(response.error);
          }
        });
      };

      if (options.resume !== undefined) {
        // Explicitly specified: use as-is
        doStart(!!options.resume);
      } else {
        // Auto-detect: ask server if there's a resumable session. Asked by
        // PROJECT: this runs before the first session exists, and the server
        // answers for the agent the project runs, in the project's folder.
        const settle = watchAck(socket, { onLost: lost });
        socket.emit('unified:check-resumable', {
          project_id: projectId
        }, (response) => {
          settle();
          const shouldResume = response?.resumable || false;
          doStart(shouldResume);
        });
      }
    });
  }, [projectId, serverUrl, reconnect]);

  // Send a prompt. It goes to the server at once, turn or no turn: the server's
  // queue holds it while a turn runs. Nothing is added here - the prompt is
  // shown when the server sends it back, as on every other device. Resolves
  // when the server ACCEPTS it; what the turn does after that arrives as
  // events, not as this answer. A prompt the server refuses is an error.
  const sendMessage = useCallback((prompt) => {
    return new Promise((resolve, reject) => {
      const socket = socketRef.current;
      if (!socket?.connected) {
        reject(new Error('Socket not connected'));
        return;
      }
      // This view's own id for the prompt (see pendingSentRef).
      const clientMessageId = newClientMessageId();
      pendingSentRef.current.add(clientMessageId);
      // Refused, or the connection lost before the answer (utils/socketAck.js):
      // either way the caller gets the text back, and the banner says why.
      const fail = (message) => {
        pendingSentRef.current.delete(clientMessageId);
        setError(message);
        reject(new Error(message));
      };
      const settle = watchAck(socket, { noticeFor: serverUrl, onLost: (reason) => fail(connectionLostWords(serverUrl, reason)) });
      socket.emit('unified:send-message', {
        session_id: sessionIdRef.current,
        prompt,
        client_message_id: clientMessageId
      }, (response) => {
        settle();
        if (response?.ok) resolve(response);
        else fail(response?.error || 'Send failed');
      });
    });
  }, [serverUrl]);

  /**
   * Stop the running turn — and stop EVERYTHING, not just the current one.
   *
   * Cancelling a turn is what lets the next queued prompt run, so the server
   * takes every queued prompt back as it cancels (nobody presses Stop meaning
   * "move on to the next one"). Their text comes back here, for the caller to
   * put back in the edit box: not discarded - the user typed it - and not held
   * invisibly, which is the sort of state that fires hours later and surprises
   * someone. Their lines leave the transcript on every device
   * ('unified:prompts-withdrawn').
   *
   * The turn itself ends when the server says so ('working: false'), after the
   * agent has confirmed the cancel - not here.
   *
   * @returns {Promise<string[]>} the unsent queued prompts, oldest first
   */
  const cancelPrompt = useCallback(() => new Promise((resolve) => {
    const socket = socketRef.current;
    if (!socket?.connected) {
      resolve([]);
      return;
    }
    socket.emit('unified:cancel', { session_id: sessionIdRef.current },
      (response) => resolve(Array.isArray(response?.returned) ? response.returned : []));
  }), []);

  /**
   * Try to change the model or reasoning effort on the RUNNING session.
   *
   * Resolves true only when the agent actually applied it. False means the
   * caller has to restart for the change to take — the server decides that by
   * asking the agent, so there is no list of capable agents to maintain here.
   *
   * @param {'model'|'effort'} name - which setting
   * @returns {Promise<boolean>} whether it applied live
   */
  const applyLive = useCallback((name, value) => new Promise(resolve => {
    const socket = socketRef.current;
    if (!socket?.connected || !sessionIdRef.current) {
      resolve(false);
      return;
    }
    socket.emit(`unified:set-${name}`, { session_id: sessionIdRef.current, [name]: value },
      (response) => resolve(Boolean(response?.applied)));
  }), []);

  // Stop session. Resolves { success, error } with the server's answer, for
  // the menu to say (never "stopped" for a stop that did not happen).
  const stopSession = useCallback(async () => {
    // FROM DISCONNECTED: the socket is gone; come back first, then stop the
    // session running now. One that ended while away has nothing to stop.
    if (viewRef.current.state === 'disconnected') {
      const back = await reconnect();
      if (!back.success) return back;
      if (!back.running) return { success: true };
    }
    // → stopping BEFORE the emit so a synchronous ack (STOP_OK) can never
    // arrive ahead of the STOP itself. Projection 'connected' — the pinned
    // synchronous local reset.
    sendView('STOP');
    const socket = socketRef.current;
    let answered;
    if (socket?.connected) {
      // HONEST STOP (bug fix 2026-07-15): the server now acks stop-session, so
      // a lost/failed stop is at least visible in the log instead of silently
      // desyncing client and server ("stop → restart → already exists"). The
      // local reset below stays synchronous — the server additionally replaces
      // a stale same-id session on the next start, so restart is deterministic
      // even if this emit never arrives.
      answered = new Promise(resolve => socket.emit('unified:stop-session', {
        session_id: sessionIdRef.current
      }, (response) => {
        if (!response?.ok) {
          console.warn('[useUnifiedSession] stop-session ack reported failure:', response);
        }
        resolve(response?.ok ? { success: true } : { success: false, error: response?.error || 'the server did not stop it' });
        // The ack settles the stop either way — the local slot is already
        // reset (synchronous, below) and the server replaces stale same-id
        // sessions on the next start. Leaving 'stopping' also ends the
        // state-based error suppression (RACE-C3).
        sendView('STOP_OK');
      }));
    } else {
      console.warn('[useUnifiedSession] stop-session skipped — socket not connected (server will replace the stale session on next start)');
      answered = Promise.resolve({ success: false, error: connectionLostWords(serverUrl) });
    }
    // The SESSION is being torn down and this view cleared, so its turn and
    // stream go with it now - the stop may never be answered (no socket).
    finalizeStreamingContent();
    setIsStreaming(false);
    setError(null);
    setTurnError(null);
    pendingSentRef.current.clear();
    setMessages([]);
    setHistoryPage(null);
    // Clear the REF MIRROR in the same breath as the state. Handlers append to
    // the list as [...messagesRef.current, msg]; the ref only re-syncs from
    // state in an effect, which has not run yet at this point. Leaving it
    // populated meant the next message RESURRECTED the entire old transcript
    // into a list the user had just cleared — and because clearing also wipes
    // the announce path's processed-id set, every resurrected message looked new
    // and was READ ALOUD instead of "sent".
    messagesRef.current = [];
    arrivedRef.current = [];
    return answered;
  }, [finalizeStreamingContent, sendView, reconnect, serverUrl]);

  // Clear the current error banner (wired to the banner's Dismiss button)
  const clearError = useCallback(() => {
    setError(null);
    setTurnError(null);
  }, []);

  // Clear messages (discards streaming content rather than finalizing it)
  const clearMessages = useCallback(() => {
    setMessages([]);
    setHistoryPage(null);
    // Ref mirror must die with the state — see the note in stopSession.
    messagesRef.current = [];
    arrivedRef.current = [];
    resetStreamingRefs();
  }, []);

  // THE NEXT OLDER PAGE, put above what is shown. Resolves true once it
  // is in (or the list it was for has been replaced meanwhile - nothing to
  // say), false when it could not be had - including a connection that drops
  // before the answer: emitWithAck is rejected by the disconnect itself.
  const loadOlder = useCallback(() => {
    const page = historyPageRef.current;
    const socket = socketRef.current;
    if (!page || page.older === 0 || !socket?.connected) return Promise.resolve(false);
    return socket.emitWithAck('unified:get-history', { project_id: projectId, before: page.start, limit: HISTORY_PAGE }).then((answer) => {
      if (!answer?.ok || !Array.isArray(answer.events)) return false;
      if (historyPageRef.current?.start !== page.start) return true;
      const older = answer.events.map(asHistory);
      // A running sub-agent's launch comes ahead of the newest page when it is
      // further back than the page reaches (clarity-server/lib/historyCap.js).
      // Its own page brings it again: that copy, in its place, takes over - the
      // event shown ahead goes, all of it.
      const arrived = new Set(older.filter(isSubagentStart).map(m => m.metadata?.tool_id));
      const eventOf = (m) => m.metadata?.parent_id ?? m.id;
      const ahead = new Set(messagesRef.current.filter(m => isSubagentStart(m) && arrived.has(m.metadata?.tool_id)).map(eventOf));
      messagesRef.current = [...older, ...messagesRef.current.filter(m => !ahead.has(eventOf(m)))];
      setMessages(prev => [...older, ...prev.filter(m => !ahead.has(eventOf(m)))]);
      setHistoryPage(answer);
      return true;
    }, () => false);
  }, [projectId, setMessages, setHistoryPage]);

  // Join existing session (for reconnection)
  const joinSession = useCallback(() => {
    return new Promise((resolve, reject) => {
      const socket = socketRef.current;
      if (!socket?.connected) {
        reject(new Error('Socket not connected'));
        return;
      }

      socket.emit('unified:join-session', {
        session_id: sessionIdRef.current
      }, (response) => {
        if (response.ok) {
          // Load buffered events as history
          if (response.buffered_events?.length > 0) {
            showHistory(response.buffered_events, response);
          }
          // Only claim 'active' when the server says a session is actually
          // running (2026-08-02) — same rule as the connect-rejoin above. This
          // is Reconnect from the server list: if the session is gone, say so
          // by leaving the view alone rather than showing a live session that
          // is not there.
          if (response.running) {
            sendView('SESSION_STARTED'); // joined a live session → active ('ready')
            if (response.working) noteTurnSender(response.turn_sent_by);
            applyServerWorkingRef.current(response.working);
            setCompacting(!!response.compacting);
          }
          resolve(response);
        } else {
          reject(new Error(response.error));
        }
      });
    });
  }, [sendView]);

  // Check if server has a resumable session for this project
  const checkResumable = useCallback(() => {
    return new Promise((resolve) => {
      const socket = socketRef.current;
      if (!socket?.connected) {
        resolve(false);
        return;
      }
      socket.emit('unified:check-resumable', {
        project_id: projectId
      }, (response) => {
        resolve(response?.resumable || false);
      });
    });
  }, [projectId]);

  // Auto-connect on mount. Cleanup uses releaseSocket (deferred, reuse-friendly)
  // rather than disconnect (hard teardown) so a StrictMode remount reclaims the same
  // socket instead of opening a duplicate. A user "Disconnect" still calls
  // disconnect() directly (real teardown) — see the return object.
  useEffect(() => {
    if (!autoConnect || !serverUrl) return;
    askInTurnRef.current();
    // Dropped from the queue before its turn came (the server's connection went,
    // or Stop retries), this view has no socket whose 'connect' would ask again:
    // it asks when the server is reached. One the user disconnected stays so.
    const onServerConnected = (e) => {
      if (e.detail.serverUrl !== serverUrl || socketRef.current || viewRef.current.state === 'disconnected') return;
      askInTurnRef.current();
    };
    window.addEventListener(SERVER_SOCKET_CONNECTED, onServerConnected);
    return () => {
      window.removeEventListener(SERVER_SOCKET_CONNECTED, onServerConnected);
      loadQueue.abort(projectId);
      releaseSocket();
    };
  }, [autoConnect, serverUrl, connect, releaseSocket]);

  // Expose current streaming type for UI rendering (derived from ref,
  // stays fresh because it's read during re-renders triggered by streamingContent)
  const streamingType = streamingTypeRef.current?.message_type || null;

  return {
    // State
    messages,
    isStreaming,
    // Compacting = a /compact turn still running.
    isCompacting: compacting && isStreaming,
    // The model really running, and one the agent refused.
    running_model: runningModel,
    model_refused: modelRefused,
    error,
    // The last turn failed; the session did not (cleared by the next message).
    turnError,
    sessionState,
    // The name the SERVER gave the running session (null when nothing is
    // running). Callers must not construct this — it changes with every run.
    session_id: sessionId,
    // Joins what runs when this view does not know its name (see joinRunning).
    joinRunning,
    // The session-view machine's state (idle|starting|active|turn|stopping|
    // restarting|error) — the ONE vocabulary shared with the Claude family.
    viewState,
    streamingMessageId,
    streamingContent,
    streamingType,
    streamingUnattended: isUnattended(streamingTypeRef.current?.turn_sent_by),
    streamingTurnSentBy: streamingTypeRef.current?.turn_sent_by || null,   // whose exchange it is inside (#148)
    takeTurnToTell,
    // Context use for the status bar: the last known value, kept after a
    // turn ends (it is still the context the next turn starts from).
    usage,
    background_agents: backgroundAgents,
    status_known: statusKnown,
    awaiting_server: awaitingServer,
    // The rows of the history not shown yet, by kind, and how to get the
    // next page: null when there is none, or this view holds all it keeps (MESSAGE_LIMIT).
    older_counts: historyPage?.older_counts || null,
    loadOlder: canLoadOlder(historyPage?.older, messages.length) ? loadOlder : null,

    // Actions
    connect,
    reconnect,
    disconnect,
    startSession,
    sendMessage,
    cancelPrompt,
    stopSession,
    applyLive,
    clearError,
    clearMessages,
    joinSession,
    checkResumable,

    // Incremental streaming announcer registration (ref-driven, batching-immune)
    registerStreamingAnnouncer,
    unregisterStreamingAnnouncer
  };
}

export default useUnifiedSession;
