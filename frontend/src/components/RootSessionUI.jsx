import { useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from 'react'
import { SessionUI } from './SessionUI'
import { resetForNewTurn } from '../services/liveRegion'
import { useSessionView } from '../hooks/useSessionView'
import { getModelShortName } from '../services/modelCatalog.js'
import { DEFAULT_EFFORT, getEffortLabel, describeModelEffort } from '../../../shared/config/effort.js'
import { answeringModelOf, splitContextSuffix } from '../../../shared/config/modelContext.js'
import { processContentBlocksForSend } from '../utils/ImageHelper'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { describeDisconnect } from '../utils/sessionStatus.js'
import { canLoadOlder } from '../utils/messageLimit.js'
import './RootSessionUI.css'
import { START_NEW_PROMPT, RESUME_PROMPT } from '../config/sessionPrompts.js'

/**
 * RootSessionUI — provider glue for Claude Code CLI sessions.
 *
 * ALL shared session-wrapper behavior (announce/speak/reading path, process-once
 * effect, height observers, toggles, model persistence, Ctrl+Alt keys, focus
 * helpers, TTS queue scoping) lives in useSessionView (research 006 H2). This
 * component keeps ONLY what is Claude-specific:
 *  - pool-state extraction from the shared useClaudeCodeSession hook
 *  - send semantics (start-vs-sendInput, new/fresh/resume detection, the
 *    accessibility standard-message prepend, image processing)
 *  - live model switch + Ultracode-effort fallback, EffortSwitcher state
 *  - streaming-announcer registration (keyed per projectId) and the
 *    streamingAnnounceState dedup-flag wiring
 *
 * @param {Object} props
 * @param {string} props.projectId - Composite project key for this session
 * @param {Object} props.hook - Shared useClaudeCodeSession instance from AppWithSidebar
 * @param {string} props.serverUrl - The server this session runs on; selects whose model list the picker shows (017)
 * @param {boolean} props.isVisible - Whether this session tab is currently visible
 * @param {boolean} props.isProjectsLoading - Suppresses error announcements during startup
 * @param {string|null} props.savedModel - The project's saved model (projects.json on its server)
 * @param {string|null} props.savedEffort - The project's saved effort, null = the model's default
 * @param {Function} props.onSaveSettings - Saves {model} or {effort} on the project's server; resolves {ok, error, effort_cleared}
 * @param {boolean} props.hasError - Whether this project has a configuration error
 * @param {string} props.errorMessage - Error message to display if hasError is true
 * @param {React.Ref} ref - Exposes focusInput / focusLatestMessage
 */
export const RootSessionUI = forwardRef(({ projectId = null, sessionName = null, hook, serverUrl = undefined, isVisible = true, isProjectsLoading = false, hasError = false, errorMessage = null, serverRefusal = null, elsewhere = null, serverProjectId = null, onProviderChange = null, savedModel = null, savedEffort = null, onSaveSettings = null }, ref) => {

  // Extract project-specific state from the shared hook's allProjectStates
  // (single socket for all projects; Socket.IO rooms provide isolation)
  const projectState = hook.allProjectStates?.[projectId] || {}
  const {
    currentSession,
    sessionStatus,
    messages = [],
    sessionError,
    currentWorkingDir,
    canResume,
    isCompacting = false,
    isWorking = false,
    usage = null,
    background_agents: backgroundAgents = 0,
    history_page: historyPage = null
  } = projectState
  // The rows of the history not loaded yet, by kind, and how to get the
  // next page: none when there is none, or this view holds all it keeps.
  const olderCounts = historyPage?.older_counts || null
  const loadOlder = canLoadOlder(historyPage?.older, messages.length) ? () => hook.loadOlderHistory(projectId) : null

  // THIS SESSION'S OWN SERVER (the admin agent for Brett, 2026-10-30). The hook's
  // isConnected / connectionStatus / connectionError are one answer for every
  // server at once - "any socket up" - so a session whose server's pipe was
  // dead showed as connected, Send enabled, while another server's socket was
  // fine. Each session reads the socket of the server it runs on.
  const ownServer = serverUrl ? hook.serverStatuses?.[serverUrl] : null
  const isConnected = ownServer ? ownServer.status === 'connected' : hook.isConnected
  const connectionStatus = ownServer ? ownServer.status : hook.connectionStatus
  const serverWord = (() => { try { return new URL(serverUrl).hostname } catch { return serverUrl } })()
  const connectionError = ownServer
    ? (ownServer.status !== 'connected' && ownServer.error ? `Connection lost to ${serverWord}: ${describeDisconnect(ownServer.error)}` : null)
    : hook.connectionError

  // Shared/global properties from the hook
  const {
    startSession,
    stopSession,
    restartSession,
    interruptSession,
    sendInput,
    clearSessionHistory,
    clearError,
    setSessionError,
  } = hook

  // ONE home for all shared session-view behavior (announce path, process-once
  // effect, toggles, model persistence, heights, keys, focus — research 006 H2)
  const view = useSessionView({
    project_id: projectId,
    session_type: 'claude',
    serverUrl,
    savedModel,
    running_model: currentSession?.model || null,
    isVisible,
    messages,
    sessionStatus,
    connectionError,
    sessionError,
    connectionStatus,
    isBusy: isWorking || backgroundAgents > 0,
    isProjectsLoading,
    // No Claude token-level streaming: the streaming_start/delta producer was retired
    // with the API-key chat (docs/research/008 C-1), so nothing is ever pre-read
    // phrase-by-phrase on this path. ACP passes its real wasStreamed instead.
    getStreamingDedupPending: () => false,
    onClear: () => handleClear()
  })

  const {
    promptRef,
    announceToScreenReader,
    announceProgress,
    currentModel,
    currentModelRef,
    isSending,
    setIsSending,
    setShouldScrollToTop
  } = view

  // THE MODEL REALLY ANSWERING: Claude Code's `default` picks it itself,
  // so a running session on `default` is named by what its own messages say
  // (init rows, its replies). Only then: on a named model it is that model, and
  // with no session running nothing is answering.
  const answeringModel = currentSession && splitContextSuffix(currentModel).base === 'default'
    ? answeringModelOf(messages)
    : null

  // Effort: the project's saved one, from its server (2026-10-29) - a launch
  // flag, so a running session restarts with it (below).
  const currentEffort = savedEffort || DEFAULT_EFFORT
  const currentEffortRef = useRef(currentEffort)
  currentEffortRef.current = currentEffort

  // A MODEL CHANGE RESTARTS CLAUDE ON THE NEW MODEL.
  // The CLI cannot change the model of a running session, so the session is
  // restarted in RESUME mode - same conversation, new model. Never in the middle
  // of a reply: if Claude is working, the restart waits for the reply to finish
  // (the isWorking fall below), so a menu choice never throws work away.
  // A RUNNING SESSION RESTARTS ON A NEW MODEL OR EFFORT (effort too,
  // Brett 2026-10-29: "we do when we select an agent but not effort level") -
  // on the same conversation, after the current reply if Claude is working.
  // A model and an effort chosen during one reply restart once, with both. The
  // server restarts on the project's SAVED model and effort - they are saved
  // before this is asked for - and Claude is only asked to say it is ready.
  const pendingRestartRef = useRef(null)   // { model?, effort? }
  const restartWith = useCallback(async () => {
    const sessionId = currentSession?.session_id
    if (!sessionId) return
    // "on Opus 5.5 at high" - the model and effort as one phrase (2026-10-29).
    const what = `on ${describeModelEffort(getModelShortName(currentModelRef.current, serverUrl), currentEffortRef.current)}`
    announceToScreenReader(`Restarting Claude ${what}. The conversation continues.`)
    const r = await restartSession(sessionId, RESUME_PROMPT, 'resume', projectId)
    if (!r?.success) announceToScreenReader(`Could not restart ${what}: ${r?.error || 'no answer'}. It applies on the next session.`)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession?.session_id, projectId, restartSession])
  // Now, or once the reply in progress finishes.
  const requestRestart = useCallback((change) => {
    if (isWorking) {
      pendingRestartRef.current = { ...(pendingRestartRef.current || {}), ...change }
      return false
    }
    restartWith(change)
    return true
  }, [isWorking, restartWith])
  useEffect(() => {
    if (isWorking || !pendingRestartRef.current || !currentSession?.session_id) return
    const change = pendingRestartRef.current
    pendingRestartRef.current = null
    restartWith(change)
  }, [isWorking, currentSession?.session_id, restartWith])


  const isLoading = sessionStatus === 'starting' || sessionStatus === 'stopping' || sessionStatus === 'restarting'
  // No isStreaming here: Claude has no token-level streaming (retired with the
  // API-key chat) — SessionUI's streaming/isBusy props default off for this path.

  // Stable stop callback for the editor (Ctrl+Shift+Enter) — uses a ref to avoid
  // a stale closure since handleStop is defined later in the component.
  const handleStopRef = useRef(null)
  const handleStopCb = useCallback(() => handleStopRef.current?.(), [])

  // Expose focus methods to the parent (shared implementations from the view)
  useImperativeHandle(ref, () => ({
    focusInput: view.focusInput,
    focusLatestMessage: view.focusLatestMessage
  }))

  // Handle send/start
  const handleSend = async (shouldClearPrompt = true) => {
    // Get content with potential images from editor
    // Returns string (no images) or array of content blocks (with images)
    const rawContent = promptRef.current?.getContentWithImages()

    // Check if content is empty
    const isContentEmpty = (content) => {
      if (!content) return true
      if (typeof content === 'string') return !content.trim()
      if (Array.isArray(content)) {
        // Check if array has any non-empty text blocks or any image blocks
        return content.length === 0 || content.every(block =>
          block.type === 'text' && (!block.text || !block.text.trim())
        )
      }
      return true
    }

    if (isContentEmpty(rawContent)) return
    // NOT SENT, AND SAID (the admin agent for Brett, 2026-10-30): the text stays in
    // the box - nothing cleared it - and the press is answered, not ignored.
    if (!isConnected) {
      announceToScreenReader(`Not sent: ${serverWord} is ${connectionStatus === 'reconnecting' || connectionStatus === 'connecting' ? 'reconnecting' : 'not connected'}. Your message is still in the box.`)
      return
    }
    if (isSending) return  // Prevent double-send

    // RESET THE ANNOUNCEMENT REGION ON SEND (2026-08-10). The region is never
    // trimmed — trimming is what made Chromium report the whole region as new —
    // so it is emptied wholesale here instead, and this 'sending' becomes its
    // first entry. Send is the safe moment: the user was typing, so nothing was
    // being read to them and a clear cannot cut anything off.
    //
    // NOT when the send is QUEUED: during a reply the CLI holds the message until
    // the turn ends, the user IS being read the reply, and a clear could cut a
    // phrase off. Said "queued", as the ACP view says it.
    //
    // SAID AS IT GOES, NEVER BEFORE: the hook calls this as the message
    // goes to the server. A send refused before it went - no connection, the
    // session stopped - said "sending" and then nothing, and the user waited
    // for a reply to a message that had gone nowhere.
    const queued = isWorking && sessionStatus === 'active' && !!currentSession
    const onSend = () => {
      if (!queued) resetForNewTurn()
      announceToScreenReader(queued ? 'queued' : 'sending')
    }

    setIsSending(true)

    // Trigger scroll to top immediately after send
    setShouldScrollToTop(true)

    // THE BOX EMPTIES AS SEND IS PRESSED (2026-11-17), not when the server
    // answers: on a slow link the answer can take seconds, and the text sat in
    // the box all that time. Send & Keep keeps it. A send that does not go
    // through gives the text back - into an empty box only, so nothing typed
    // since is lost. The failure itself is said where it always was: the hook
    // reports a refused send (session error) or a lost connection; a throw,
    // which nothing else reports, goes to the same session-error banner.
    const sentContent = shouldClearPrompt ? promptRef.current?.clear() : null
    logger.log(LOG_CATEGORIES.EDITOR, shouldClearPrompt ? 'editor.prompt_cleared' : 'editor.prompt_kept',
      shouldClearPrompt ? 'Prompt cleared on send' : 'Prompt kept after send (Send & Keep mode)')
    const notSent = () => { if (sentContent) promptRef.current?.restoreIfEmpty(sentContent) }
    // A refusal the error banner already shows is not said by the banner again
    // (the same words are no change): said here, so a retry is never silent.
    const refused = (error) => {
      notSent()
      if (error && error === sessionError) announceToScreenReader(error)
    }

    try {
      // Process images: resize any that exceed Claude API limits (>4MB or >8000px)
      let contentToSend
      try {
        contentToSend = await processContentBlocksForSend(rawContent)
      } catch (imageError) {
        // Image processing failed (likely too large to resize below API limits)
        logger.error(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.image_processing_failed', 'Image processing failed', { error: imageError.message })

        // Client-side validation error → session error banner + assertive announce
        setSessionError(imageError.message)
        announceToScreenReader(imageError.message, 'assertive')

        // Don't send to API - stay in current state so user can try again
        notSent()
        return
      }

      // For logging, get a preview of the content
      const hasImages = Array.isArray(contentToSend)
      const contentPreview = hasImages
        ? `[${contentToSend.length} blocks, ${contentToSend.filter(b => b.type === 'image').length} images]`
        : contentToSend.substring(0, 50)

      logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.sending_message', '📤 SENDING message to session', {
        has_images: hasImages,
        contentLength: contentToSend.length,
        content_preview: contentPreview,
        willClear: shouldClearPrompt
      })

      // If no active session OR session is stopping/error, start a new one.
      // 'stopping'/'error' are treated as "no active session" so a fresh session
      // can start (model switching, error recovery).
      const shouldStartNewSession = !currentSession || sessionStatus === 'idle' || sessionStatus === 'stopping' || sessionStatus === 'error'

      if (shouldStartNewSession) {
        // The server looks the folder up by project; process.cwd() does not exist in a
        // browser and threw here whenever the project info had not loaded.
        const workingDir = currentWorkingDir || null

        // Detect special session mode commands (only works with text-only content)
        const textContent = typeof contentToSend === 'string' ? contentToSend : ''
        const lowerMessage = textContent.toLowerCase()
        const isNewCommand = lowerMessage === 'new' || lowerMessage === 'fresh'
        const isResumeCommand = lowerMessage === 'resume' || lowerMessage === 'continue'

        // Explicit commands override; otherwise default to resume
        const mode = isNewCommand ? 'fresh'
                   : isResumeCommand ? 'resume'
                   : 'resume'

        logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.starting_session', 'Starting new session', {
          mode,
          reason: !currentSession ? 'no session' : `status is ${sessionStatus}`,
          canResume,
          isNewCommand,
          isResumeCommand,
          has_images: hasImages,
          model: currentModel
        })

        // The user's words go to Claude as they are. Typed alone, "new" or
        // "resume" only chooses how the session starts: Claude is asked to say
        // it is ready (config/sessionPrompts.js).
        const firstMessage = isNewCommand ? START_NEW_PROMPT : isResumeCommand ? RESUME_PROMPT : contentToSend

        // The server starts it on the project's saved model and effort.
        const result = await startSession(workingDir, firstMessage, mode, projectId, null, { onSend })
        if (result?.in_use_elsewhere) {
          // Another Clarity server took the folder since this page asked: not sent, said as a fact (rc20).
          notSent()
          announceToScreenReader(result.error)
        } else if (!result?.success) {
          logger.error(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.start_failed', 'Failed to start session', { error: result?.error })
          refused(result?.error)
        }
        logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.session_started', '✓ Session started', { success: result?.success, mode, model: currentModelRef.current })
      } else if (sessionStatus === 'active' && currentSession) {
        // Send input to the active session — must pass explicit sessionId and
        // projectId since the shared hook has projectId=null
        logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.sending_to_active', 'Sending input to existing active session', { session_id: currentSession.session_id, project_id: projectId })
        const result = await sendInput(contentToSend, currentSession?.session_id, projectId, null, { onSend })
        logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.message_sent', '✓ Message SENT successfully', {
          success: result?.success,
          project_id: projectId,
          session_id: currentSession?.session_id
        })
        if (!result?.success) refused(result?.error)
      } else {
        // Edge case: unexpected session state — don't send, let state settle
        logger.warn(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.unexpected_state', 'Unexpected session state - cannot send', {
          sessionStatus,
          hasSession: !!currentSession,
          session_id: currentSession?.session_id
        })
        notSent()
      }
    } catch (error) {
      notSent()
      setSessionError(error?.message || String(error), projectId)
    } finally {
      // Re-enable button after send completes (success or error)
      setIsSending(false)
    }
  }

  // Handle Stop (toolbar / Ctrl+Shift+Enter) — STOP THE CURRENT TURN, keep the
  // session (2026-09-28). This used to call stopSession, which ended the whole
  // Claude process and dropped the session while the button said "Stop current
  // response". Ending the session is still on the session's context menu.
  // Must pass projectId since the shared hook has projectId=null.
  const handleStop = async () => {
    announceToScreenReader('Stopping')
    const result = await interruptSession(projectId)
    if (result?.success && result.interrupted === false) {
      announceToScreenReader('Nothing running')
    } else if (!result?.success) {
      announceToScreenReader(`Could not stop: ${result?.error || 'no response'}`, 'assertive')
    }
    // "Stopped" itself is spoken when the interrupted turn's result arrives.
  }

  // Handle clear (Ctrl+Alt+C via the view, plus any direct callers)
  const handleClear = useCallback(async () => {
    // Clear the Lexical prompt input (content is owned by PromptEditor via promptRef)
    promptRef.current?.clear()

    // Clear both frontend and backend history if session is active
    // (projectId prop is already the composite key)
    if (currentSession && clearSessionHistory) {
      await clearSessionHistory(projectId)
      logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.history_cleared', 'Cleared session history (frontend and backend)', { compositeKey: projectId })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession, clearSessionHistory, projectId])

  // Keep refs in sync for stable PromptEditor callbacks
  handleStopRef.current = handleStop

  // A NEW MODEL OR EFFORT IS SAVED ON THE PROJECT'S SERVER FIRST (2026-10-29),
  // so every device shows it and the server starts sessions on it. Not saved -
  // nothing changes, and it says why. A model that does not offer the saved
  // effort (Ultracode) puts the effort back to default; the server says so.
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
  }, [onSaveSettings, announceToScreenReader])

  // Model switch: saved, then a running session restarts on it (restartWith,
  // above) - after the current reply if Claude is working.
  const handleModelSwitch = useCallback(async (newModel) => {
    if (!newModel || newModel === currentModelRef.current) return
    const saved = await saveSetting({ model: newModel }, getModelShortName(newModel, serverUrl))
    if (!saved) return
    const phrase = `Now ${describeModelEffort(getModelShortName(newModel, serverUrl), currentEffortRef.current)}${saved.effort_cleared ? '. Its effort is back to default' : ''}`
    if (currentSession?.session_id) {
      if (!requestRestart({ model: newModel })) {
        announceToScreenReader(`${phrase}. Claude restarts on it when this reply finishes.`)
      } else if (saved.effort_cleared) {
        announceToScreenReader(`Its effort is back to default.`)
      }
    } else {
      announceToScreenReader(phrase)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession, requestRestart, saveSetting, announceToScreenReader])

  // Effort switch - a launch-time flag, so a running session restarts with it,
  // the same way a model change does (2026-10-29).
  const handleEffortSwitch = useCallback(async (newEffort) => {
    if (!newEffort || newEffort === currentEffortRef.current) return
    const saved = await saveSetting({ effort: newEffort === DEFAULT_EFFORT ? null : newEffort }, `${getEffortLabel(newEffort)} effort`)
    if (!saved) return
    const phrase = `Now ${describeModelEffort(getModelShortName(currentModelRef.current, serverUrl), newEffort)}`
    if (currentSession?.session_id) {
      if (!requestRestart({ effort: newEffort })) {
        announceToScreenReader(`${phrase}. Claude restarts with it when this reply finishes.`)
      }
    } else {
      announceToScreenReader(phrase)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSession, requestRestart, saveSetting, announceToScreenReader])

  return (
    <SessionUI
      projectId={projectId}
      sessionName={sessionName}
      sessionType="claude"
      onProviderChange={onProviderChange}
      serverUrl={serverUrl}
      elsewhere={elsewhere}
      serverProjectId={serverProjectId}
      hasError={hasError}
      errorMessage={errorMessage}
      containerClassName="root-session-container"
      contentId="root-session-content"
      startingLabel="Starting Claude Code session..."
      ariaLabel="Claude"
      editorIsVisible={isVisible}
      isVisible={isVisible}
      // refs (owned by useSessionView)
      bannerContainerRef={view.bannerContainerRef}
      messageAreaRef={view.messageAreaRef}
      messageListRef={view.messageListRef}
      promptRef={promptRef}
      // message state
      messages={view.normalizedMessages}
      olderCounts={olderCounts}
      onLoadOlder={loadOlder}
      messageHeight={view.messageHeight}
      showToolCalls={view.showToolCalls}
      showSubagents={view.showSubagents}
      showThinking={view.showThinking}
      shouldScrollToTop={view.shouldScrollToTop}
      editorHeight={view.editorHeight}
      bannerHeight={view.bannerHeight}
      // flags
      isLoading={isLoading}
      isConnected={isConnected}
      serverRefusal={serverRefusal}
      connectionStatus={connectionStatus}
      usage={usage}
      subAgents={backgroundAgents}
      lifecycle={sessionStatus}
      // Claude has no token streaming, so "busy" = the session is actively
      // WORKING (session_init → done-enough). This drives the Stop button (bug
      // fix 2026-07-22: isBusy was fed from the always-null streamingMessageId,
      // so the Stop button never appeared while a Claude turn was running).
      isBusy={isWorking}
      // Stop shows whenever a session is LIVE (working, running, or starting),
      // enabled even when idle — matches the ACP families' Stop behavior.
      hasLiveSession={!!currentSession || isWorking || isLoading}
      isSending={isSending}
      // banner state (SessionUI owns the banner/toolbar markup — TODO 014)
      connectionError={connectionError}
      sessionError={sessionError}
      isCompacting={isCompacting}
      onDismissError={clearError}
      // model / effort
      currentModel={currentModel}
      savedModel={savedModel}
      answeringModel={answeringModel}
      currentEffort={currentEffort}
      onEffortChange={handleEffortSwitch}
      // handlers
      announceToScreenReader={announceToScreenReader}
      announceProgress={announceProgress}
      onSend={handleSend}
      onStop={handleStopCb}
      onToggleToolCalls={view.handleToggleToolCalls}
      onToggleSubagents={view.handleToggleSubagents}
      onToggleThinking={view.handleToggleThinking}
      onModelChange={handleModelSwitch}
      onScrollComplete={() => setShouldScrollToTop(false)}
      onEditorHeightChange={view.setEditorHeight}
    />
  )
})

RootSessionUI.displayName = 'RootSessionUI'

export default RootSessionUI
