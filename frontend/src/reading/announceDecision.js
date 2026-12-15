/**
 * announceDecision — PURE announce-path decision for the session view.
 *
 * Extraction gated by docs/research/006-frontend-duplication-deep-dive.md
 * (§2.1 A5/A7 + §4 "Announce decision"): given a finalized message and the
 * current view state, decide WHAT to do — route to the screen-reader live
 * region, route to TTS speak(), or do nothing — plus the prompt-box copy
 * decision and the assistant_text ↔ session_result dedup bookkeeping.
 *
 * H2 (useSessionView) STATUS: the historical 'root' / 'copilot' variant split
 * is GONE. RootSessionUI (Claude CLI) and CopilotSessionUI (ACP: Copilot +
 * Grok) now share this ONE decision via useSessionView. Each drift documented
 * by the characterization fence (frontend/tests/messageReading/
 * announceDecision.test.js) was resolved DELIBERATELY:
 *
 *  - D3  assistant_text dedup store: UNCONDITIONAL (root). Gating on the TTS
 *        voice-category flag silenced replies in screen-reader mode — root's
 *        in-code comment documented the fix; copilot's gate was the regression.
 *  - D5  isDoneEnoughMessage: the SHARED impl (shared/utils/messageNormalizer)
 *        is the one definition; sessionCompleteUi's local twin was deleted.
 *        Bare `type === 'session_result'` on a non-SESSION message no longer
 *        counts as "done enough" for the prompt copy.
 *  - session_result DETECTION: type === 'session_result' OR
 *        secondaryType === 'session_result' (copilot). The normalizer emits
 *        secondaryType; keying on the legacy `type` literal alone missed them.
 *  - session_result ANNOUNCEMENT: buildSessionCompleteAnnouncement (copilot) —
 *        trims the summary, truthy-guards the duplicate check, and says a bare
 *        'Completed' for an empty/whitespace summary instead of
 *        announcing raw whitespace + suffix.
 *  - TEXT extraction: copilot's safe string-coercion chain PLUS root's
 *        '[No content]' fallback — silence on an empty reply leaves a
 *        screen-reader user hanging, so the explicit fallback survives.
 *  - DEDUP normalization source: normalize the SAME extracted text that is
 *        announced (copilot). Root normalized message.textContent only and
 *        stored '' for content-only messages, breaking its own dedup.
 *  - autoRead vs prompt-copy: the prompt-copy decision runs REGARDLESS of
 *        autoRead (copilot). Root's early return meant a question carried by a
 *        non-autoRead type could never fill the prompt box.
 *  - history / cancelled-stop append guard: shouldCopySessionCompleteToPrompt
 *        (copilot) — refuses isHistory, isSynthetic and stopReason 'cancelled'
 *        messages. Root copying 'Stopped' into the prompt box was a bug.
 *  - STREAMING dedup: one skip rule for both inputs — ctx.streamingDedupPending
 *        (Claude hook's phrase-announcer flag) or message.wasStreamed (ACP).
 *        On the skip the normalized content IS stored (copilot) so the
 *        following session_result still collapses to 'Completed';
 *        root's skip left the ref untouched and re-read the whole reply.
 *
 * CORRECTION (2026-07, Kokoro "Completed swallowed the summary" bug):
 * the assistant_text ↔ session_result dedup is now AUDIBLE-PATH AWARE. The
 * store keeps, next to the normalized text, the route the body was actually
 * DELIVERED on ('liveRegion' | 'speak' | null when it was never audible —
 * e.g. route 'speak' with the assistant voice category disabled, the default).
 * A session_result collapses to a bare 'Completed' ONLY when the same
 * body was genuinely just announced on the SAME audible path the completion is
 * about to use. Before this, an ACP reply streamed while the assistant TTS
 * category was off (or read via the live region before the user tabbed away)
 * still armed the dedup, and Kokoro said only "Completed" — the user
 * never heard the summary body at all. When in doubt, READ the body: repeating
 * a summary is recoverable, silence is not.
 *
 * Drifts resolved OUTSIDE this function, in useSessionView:
 *  - D1  ttsManager.speak always gets projectId (per-session TTS queue).
 *  - D2  the TTS queue is cleared for the session on every new
 *        streamingMessageId (was root-only).
 *  - D4  iOS detection comes from utils/deviceInfo.isIOS (handles iPadOS-13+
 *        desktop-UA iPads); the UA-regex inline copy is gone.
 *  - D6  connection/session-error announce effects run for BOTH providers.
 *
 * The function is pure: no DOM, no localStorage, no refs. Impure inputs
 * (document.hasFocus(), ref values, Set membership) are sampled by the caller
 * and passed in ctx. Config lookups (getMessageTypeConfig,
 * getVoiceCategoryForMessage, applyReadingMode) are deterministic shared
 * modules and are invoked here directly.
 *
 * Root's logger calls are preserved as `trace` entries (same event names,
 * messages and data) that useSessionView replays into the logger — logging is
 * a side effect, so it stays out of this module, but the events themselves
 * are part of the observable diagnostic surface and now apply to BOTH
 * providers (the ACP path previously logged nothing here).
 */

