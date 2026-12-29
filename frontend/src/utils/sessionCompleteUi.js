/**
 * Session-complete UI helpers — what a finished turn shows and says
 * (Copilot + Grok via SessionView).
 *
 * Claude CLI path (the old Claude view):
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
import { detectQuestionsForUser } from '../../../shared/utils/messageNormalizer.js'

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
 * How the end of a turn is said (#167): "Completed", or, while the agent still
 * has work in the background, that it answered and how much still runs. Each
 * piece of that work can bring another answer.
 * @param {Object} message - the session_result
 * @returns {string}
 */
export function endOfTurnWords(message) {
  const running = message?.metadata?.background_running
  return running > 0 ? `Answered, ${running} still running` : 'Completed'
}

/**
 * Build the TTS / SR announcement for a session_result message.
 * The session_result branch of the reading path.
 *
 * @param {string} fullText - Full session_result body (also used for prompt copy)
 * @param {string|null} lastAssistantNormalized - Prior assistant_text if already spoken
 * @param {string} end - how the turn's end is said (endOfTurnWords)
 * @returns {string}
 */
export function buildSessionCompleteAnnouncement(fullText, lastAssistantNormalized = null, end = 'Completed') {
  const text = typeof fullText === 'string' ? fullText : ''
  const normalized = normalizeForSessionCompleteComparison(text)
  const isDuplicate = lastAssistantNormalized && lastAssistantNormalized === normalized

  if (isDuplicate) {
    return end
  }

  const summary = applyReadingMode(text, 'summary')
  // A turn with no reply text (a /compact) carries the server's fallback
  // summary "Completed" - said once, not "Completed. Completed".
  if (summary && /^completed\.?$/i.test(summary.trim())) return end
  if (summary && summary.trim()) {
    // One stop between the line and "Completed" - not "…test.. Completed" -
    // and a question keeps its question mark. (Brett, 2026-11-14: "Completed",
    // not "Session complete".)
    const line = summary.trim()
    return `${/[.!?]$/.test(line) ? line : `${line}.`} ${end}`
  }
  return end
}

/**
 * Whether this message is copied into the prompt box: the end of a turn, and
 * nothing else, so one answer is copied once (#42).
 *
 * @param {Object} message
 * @param {Object} opts
 * @param {boolean} opts.isIOS - only an answer that asks the person something (less clutter)
 * @returns {boolean}
 */
export function shouldCopySessionCompleteToPrompt(message, { isIOS = false } = {}) {
  if (message?.primary_category !== 'SESSION' || message.secondary_type !== 'session_result') return false
  if (message.is_history) return false
  if (message.isSynthetic === true) return false
  // A user-cancelled turn surfaces as a session_result with stopReason 'cancelled'
  // (the "Stopped" confirmation). It's an acknowledgement, not content — announce it,
  // but never auto-copy "Stopped" into the prompt box.
  if (message.metadata?.stop_reason === 'cancelled') return false
  return !isIOS || detectQuestionsForUser(getSessionCompletePromptBody(message))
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
