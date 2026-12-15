/**
 * caretTrace — record where the insertion point was, and where it ended up.
 *
 * WHY (2026-10-09): the edit field's caret is reported to move while typing, as
 * a reply is appended for review. It could not be reproduced here — twenty-four
 * headless rounds across both agents, five kinds of markdown content, a
 * multi-line draft with the caret on an early line, and continuous real
 * keystrokes through the append. The caret held every time. The difference
 * between this machine and the one it happens on is a screen reader, and that
 * cannot be simulated.
 *
 * So stop guessing and measure the real session. Every append records the caret
 * BEFORE and AFTER. When it moved, that record goes to the server's log, where
 * it can be read back without the user having to open a console mid-task —
 * which is not a reasonable thing to ask of a screen-reader user.
 *
 * READS THE DOM, not Lexical's state, because the DOM selection is what the
 * screen reader and the user actually experience. A Lexical selection that is
 * perfectly restored while the browser's caret sits elsewhere is exactly the
 * failure this is hunting, and only this view can see it.
 */

const ENDPOINT = '/api/client-log'

/** Where the caret is, described the way a person would: what text, how far in. */
export function readCaret() {
  try {
    const sel = typeof document !== 'undefined' ? document.getSelection() : null
    if (!sel || sel.rangeCount === 0) return { none: true }
    const active = document.activeElement
    return {
      text: String(sel.anchorNode?.textContent || '').slice(0, 80),
      offset: sel.anchorOffset,
      collapsed: sel.isCollapsed,
      // Which element the browser considers focused. If this is not the editor
      // when an append lands, no amount of restoring a Lexical selection will
      // put the user's caret back.
      focus: active
        ? (active.getAttribute?.('contenteditable') === 'true'
          ? 'EDITOR'
          : `${active.tagName}${active.getAttribute?.('aria-label') ? `[${active.getAttribute('aria-label').slice(0, 30)}]` : ''}`)
        : 'none'
    }
  } catch {
    return { unreadable: true }
  }
}

/** Did the caret end up somewhere else? */
export function caretMoved(before, after) {
  if (!before || !after) return false
  if (before.none || after.none) return before.none !== after.none
  return before.offset !== after.offset || before.text !== after.text || before.focus !== after.focus
}

/**
 * Send one record to the server's log. Fire-and-forget on purpose: a diagnostic
 * that makes its caller wait, or throw, changes the behaviour it is observing.
 */
export function reportCaret(tag, payload) {
  try {
    const body = JSON.stringify({ tag, data: { at: new Date().toISOString(), ...payload } })
    // keepalive so a record is not lost if the page is torn down right after.
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true
    }).catch(() => { /* the log is best-effort; never surface it */ })
  } catch {
    /* never let a diagnostic break typing */
  }
}

/**
 * LEXICAL'S OWN SELECTION — the authoritative one.
 *
 * Lexical is what places the caret: it reconciles its editor state onto the DOM,
 * so if its selection is wrong the browser's will be wrong a moment later. The
 * DOM reading above says what the user experienced; this says what Lexical
 * intended. Capturing only the first tells you something broke; capturing both
 * tells you WHERE — a correct Lexical selection beside a wrong DOM one is a
 * reconciliation fault, while a wrong Lexical selection is ours.
 *
 * Takes a state so it can read the BEFORE state from an update listener, where
 * the live editor has already moved on.
 *
 * @param {import('lexical').EditorState} state
 * @param {Function} $getSelection
 * @param {Function} $isRangeSelection
 */
export function readLexicalCaret(state, $getSelection, $isRangeSelection) {
  try {
    let out = { none: true }
    state.read(() => {
      const sel = $getSelection()
      if (!$isRangeSelection(sel)) {
        out = { none: true, kind: sel ? 'non-range' : 'null' }
        return
      }
      out = {
        // The node KEY matters: if it changes, the node the user was sitting in
        // was replaced, and any restore aimed at the old key silently missed.
        anchorKey: sel.anchor.key,
        anchorOffset: sel.anchor.offset,
        focusKey: sel.focus.key,
        focusOffset: sel.focus.offset,
        collapsed: sel.isCollapsed()
      }
    })
    return out
  } catch {
    return { unreadable: true }
  }
}

/** Did Lexical's selection change between two states? */
export function lexicalCaretMoved(before, after) {
  if (!before || !after) return false
  if (before.none || after.none) return before.none !== after.none
  return before.anchorKey !== after.anchorKey || before.anchorOffset !== after.anchorOffset
}
