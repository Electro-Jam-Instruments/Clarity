// frontend/src/hooks/useMenuFocusOnOpen.js
//
// A MENU THAT OPENS TAKES FOCUS - EVERY TIME (Brett, 2026-11-07: with the mouse
// "the menu opens back up"). Fluent moves focus into a controlled menu only when
// it changes from closed to open. A second right-click while a rail menu was
// open closed it (a click outside) and reopened it at once, so focus stayed on
// the row: Escape went to the rail and the menu stayed open.
//
// Each time the menu opens, or opens again somewhere else (a new position), its
// first item is focused - unless focus is already inside it.

import { useEffect, useRef } from 'react'

/**
 * @param {boolean} open - the menu's open state
 * @param {object} position - where it was opened (a new object per opening)
 * @returns {React.RefObject} for the MenuList
 */
export function useMenuFocusOnOpen(open, position) {
  const listRef = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    // After the popover is placed (its first frame).
    const frame = requestAnimationFrame(() => {
      const list = listRef.current
      if (list && !list.contains(document.activeElement)) list.querySelector('[role^="menuitem"]')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [open, position])
  return listRef
}

// ...AND GIVES IT BACK TO ITS ROW WHEN IT CLOSES - UNLESS THE ITEM CHOSEN OPENED
// A DIALOG. The dialog has focus by then; it gives focus back to the row
// when it closes. The one rule for every rail menu, for every dialog.
/**
 * @param {Function} focusRow - puts focus back where the menu came from
 */
export function returnFocusAfterMenu(focusRow) {
  // After the menu has closed and its item's dialog, if any, is on the page.
  requestAnimationFrame(() => {
    if (document.querySelector('[role=dialog],[role=alertdialog]')) return
    focusRow()
  })
}

export default useMenuFocusOnOpen
