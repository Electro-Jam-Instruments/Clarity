import { useState, useRef, useEffect, useCallback, useMemo, useSyncExternalStore } from 'react'
import { announce as announceToLiveRegion } from '../services/liveRegion'
import { useVoiceSettings } from './useVoiceSettings'
import { decideAnnouncement, decideRoute } from '../reading/announceDecision.js'
import { isDoneEnoughMessage } from '../../../shared/utils/messageNormalizer.js'
import { isIOS } from '../utils/deviceInfo.js'
import { isMessageShown } from '../components/messages/messageVisibility.js'
import { subscribeToModelCatalog, getModelCatalogVersion, offeredModel } from '../services/modelCatalog.js'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import ttsManager from '../services/tts/TTSManager.js'
import { isSaid } from '../services/accessibilityPrefs.js'

/**
 * useSessionView — the ONE home for every session-wrapper concern that used to
 * be duplicated between the old Claude-only view and SessionView
 * (ACP: Copilot + Grok). Research 006 H2: hoists inventory items A1–A16 plus
 * the resolved drifts D1/D2/D4/D6 (see src/reading/announceDecision.js header
 * for the full drift-resolution list).
 *
 * Owns:
 *  - message-area + banner height observation (A1/A2)
 *  - announceToScreenReader → liveRegion funnel (A3, ref-based visibility +
 *    assertive support) and speak() → TTSManager with per-session queue
 *    scoping via projectId (A4 + D1)
 *  - 3-mode voice routing helper routeAnnouncement (A5)
 *  - handleMessageAnnounce: samples impure inputs, calls the pure
 *    decideAnnouncement, replays its log trace, executes the side effects (A7)
 *  - the process-once effect: history silent, realtime announce + append (A8)
 *  - TTS queue clear on a new streaming response (D2)
 *  - connection/session-error announce effects with the has-ever-connected
 *    gate (D6 — now BOTH providers)
 *  - show toggles + persistence (A10/A11), the current model (A12)
 *  - imperative focus helpers (A13), Ctrl+Alt+C/T/S global keys (A14)
 *  - tracking refs trio + reset (A15), normalizedMessages (A16)
 *  - voice-settings reload on visibility, messages-reset ref clearing,
 *    mobile virtual-keyboard scroll, lifecycle/diagnostic logging
 *
 * The wrappers keep ONLY provider-specific logic: send/stop/clear semantics,
 * model-switch flows, streaming-announcer registration (the two session hooks
 * expose different announcer APIs and streaming announce policies), sidebar
 * state sync (ACP), and the imperative session-control methods.
 *
 * @param {Object} opts
 * @param {string} opts.projectId - Composite project key for this session
 * @param {string} [opts.sessionType='claude'] - 'claude' | 'copilot' | 'grok' | 'codex'
 * @param {boolean} [opts.isVisible=true] - This session is the visible tab
 * @param {Array}  [opts.messages=[]] - Normalized messages from the session hook
 * @param {string|null} [opts.streamingMessageId=null] - Current streaming message id
 * @param {string|null} [opts.sessionStatus=null] - Session status (model resync trigger)
 * @param {string|null} [opts.connectionError=null] - Warning-banner text (announced, D6)
 * @param {string|null} [opts.sessionError=null] - Error-banner text (announced, D6)
 * @param {string|null} [opts.connectionStatus=null] - 'connected' | 'connecting' | 'reconnecting' | …
 * @param {boolean} [opts.isProjectsLoading=false] - Suppress error announcements during startup
 * @param {Function} [opts.getStreamingDedupPending] - () => boolean; Claude hook's dedupFlag
 * @param {Function} [opts.onStreamingDedupHandled] - () => void; reset the dedupFlag
 * @param {Function} [opts.onClear] - Provider clear handler for Ctrl+Alt+C
 */
