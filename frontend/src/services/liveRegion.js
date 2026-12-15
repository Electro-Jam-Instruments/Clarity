// frontend/src/services/liveRegion.js
//
// THE single screen-reader announcement channel for the whole app.
//
// Rules (the "one path" requirement):
//   1. There is exactly ONE aria-live region in the DOM: #sr-announcements
//      (declared once, in index.html, so it exists before the app loads — polite,
//      aria-atomic="false", aria-relevant="additions"). Nothing else may create
//      or write a competing live region: no aria-live, role="alert" or
//      role="status" anywhere else.
//      THE ONE EXCEPTION: a MODAL DIALOG. While it is open the screen reader
//      hears only the dialog, not this region, so a modal that must speak keeps
//      its own small region inside it: components/dialogs/useDialogAnnounce.jsx
//      (DeleteProjectDialog keeps an older one of its own).
//   2. Everything that speaks to the screen reader calls announce() here. No
//      component writes the region's textContent directly anymore.
//   3. Only the ACTIVE session may announce session content — that gate lives in
//      the caller (RootSessionUI / CopilotSessionUI check isVisible before
//      calling). Shell-level announcements (loading, settings, search) are
//      global and always allowed.
//
// Why APPEND instead of clobber:
//   Each message is appended as its own <div> line, so the screen reader speaks
//   ONLY the newly added line and never overwrites a line the user hasn't
//   finished hearing. This is the ONLY correct write pattern for this region —
//   the old clear->reflow->set clobber wipes queued/streaming lines and is what
//   made reading spotty. Mixing append and clobber on one region is the bug.
//
// No timers, no queue, no dedup: the screen reader owns the speech queue. We
// append synchronously and get out. If something double-reads, fix it at the
// source (one announcer), do not add a dedup here.

import { stripMarkdownForSpeech } from '../../../shared/utils/stripMarkdownForSpeech.js'
import { traceSpeech } from '../utils/speechTrace.js'

const REGION_ID = 'sr-announcements'

// NEVER REMOVE A LINE WHILE ADDING ONE (2026-08-07). This is the whole reason
// the region grows instead of being trimmed, and it is not a style choice —
// it is forced by how Chromium reports live-region changes.
//
// Chromium represents the region to the screen reader as ONE placeholder
// character per child, and computes what changed with a COMMON-PREFIX /
// COMMON-SUFFIX diff that matches children BY IDENTITY
// (ui/accessibility/platform/ax_platform_node_base.cc —
// ComputeHypertextRemovedAndInserted / IsSameHypertextCharacter). The reported
// "newly inserted" length is:
//
//     newLength = childCount - matchingRunAtFront - matchingRunAtBack
//
// Append only:            [c1..c60] -> [c1..c61]   front run 60  => 1 line spoken.
// Remove head AND append: [c1..c60] -> [c2..c61]   BOTH ends differ, so there is
//                         no matching run at either end => newLength = 60, and
//                         Chromium tells the screen reader THE WHOLE REGION IS NEW.
//                         NVDA then reads all 60 entries, head first.
//
// That is the bug this replaced: the previous code appended and then ran
// `while (childElementCount > 60) removeChild(firstChild)` in the SAME task, so
// past 60 entries EVERY announcement re-read the user's recent history — and the
// spoken span slid forward by exactly one entry each time, because the head moved
// by one. Confirmed against a real NVDA log.
//
// aria-relevant="additions" does NOT protect against this: the code path that
// produces the text (UpdateStep3FireEvents / ComputeHypertextRemovedAndInserted)
// never consults it. Nor does role="log" — that role is absent from the diff path
// entirely, and NVDA has no concept of it (it is not in NVDA's ARIA role map).
//
// A WHOLESALE clear is safe at any moment (clear + append leaves ONE child, so
// "all new" means one line; a clear with no append reports nothing at all). A
// PARTIAL trim is unsafe at any moment. So the region is cleared all-at-once at a
// turn boundary — see resetForNewTurn — and never trimmed mid-turn.
//
// See docs/research for the full source-level analysis.

// The region is reset ON SEND — see resetForNewTurn. Brett, 2026-08-10:
// "we can do this on every send because I've been typing to do the send so
// nothing would be lost to me at that time either." Send is the one moment we
// KNOW nothing is being read to the user: they were typing, not listening. It is
// also an explicit user action rather than us inferring where a turn ended.

// Diagnostic only. A turn that never ends would grow the region without bound,
// because nothing trims mid-turn by design. Nothing is done about it — a
// mid-turn clear would reintroduce the risk of dropping an unspoken line — but
// it is recorded ONCE so we find out if it ever actually happens.
const GROWTH_WARN_AT = 2000
let warnedAboutGrowth = false

// The session currently being SHOWN. Session-scoped announce() calls whose
// sessionId doesn't match are dropped, so a background (or just-switched-away)
// session can't write into the session the user is now looking at.
let activeSession = null

