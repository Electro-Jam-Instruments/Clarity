import { useCallback, useState } from 'react'
import { ESCAPE_OWNER } from '../utils/escapeOwnership.js'

/**
 * Let a menu claim Escape for itself (see utils/escapeOwnership.js).
 *
 * Spread `popoverProps` onto every MenuPopover the menu renders (each level is
 * its own portal), `triggerProps` onto its opener, and pass `onOpenChange` to the
 * root <Menu>. The opener claims Escape ONLY while its menu is open — with the
 * menu closed, Escape on the button still does the app's global shortcut.
 *
 * Works with uncontrolled Fluent menus (observes open/close) and chains an
 * existing onOpenChange if the menu already has one.
 *
 * @param {Function} [onOpenChange] - an existing handler to keep calling
 * @returns {{ onOpenChange: Function, triggerProps: Object, popoverProps: Object }}
 */
export function useEscapeOwner(onOpenChange) {
  const [open, setOpen] = useState(false)
  const handleOpenChange = useCallback((event, data) => {
    setOpen(!!data?.open)
    if (typeof onOpenChange === 'function') onOpenChange(event, data)
  }, [onOpenChange])
  return {
    onOpenChange: handleOpenChange,
    triggerProps: open ? ESCAPE_OWNER : {},
    popoverProps: ESCAPE_OWNER
  }
}

export default useEscapeOwner