import { getMessageTypeConfig } from '../../../shared/config/messageTypeConfig.js'
import { getVoiceCategoryForMessage } from '../../../shared/config/voiceMapping.js'
import { applyReadingMode } from '../../../shared/utils/readingModeHelper.js'
import { isDoneEnoughMessage } from '../../../shared/utils/messageNormalizer.js'
import {
  normalizeForSessionCompleteComparison,
  buildSessionCompleteAnnouncement,
  shouldCopySessionCompleteToPrompt,
  getSessionCompletePromptBody
} from '../utils/sessionCompleteUi.js'

export const ROUTE_LIVE_REGION = 'liveRegion'
export const ROUTE_SPEAK = 'speak'
export const ROUTE_NONE = 'none'

/**
 * 3-mode voice routing (off | tts | screenReader).
 *
 * @param {Object} args
 * @param {string|undefined} args.voiceMode - voiceSettings?.voiceMode (defaults to 'screenReader')
 * @param {boolean} args.isVisible - this session is the visible tab
 * @param {boolean} args.browserHasFocus - document.hasFocus() sampled by caller
 * @returns {'liveRegion'|'speak'|'none'}
 */
export function decideRoute({ voiceMode, isVisible, browserHasFocus }) {
  const mode = voiceMode || 'screenReader'
  if (mode === 'off') return ROUTE_NONE
  if (mode === 'tts') return ROUTE_SPEAK
  // screenReader mode: live region when focused, TTS when not
  return (isVisible && browserHasFocus) ? ROUTE_LIVE_REGION : ROUTE_SPEAK
}

function baseDecision(ctx) {
  return {
    // What to do with the announcement text
    route: ROUTE_NONE,               // 'liveRegion' | 'speak' | 'none'
    announcement: null,              // text to announce (only meaningful when route !== 'none')
    voiceCategory: null,             // voice category for speak()
    speakMessageId: null,            // message.id when route === 'speak' (cross-tab dedup)
    // Bookkeeping the caller must apply to its refs
    clearStreamingDedupFlag: false,  // reset the hook's streamingAnnounceState dedupFlag
    lastAssistantNormalized: ctx.lastAssistantNormalized, // NEXT ref value (may equal input)
    // Route the stored assistant body was audibly DELIVERED on
    // ('liveRegion' | 'speak' | null = never audible) — see module header
    lastAssistantRoute: ctx.lastAssistantRoute ?? null,
    // Prompt-box copy decision
    appendToPrompt: false,
    appendText: null,                // exact body to insert (caller adds the '---' separator)
    appendReason: null,              // for the editor.auto_append log
    // Logger events, replayed by useSessionView (level/category/name/message/data)
    trace: []
  }
}

/**
 * Text extraction — copilot's safe string-coercion chain + root's
 * '[No content]' fallback (resolved drift, see module header).
 */
function extractText(message) {
  return getSessionCompletePromptBody(message) ||
    String(message.text_content ?? message.content ?? '') ||
    '[No content]'
}

/**
 * The route `route` would AUDIBLY deliver a message of `voiceCategory` on.
 * Mirrors the executor: the live region always reads; speak() drops the text
 * when the voice category is disabled (or missing) in the per-session settings
 * — the default for 'assistant', which is exactly how the streamed reply body
 * ends up never heard on the Kokoro path (see module-header CORRECTION).
 *
 * @returns {'liveRegion'|'speak'|null} null = not audible
 */
function audibleRouteFor(route, voiceCategory, ctx) {
  if (route === ROUTE_LIVE_REGION) return ROUTE_LIVE_REGION
  if (route === ROUTE_SPEAK) {
    return ctx.voiceSettings?.[voiceCategory]?.enabled ? ROUTE_SPEAK : null
  }
  return null
}

