// frontend/src/components/messages/MessageContextMenu.jsx
//
// THE MESSAGE MENU (message-list mouse work, 2026-11-07): what a right-click on a
// message - or Shift+F10 / the Menu key on the active row - offers. A right-click
// on a link or on selected text keeps the browser's own menu (Copy, Copy link
// address); this is for everywhere else.
//
// Built like the rail's menus: an inline Fluent menu named for what it belongs to,
// it takes focus when it opens (useMenuFocusOnOpen), and Escape closes it (the
// popover claims Escape from the global shortcut - utils/escapeOwnership.js).
// Every action is one the keys already do (Ctrl+C, Ctrl+V, Space, Ctrl+Enter).

import { Menu, MenuTrigger, MenuPopover, MenuList, MenuItem } from '@fluentui/react-components'
import { Copy16Regular, ClipboardPaste16Regular, ChevronDown16Regular, ChevronUp16Regular, Document16Regular, Image16Regular } from '@fluentui/react-icons'
import { ESCAPE_OWNER } from '../../utils/escapeOwnership.js'
import { pictureName } from './pictures.jsx'
import { useMenuFocusOnOpen } from '../../hooks/useMenuFocusOnOpen.js'

/**
 * @param {boolean} open
 * @param {{ x: number, y: number }} position - where it was opened (a new object per opening)
 * @param {string} label - the menu's name for a screen reader
 * @param {boolean} canPaste - this view can paste a message into the prompt box
 * @param {Object[]} pictures - the message's pictures, each with its own item
 * @param {'Expand'|'Collapse'|null} toggleLabel - null when the message does not expand
 */
export function MessageContextMenu({ open, position, label, canPaste, pictures = [], toggleLabel, onShowPicture, onOpenChange, onCopy, onPaste, onToggle, onDocument }) {
  const listRef = useMenuFocusOnOpen(open, position)
  const virtualElement = {
    getBoundingClientRect: () => ({
      width: 0, height: 0, x: position.x, y: position.y,
      top: position.y, right: position.x, bottom: position.y, left: position.x, toJSON: () => {}
    })
  }
  return (
    <Menu inline open={open} onOpenChange={onOpenChange} positioning={{ target: virtualElement, position: 'below-start' }}>
      <MenuTrigger disableButtonEnhancement>
        <div style={{ position: 'fixed', top: 0, left: 0, width: 0, height: 0, pointerEvents: 'none' }} />
      </MenuTrigger>
      <MenuPopover {...ESCAPE_OWNER}>
        <MenuList ref={listRef} aria-label={label}>
          <MenuItem icon={<Copy16Regular />} onClick={onCopy}>Copy message</MenuItem>
          {pictures.map((p, i) => (
            <MenuItem key={`${i}-${p.id}`} icon={<Image16Regular />} onClick={() => onShowPicture(p)}>{`Show image: ${pictureName(p)}`}</MenuItem>
          ))}
          {canPaste && <MenuItem icon={<ClipboardPaste16Regular />} onClick={onPaste}>Paste into the prompt box</MenuItem>}
          {toggleLabel && (
            <MenuItem icon={toggleLabel === 'Collapse' ? <ChevronUp16Regular /> : <ChevronDown16Regular />} onClick={onToggle}>
              {toggleLabel}
            </MenuItem>
          )}
          <MenuItem icon={<Document16Regular />} onClick={onDocument}>Read in document mode</MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}

export default MessageContextMenu
