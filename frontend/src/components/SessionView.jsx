import { useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from 'react'
import { SessionUI } from './SessionUI'
import { resetForNewTurn } from '../services/liveRegion'
import { DEFAULT_EFFORT, describeModelEffort } from '../../../shared/config/effort.js'
import { getModelShortName } from '../services/modelCatalog.js'
import { answeringModelOf, splitContextSuffix } from '../../../shared/config/modelContext.js'
import { processContentBlocksForSend, splitContentBlocksBySize } from '../utils/ImageHelper.js'
import { useUnifiedSession } from '../hooks/useUnifiedSession'
import { useSessionView } from '../hooks/useSessionView'
import { getVoiceCategoryForMessage } from '../../../shared/config/voiceMapping.js'
import { toSidebarStatus } from '../../../shared/lifecycle/sessionViewMachine.js'
import { getAgentDisplayName } from '@shared/config/sessionTypes.js'
import { sessionCapabilities } from '../services/pluginSessionTypes.js'
import { isShownKind } from '@shared/utils/rowKinds.js'
import './SessionView.css'
import { START_NEW_PROMPT, RESUME_PROMPT } from '../config/sessionPrompts.js'

/**
 * SessionView — the one session view, for every agent (Claude Code, Copilot,
 * Grok, Codex and plugins), over the /unified namespace.
 *
 * ALL shared session-wrapper behavior (announce/speak/reading path, process-once
 * effect, height observers, toggles, model persistence, Ctrl+Alt keys, focus
 * helpers, TTS queue scoping) lives in useSessionView (research 006 H2). This
 * component keeps what is session-specific:
 *  - useUnifiedSession wiring + sidebar state sync (updateProjectState)
 *  - queue-not-cancel send with ensureSession coalescing + the ready prompt
 *  - imperative session control for the context menu (start/resume/stop/
 *    disconnect/reconnect) and checkResumable
 *  - streaming-announcer registration (single-callback API, voice-routed)
 *  - model switch (no live switch: saved on the server, then a new session)
 *
 * @param {string} props.projectId - Composite key for this project
 * @param {string} props.serverUrl - Clarity server URL for socket connection
 * @param {boolean} props.isVisible - Whether this session tab is currently visible
 * @param {boolean} props.hasError - Whether this project has a configuration error
 * @param {string} props.errorMessage - Error message if hasError is true
 * @param {string} props.sessionType - The agent: 'claude', 'copilot', 'grok', 'codex' or a plugin's
 * @param {string|null} props.savedModel - The project's saved model (projects.json on its server)
 * @param {string|null} props.savedEffort - The project's saved effort, null = the model's default
 * @param {Function} props.onSaveSettings - Saves {model} or {effort} on the project's server; resolves {ok, error, effort_cleared}
 * @param {string|null} props.serverConnectionStatus - The live socket status of this session's server (connected, reconnecting, stopped, error...)
 */
export const SessionView = forwardRef(({
  projectId,
  sessionName = null,
  serverUrl,
  isVisible = true,
  hasError = false,
  errorMessage = null,
  serverRefusal = null,   // its server answers and will not take this browser or page (SessionUI)
  elsewhere = null,       // another Clarity server on its machine runs it (SessionUI)
  serverProjectId = null, // its server's project_id
  updateProjectState = null,
  sessionType = 'copilot',
  // Agent switching — threaded straight through to the toolbar.
  onProviderChange = null,
  savedModel = null,
  savedEffort = null,
  onSaveSettings = null,
  serverConnectionStatus = null
}, ref) => {

  // THE SERVER NAMES SESSIONS (2026-08-02). This component used to compute
  // `${sessionType}-${projectId}` so it could join without asking the server.
  // That name identified a project SLOT rather than a RUN, so every session ever
  // run here shared it and a replaced session could not be told from its
  // replacement. The hook now asks what is running for this project and is TOLD
  // the name — the same model the Claude family has always used.
  const {
    session_id: sessionId,
    joinRunning,
    messages,
    isStreaming,
    isCompacting,
    running_model: runningModel,
    model_refused: modelRefused,
    error,
    turnError,
    sessionState,
    viewState,
    streamingMessageId,
    streamingContent,
    streamingType,
    streamingUnattended,
    streamingTurnSentBy,
    takeTurnToTell,
    usage,
    background_agents: backgroundAgents,
    status_known: statusKnown,
    awaiting_server: awaitingServer,
    reconnect,
    disconnect,
    startSession,
    sendMessage,
    cancelPrompt,
    stopSession,
    applyLive,
    clearError,
    clearMessages,
    checkResumable,
    older_counts: olderCounts,
    loadOlder,
    registerStreamingAnnouncer,
    unregisterStreamingAnnouncer
  } = useUnifiedSession({
    serverUrl,
    project_id: projectId,
    session_type: sessionType,
    autoConnect: true,
    // The agent has the prompt this device sent: "sent" (polite, once), after
    // what arrived before it - the end of the turn it waited for.
    // Through a ref: the announcer comes from the view, made below.
    onPromptSent: (arrived) => announceSentRef.current?.(arrived)
  })
  const announceSentRef = useRef(null)

  // Connection state for UI + the view's error-announce effects (D6)
  const isConnected = sessionState !== 'disconnected'
  const showConnectionError = error && sessionState === 'disconnected'
  // The session's own error. A failed turn (turnError) is shown and said the
  // same way, but leaves a live session's status alone: the server's lifecycle
  // put the session back to ready, so it reads Ready, not Error.
  const shownSessionError = error && !showConnectionError ? error : null
  // The server's own live status, for this session's server (connected,
  // reconnecting, stopped...): a drop while a reply runs is said, one whose
  // retries ran out too, and the status reads Reconnecting while it comes back.
  const connectionStatus = serverConnectionStatus || (isConnected ? 'connected' : 'disconnected')
  // Busy = turn in flight (prompt streaming / tools). Keep Stop visible whenever
  // we have a live session so it never "disappears" mid-Grok tool run.
  const isBusy = isStreaming || sessionState === 'streaming' || sessionState === 'starting'

  // ONE home for all shared session-view behavior (announce path, process-once
  // effect, toggles, model persistence, heights, keys, focus — research 006 H2)
  const view = useSessionView({
    project_id: projectId,
    session_type: sessionType,
    serverUrl,
    savedModel,
    // The model the session is really running, over the saved choice.
    running_model: runningModel,
    isVisible,
    messages,
    streamingMessageId,
    streamingUnattended,
    connectionError: showConnectionError ? error : null,
    // The one place an error is said: the session's, or the last turn's.
    sessionError: shownSessionError || turnError || null,
    connectionStatus,
    isBusy,
    onClear: () => handleClear()
  })

  announceSentRef.current = (arrived) => {
    view.sayArrived(arrived)
    view.announceToScreenReader('sent')
  }

  const {
    promptRef,
    announceToScreenReader,
    routeAnnouncement,
    currentModel,
    currentModelRef,
    setShouldScrollToTop,
    resetTracking
  } = view

  // THE MODEL REALLY ANSWERING: Claude Code's `default` picks it itself, so a
  // running session on `default` is named by what its own messages say.
  const answeringModel = sessionId && splitContextSuffix(currentModel || '').base === 'default'
    ? answeringModelOf(messages)
    : null

  // A REFUSED MODEL IS SAID, ONCE: the agent would not run the model
  // asked for and runs another - shown in the toolbar, and said as it starts.
  useEffect(() => {
    if (!modelRefused) return
    const running = runningModel && runningModel !== 'default' ? getModelShortName(runningModel, serverUrl) : 'its default model'
    announceToScreenReader(`${getAgentDisplayName(sessionType)} would not run ${getModelShortName(modelRefused, serverUrl)}; it is running ${running}.`)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelRefused])

  // REASONING EFFORT: the project's saved one, from its server (2026-10-29).
  // Codex exposes it as a first-class option (low..ultra), and Copilot and Grok
  // both accept one. The ref mirrors currentModelRef: the handlers below run
  // from callbacks that would otherwise close over a stale value.
  const currentEffort = savedEffort || DEFAULT_EFFORT
  const currentEffortRef = useRef(currentEffort)
  currentEffortRef.current = currentEffort

  // Sync ACP session state → sidebar state tracking (allProjectStates) so the
  // sidebar shows correct status, bold/unread, and reorder for these sessions.
  const wasStreamingRef = useRef(false)
  // The rail status before the connection dropped (see held_status below).
  const lastStatusRef = useRef('idle')
  // Started, or live, in THIS tab - what may turn a connection error into the
  // rail's 'error'. Kept apart from "the server has an old one to resume"
  // (resumableRef): that one set this flag too, so every project with an old
  // session on disk jumped into the rail's active list, marked offline, each
  // time its server dropped (GardenApp, Brett 2026-10-29).
  const hasHadSessionRef = useRef(false)
  const resumableRef = useRef(false)

  // On mount: check server for a resumable session so Resume shows in the context menu
  useEffect(() => {
    if (sessionState !== 'connected') return
    checkResumable().then(resumable => {
      if (resumable) {
        resumableRef.current = true
        if (updateProjectState && projectId) {
          updateProjectState(projectId, { canResume: true })
        }
      }
    })
  }, [sessionState, checkResumable, updateProjectState, projectId])

  useEffect(() => {
    if (!updateProjectState || !projectId) return

    // BUG-D2 fix (2026-07-15, 011 §3.4 round 3): the sidebar status is now
    // DERIVED from the shared session-view machine's state through the ONE
    // toSidebarStatus mapping — this component no longer recomputes lifecycle
    // with its own vocabulary. The error banner keeps display priority.
    const isActive = viewState === 'active' || viewState === 'turn'

    // 'error' promotes a session into the rail's ACTIVE top group (any non-idle
    // status does). Gate it on local attachment (bug fix 2026-07-20): every ACP
    // project mounts one of these components with an auto-connecting socket, so
    // a mere transport error on a server going offline used to flip EVERY one of
    // its never-opened projects to 'error' → the whole server's grok projects
    // jumped into the active list marked offline. A bare connection error on a
    // session this client never attached to stays 'idle'; real session errors
    // (start attempted here, or session was live here) still surface.
    const sessionStatus = (error && (hasHadSessionRef.current || viewState !== 'idle'))
      ? 'error'
      : toSidebarStatus(viewState)

    // A DROPPED CONNECTION MOVES NO ROW (issue #170): until the server has said
    // what runs, the rail places the session by the status it had before.
    if (!awaitingServer) lastStatusRef.current = sessionStatus

    const updates = {
      sessionStatus,
      held_status: awaitingServer ? lastStatusRef.current : null,
      // isDisconnected DERIVED from the shared machine (2026-07-16): a user
      // "Disconnect" now drives the view machine to 'disconnected' (see the hook's
      // disconnect()), so the sidebar's disconnect status/rail-placement flows from
      // the ONE machine — no foreign write in disconnectSession.
      isDisconnected: viewState === 'disconnected',
      isWorking: isStreaming,
      // Sub-agents still running while the session is free: the rail row says so.
      background_agents: backgroundAgents,
      isCompacting,   // a /compact turn: the rail row says Compacting
      sessionError: error || null,
      canResume: hasHadSessionRef.current || resumableRef.current,
      // The server has answered for this session: the rail goes by its state now.
      status_known: statusKnown
    }

    // Track if we've ever had an active session (enables Resume in context menu)
    if (isActive) {
      hasHadSessionRef.current = true
    }

    // Detect response completion: was streaming, now not. A reply cut off by a
    // drop has not ended: the server says whether it did, once it is back.
    if (!awaitingServer) {
      if (wasStreamingRef.current && !isStreaming) {
        updates.lastReplyTimestamp = new Date().toISOString()
        // Mark unread if user isn't looking at this session, and the turn was one
        // to tell of (not an agent's or a program's, #168)
        if (takeTurnToTell() && !isVisible) {
          updates.hasUnreadResponse = true
        }
      }
      wasStreamingRef.current = isStreaming
    }

    updateProjectState(projectId, updates)
  }, [projectId, viewState, isStreaming, isCompacting, backgroundAgents, error, isVisible, statusKnown, awaitingServer, updateProjectState, takeTurnToTell])

  // In-flight startSession promise — coalesce concurrent first-sends without
  // disabling the Send control (which made Enter/send feel like Cancel).
  const startingSessionRef = useRef(null)

  // Register incremental streaming announcer (phrase-by-phrase while tokens
  // arrive). Includes ASSISTANT:thinking (thought bubbles) — same path as
  // assistant text. Voice-routed: live region when focused, TTS otherwise
  // (speak() still respects the per-category enable flags).
  // Only what is shown is read as it streams too: the list's own rule
  // (messageVisibility.js) with the toolbar's show options - hidden thinking or
  // sub-agent text is not read.
  const showRef = useRef(null)
  showRef.current = { showToolCalls: view.showToolCalls, showThinking: view.showThinking, showSubagents: view.showSubagents }
  useEffect(() => {
    registerStreamingAnnouncer((phrase, typeInfo) => {
      const secondary = typeInfo?.secondary_type || 'assistant_text'
      const primary = typeInfo?.primary_category || 'ASSISTANT'
      if (!isShownKind({ primary_category: primary, secondary_type: secondary }, showRef.current)) return
      const voiceCategory = getVoiceCategoryForMessage(primary, secondary)
      routeAnnouncement(phrase, voiceCategory)
    })
    return () => unregisterStreamingAnnouncer()
  }, [registerStreamingAnnouncer, unregisterStreamingAnnouncer, routeAnnouncement])

  // No "sent" announcement: the first streamed phrase IS the confirmation the
  // prompt went through; "sending" is announced up front in handleSend.

  // Starting spinner: only while the ACP process is coming up (not while streaming)
  const isLoading = sessionState === 'starting'
  const hasLiveSession = isBusy || sessionState === 'ready'
  // What this agent's sessions can do on this server: controls follow it, not the type name.
  const caps = sessionCapabilities(sessionType, serverUrl)

  // Expose methods via ref (shared focus helpers + ACP session control)
  useImperativeHandle(ref, () => ({
    focusInput: view.focusInput,
    focusLatestMessage: view.focusLatestMessage,
    // Session control for context menu
    startNewSession: async () => {
      if (sessionState === 'ready' || sessionState === 'streaming') {
        stopSession()
      }
      clearMessages()
      resetTracking()
      await startSession({ resume: false })
      try {
        await sendMessage(START_NEW_PROMPT)
      } catch (err) {
        console.warn('[SessionView] start prompt failed:', err.message)
      }
    },
    resumeSession: async () => {
      if (sessionState === 'ready' || sessionState === 'streaming') {
        stopSession()
      }
      clearMessages()
      resetTracking()
      await startSession({ resume: true })
      try {
        await sendMessage(RESUME_PROMPT)
      } catch (err) {
        console.warn('[SessionView] resume prompt failed:', err.message)
      }
    },
    // Resolves with the server's answer, for the menu to say.
    stopSession: () => stopSession(),
    disconnectSession: () => {
      // disconnect() drives the view machine to 'disconnected'; the sidebar sync
      // effect derives sessionStatus 'disconnected' + isDisconnected=true from it
      // (2026-07-16 — no foreign write; the machine is the ONE source of truth).
      disconnect()
    },
    reconnectSession: () => {
      // reconnect() opens a fresh socket and ASKS the server what is running
      // for this project, adopting it (name, history, live state: view
      // 'active') or, if it ended while away, settling it as stopped. Resolves
      // with that answer for the menu to say. The sync effect derives
      // sessionStatus + isDisconnected from the view. No foreign write.
      //
      // This used to also call joinSession(sessionId) with a name the component
      // computed itself. Reconnecting means asking what is there, not asserting
      // what it should be called.
      return reconnect()
    },
    getSessionState: () => sessionState,
    isSessionView: true
  }), [projectId, sessionId, sessionState, sessionType, stopSession, startSession, sendMessage, clearMessages, reconnect, disconnect, updateProjectState, resetTracking, view.focusInput, view.focusLatestMessage, currentModelRef])

  // Handle send — ALWAYS queues while a turn is in flight (never cancels).
  // Send must never morph into Stop: cancel is only Cancel button / Ctrl+Shift+Enter.
  const handleSend = async (shouldClearPrompt = true) => {
    // getContentWithImages() includes pasted images: plain markdown string when
    // there are none, or an array of content blocks (text + image) when present.
    // Copilot's ACP agent advertises the `image` prompt capability.
    let rawContent = promptRef.current?.getContentWithImages?.()
    if (rawContent == null) rawContent = promptRef.current?.getMarkdown()

    const isEmpty = typeof rawContent === 'string'
      ? !rawContent?.trim()
      : !(Array.isArray(rawContent) && rawContent.length > 0)
    if (isEmpty) return
    // NOT SENT, AND SAID (the admin agent for Brett, 2026-10-30): with this
    // session's server down the text stays in the prompt box and the press is
    // answered. (Only this view's pipe down, the server up: the send below
    // reconnects it.)
    if (serverConnectionStatus && serverConnectionStatus !== 'connected') {
      const host = (() => { try { return new URL(serverUrl).hostname } catch { return serverUrl || 'This server' } })()
      const coming = connectionStatus === 'reconnecting' || connectionStatus === 'connecting'
      announceToScreenReader(`Not sent: ${host} is ${coming ? 'reconnecting' : 'not connected'}. Your text is still there to send again.`)
      return
    }

    // RESET THE ANNOUNCEMENT REGION ON SEND (2026-08-10). The region is never
    // trimmed — trimming is what made Chromium report the whole region as new —
    // so it is emptied wholesale here instead, and this send announcement becomes
    // its first entry. Send is the safe moment: the user was typing, so nothing
    // was being read to them.
    //
    // NOT when the send is merely QUEUED: a reply is still streaming then, the
    // user IS being read to, and a clear could cut a phrase off.
    if (!isStreaming) resetForNewTurn()

    // Announce queue vs send so the user knows the message was accepted.
    // isStreaming is the server's word that a turn is running, so a send now
    // waits in the server's queue.
    announceToScreenReader(isStreaming ? 'queued' : 'sending')

    // The box empties as Send is pressed - never after the answer. A send that
    // does not go through gives the text back, into an empty box only, so nothing
    // typed since is lost; the failure is said as it always was.
    const sentContent = shouldClearPrompt ? promptRef.current?.clear() : null
    const notSent = () => { if (sentContent) promptRef.current?.restoreIfEmpty(sentContent) }

    // Resize any images that exceed model limits before sending (mirrors the
    // Claude path). Only applies when content is a block array with images.
    if (Array.isArray(rawContent)) {
      try {
        rawContent = await processContentBlocksForSend(rawContent)
      } catch (err) {
        notSent()
        announceToScreenReader(`Error: ${err.message}`)
        return
      }
    }

    // Bound the outbound payload (2026-07-20): several images in ONE prompt make
    // a huge JSON-RPC line that can choke the agent's stdin and kill the session.
    // Split an oversized send into sequential groups — the server queues them so
    // they go one after another as each turn completes. Small sends stay as one.
    let sendGroups = Array.isArray(rawContent)
      ? splitContentBlocksBySize(rawContent)
      : [rawContent]
    // TYPED ALONE, "new" or "fresh", "resume" or "continue" only chooses how a
    // session that is not running starts: the agent is asked to say it is
    // ready (config/sessionPrompts.js). Otherwise the words go as they are.
    const typed = typeof rawContent === 'string' ? rawContent.trim().toLowerCase() : ''
    const startWord = typed === 'new' || typed === 'fresh' ? 'new'
      : typed === 'resume' || typed === 'continue' ? 'resume'
      : null
    if (sendGroups.length > 1) {
      announceToScreenReader(`Large message — sending in ${sendGroups.length} parts`)
    }
    const dispatchAll = () => {
      // Fire-and-forget in order: the first sends now, the rest queue behind it.
      // A refused send is said once, by the error banner (the hook sets it).
      for (const group of sendGroups) {
        sendMessage(group).catch(notSent)
      }
    }

    const ensureSession = async () => {
      // Already have a live ACP session — the server queues a send during a turn.
      // Its name unknown here, it is asked for. Never a start: that would replace it.
      if (sessionState === 'ready' || sessionState === 'streaming') {
        await joinRunning()
        return
      }
      // SENT WHILE DISCONNECTED: come back first; a session still running takes
      // the send (a start here would replace it). One that ended starts anew.
      if (sessionState === 'disconnected') {
        const back = await reconnect()
        if (!back.success) throw new Error(back.error)
        if (back.running) { await joinRunning(); return }
      }
      if (startWord) {
        sendGroups = [startWord === 'new' ? START_NEW_PROMPT : RESUME_PROMPT]
        await startSession({ resume: startWord === 'resume' })
        return
      }
      // Coalesce concurrent first-sends into one startSession
      if (!startingSessionRef.current) {
        startingSessionRef.current = startSession()
          .finally(() => { startingSessionRef.current = null })
      }
      await startingSessionRef.current
    }

    try {
      await ensureSession()
      // Fire-and-forget in order: the server queues during a turn; never auto-cancels
      dispatchAll()
    } catch (err) {
      // If session was lost (process died), retry with a fresh session
      if (err.message?.includes('not found') || err.message?.includes('not ready')) {
        try {
          startingSessionRef.current = null
          await startSession()
          dispatchAll()
        } catch (retryErr) {
          notSent()
          announceToScreenReader(`Error: ${retryErr.message}`)
        }
      } else {
        notSent()
        // Another Clarity server took the folder since this page asked: said as a fact (rc20).
        announceToScreenReader(err.in_use_elsewhere ? err.message : `Error: ${err.message}`)
      }
    }
  }

  // Handle stop — ONLY path that cancels (toolbar Stop / Ctrl+Shift+Enter).
  // Never tied to Send. Cancels the in-flight ACP prompt so tools stop.
  const handleStop = async () => {
    // Anything queued behind the stopped turn comes BACK to the edit box rather
    // than firing afterwards. Stop means stop; the next queued message starting
    // on its own is the opposite of what the brake is for. The server's queue
    // holds them, so the server hands them back.
    const unsent = await cancelPrompt()
    if (unsent.length > 0) {
      promptRef.current?.insertText(unsent.join('\n\n'))
      announceToScreenReader(
        unsent.length === 1
          ? 'Stopping. Your unsent message is back in the edit box.'
          : `Stopping. Your ${unsent.length} unsent messages are back in the edit box.`
      )
      return
    }
    announceToScreenReader('Stopping')
  }

  // Handle clear (Ctrl+Alt+C via the view, plus any direct callers)
  const handleClear = useCallback(() => {
    clearMessages()
    resetTracking()
  }, [clearMessages, resetTracking])

  // Handle model selection. ACP agents expose no live mid-session switch, so we
  // persist the choice and stop any running session — the next prompt respawns
  // the CLI with the new --model (conversation history is auto-resumed).
  // A NEW MODEL OR EFFORT THE AGENT CANNOT TAKE IN PLACE starts a new session -
  // never by cutting off a turn (2026-10-29): mid-turn, the session ends when the
  // turn finishes, and the next message starts it with the new settings.
  const pendingRestartRef = useRef(false)
  const restartForNewSettings = useCallback((phrase) => {
    if (isStreaming) {
      pendingRestartRef.current = true
      announceToScreenReader(`${phrase}. It switches when this turn finishes.`)
    } else {
      stopSession()
      announceToScreenReader(`${phrase}. The session restarts with it on your next message.`)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStreaming, stopSession, announceToScreenReader])
  useEffect(() => {
    if (isStreaming || !pendingRestartRef.current) return
    pendingRestartRef.current = false
    stopSession()
  }, [isStreaming, stopSession])

  // A NEW MODEL OR EFFORT IS SAVED ON THE PROJECT'S SERVER FIRST (2026-10-29),
  // so every device shows it and the server starts sessions on it. Not saved -
  // nothing changes, and it says why.
  const saveSetting = useCallback(async (changes, label) => {
    const saved = onSaveSettings ? await onSaveSettings(changes) : { ok: false, error: 'this project cannot be changed here' }
    if (!saved.ok) {
      announceToScreenReader(`Could not change to ${label}: ${saved.error}`)
      return null
    }
    // The saved values, ahead of the re-render that brings them.
    if ('model' in changes) currentModelRef.current = changes.model
    if ('effort' in changes) currentEffortRef.current = changes.effort || DEFAULT_EFFORT
    if (saved.effort_cleared) currentEffortRef.current = DEFAULT_EFFORT
    return saved
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSaveSettings, announceToScreenReader])

  const handleModelSwitch = useCallback(async (newModel) => {
    if (!newModel || newModel === currentModelRef.current) return
    // EFFORT IS PER MODEL, so a model change can invalidate the current one
    // (Astra offers `ultra`, Luna does not). The server puts it back to
    // Default then, WITHOUT it being announced (Brett's call, 2026-09-07):
    // Default is where an unsupported level should land anyway, the model change
    // is already spoken, and the menu shows the new value next time it is
    // opened. A clause on every model switch to cover a rare case is noise in a
    // line that is heard every time.
    const saved = await saveSetting({ model: newModel }, getModelShortName(newModel, serverUrl))
    if (!saved) return

    const phrase = `Now ${describeModelEffort(getModelShortName(newModel, serverUrl), currentEffortRef.current)}`
    if (sessionState !== 'ready' && sessionState !== 'streaming') {
      announceToScreenReader(`${phrase}.`)
      return
    }
    // In place when the agent can, as effort is - unless the server put the
    // effort back to Default for this model and the running session can't take
    // that too: then it restarts to take both.
    if ((!saved.effort_cleared || await applyLive('effort', DEFAULT_EFFORT)) && await applyLive('model', newModel)) {
      announceToScreenReader(`${phrase}.`)
      return
    }
    restartForNewSettings(phrase)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionState, applyLive, saveSetting, restartForNewSettings, announceToScreenReader])

  // Handle reasoning-effort selection.
  //
  // UNLIKE THE MODEL, this does NOT always cost the conversation. Codex accepts
  // an effort change on a running session (measured 2026-09-07), so restarting
  // for it would destroy a conversation for no reason. Grok takes effort as a
  // spawn flag and Copilot Free has no effort option at all, so for those it
  // genuinely cannot apply live.
  //
  // Which case applies is ASKED, not assumed — the server tries it against the
  // real agent and says what happened. That keeps the spoken line honest: the
  // user is told the session was restarted only when it actually was.
  const handleEffortSwitch = useCallback(async (newEffort) => {
    if (!newEffort || newEffort === currentEffortRef.current) return
    const saved = await saveSetting({ effort: newEffort === DEFAULT_EFFORT ? null : newEffort }, `${newEffort} effort`)
    if (!saved) return

    // "Now GPT-5.2 Codex at high" - the model and effort as one phrase.
    const phrase = `Now ${describeModelEffort(getModelShortName(currentModelRef.current, serverUrl), newEffort)}`
    const isLive = sessionState === 'ready' || sessionState === 'streaming'
    if (!isLive) {
      announceToScreenReader(`${phrase}.`)
      return
    }

    // In place, when the agent can (Codex can): the running session takes it.
    if (await applyLive('effort', newEffort)) {
      announceToScreenReader(`${phrase}.`)
      return
    }

    restartForNewSettings(phrase)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionState, applyLive, saveSetting, restartForNewSettings, announceToScreenReader])

  return (
    <SessionUI
      projectId={projectId}
      isVisible={isVisible}
      sessionName={sessionName}
      sessionType={sessionType}
      answeringModel={answeringModel}
      onProviderChange={onProviderChange}
      serverUrl={serverUrl}
      elsewhere={elsewhere}
      serverProjectId={serverProjectId}
      hasError={hasError}
      errorMessage={errorMessage}
      bannerContainerRef={view.bannerContainerRef}
      messageAreaRef={view.messageAreaRef}
      messageListRef={view.messageListRef}
      promptRef={promptRef}
      messages={view.normalizedMessages}
      olderCounts={olderCounts}
      onLoadOlder={loadOlder}
      streamingMessageId={streamingMessageId}
      streamingContent={streamingContent}
      streamingType={streamingType}
      streamingTurnSentBy={streamingTurnSentBy}
      usage={usage}
      subAgents={backgroundAgents}
      lifecycle={sessionState}
      messageHeight={view.messageHeight}
      showToolCalls={view.showToolCalls}
      showSubagents={view.showSubagents}
      showThinking={view.showThinking}
      shouldScrollToTop={view.shouldScrollToTop}
      editorHeight={view.editorHeight}
      bannerHeight={view.bannerHeight}
      isLoading={isLoading}
      isConnected={isConnected}
      connectionStatus={connectionStatus}
      serverRefusal={serverRefusal}
      isBusy={isBusy}
      isCompacting={isCompacting}
      hasLiveSession={hasLiveSession}
      connectionError={showConnectionError ? error : null}
      sessionError={shownSessionError}
      turnError={turnError}
      onDismissError={clearError}
      currentModel={currentModel}
      savedModel={savedModel}
      currentEffort={currentEffort}
      onEffortChange={caps.effort_change || !hasLiveSession ? handleEffortSwitch : null}
      canStop={caps.cancel}
      announceToScreenReader={announceToScreenReader}
      onSend={handleSend}
      onStop={handleStop}
      onToggleToolCalls={view.handleToggleToolCalls}
      onToggleSubagents={view.handleToggleSubagents}
      onToggleThinking={view.handleToggleThinking}
      onModelChange={handleModelSwitch}
      canChangeModel={caps.model_change || !hasLiveSession}
      onScrollComplete={() => setShouldScrollToTop(false)}
      onEditorHeightChange={view.setEditorHeight}
    />
  )
})

SessionView.displayName = 'SessionView'

export default SessionView