export function useSessionView({
  project_id: projectId,
  session_type: sessionType = 'claude',
  // The server this session runs on. The model list is PER SERVER (017): its
  // default model is the one shown when the project has none saved.
  serverUrl = undefined,
  // The project's saved model (projects.json on its server), or null.
  savedModel = null,
  // What the RUNNING session was launched with, when one is running.
  running_model: runningModel = null,
  isVisible = true,
  messages = [],
  streamingMessageId = null,
  sessionStatus = null,
  connectionError = null,
  sessionError = null,
  connectionStatus = null,
  // A reply or a sub-agent running: what it says while the connection is down
  // comes back only as (silent) history, so a drop then is worth one line.
  isBusy = false,
  isProjectsLoading = false,
  getStreamingDedupPending = null,
  onStreamingDedupHandled = null,
  onClear = null
}) {
  // ---------------------------------------------------------------------------
  // Refs shared with SessionUI (owned here, attached by the shared view)
  // ---------------------------------------------------------------------------
  const messageAreaRef = useRef(null)
  const bannerContainerRef = useRef(null)
  const promptRef = useRef(null)
  const messageListRef = useRef(null)

  // Latest-value refs for provider callbacks (they may close over wrapper state
  // created AFTER this hook runs — e.g. onClear uses promptRef from the return).
  const onClearRef = useRef(onClear)
  onClearRef.current = onClear
  const getStreamingDedupPendingRef = useRef(getStreamingDedupPending)
  getStreamingDedupPendingRef.current = getStreamingDedupPending
  const onStreamingDedupHandledRef = useRef(onStreamingDedupHandled)
  onStreamingDedupHandledRef.current = onStreamingDedupHandled

  // ---------------------------------------------------------------------------
  // A1: message-area height (ResizeObserver + queueMicrotask). The list is as
  // tall as its area - the area's own CSS minimum (SessionUI) is the floor. A
  // floor here (250px) made the list taller than its area when zoomed in, and it
  // ran under the prompt box (2026-10-24).
  // ---------------------------------------------------------------------------
  const [messageHeight, setMessageHeight] = useState(400)

  // queueMicrotask defers the state update outside React's render phase to
  // avoid "flushSync was called from inside a lifecycle method" warnings when
  // the ResizeObserver fires during rendering.
  const calculateHeight = useCallback(() => {
    queueMicrotask(() => {
      if (messageAreaRef.current) {
        setMessageHeight(messageAreaRef.current.clientHeight)
      }
    })
  }, [])

  useEffect(() => {
    calculateHeight()
    const observer = new ResizeObserver(calculateHeight)
    if (messageAreaRef.current) {
      observer.observe(messageAreaRef.current)
    }
    window.addEventListener('resize', calculateHeight)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', calculateHeight)
    }
  }, [calculateHeight])

  // ---------------------------------------------------------------------------
  // A2: banner container height (single impl — contentRect version)
  // ---------------------------------------------------------------------------
  const [bannerHeight, setBannerHeight] = useState(0)

  useEffect(() => {
    const bannerContainer = bannerContainerRef.current
    if (!bannerContainer) return
    const resizeObserver = new ResizeObserver((entries) => {
      const height = entries[0]?.contentRect?.height || 0
      setBannerHeight(height)
      logger.log(LOG_CATEGORIES.RENDERING, 'rendering.banner_resize', 'Banner container height changed', { height })
    })
    resizeObserver.observe(bannerContainer)
    return () => resizeObserver.disconnect()
  }, []) // Empty deps - observer handles all changes

  // Mobile virtual keyboard: scroll the input into view when the keyboard appears
  useEffect(() => {
    if (!window.visualViewport) return
    const handleViewportResize = () => {
      if (window.visualViewport.height < window.innerHeight * 0.75) {
        if (promptRef.current) {
          setTimeout(() => {
            const inputElement = document.querySelector('.prompt-editor-input')
            if (inputElement) {
              inputElement.scrollIntoView({ block: 'end', behavior: 'smooth' })
            }
          }, 100)
        }
      }
    }
    window.visualViewport.addEventListener('resize', handleViewportResize)
    return () => window.visualViewport.removeEventListener('resize', handleViewportResize)
  }, [])

  // ---------------------------------------------------------------------------
  // Shared local UI state
  // ---------------------------------------------------------------------------
  const [isSending, setIsSending] = useState(false)
  const [shouldScrollToTop, setShouldScrollToTop] = useState(false)
  const [editorHeight, setEditorHeight] = useState(0)

  // ---------------------------------------------------------------------------
  // Voice settings (per-session storage)
  // ---------------------------------------------------------------------------
  const { settings: voiceSettings, getSettingsForType, reloadSettings } =
    useVoiceSettings(`session-${projectId}`)

  // Reload voice settings when the session becomes visible
  useEffect(() => {
    if (isVisible) {
      reloadSettings()
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.voice_settings_reload', 'Component became visible, reloaded voice settings')
    }
    // Only depend on isVisible to prevent constant reloads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible])

  // isVisible as a ref so long-lived callbacks (streaming announcers, socket
  // handlers) never announce from a just-backgrounded session mid-stream.
  const isVisibleRef = useRef(isVisible)
  useEffect(() => { isVisibleRef.current = isVisible }, [isVisible])

  // ---------------------------------------------------------------------------
  // A3: screen reader announcement → shared live-region funnel
  // ---------------------------------------------------------------------------
  const announceToScreenReader = useCallback((message, priority) => {
    // ONLY the active (visible + currently-shown) session announces. The funnel
    // also drops this if projectId isn't the shown session (setActiveSession),
    // which closes the switch-race where a just-backgrounded session's handler
    // fires before its isVisible ref updates. APPEND semantics — no clobbering.
    if (!isVisibleRef.current) return
    announceToLiveRegion(message, { assertive: priority === 'assertive', session_id: projectId })
  }, [projectId])

  // ---------------------------------------------------------------------------
  // PROGRESS announcements (sub-agent task counts, tool steps) — the
  // "Read progress while agents work" voice setting. Read fresh from storage
  // at announce time, like speak(): a toggle must take effect at once, even
  // mid-run, not after the next re-render.
  // ---------------------------------------------------------------------------
  const isProgressEnabled = useCallback(() => {
    try {
      const saved = localStorage.getItem(`voiceSettings-session-${projectId}`)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (typeof parsed?.announceProgress === 'boolean') return parsed.announceProgress
      }
    } catch { /* unreadable: fall back to the default */ }
    return true
  }, [projectId])

  const announceProgress = useCallback((message, priority) => {
    if (!isProgressEnabled()) return
    announceToScreenReader(message, priority)
  }, [isProgressEnabled, announceToScreenReader])

  // ---------------------------------------------------------------------------
  // A4 + D1: speak() → TTSManager (fresh-settings read, per-session queue)
  // ---------------------------------------------------------------------------
  const speak = useCallback((text, voiceCategory, messageId = null) => {
    // CRITICAL: read settings directly from localStorage before speaking —
    // React state updates are async, so cached state can be stale when TTS
    // fires from a background tab.
    const storageKey = `voiceSettings-session-${projectId}`
    let freshSettings = null
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved) {
        freshSettings = JSON.parse(saved)
      }
    } catch (e) {
      logger.warn(LOG_CATEGORIES.VOICE_SYNTHESIS, 'voice_synthesis.settings_read_error', 'Could not read fresh settings from localStorage', { error: e.message })
    }

    const config = freshSettings?.[voiceCategory] || getSettingsForType(voiceCategory)

    logger.info(LOG_CATEGORIES.VOICE_SYNTHESIS, 'voice_synthesis.fresh_settings', '🔊 Voice config for TTS', {
      voiceCategory,
      textLength: text?.length,
      usedFreshSettings: !!freshSettings?.[voiceCategory],
      enabled: config?.enabled,
      volume: config?.volume,
      rate: config?.rate,
      voiceName: config?.voiceName
    })

    // Skip if disabled or no config (many categories are intentionally disabled)
    if (!config || !config.enabled) {
      logger.debug(LOG_CATEGORIES.VOICE_SYNTHESIS, 'voice_synthesis.disabled', 'Voice category disabled - skipping', { voiceCategory })
      return
    }

    const voiceId = config.voiceName || 'local:default'

    logger.log(LOG_CATEGORIES.VOICE_SYNTHESIS, 'voice_synthesis.tts_manager', 'Routing TTS through TTSManager', {
      voiceCategory, voiceId, textLength: text?.length
    })

    // Route ALL TTS through TTSManager (routing by voice prefix). Fire and
    // forget. messageId enables cross-tab dedup; projectId enables per-session
    // latest-wins queue management (D1 — now BOTH providers).
    ttsManager.speak(text, voiceId, {
      rate: config.rate,
      volume: config.volume,
      pitch: config.pitch,
      pan: config.pan,
      splitSentences: false  // reading mode already prepared short text
    }, messageId, projectId).catch(() => {
      // TTSManager already logs errors; avoid unhandled rejection noise
    })
  }, [getSettingsForType, projectId])

  // ---------------------------------------------------------------------------
  // A5: voice-routed announce (used by the ACP streaming announcer)
  // ---------------------------------------------------------------------------
  const routeAnnouncement = useCallback((text, voiceCategory, messageId = null) => {
    const route = decideRoute({
      voiceMode: voiceSettings?.voiceMode,
      isVisible,
      browserHasFocus: document.hasFocus()
    })
    if (route === 'speak') {
      speak(text, voiceCategory, messageId)
    } else if (route === 'liveRegion') {
      announceToScreenReader(text)
    }
  }, [voiceSettings, isVisible, speak, announceToScreenReader])

  // ---------------------------------------------------------------------------
  // A15: tracking refs trio
  // ---------------------------------------------------------------------------
  const processedMessagesRef = useRef(new Set())
  const allowedToAppendRef = useRef(new Set())
  const lastAssistantContentRef = useRef(null)
  // Route the last assistant body was AUDIBLY delivered on ('liveRegion' |
  // 'speak' | null = never audible). Paired with lastAssistantContentRef for
  // the audible-path-aware session_result dedup (announceDecision CORRECTION
  // 2026-07 — Kokoro said only "Session complete" for a body the user never heard).
  const lastAssistantRouteRef = useRef(null)
  const prevMessagesLengthRef = useRef(0)
  // HYDRATION GATE. True whenever the next repopulation of `messages` is a BULK
  // LOAD (first mount, or a reload after the array was cleared) rather than live
  // traffic. The announce path's only protection against speaking old content is
  // the per-message isHistory tag — and on a resume BOTH backstops are gone:
  // resetTracking() wipes the processed-id set, and replayed events are
  // re-normalized with fresh random ids, so the set could not match them anyway.
  // One untagged message then gets read aloud as if it just happened, which is
  // how a whole transcript ends up spoken instead of "sent". This gate makes the
  // reload path fail SILENT instead of fail LOUD.
  const pendingHydrationRef = useRef(true)
  // ONLY WHAT IS SHOWN IS READ: the announce path asks the list's own rule
  // (messageVisibility.js isMessageShown) with the toolbar's show options
  // (A10-A11, set below) and the list the message is in.
  const showRef = useRef({})
  const messagesRef = useRef(messages)
  messagesRef.current = messages

  const resetTracking = useCallback(() => {
    processedMessagesRef.current.clear()
    allowedToAppendRef.current.clear()
    lastAssistantContentRef.current = null
    lastAssistantRouteRef.current = null
    // The refill that follows a reset is a reload, not live traffic.
    pendingHydrationRef.current = true
  }, [])

  // Clear tracking refs when the messages array is reset (e.g. server switch)
  // so reloaded history isn't treated as "new" messages.
  useEffect(() => {
    if (prevMessagesLengthRef.current > 0 && messages.length === 0) {
      logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.messages_reset', `Messages reset detected - clearing tracking refs`, { project_id: projectId })
      resetTracking()
    }
    prevMessagesLengthRef.current = messages.length
  }, [messages.length, projectId, resetTracking])

  // ---------------------------------------------------------------------------
  // A7: handleMessageAnnounce — sample impure inputs, run the pure decision,
  // replay its trace, execute the side effects.
  // ---------------------------------------------------------------------------
  const handleMessageAnnounce = useCallback((message) => {
    if (!message || !message.primary_category) {
      return
    }

    logger.log(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.entry', `📥 Message entered handleMessageAnnounce`, {
      project_id: projectId,
      type: message.type,
      primary_category: message.primary_category,
      secondary_type: message.secondary_type,
      messageId: message.id,
      is_history: message.is_history,
      isVisible,
      // String(): content can be a list of blocks; a log line must never stop a
      // message being read (it threw here, and the message went unannounced).
      textPreview: String(message.text_content || message.content || '').substring(0, 80)
    })

    const decision = decideAnnouncement(message, {
      voiceSettings,
      isVisible,
      browserHasFocus: document.hasFocus(),
      lastAssistantNormalized: lastAssistantContentRef.current,
      lastAssistantRoute: lastAssistantRouteRef.current,
      streamingDedupPending: !!getStreamingDedupPendingRef.current?.(),
      isIOS,
      allowedToAppend: allowedToAppendRef.current.has(message.id),
      shown: isMessageShown(message, messagesRef.current, showRef.current),
      announceProgress: isProgressEnabled()
    })

    // Replay the decision's log trace (same events as the old inline path)
    for (const t of decision.trace) {
      logger[t.level](LOG_CATEGORIES[t.category], t.name, t.message, { project_id: projectId, ...t.data })
    }

    // Apply dedup bookkeeping (assistant_text stores its normalized content +
    // the route it was audibly delivered on; session_result clears both after
    // checking; streamed-skip stores too)
    lastAssistantContentRef.current = decision.lastAssistantNormalized
    lastAssistantRouteRef.current = decision.lastAssistantRoute

    // STREAMING DEDUP: reset the hook's flag for the next message
    if (decision.clearStreamingDedupFlag) {
      onStreamingDedupHandledRef.current?.()
    }

    // Execute the announce route: off → nothing; tts → speak; screenReader →
    // live region when focused, TTS when backgrounded/unfocused.
    if (decision.route === 'speak') {
      speak(decision.announcement, decision.voiceCategory, decision.speakMessageId)
    } else if (decision.route === 'liveRegion') {
      announceToScreenReader(decision.announcement)
    }

    // Append to the edit field if the decision says so
    if (decision.appendToPrompt && promptRef.current?.insertText) {
      const currentContent = promptRef.current.getMarkdown?.() || ''
      // No leading newlines: insertText now guarantees a clear line at the bottom
      // before anything is added, so adding more here would only stack blanks. The
      // '---' rule stays — it means "a reply starts here", which is this caller's
      // business rather than the editor's.
      const separator = currentContent.trim() ? '---\n\n' : ''
      // skipDOMSelection: never steal focus from the sidebar / another session
      promptRef.current.insertText(separator + decision.appendText, { skipDOMSelection: true })
    }

  }, [voiceSettings, isVisible, speak, announceToScreenReader, projectId])

  // ---------------------------------------------------------------------------
  // A8: process-once effect — history silent; realtime announce + append
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (messages.length === 0) return

    logger.debug(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.useEffect_trigger', `📌 Message processing useEffect triggered`, {
      project_id: projectId,
      messagesLength: messages.length,
      processedCount: processedMessagesRef.current.size,
      isVisible
    })

    const newMessages = messages.filter(msg => msg?.id && !processedMessagesRef.current.has(msg.id))
    if (newMessages.length === 0) return

    // HYDRATION GATE — consume side. A bulk refill (>1 message landing at once
    // on the first population, or the first population after a reset) is a
    // history reload, never live traffic: real events arrive one at a time, as
    // separate socket events in separate effect runs. Mark the batch processed
    // WITHOUT announcing, so a lost/missing isHistory tag can no longer cause the
    // whole transcript to be read aloud on resume or on a fresh session open.
    //
    // A batch of exactly ONE still announces: that is the genuine first live
    // message (e.g. a first reply) on a project with no history, and
    // silence there would be worse than a repeat (the codebase's own rule —
    // see announceDecision: "repeating is recoverable, silence is not").
    if (pendingHydrationRef.current) {
      pendingHydrationRef.current = false
      if (newMessages.length > 1) {
        newMessages.forEach(msg => processedMessagesRef.current.add(msg.id))
        logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.hydration_silent', `🔇 Bulk hydration - marked processed without announcing`, {
          project_id: projectId,
          count: newMessages.length,
          types: newMessages.map(m => m.type).join(', ')
        })
        return
      }
    }

    logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.message_filtering', `🔍 Message filtering results`, {
      project_id: projectId,
      totalMessages: messages.length,
      newMessages: newMessages.length,
      alreadyProcessed: messages.length - newMessages.length,
      newMessageTypes: newMessages.map(m => m.type).join(', ')
    })

    // Separate history from real-time messages using the backend isHistory flag
    // (avoids race conditions with history-loaded event timing)
    const historyMessages = newMessages.filter(msg => msg.is_history === true)
    const realTimeMessages = newMessages.filter(msg => msg.is_history !== true)

    logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.history_realtime_split', `📊 History vs Realtime split`, {
      project_id: projectId,
      historyCount: historyMessages.length,
      realTimeCount: realTimeMessages.length,
      realTimeTypes: realTimeMessages.map(m => `${m.type}(isHistory=${m.is_history})`).join(', ')
    })

    if (historyMessages.length > 0) {
      // History: display only — no TTS/live region, no prompt clobber
      historyMessages.forEach(msg => {
        processedMessagesRef.current.add(msg.id)
      })
      logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.history_loaded', `History loaded silently (no announcements, no appending)`, { project_id: projectId, count: historyMessages.length })
    }

    if (realTimeMessages.length > 0) {
      logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.realtime_messages', `Processing real-time messages`, { project_id: projectId, count: realTimeMessages.length })

      realTimeMessages.forEach(msg => {
        processedMessagesRef.current.add(msg.id)

        if (msg.type === 'session_result') {
          logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.session_result_detected', `🏁 SESSION_RESULT message detected in realTimeMessages`, {
            project_id: projectId,
            messageId: msg.id,
            is_history: msg.is_history,
            isSynthetic: msg.isSynthetic,
            primary_category: msg.primary_category,
            secondary_type: msg.secondary_type,
            textLength: (msg.text_content || '').length,
            textPreview: (msg.text_content || '').substring(0, 100)
          })
        }

        // Mark real-time "done enough" (session_result / SUMMARY heading) and
        // requiresUserInput messages as allowed to fill the prompt box.
        // EXCLUDE compact summaries (isSynthetic) — they never populate input.
        const isCompactSummary = msg.isSynthetic === true
        if (!isCompactSummary && (isDoneEnoughMessage(msg) || msg.requires_user_input === true)) {
          allowedToAppendRef.current.add(msg.id)
        }

        try {
          handleMessageAnnounce(msg)
        } catch (err) {
          console.error('[useSessionView] handleMessageAnnounce failed', msg.id, err)
        }
      })
    }

    logger.info(LOG_CATEGORIES.SESSION_LIFECYCLE, 'session_lifecycle.messages_processed', `Processed new messages`, {
      project_id: projectId,
      total: newMessages.length,
      history: historyMessages.length,
      realTime: realTimeMessages.length
    })
  // processedMessagesRef makes this idempotent — extra reruns are no-ops
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, handleMessageAnnounce, projectId])

  // ---------------------------------------------------------------------------
  // D2: clear stale TTS queue items when a new streaming response starts
  // (prevents the voice reading old responses while new content arrives —
  // the progressive lag bug). Now BOTH providers.
  //
  // CORRECTION (2026-07): only clear when a stream starts from IDLE (previous
  // observed id was null). ACP changes streamingMessageId on every type
  // transition WITHIN one turn (text → thinking → text), and clearing on every
  // id change wiped the same reply's queued-but-unspoken Kokoro phrases — part
  // of the "Kokoro reads only 'Session complete'" bug. Between turns the id
  // always passes through null, so the lag protection is preserved.
  // ---------------------------------------------------------------------------
  const prevStreamingIdRef = useRef(null)
  useEffect(() => {
    if (streamingMessageId && prevStreamingIdRef.current === null) {
      ttsManager.clearQueueForSession(projectId)
    }
    prevStreamingIdRef.current = streamingMessageId
  }, [streamingMessageId, projectId])

  // ---------------------------------------------------------------------------
  // D6: connection/session error announcements (has-ever-connected gate)
  // ---------------------------------------------------------------------------
  const hasEverConnectedRef = useRef(false)

  useEffect(() => {
    if (connectionStatus === 'connected') {
      hasEverConnectedRef.current = true
    }
  }, [connectionStatus])

  // EACH WARNING IS SAID ONCE (Brett, 2026-10-23: "one and only one way to read
  // these"). These effects re-run whenever the connection status moves on - a
  // lost server goes disconnected -> stopped - and each re-run said the same
  // sentence again. A message is said again only after it has cleared.
  // ONE CONNECTION WARNING PER OUTAGE (Brett, 2026-11-18): when the retries run
  // out the words change ("...: stopped - right-click to Connect"), and that
  // was said as a second warning for the same loss. The server row's "can't be
  // reached" (ServerContext) is what says the retries ran out.
  // (`headless-devtest.mjs drop` checks what a server drop says.)
  const saidConnectionErrorRef = useRef(null)
  const saidSessionErrorRef = useRef(null)
  // A DROP WHILE THIS TAB WAS IN THE BACKGROUND (rc16 item 10): Edge throttles and freezes
  // background tabs, and the server ends a socket that misses its pings. Coming back, the
  // socket dials at once (services/socketConnection.js reviveSockets): nothing is said for
  // it while it comes back by itself - only if it does not.
  const droppedHiddenRef = useRef(false)

  // A DROPPED CONNECTION, SAID PLAINLY AND ONLY WHEN IT MATTERS (2026-11-22).
  // Every drop said "Connection lost to <host>: the connection dropped. The
  // session will automatically resume when connection is restored." - even one
  // back within a second. Now:
  //   - coming back by itself (socket.io retrying: disconnected, connecting,
  //     reconnecting) with the session idle: nothing - nothing can be missed,
  //     and the status says Reconnecting;
  //   - coming back by itself while a reply or sub-agent runs: once, "Lost
  //     <host>, reconnecting." - what it says meanwhile comes back silently;
  //   - not coming back by itself (stopped, error): once, the reason - also
  //     when the short line was said first and the retries then ran out;
  //   - back, after either was said: "Reconnected to <host>."
  const hostWord = (() => { try { return new URL(serverUrl).hostname } catch { return serverUrl || 'the server' } })()
  useEffect(() => {
    if (!connectionError) {
      if (saidConnectionErrorRef.current && connectionStatus === 'connected' && isSaid('session_connection')) announceToScreenReader(`Reconnected to ${hostWord}.`)
      saidConnectionErrorRef.current = null
      droppedHiddenRef.current = false
      return
    }
    if (typeof document !== 'undefined' && document.hidden) droppedHiddenRef.current = true
    if (isProjectsLoading) return
    if (!hasEverConnectedRef.current) return
    const retrying = connectionStatus === 'disconnected' || connectionStatus === 'connecting' || connectionStatus === 'reconnecting'
    const shortWords = `Lost ${hostWord}, reconnecting.`
    // This outage was said; said again once it has cleared - except that after
    // "reconnecting" was said, retries running out is said once, with the
    // reason: the last word must not be "reconnecting" when nothing is.
    const said = saidConnectionErrorRef.current
    if (said && (retrying || said !== shortWords)) return
    if (retrying && (!isBusy || droppedHiddenRef.current)) return
    // "Lost <host>, reconnecting." has a switch; the reason it stopped is always said.
    if (retrying && !isSaid('session_connection')) return
    const words = retrying ? shortWords : `${connectionError}.`
    saidConnectionErrorRef.current = words
    logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.connection_warning', '🔊 Announcing connection warning', { message: words })
    announceToScreenReader(words)
  }, [connectionError, isProjectsLoading, connectionStatus, isBusy, hostWord, announceToScreenReader])

  // Session errors (interrupting) — same gating, same once-only rule
  useEffect(() => {
    if (!sessionError) { saidSessionErrorRef.current = null; return }
    if (isProjectsLoading) return
    if (!hasEverConnectedRef.current) return
    if (connectionStatus === 'connecting' || connectionStatus === 'reconnecting') return
    if (saidSessionErrorRef.current === sessionError) return
    saidSessionErrorRef.current = sessionError

    logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.session_error', '🔊 Announcing session error', { error: sessionError })
    announceToScreenReader(sessionError)
  }, [sessionError, isProjectsLoading, connectionStatus, announceToScreenReader])

  // ---------------------------------------------------------------------------
  // A10: showToolCalls (global) — state + persistence + announced toggle
  // ---------------------------------------------------------------------------
  const [showToolCalls, setShowToolCalls] = useState(() => {
    return localStorage.getItem('showToolCalls') === 'true'
  })

  const handleToggleToolCalls = useCallback(() => {
    setShowToolCalls(prev => {
      const newValue = !prev
      localStorage.setItem('showToolCalls', String(newValue))
      announceToScreenReader(newValue ? 'Tool calls shown' : 'Tool calls hidden')
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.tool_calls_toggled', `Tool calls visibility toggled`, { newValue })
      return newValue
    })
  }, [announceToScreenReader])

  // ---------------------------------------------------------------------------
  // A10b: showThinking (global, like tool calls; shown by default). Brett,
  // 2026-10-31: "I don't want thinking text scrolling by". Off = thinking is
  // neither drawn nor read aloud - streamed or whole.
  // ---------------------------------------------------------------------------
  const [showThinking, setShowThinking] = useState(() => localStorage.getItem('showThinking') !== 'false')

  const handleToggleThinking = useCallback(() => {
    setShowThinking(prev => {
      const newValue = !prev
      localStorage.setItem('showThinking', String(newValue))
      announceToScreenReader(newValue ? 'Thinking shown' : 'Thinking hidden')
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.thinking_toggled', 'Thinking visibility toggled', { newValue })
      return newValue
    })
  }, [announceToScreenReader])

  // Tool calls and thinking are global but only the visible session toggles
  // them, so a session picks up the stored choice when it is shown again.
  useEffect(() => {
    if (!isVisible) return
    setShowToolCalls(localStorage.getItem('showToolCalls') === 'true')
    setShowThinking(localStorage.getItem('showThinking') !== 'false')
  }, [isVisible])

  // ---------------------------------------------------------------------------
  // A11: showSubagents (per-session, keyed by projectId; shown by default)
  // ---------------------------------------------------------------------------
  const [showSubagents, setShowSubagents] = useState(() => {
    return localStorage.getItem(`showSubagents:${projectId}`) !== 'false'
  })
  showRef.current = { showToolCalls, showThinking, showSubagents }
  // Re-sync when switching sessions so each keeps its own setting
  useEffect(() => {
    setShowSubagents(localStorage.getItem(`showSubagents:${projectId}`) !== 'false')
  }, [projectId])

  const handleToggleSubagents = useCallback(() => {
    setShowSubagents(prev => {
      const newValue = !prev
      localStorage.setItem(`showSubagents:${projectId}`, String(newValue))
      announceToScreenReader(newValue ? 'Sub-agent messages shown' : 'Sub-agent messages hidden')
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.subagents_toggled', 'Sub-agent visibility toggled', { newValue })
      return newValue
    })
  }, [announceToScreenReader, projectId])

  // ---------------------------------------------------------------------------
  // A12: current model — the project's SAVED one, from its server (2026-10-29)
  // ---------------------------------------------------------------------------
  // projects.json on the project's server is the one copy - whichever device
  // changes it, every device shows it, and the server starts sessions on it. No
  // saved model, or one the agent no longer lists: the agent's own default, as
  // the server starts it (re-read when its model list arrives).
  useSyncExternalStore(subscribeToModelCatalog, getModelCatalogVersion)
  // WHAT IS RUNNING WINS (Brett, 2026-10-30: the toolbar said Opus 5.5 1M while
  // the session was running Opus 5). A session keeps the model it was launched
  // with; the saved one is what the NEXT session gets, and a change of it
  // restarts the session anyway - so while something runs, it is the truth.
  const currentModel = runningModel || offeredModel(sessionType, savedModel, serverUrl)
  // Ref always holds the latest model — immune to stale closures
  const currentModelRef = useRef(currentModel)
  currentModelRef.current = currentModel

  // ---------------------------------------------------------------------------
  // A16: normalized messages for display (isHistory defaulted)
  // ---------------------------------------------------------------------------
  const normalizedMessages = useMemo(() => {
    return messages.map(msg => ({
      ...msg,
      is_history: msg.is_history || false
    }))
  }, [messages])

  // ---------------------------------------------------------------------------
  // A13: imperative focus helpers (wrappers compose these into their ref API)
  // ---------------------------------------------------------------------------
  const focusInput = useCallback(() => {
    if (promptRef.current) {
      promptRef.current.focus()
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.input_focused', 'Input focused via ref')

      // Scroll the message list to bottom when focusing input
      if (messageAreaRef.current) {
        const listbox = messageAreaRef.current.querySelector('[role="listbox"]')
        if (listbox) {
          setTimeout(() => {
            listbox.scrollTop = listbox.scrollHeight
            logger.log(LOG_CATEGORIES.RENDERING, 'rendering.scroll_on_focus', 'Scrolled message list to bottom on focus')
          }, 0)
        }
      }
    }
  }, [])

  const focusLatestMessage = useCallback(() => {
    // Focus the listbox itself and dispatch End so Fluent moves virtual focus
    // to the last option (aria-activedescendant model — focusing an <Option>
    // directly does not work). Double rAF waits for the session to paint.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const listbox = messageAreaRef.current?.querySelector('[role="listbox"]')
        if (listbox) {
          listbox.focus()
          listbox.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'End', code: 'End', keyCode: 35, which: 35,
            bubbles: true, cancelable: true
          }))
          logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.latest_message_focused', 'Latest message focused via ref')
        }
      })
    })
  }, [])

  // ---------------------------------------------------------------------------
  // Stop speech synthesis (Ctrl+Alt+S)
  // ---------------------------------------------------------------------------
  const stopSpeech = useCallback(() => {
    window.speechSynthesis.cancel()
    logger.info(LOG_CATEGORIES.VOICE_SYNTHESIS, 'voice_synthesis.stopped', 'Speech synthesis stopped via keyboard shortcut')
  }, [])

  // ---------------------------------------------------------------------------
  // A14: global Ctrl+Alt shortcuts (C = clear, T = tool calls, S = stop speech)
  // Every open session stays mounted and registers this handler, so C and T act
  // only in the visible one (C used to clear every open session).
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handleGlobalKeyDown = (event) => {
      if (!event.ctrlKey || !event.altKey) return
      const key = event.key.toLowerCase()
      if ((key === 'c' || key === 't') && !isVisibleRef.current) return
      if (key === 'c') {
        event.preventDefault()
        onClearRef.current?.()
      } else if (key === 't') {
        event.preventDefault()
        handleToggleToolCalls()
      } else if (key === 's') {
        event.preventDefault()
        stopSpeech()
      }
    }
    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown)
  }, [stopSpeech, handleToggleToolCalls])

  // ---------------------------------------------------------------------------
  // Diagnostic logging (lifecycle + message-array tracking)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.component_mount', '🏗️ Session view mounted', { project_id: projectId, session_type: sessionType })
    return () => {
      logger.info(LOG_CATEGORIES.APP_LIFECYCLE, 'app_lifecycle.component_unmount', '💥 Session view unmounting')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const subagentMessages = messages.filter(m => m.primary_category === 'SUBAGENT' || m.secondary_type === 'subagent_start')
    if (subagentMessages.length > 0) {
      logger.log(LOG_CATEGORIES.RENDERING, 'rendering.messages_updated', '🎯 SUBAGENT messages in array', {
        count: subagentMessages.length,
        messages: subagentMessages.map(m => ({ id: m.id, type: m.type, primary_category: m.primary_category, secondary_type: m.secondary_type }))
      })
    }
    logger.log(LOG_CATEGORIES.RENDERING, 'rendering.messages_updated', '📊 Messages updated', {
      count: messages.length,
      messageTypes: messages.slice(-5).map(m => m.type)
    })
  }, [messages])

  return {
    // refs for SessionUI
    messageAreaRef,
    bannerContainerRef,
    promptRef,
    messageListRef,
    // layout state
    messageHeight,
    bannerHeight,
    editorHeight,
    setEditorHeight,
    shouldScrollToTop,
    setShouldScrollToTop,
    isSending,
    setIsSending,
    // display toggles
    showToolCalls,
    showSubagents,
    showThinking,
    handleToggleToolCalls,
    handleToggleSubagents,
    handleToggleThinking,
    // the current model (the project's saved one)
    currentModel,
    currentModelRef,
    // messages
    normalizedMessages,
    // announce paths
    announceToScreenReader,
    announceProgress,
    speak,
    routeAnnouncement,
    // tracking (for provider session-control resets)
    resetTracking,
    // imperative helpers
    focusInput,
    focusLatestMessage,
    stopSpeech
  }
}

export default useSessionView
