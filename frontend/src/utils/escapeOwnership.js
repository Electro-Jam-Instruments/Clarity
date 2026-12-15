/**
 * Does the focused control handle Escape ITSELF?
 *
 * The app has a global Escape shortcut (AppWithSidebar): Escape jumps focus back
 * to the project tree. It listens in the CAPTURE phase, so it runs before
 * anything focused gets the key — a control cannot stop it by calling
 * stopPropagation, because by then the shortcut has already run. So a control
 * that handles Escape itself has to CLAIM it: it marks its own elements with
 * `data-owns-escape`, and the shortcut stands aside for exactly those.
 *
 * TARGETED, NOT BLANKET (2026-09-29). This used to guess from ARIA roles —
 * anything that looked like a menu, a listbox, or an open pop-up button. That
 * blanket rule also matched the message list (an always-visible listbox), so
 * Escape and Left arrow stopped taking you back to the left rail. Now nothing is
 * exempt unless the control itself says so. Controls that claim Escape:
 *   - the model menu and the effort menu (toolbar): every pop-up level, and the
 *     button only while its menu is open;
 *   - the session and server right-click menus: their pop-ups.
 * To add one: spread ESCAPE_OWNER onto its pop-up (and onto its opener only
 * while open — see useEscapeOwner).
 */

/** Spread onto an element whose control handles Escape itself. */
export const ESCAPE_OWNER = { 'data-owns-escape': '' }

/**
 * @param {EventTarget|null} target - the keydown event's target
 * @returns {boolean} true when a control has claimed this Escape
 */
export function isEscapeOwnedByPopup(target) {
  if (!target || typeof target.closest !== 'function') return false
  return target.closest('[data-owns-escape]') !== null
}

export default isEscapeOwnedByPopup

/**
 * THE global Escape shortcut, as a handler factory — used by AppWithSidebar and,
 * unchanged, by the tests that drive the real model menu with the keyboard, so
 * the tests exercise the app's actual shortcut rather than a copy of it.
 *
 * Escape (no modifiers) moves focus to the project tree, EXCEPT where something
 * focused handles Escape itself: document reading mode, and any control that has
 * claimed Escape with ESCAPE_OWNER (isEscapeOwnedByPopup). Register the result on `document` in the
 * CAPTURE phase — it must run before anything else sees the key, which is
 * exactly why it has to stand aside explicitly.
 *
 * @param {Object} opts
 * @param {() => boolean} [opts.isBlocked] - true while a modal/dialog is open
 * @param {() => boolean} opts.focusTree - move focus to the tree; return false
 *   if there is no tree to focus (the key is then left alone)
 * @returns {(e: KeyboardEvent) => void}
 */
export function createGlobalEscapeHandler({ isBlocked = () => false, focusTree }) {
  return (e) => {
    if (e.key !== 'Escape' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
    const target = e.target
    // Document reading mode has its own Escape handler.
    if (target && typeof target.closest === 'function' && target.closest('[role="document"]')) return
    // A control that claimed Escape (e.g. an open menu) handles it itself: close
    // the current level and put focus back on what opened it.
    if (isEscapeOwnedByPopup(target)) return
    if (isBlocked()) return
    if (focusTree() === false) return
    e.preventDefault()
  }
}
