import { Menu, MenuTrigger, MenuPopover, MenuList, MenuItemRadio } from '@fluentui/react-components'
import { ESCAPE_OWNER } from '../utils/escapeOwnership.js'
import { useMenuFocusOnOpen } from '../hooks/useMenuFocusOnOpen.js'

// THE ACTIVE SESSIONS HEADER'S MENU (Brett, 2026-10-31: "an option to say
// alphabetical or newest reply ... in the context menu on the active sessions
// section"). How the running sessions under the header are ordered; the choice
// is remembered (AppWithSidebar, clarity_rail_active_sort).
export const ACTIVE_SORTS = [
  { id: 'newest', name: 'Sort by newest reply' },
  { id: 'name', name: 'Sort by name' }
]

export default function ActiveSessionsMenu({ open, onOpenChange, position, sort, onSort }) {
  const listRef = useMenuFocusOnOpen(open, position)
  // Always mounted, toggled by `open` - as ServerContextMenu and SessionContextMenu.
  const virtualElement = {
    getBoundingClientRect: () => ({
      width: 0, height: 0, x: position.x, y: position.y,
      top: position.y, right: position.x, bottom: position.y, left: position.x, toJSON: () => {}
    })
  }
  return (
    <Menu
      inline
      open={open}
      onOpenChange={onOpenChange}
      positioning={{ target: virtualElement, position: 'below-start' }}
      checkedValues={{ sort: [sort] }}
      onCheckedValueChange={(e, data) => { if (data.name === 'sort' && data.checkedItems[0]) onSort(data.checkedItems[0]) }}
    >
      <MenuTrigger disableButtonEnhancement>
        <div style={{ position: 'fixed', top: 0, left: 0, width: 0, height: 0, pointerEvents: 'none' }} />
      </MenuTrigger>
      <MenuPopover {...ESCAPE_OWNER}>
        <MenuList ref={listRef} aria-label="Active sessions">
          {ACTIVE_SORTS.map(s => (
            <MenuItemRadio key={s.id} name="sort" value={s.id}>{s.name}</MenuItemRadio>
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}