/**
 * Decide what to do with a finalized message on the announce path.
 * ONE implementation for both providers (H2 drift resolutions in the header).
 *
 * @param {Object} message - Normalized message (primaryCategory/secondaryType/type/…)
 * @param {Object} ctx
 * @param {Object} ctx.voiceSettings - Per-session voice settings (voiceMode + category configs)
 * @param {boolean} ctx.isVisible - This session is the visible tab
 * @param {boolean} ctx.browserHasFocus - document.hasFocus() sampled by the caller
 * @param {string|null} ctx.lastAssistantNormalized - Current lastAssistantContentRef value
 * @param {'liveRegion'|'speak'|null} [ctx.lastAssistantRoute] - Route that content
 *   was audibly delivered on (null = never audible) — lastAssistantRouteRef value
 * @param {boolean} [ctx.streamingDedupPending] - Claude hook's streamingAnnounceState dedupFlag
 * @param {boolean} ctx.isIOS - deviceInfo.isIOS sampled by the caller
 * @param {boolean} ctx.allowedToAppend - allowedToAppendRef.current.has(message.id)
 * @param {boolean} [ctx.announceProgress=true] - the "Read progress while agents
 *   work" voice setting; false silences the end-of-turn progress summary.
 * @param {boolean} [ctx.shown=true] - the message is shown in its list
 *   (components/messages/messageVisibility.js isMessageShown): only what is
 *   shown is read aloud - a hidden kind (thinking, sub-agents, tool calls) and
 *   a sub-agent with no row on screen are silent.
 * @returns {Object} decision — see baseDecision() for the full shape
 */
