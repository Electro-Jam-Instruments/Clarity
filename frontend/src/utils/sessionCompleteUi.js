/**
 * Session-complete UI helpers — Claude CLI RootSessionUI parity for ACP UIs
 * (Copilot + Grok via CopilotSessionUI).
 *
 * Claude CLI path (RootSessionUI):
 *  1. On SESSION:session_result (turn stop), TTS speaks a SHORT summary
 *     (readingMode 'summary' = first lines / up to a header) + "Session complete"
 *     so background sessions stay audible without a long read.
 *  2. The FULL session_result body is copied into the prompt box so the user
 *     can re-read questions / action items at their own pace with a screen reader.
 *  3. History/reconnect messages do not announce or clobber the prompt.
 *  4. If the same body was already spoken as assistant_text (streaming), TTS
 *     only says "Session complete" (no double-read of the full reply).
 *
 * This module is pure so unit tests can lock the contract without mounting React.
 */

import { applyReadingMode } from '../../../shared/utils/readingModeHelper.js'
// ONE "done enough" definition (research 006 drift D5 resolved): the shared
// messageNormalizer impl. The local re-implementation that also accepted a bare
// `type === 'session_result'` on non-SESSION messages was deleted with H2.
import { isDoneEnoughMessage } from '../../../shared/utils/messageNormalizer.js'

/**
 * Normalize text for assistant_text ↔ session_result dedup.
 * @param {string} text
 * @returns {string}
 */
export function normalizeForSessionCompleteComparison(text) {
  if (!text || typeof text !== 'string') return ''
  return text
    .trim()
    .replace(/^[🏁🤖❓🤔💬]\s*/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

/**
 * Build the TTS / SR announcement for a session_result message.
 * Mirrors RootSessionUI handleMessageAnnounce session_result branch.
 *
 * @param {string} fullText - Full session_result body (also used for prompt copy)
 * @param {string|null} lastAssistantNormalized - Prior assistant_text if already spoken
 * @returns {string}
 */
export function buildSessionCompleteAnnouncement(fullText, lastAssistantNormalized = null) {
  const text = typeof fullText === 'string' ? fullText : ''
  const normalized = normalizeForSessionCompleteComparison(text)
  const isDuplicate = lastAssistantNormalized && lastAssistantNormalized === normalized

  if (isDuplicate) {
    return 'Completed'
  }

  const summary = applyReadingMode(text, 'summary')
  // A turn with no reply text (a /compact) carries the server's fallback
  // summary "Completed" - said once, not "Completed. Completed".
  if (summary && /^completed\.?$/i.test(summary.trim())) return 'Completed'
  if (summary && summary.trim()) {
    // One stop between the line and "Completed" - not "…test.. Completed" -
    // and a question keeps its question mark. (Brett, 2026-11-14: "Completed",
    // not "Session complete".)
    const line = summary.trim()
    return `${/[.!?]$/.test(line) ? line : `${line}.`} Completed`
  }
  return 'Completed'
}

/**
 * Whether this message should be copied into the prompt box (Claude CLI parity).
 *
 * @param {Object} message
 * @param {Object} opts
 * @param {boolean} opts.isIOS - Skip session_result fill on iOS (clutter); still allow questions
 * @param {boolean} opts.allowed - Message id was marked for append this turn
 * @returns {boolean}
 */
export function shouldCopySessionCompleteToPrompt(message, { isIOS = false, allowed = false } = {}) {
  if (!message || !allowed) return false
  if (message.is_history) return false
  if (message.isSynthetic === true) return false
  // A user-cancelled turn surfaces as a session_result with stopReason 'cancelled'
  // (the "Stopped" confirmation). It's an acknowledgement, not content — announce it,
  // but never auto-copy "Stopped" into the prompt box.
  if (message.metadata?.stop_reason === 'cancelled') return false

  const needsUser = message.requires_user_input === true
  const doneEnough = isDoneEnoughMessage(message)

  if (needsUser) return true
  if (doneEnough && !isIOS) return true
  return false
}

/**
 * Extract plain text body for prompt insert.
 * @param {Object} message
 * @returns {string}
 */
export function getSessionCompletePromptBody(message) {
  if (!message) return ''
  if (typeof message.text_content === 'string' && message.text_content.trim()) {
    return message.text_content
  }
  if (typeof message.content === 'string') return message.content
  return ''
}