/**
 * Record which session is currently shown. Call on every session switch (and once
 * on mount). Pass null for no specific active session.
 */
export function setActiveSession(id) {
  activeSession = id ?? null
}

/**
 * Announce a message to the screen reader via the single global live region.
 * @param {string} message - text to announce (empty/whitespace ignored)
 * @param {Object} [opts]
 * @param {boolean} [opts.assertive=false] - aria-live="assertive" (interrupts) for
 *   this message; otherwise polite (queues).
 * @param {string|null} [opts.sessionId=null] - the session this announcement belongs
 *   to. If set and it isn't the session currently shown (setActiveSession), the
 *   announcement is DROPPED. null = shell/global (loading, settings, search) — always
 *   allowed.
 */
const MODAL = '[role="dialog"][aria-modal="true"], [role="alertdialog"]'

/**
 * Said from the page-wide region once no modal dialog is open (rc16 item 4):
 * while one is, the screen reader hears only the dialog, and a sentence
 * written here would be lost. Waits on the DOM itself (no timer): the moment
 * the last modal is gone, it is said, through announce().
 */
export function announceAfterDialogs(message, options) {
  if (!document.querySelector(MODAL)) return announce(message, options)
  const watch = new MutationObserver(() => {
    if (document.querySelector(MODAL)) return
    watch.disconnect()
    announce(message, options)
  })
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role', 'aria-modal'] })
}

export function announce(message, { assertive = false, session_id: sessionId = null } = {}) {
  // Only the session being shown may announce session content — BUT while activeSession
  // is still UNINITIALIZED (null), allow it. On a new install the first session's child
  // announce effect runs before AppWithSidebar's parent [selectedItem] effect calls
  // setActiveSession(), so activeSession is momentarily null and the first session's
  // announcements were silently dropped here. The caller already gates on isVisible, so a
  // background session still can't speak; this only opens the brief pre-init window that
  // the first session needs. See docs/research/004-FIRST-SESSION-SR-ANNOUNCE-DROP.md.
  if (sessionId != null && activeSession != null && sessionId !== activeSession) return

  const el = document.getElementById(REGION_ID)
  if (!el) return

  // Strip Markdown SYNTAX (keeping emoji + content) so the screen reader reads
  // clean prose — never "star star" for **bold** or "backtick" for `code`.
  const raw = typeof message === 'string' ? message : String(message ?? '')
  const text = stripMarkdownForSpeech(raw).trim()
  if (!text) return
  traceSpeech('screen-reader', text, { assertive, session_id: sessionId })

  // Politeness is per-message; the region defaults to polite, we override only
  // when an assertive announcement (error/confirmation) needs to interrupt.
  el.setAttribute('aria-live', assertive ? 'assertive' : 'polite')

  // Do NOT strip emoji: screen readers voice them by name ("milky way"), which
  // is content a blind user wants to hear, not noise to remove.
  const line = document.createElement('div')
  line.textContent = text
  el.appendChild(line)

  // NO TRIMMING HERE. See the note at the top of this file — removing a line
  // while adding one makes Chromium report the ENTIRE region as new.
  if (!warnedAboutGrowth && el.childElementCount >= GROWTH_WARN_AT) {
    warnedAboutGrowth = true
    console.warn(
      `[liveRegion] ${el.childElementCount} announcements without a reset — ` +
      `the region is not being cleared. Nothing is calling resetForNewTurn().`
    )
  }
}

/**
 * Start a fresh region for a new turn. Call this immediately BEFORE announcing
 * the send ('sending' / 'queued'), so that announcement becomes the region's
 * only entry.
 *
 * WHY SEND IS THE SAFE MOMENT: the user has just been typing, so nothing is
 * being read to them — a clear cannot cut anything off. Contrast a clear at the
 * moment a turn ENDS, which could race the screen reader reading the entry that
 * announced that very ending.
 *
 * WHY THIS IS SAFE AT ALL (the arithmetic in the file header): a wholesale clear
 * followed by one append leaves the region holding ONE child, so Chromium reports
 * newLength = 1 and exactly one line is spoken. It is the PARTIAL trim — remove
 * one, add one — that reports the whole region as new.
 *
 * Callers must NOT call this for a send that is merely QUEUED behind a reply
 * still streaming: in that case the user IS being read to, and the safety
 * argument above does not hold. See CopilotSessionUI.
 */
export function resetForNewTurn() {
  const el = document.getElementById(REGION_ID)
  if (el) el.replaceChildren()
  warnedAboutGrowth = false
}

/**
 * Clear the live region. Call this on SESSION SWITCH so the new session starts
 * clean and any lines the previous session queued but the screen reader hasn't
 * spoken yet don't bleed across. Removing nodes is silent (aria-relevant="additions"),
 * so this never itself announces anything.
 */
export function clear() {
  warnedAboutGrowth = false
  const el = document.getElementById(REGION_ID)
  if (el) el.replaceChildren()
}

export default announce