export function decideAnnouncement(message, ctx = {}) {
  const d = baseDecision(ctx)
  const trace = d.trace

  if (!message || !message.primary_category) {
    return d
  }

  // "Read progress while agents work" off: the end-of-turn "Working... N tool
  // operations completed" line is progress, not an answer.
  if (ctx.announceProgress === false && message.metadata?.subtype === 'progress_summary') {
    trace.push({
      level: 'info', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.progress_off',
      message: 'Progress reading off - not announcing progress summary',
      data: { messageId: message.id }
    })
    return d
  }

  // ONLY WHAT IS SHOWN IS READ (Brett, 2026-11-17): hidden from the eye is
  // hidden from the ear.
  if (ctx.shown === false) {
    trace.push({
      level: 'info', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.not_shown',
      message: 'Not shown - not announcing',
      data: { messageId: message.id, primary_category: message.primary_category, secondary_type: message.secondary_type }
    })
    return d
  }

  // A SUB-AGENT'S FINISH IS SAID ONCE (Brett, 2026-11-28): woken again, it
  // finishes again; its row shows it, the ear hears only the first.
  if (message.secondary_type === 'subagent_complete' && message.metadata?.said_before) {
    trace.push({
      level: 'info', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.finish_said_before',
      message: 'This sub-agent finish was said already - not announcing it again',
      data: { messageId: message.id, parent_tool_use_id: message.metadata?.parent_tool_use_id }
    })
    return d
  }

  // STREAMING DEDUP: this content was already read phrase-by-phrase during
  // streaming — skip re-announcing the finalized message. One rule for both
  // inputs: the Claude hook's dedupFlag (assistant_text) and ACP's
  // message.wasStreamed (assistant_text + thinking). The normalized content is
  // STORED on the skip so a matching session_result still collapses to
  // "Completed" (resolved drift: root left the ref untouched).
  const streamedAlready =
    (ctx.streamingDedupPending && message.secondary_type === 'assistant_text') ||
    (message.wasStreamed === true &&
      (message.secondary_type === 'assistant_text' || message.secondary_type === 'thinking'))
  if (streamedAlready) {
    if (message.secondary_type === 'assistant_text') {
      d.lastAssistantNormalized = normalizeForSessionCompleteComparison(extractText(message))
      // CORRECTION (2026-07): record where the streamed phrases were audibly
      // delivered. Streaming announces through the same route decision, but
      // speak() drops disabled categories — if 'assistant' TTS is off (the
      // default) the body was never heard, so the following session_result
      // must NOT collapse to a bare 'Completed' on the speak path.
      d.lastAssistantRoute = audibleRouteFor(
        decideRoute({
          voiceMode: ctx.voiceSettings?.voiceMode,
          isVisible: ctx.isVisible,
          browserHasFocus: ctx.browserHasFocus
        }),
        getVoiceCategoryForMessage(message.primary_category, message.secondary_type),
        ctx
      )
    }
    d.clearStreamingDedupFlag = !!ctx.streamingDedupPending
    trace.push({
      level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.streaming_dedup',
      message: `🔇 Skipping re-announcement — already read during streaming`,
      data: { messageId: message.id }
    })
    return d
  }

  // Get config from unified messageTypeConfig
  const config = getMessageTypeConfig(message)

  trace.push({
    level: 'debug', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.config_lookup',
    message: `Config lookup for TTS`,
    data: {
      primary_category: message.primary_category,
      secondary_type: message.secondary_type,
      configKey: `${message.primary_category}:${message.secondary_type}`,
      ttsAutoRead: config.tts?.autoRead,
      ttsReadingMode: config.tts?.readingMode,
      hasGetReadText: !!config.tts?.getReadText
    }
  })

  // Get voice category from hierarchical mapping
  const voiceCategory = getVoiceCategoryForMessage(
    message.primary_category,
    message.secondary_type
  )
  d.voiceCategory = voiceCategory

  const text = extractText(message)
  // Dedup normalizes the SAME text that is announced (resolved drift)
  const normalizedContent = normalizeForSessionCompleteComparison(text)
  let lastAssistant = ctx.lastAssistantNormalized
  let lastAssistantRoute = ctx.lastAssistantRoute ?? null

  // session_result detection: type OR secondaryType (resolved drift — the
  // normalizer emits secondaryType)
  const isSessionResult =
    message.type === 'session_result' || message.secondary_type === 'session_result'

  // --- Announce path (autoRead types only; the prompt copy runs below regardless) ---
  if (config.tts.autoRead) {
    let announcement

    // Check for custom TTS handler (e.g., session_init → "sent")
    if (config.tts.getReadText) {
      announcement = config.tts.getReadText(message, text)
      trace.push({
        level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.custom_read_text',
        message: `🎯 Custom getReadText returned`,
        data: {
          message_type: message.message_type,
          is_history: message.is_history,
          announcement: announcement ? announcement.substring(0, 50) : null
        }
      })
    } else {
      // Use standard reading mode processing
      let effectiveReadingMode = config.tts.readingMode || 'all'

      // For assistant_text, detect BRIEF SUMMARY format and use summary mode
      if (message.secondary_type === 'assistant_text' && text.match(/^# BRIEF SUMMARY:/im)) {
        effectiveReadingMode = 'summary'
        trace.push({
          level: 'info', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.brief_summary_detected',
          message: `📋 BRIEF SUMMARY format detected in assistant_text - switching to summary mode`,
          data: { originalMode: config.tts.readingMode, effectiveMode: effectiveReadingMode }
        })
      }

      announcement = applyReadingMode(text, effectiveReadingMode)

      trace.push({
        level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.reading_mode',
        message: `📖 Reading mode applied`,
        data: {
          message_type: message.message_type,
          readingMode: effectiveReadingMode,
          originalLength: text.length,
          announcementLength: announcement?.length || 0,
          announcementPreview: announcement ? announcement.substring(0, 100) : null
        }
      })
    }

    // Empty/null announcement (e.g. history session_init) skips the announce
    // but NOT the prompt-copy evaluation below (resolved drift).
    // A FINISHED TURN ALWAYS ANNOUNCES: its summary can legitimately be empty (a
    // /compact, a result of only a code block) and it still says "Completed".
    if (announcement || isSessionResult) {
      // Route is decided once here; the dedup below is audible-path aware
      // (module-header CORRECTION 2026-07), so it needs the route the THIS
      // message will be delivered on.
      const voiceMode = ctx.voiceSettings?.voiceMode || 'screenReader'
      const route = decideRoute({
        voiceMode,
        isVisible: ctx.isVisible,
        browserHasFocus: ctx.browserHasFocus
      })

      // DEDUPLICATION: Only between assistant_text and session_result.
      // assistant_text stores its normalized content UNCONDITIONALLY (D3: the
      // voice-category flag gates the TTS/speak path only — speak() self-checks
      // it; gating here is what silenced replies in screen-reader mode). The
      // ROUTE stored next to it records whether/where the body was audible.
      if (message.secondary_type === 'assistant_text') {
        lastAssistant = normalizedContent
        lastAssistantRoute = audibleRouteFor(route, voiceCategory, ctx)
      }

      // session_result: check for duplicate, always append "Completed".
      // buildSessionCompleteAnnouncement trims and falls back to a bare
      // 'Completed' for an empty summary (resolved drift).
      // CORRECTION (2026-07): the collapse requires the body to have been
      // genuinely just announced on the SAME audible path this completion is
      // about to use — matching text alone is NOT enough (the user may never
      // have heard it: assistant TTS category off, or it went to the live
      // region and the completion goes to Kokoro).
      // The ACP agents confirm a Stop with stopReason 'cancelled': the
      // agent's own word that the turn ended, heard as "Stopped" after the
      // page's immediate "Stopping" - the same as a stopped Claude turn.
      if (isSessionResult && (message.metadata?.interrupted || message.metadata?.stop_reason === 'cancelled')) {
        // A turn the user STOPPED (2026-09-28): just "Stopped". Not "Session
        // complete" — the session is still running and waiting for the next
        // message; only that turn ended.
        announcement = 'Stopped'
        lastAssistant = null
        lastAssistantRoute = null
        trace.push({
          level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.session_result_interrupted',
          message: '⏹ interrupted turn - announcing "Stopped" only',
          data: {}
        })
      } else if (isSessionResult) {
        const isDuplicate = !!lastAssistant && lastAssistant === normalizedContent &&
          !!ctx.lastAssistantRoute && ctx.lastAssistantRoute === route
        announcement = buildSessionCompleteAnnouncement(text, isDuplicate ? lastAssistant : null)
        lastAssistant = null // Clear after checking
        lastAssistantRoute = null

        if (isDuplicate) {
          trace.push({
            level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.session_result_duplicate',
            message: `🔇 session_result is duplicate - announcing "Completed" only`,
            data: {}
          })
        } else {
          trace.push({
            level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.session_result_new',
            message: `📢 session_result is new - announcing summary + "Completed"`,
            data: { announcementPreview: announcement.substring(0, 100) }
          })
        }
      }

      d.announcement = announcement

      // Voice routing: 3-mode output (off | tts | screenReader) — decided
      // above (the audible-path dedup needed it first)
      trace.push({
        level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.routing_decision',
        message: `🔀 Voice routing`,
        data: {
          message_type: message.type,
          voiceMode,
          isVisible: ctx.isVisible,
          browserHasFocus: ctx.browserHasFocus,
          voiceCategory,
          announcementLength: announcement?.length || 0
        }
      })

      d.route = route

      if (voiceMode === 'off') {
        trace.push({
          level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.voice_off',
          message: `Voice mode OFF - skipping`, data: {}
        })
      } else if (voiceMode === 'tts') {
        d.speakMessageId = message.id
        trace.push({
          level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.voice_tts',
          message: `Voice mode TTS - speaking`, data: { messageId: message.id }
        })
      } else if (d.route === ROUTE_LIVE_REGION) {
        trace.push({
          level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.voice_sr_focused',
          message: `Voice mode SR - live region (focused)`, data: {}
        })
      } else {
        d.speakMessageId = message.id
        const reason = !ctx.isVisible ? 'session in background' : 'browser unfocused'
        trace.push({
          level: 'log', category: 'A11Y_ANNOUNCE', name: 'a11y_announce.voice_sr_unfocused',
          message: `Voice mode SR - TTS (${reason})`, data: { reason, messageId: message.id }
        })
      }
    }
  }

  d.lastAssistantNormalized = lastAssistant
  d.lastAssistantRoute = lastAssistantRoute

  // --- Prompt box copy: full message for detailed SR review ---
  // Runs regardless of autoRead (resolved drift). shouldCopySessionCompleteToPrompt
  // owns the gate: allowed mark, history, synthetic, cancelled-stop, iOS,
  // "done enough" (shared isDoneEnoughMessage) and requiresUserInput.
  if (shouldCopySessionCompleteToPrompt(message, { isIOS: ctx.isIOS, allowed: ctx.allowedToAppend })) {
    const body = getSessionCompletePromptBody(message)
    if (body.trim()) {
      d.appendToPrompt = true
      d.appendText = body
      d.appendReason = isSessionResult ? 'session_result'
        : isDoneEnoughMessage(message) ? 'summary_heading'
        : 'requiresUserInput'
      trace.push({
        level: 'info', category: 'EDITOR', name: 'editor.auto_append',
        message: 'Auto-appending to edit field',
        data: { reason: d.appendReason, messageId: message.id }
      })
    }
  }

  return d
}
