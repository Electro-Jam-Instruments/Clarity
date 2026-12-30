import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, forwardRef, useImperativeHandle, useMemo } from 'react'
import { Tree, TreeItem, TreeItemLayout, Tooltip, Spinner, Input } from '@fluentui/react-components'
import {
  PlugDisconnected16Regular,
  ErrorCircle16Regular,
  Play16Regular,
  BroomRegular,
  CheckmarkCircle16Regular,
  CloudOffRegular,
  ServerRegular,
  ArrowSync16Regular,
  ArrowDownload16Regular,
  LockClosed16Regular,
  DesktopArrowRight16Regular,
  Info16Regular,
  Bot16Regular,
  Pin16Regular
} from '@fluentui/react-icons'
import './TreeView.css'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js';
import { useSessionSearch } from '../hooks/useSessionSearch.js'
import { updatePhaseWords } from '../services/updatePhases.js'
import { serverStateWord, serverStateOf, serverTooltipText, sessionCountWords } from '@shared/config/serverState.js'
import { RAIL_LOAD_WORDS } from '../services/loadQueue.js'
import { sessionDescription, shortReason } from '../utils/sessionStatus.js'
import { inUseState } from '@shared/config/folderInUse.js'

// THE ACTIVE SESSIONS HAVE A HEADER (Brett, 2026-10-31: "put in an active
// session header so the active sessions can be opened and closed as well").
// The running sessions are standalone items in the data; the rail draws them
// under this branch, open or closed like a server and remembered the same way.
const ACTIVE_ID = 'active-sessions'
// What remembers a server row closed: its server id and its address (see collapsedServers).
const serverKeys = (header) => [header.serverId && `id:${header.serverId}`, header.serverUrl && `url:${header.serverUrl}`].filter(Boolean)

// WHERE A HEADER'S MENU OPENS (Brett, 2026-10-31: "the menu is not centering
// on the active session"). A header is a branch: its element wraps every row
// under it, and Shift+F10 opens the menu at the middle of the focused element -
// for Active sessions, the middle of the whole section. A point on the header's
// own row (a right-click there) is used as it is; otherwise the menu opens just
// under that row.
function headerMenuPoint(e) {
  const row = e.currentTarget.querySelector('.tree-item-layout')
  const r = row ? row.getBoundingClientRect() : null
  if (!r || (e.clientY >= r.top && e.clientY <= r.bottom)) return { x: e.clientX, y: e.clientY }
  return { x: r.left + 24, y: r.bottom }
}

/**
 * TreeView Component - Displays hierarchical project/session tree
 *
 * Accessibility Features:
 * - Tree/TreeItem roles for screen readers
 * - Keyboard navigation (arrow keys, Enter, Space)
 * - Selection announcements
 * - Status indicators with aria-labels
 * - Exposes focusTree() method via ref for parent focus management
 *
 * @param {Object} props
 * @param {Array} props.items - Array of tree items to display
 * @param {string} props.selectedId - Currently selected item ID
 * @param {Function} props.onSelect - Callback when item is selected
 * @param {Function} props.onFocusContent - Callback when Enter pressed to focus prompt input
 * @param {Function} props.onFocusLatestMessage - Callback when Space pressed to focus latest message
 * @param {Function} props.onContextMenu - Callback when item is right-clicked
 * @param {React.Ref} ref - Forward ref for exposing focusTree method
 */
export const TreeView = forwardRef(({ items = [], selectedId, onSelect, onFocusContent, onFocusLatestMessage, onContextMenu, showActive = true }, ref) => {
  const treeRef = useRef(null)
  // Track focus by ID (not index) to preserve focus when list reorders.
  // Kept in sync via each row's onFocus handler (see renderLeafItem / renderServerGroup);
  // focusedIndex below is derived from this so the roving tabindex follows the focused
  // item across reorders instead of snapping back to the top.
  const [focusedId, setFocusedId] = useState(() => items[0]?.id || null)
  const [tooltipVisibleForItem, setTooltipVisibleForItem] = useState(null)
  // Peek state — tracks a single item shown in a collapsed group after stop
  // Shape: { id: string, serverId: string } | null
  const [peekedItem, setPeekedItem] = useState(null)
  // Ref to track pending focus after peek renders
  const pendingPeekFocusRef = useRef(null)
  // A SERVER IS OPEN UNLESS YOU CLOSED IT (Brett, 2026-11-29: a server he
  // closed opened again when he reconnected). Only the closed ones are
  // remembered, and never forgotten while a server is missing - offline,
  // loading, or late. Kept by its server id and its address, never its row id:
  // that is its address until it first answers, then its server id.
  const [collapsedServers, setCollapsedServers] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem('treeview-collapsed-servers') || '[]'); return new Set(Array.isArray(v) ? v : []) } catch { return new Set() }
  })
  useEffect(() => {
    try { localStorage.setItem('treeview-collapsed-servers', JSON.stringify([...collapsedServers])) } catch { /* quota */ }
  }, [collapsedServers])
  const openServers = useMemo(() => new Set(items
    .filter(i => i.type === 'server-header' && !serverKeys(i).some(k => collapsedServers.has(k)))
    .map(i => i.id)), [items, collapsedServers])

  // The Active sessions header, open unless you closed it (see ACTIVE_ID).
  const [activeOpen, setActiveOpen] = useState(() => {
    try { return localStorage.getItem('treeview-active-closed') !== '1' } catch { return true }
  })
  useEffect(() => {
    try { localStorage.setItem('treeview-active-closed', activeOpen ? '0' : '1') } catch { /* quota */ }
  }, [activeOpen])
  // AGENT GROUPS (docs/research/024): a lead's row opens and closes to show
  // its members - closed until you open it, remembered per group.
  // Set while a row's menu, opened from a filtered rail, is open (see below).
  const searchMenuRef = useRef(false)
  const leadIds = useMemo(() => new Set(items.filter(i => i.isGroupLead).map(i => i.id)), [items])
  // Each lead's members, drawn inside its row (renderLeafItem).
  const membersByLead = useMemo(() => {
    const m = new Map()
    items.forEach((item, index) => {
      if (item.parent_id && leadIds.has(item.parent_id)) m.set(item.parent_id, [...(m.get(item.parent_id) || []), { item, index }])
    })
    return m
  }, [items, leadIds])
  const [openGroups, setOpenGroups] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem('treeview-open-groups') || '[]'); return new Set(Array.isArray(v) ? v : []) } catch { return new Set() }
  })
  useEffect(() => {
    try { localStorage.setItem('treeview-open-groups', JSON.stringify([...openGroups])) } catch { /* quota */ }
  }, [openGroups])
  const isGroupOpen = useCallback((groupId) => groupId === ACTIVE_ID ? activeOpen : leadIds.has(groupId) ? openGroups.has(groupId) : openServers.has(groupId), [activeOpen, openServers, leadIds, openGroups])

  // Session search/filter state
  const {
    searchQuery, isSearchActive, highlightedId, setHighlightedId,
    filteredItems, leafItems,
    activateSearch, clearSearch, updateQuery, searchInputRef
  } = useSessionSearch(items)

  // Derive focusedIndex from focusedId for tabIndex management
  const focusedIndex = useMemo(() => {
    if (!focusedId) return 0;
    const index = items.findIndex(item => item.id === focusedId);
    return index >= 0 ? index : 0;
  }, [focusedId, items]);

  // Focus peeked item after it renders separately (outside the collapsed branch)
  useEffect(() => {
    if (pendingPeekFocusRef.current && treeRef.current && peekedItem) {
      const targetId = pendingPeekFocusRef.current
      pendingPeekFocusRef.current = null

      // Need extra frame for React to render the peeked item
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const targetItem = treeRef.current?.querySelector(
            `[data-fui-tree-item-value="${targetId}"]`
          )
          if (targetItem) {
            targetItem.focus()
          }
        })
      })
    }
  }, [peekedItem])

  // Clear peek when user selects a different item, or if peeked item disappears
  // Peek = item rendered separately outside collapsed branch. Clearing = hide it.
  useEffect(() => {
    if (!peekedItem) return
    if (selectedId && selectedId !== peekedItem.id) {
      // User selected something else — clear peek (item disappears)
      setPeekedItem(null)
    } else if (!items.some(i => i.id === peekedItem.id)) {
      // Peeked item no longer exists
      setPeekedItem(null)
    }
  }, [selectedId, items, peekedItem])

  // Handle Fluent UI Tree open/close events for branch items
  // data.openItems is a Set from Fluent UI's internal ImmutableSet
  const handleOpenChange = useCallback((e, data) => {
    const newOpenItems = new Set(data.openItems)
    setActiveOpen(newOpenItems.has(ACTIVE_ID))
    newOpenItems.delete(ACTIVE_ID)
    setOpenGroups(new Set([...newOpenItems].filter(id => leadIds.has(id))))
    const server = items.find(i => i.id === data.value && i.type === 'server-header')
    if (server) {
      setCollapsedServers(prev => {
        const next = new Set(prev)
        serverKeys(server).forEach(k => data.open ? next.delete(k) : next.add(k))
        return next
      })
    }
    // Opening OR closing the section that holds the peeked row ends the peek:
    // opened, the row is in its place; closed, you folded it away - it must
    // not stay showing under the closed header (Brett, 2026-11-01: "the active
    // session did not fold up"). (The old check looked for Active sessions after
    // removing it from the set, so for it the peek never ended.)
    if (peekedItem && data.value === peekedItem.serverId) {
      setPeekedItem(null)
    }
  }, [peekedItem, leadIds, items])

  // A member asked for while its group is closed: the group opens, then it is focused.
  useEffect(() => {
    const id = pendingPeekFocusRef.current
    if (!id || peekedItem) return
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = treeRef.current?.querySelector(`[data-fui-tree-item-value="${id}"]`)
      if (el) { pendingPeekFocusRef.current = null; el.focus() }
    }))
  }, [openGroups])

  // DATA NEVER SCROLLS THE RAIL. While servers answer one by one, or after the
  // network comes back, the list re-sorts on every answer. The rail used to
  // scroll the selected row into view on each re-sort, moving the list under
  // someone reading it. Only what the user does scrolls the rail (arrow keys,
  // a click, the filter, going to a session); when data changes, the row being
  // held - the focused row, else the selected one - stays where it was on
  // screen, and the other rows settle around it.
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId
  // { id, top, hadFocus } as last laid out. top is null for a selected row
  // scrolled out of sight: the rows in sight are what someone is reading, and
  // the browser's own scroll anchoring keeps those.
  const anchorRef = useRef(null)
  const prevIdsRef = useRef(items.map(i => i.id))
  const rowEl = (id) => treeRef.current?.querySelector(`[data-fui-tree-item-value="${id}"]`)
  const rowTop = (el) => el.getBoundingClientRect().top - treeRef.current.getBoundingClientRect().top
  const holdAnchor = useCallback(() => {
    const tree = treeRef.current
    if (!tree) return
    const active = document.activeElement
    const focused = active?.closest?.('[role="treeitem"]')
    const inRail = !!focused && tree.contains(focused)
    const el = inRail ? focused : (selectedIdRef.current ? rowEl(selectedIdRef.current) : null)
    if (!el) { anchorRef.current = null; return }
    const top = rowTop(el)
    const inSight = top + el.getBoundingClientRect().height > 0 && top < tree.clientHeight
    anchorRef.current = { id: el.getAttribute('data-fui-tree-item-value'), top: inRail || inSight ? top : null, hadFocus: !!active && active !== document.body, atTop: tree.scrollTop === 0 }
  }, [])
  useLayoutEffect(() => {
    const was = anchorRef.current
    const prevIds = prevIdsRef.current
    prevIdsRef.current = items.map(i => i.id)
    if (!was || !treeRef.current) return
    const el = rowEl(was.id)
    if (el) {
      if (was.top === null) return
      // A rail scrolled to the very top stays at the top while the held row is
      // still wholly in sight there, so a row moving to the top is seen.
      const tree = treeRef.current
      const top = rowTop(el)
      tree.scrollTop = was.atTop && top + tree.scrollTop + el.getBoundingClientRect().height <= tree.clientHeight ? 0 : tree.scrollTop + top - was.top
      return
    }
    // The held row is gone from the list, and focus went with it: focus moves
    // to its neighbour once - the next row that is still there, else the one
    // before - without scrolling. A row only hidden (its section closed) is
    // still in the list; the Stop flow peeks it (focusItemWithPeek).
    if (items.some(i => i.id === was.id) || !was.hadFocus) return
    if (document.activeElement && document.activeElement !== document.body) return
    const at = prevIds.indexOf(was.id)
    const near = [...prevIds.slice(at + 1), ...prevIds.slice(0, Math.max(at, 0)).reverse()].map(rowEl).find(Boolean)
    near?.focus({ preventScroll: true })
  }, [items])
  // Re-measured after every render, scroll and focus move - so the next data
  // change compares against what was on screen.
  useLayoutEffect(holdAnchor)
  useEffect(() => {
    document.addEventListener('focusin', holdAnchor)
    return () => document.removeEventListener('focusin', holdAnchor)
  }, [holdAnchor])

  // Expose focusTree method to parent component
  // targetId: optional - if provided, focus that item directly (bypasses prop lookup)
  // Uses ID-based lookup to work with both flat and nested tree structures
  useImperativeHandle(ref, () => ({
    focusTree: (targetId = null) => {
      if (!treeRef.current) return
      const idToFocus = targetId || selectedId || items[0]?.id
      if (!idToFocus) return

      // ID-based lookup works with any tree structure (flat or nested)
      const targetItem = treeRef.current.querySelector(`[data-fui-tree-item-value="${idToFocus}"]`)
      // Inside a closed group (a server, or Active sessions): shown on its own
      // below the header, not lost to "the first row" (see focusItemWithPeek).
      const hidden = !targetItem && items.find(i => i.id === idToFocus && i.type !== 'server-header')
      if (hidden && leadIds.has(hidden.parent_id)) {
        // Inside a closed group: open it, and every group above it (#111:
        // groups sit inside groups). Its row stays where it is.
        const chain = []
        for (let id = hidden.parent_id; id && leadIds.has(id) && !chain.includes(id); id = items.find(i => i.id === id)?.parent_id) chain.push(id)
        pendingPeekFocusRef.current = idToFocus
        setOpenGroups(prev => new Set([...prev, ...chain]))
        return
      }
      // EVERY ROW IS IN ITS SECTION (rc16 item 9). With no row asked for, focus goes back to the
      // selected session - which may be one picked long ago, in a section now closed. It is not
      // pulled out of its section: focus goes to that section's header, and the row stays inside.
      // Only a row asked for by name (a session just stopped, a search's pick) is peeked.
      if (hidden && !targetId) {
        treeRef.current.querySelector(`[data-fui-tree-item-value="${hidden.parent_id || ACTIVE_ID}"]`)?.focus()
        return
      }
      if (hidden) {
        pendingPeekFocusRef.current = idToFocus
        setPeekedItem({ id: idToFocus, serverId: hidden.parent_id || ACTIVE_ID })
        return
      }
      if (targetItem) {
        targetItem.focus()
        logger.debug('Tree focused via ref', LOG_CATEGORIES.FOCUS_NAV, 'focus.tree', {
          targetId: idToFocus
        });
        return
      }
      // Fallback: focus first visible treeitem
      const firstVisible = treeRef.current.querySelector('[role="treeitem"]')
      if (firstVisible) firstVisible.focus()
    },

    // Peek-aware focus for items in collapsed groups
    // Renders the peeked item separately (outside the collapsed branch) so only it shows
    // Selection change clears peek, hiding the item again
    focusItemWithPeek: (targetId, parentServerId) => {
      const groupId = parentServerId || ACTIVE_ID
      // A pinned row is in no section: it is always there (#169).
      if (isGroupOpen(groupId) || items.some(i => i.id === targetId && i.pinned)) {
        // Group is expanded or no group — item is already in DOM, just focus it
        requestAnimationFrame(() => {
          const targetItem = treeRef.current?.querySelector(
            `[data-fui-tree-item-value="${targetId}"]`
          )
          if (targetItem) targetItem.focus()
        })
        return
      }
      // Group is collapsed — set peek state (item renders separately), then focus
      pendingPeekFocusRef.current = targetId
      setPeekedItem({ id: targetId, serverId: groupId })
      // Don't expand the branch — renderItems will show the peeked item separately
    },

    clearPeek: () => setPeekedItem(null)
  }), [selectedId, items, isGroupOpen, leadIds])

  // A GROUP'S MEMBERS ARE DRAWN INSIDE ITS LEAD'S ROW (renderLeafItem), so the
  // lead's handlers see the members' events too: its key handler runs in the
  // capture phase BEFORE the member's, and clicks and focus bubble up to it.
  // Brett, 2026-11-02: "unable to go from a nested list into the correct session
  // - it jumps into the group agent". Each row acts only on its own events.
  const isOwnRow = (e) => e.target?.closest?.('[role="treeitem"]') === e.currentTarget

  // A ROW'S TOOLTIP SHOWS WHILE THE ROW HAS KEYBOARD FOCUS, AND ON HOVER.
  // Focus is on the treeitem, but the Tooltip wraps the row's layout: wrapping
  // the treeitem would anchor the tooltip to a server's whole section (its
  // sessions are inside it) and fire on every focus and hover within. So the
  // treeitem's own focus and blur drive `visible`; Fluent's requests (hover,
  // Escape, another tooltip opening) are honoured too, a hide only for this row.
  // "inaccessible": the row's aria-label already says its name and state, so the
  // tooltip is for the eyes only - a description would be read on every row.
  const rowTooltip = (id, text, child) => (
    <Tooltip
      content={{ children: <div style={{ whiteSpace: 'pre-line', textAlign: 'left' }}>{text}</div> }}
      relationship="inaccessible"
      positioning={{ position: 'after' }}
      withArrow
      appearance="inverted"
      visible={tooltipVisibleForItem === id}
      onVisibleChange={(e, data) => setTooltipVisibleForItem(cur => (data.visible ? id : (cur === id ? null : cur)))}
    >
      {child}
    </Tooltip>
  )
  const showRowTooltip = (id) => (e) => { if (isOwnRow(e)) setTooltipVisibleForItem(id) }
  const hideRowTooltip = (id) => (e) => { if (isOwnRow(e)) setTooltipVisibleForItem(cur => (cur === id ? null : cur)) }

  // Handle keyboard navigation
  // Arrow keys are delegated to Fluent UI Tree for proper branch/leaf navigation
  // We only handle Enter and Space for our custom actions
  const handleKeyDown = (e, itemId) => {
    if (!isOwnRow(e)) return
    switch (e.key) {
      case 'Enter':
        e.preventDefault()
        e.stopPropagation() // Prevent Fluent UI default behavior
        onSelect?.(itemId)
        onFocusContent?.(itemId)
        break
      case ' ':
        e.preventDefault()
        e.stopPropagation() // Prevent Fluent UI default behavior
        onSelect?.(itemId)
        onFocusLatestMessage?.(itemId)
        break
      case 'ArrowRight':
        // A group's lead is a branch AND an agent (Brett, 2026-11-07): Right on
        // it closed opens the group (Fluent's own key); Right on it open goes
        // into the LEAD's messages, like any session - not down to the first
        // member (Down reaches the members).
        // A lead whose members are all pinned has none in its row: nothing to open.
        if (membersByLead.has(itemId) && !isGroupOpen(itemId)) break
        // Right arrow on a leaf session item moves into its message list (mirrors
        // Space). Leaf items have nothing to expand, so Fluent's ArrowRight is a
        // no-op here and this is safe to override. Server headers are expandable and
        // are NOT wired to handleKeyDown, so their Left/Right expand/collapse is intact.
        e.preventDefault()
        e.stopPropagation()
        onSelect?.(itemId)
        onFocusLatestMessage?.(itemId)
        break
      default:
        // Intercept printable characters BEFORE Fluent UI Tree does first-letter nav
        // onKeyDownCapture fires in capture phase, so we can steal the event
        if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault()
          e.stopPropagation()
          activateSearch(e.key, selectedId)
        }
        // Let Fluent UI handle ArrowUp, ArrowDown, ArrowLeft, ArrowRight
        break
    }
  }

  // Announcements are now written directly to the live region by the
  // useSessionSearch hook (avoids React re-render stomping the rAF pattern)

  // Focus the search input when search activates
  useEffect(() => {
    if (isSearchActive && searchInputRef.current) {
      searchInputRef.current.focus()
    }
  }, [isSearchActive, searchInputRef])

  // Keyboard handler for the search input
  const handleSearchKeyDown = useCallback((e) => {
    const visibleItems = filteredItems || leafItems

    // THE MENU OF THE ITEM YOU MOVED TO (Brett, 2026-11-07: "when I use the
    // search / filter in the left rail I can move selection to an item but then
    // the context menu does not work"). While filtering, focus stays in this box
    // and the item is only its active descendant, so Shift+F10 / the Menu key
    // reached the box. They open the highlighted item's menu, at that item.
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault()
      searchMenuRef.current = true
      const id = highlightedId
      const el = id && treeRef.current?.querySelector(`[data-fui-tree-item-value="${id}"]`)
      if (el) {
        const r = el.getBoundingClientRect()
        onContextMenu?.(id, { x: r.left + Math.min(r.width / 2, 48), y: r.top + r.height / 2 })
      }
      return
    }

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault()
        const currentIdx = visibleItems.findIndex(i => i.id === highlightedId)
        const nextIdx = currentIdx < visibleItems.length - 1 ? currentIdx + 1 : 0
        const nextId = visibleItems[nextIdx]?.id || null
        setHighlightedId(nextId)
        if (nextId && treeRef.current) {
          const el = treeRef.current.querySelector(`[data-fui-tree-item-value="${nextId}"]`)
          if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
        break
      }
      case 'ArrowUp': {
        e.preventDefault()
        const currentIdx = visibleItems.findIndex(i => i.id === highlightedId)
        const prevIdx = currentIdx > 0 ? currentIdx - 1 : visibleItems.length - 1
        const prevId = visibleItems[prevIdx]?.id || null
        setHighlightedId(prevId)
        if (prevId && treeRef.current) {
          const el = treeRef.current.querySelector(`[data-fui-tree-item-value="${prevId}"]`)
          if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
        break
      }
      case 'Enter': {
        e.preventDefault()
        const itemToActivate = highlightedId
        clearSearch()
        if (itemToActivate) {
          onSelect?.(itemToActivate)
          onFocusContent?.(itemToActivate)
        }
        break
      }
      case 'Escape': {
        e.preventDefault()
        const preSearchItem = clearSearch()
        // Restore focus to the pre-search item (or first item)
        requestAnimationFrame(() => {
          const targetId = preSearchItem || items[0]?.id
          if (targetId && treeRef.current) {
            const el = treeRef.current.querySelector(`[data-fui-tree-item-value="${targetId}"]`)
            if (el) el.focus()
          }
        })
        break
      }
      case 'Tab': {
        if (!e.shiftKey) {
          // Tab from search input into the filtered list
          e.preventDefault()
          const targetId = highlightedId || visibleItems[0]?.id
          if (targetId && treeRef.current) {
            const el = treeRef.current.querySelector(`[data-fui-tree-item-value="${targetId}"]`)
            if (el) el.focus()
          }
        }
        break
      }
      // All other keys: let the input handle normally (typing, backspace, etc.)
    }
  }, [filteredItems, leafItems, highlightedId, setHighlightedId, clearSearch, onSelect, onFocusContent, onContextMenu, items])

  // Container-level keydown: activates search on printable keys, handles Shift+Tab and ESC
  const handleContainerKeyDown = useCallback((e) => {
    if (isSearchActive) {
      // ESC from anywhere in the container (including tree items) clears search
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        const preSearchItem = clearSearch()
        requestAnimationFrame(() => {
          const targetId = preSearchItem || items[0]?.id
          if (targetId && treeRef.current) {
            const el = treeRef.current.querySelector(`[data-fui-tree-item-value="${targetId}"]`)
            if (el) el.focus()
          }
        })
        return
      }

      // Shift+Tab from tree goes back to search input
      if (e.key === 'Tab' && e.shiftKey) {
        if (e.target !== searchInputRef.current) {
          e.preventDefault()
          searchInputRef.current?.focus()
          return
        }
      }
      return
    }

    // PAGE UP / PAGE DOWN JUMP BETWEEN SECTIONS (Brett, 2026-10-31): Page Down
    // to the next header (Active sessions, then each server), Page Up to the
    // header of the section you are in, then to the one before - except that
    // Active sessions is entered at its first session (below).
    if ((e.key === 'PageDown' || e.key === 'PageUp') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      const cur = e.target.closest?.('[role="treeitem"]')
      if (cur && treeRef.current) {
        const headers = [...treeRef.current.querySelectorAll('[data-rail-header]')]
        const isHeader = cur.hasAttribute('data-rail-header')
        let to = null
        if (e.key === 'PageDown') {
          to = headers.find(h => h !== cur && (cur.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING) && !h.contains(cur))
        } else {
          const own = !isHeader && cur.parentElement?.closest('[data-rail-header]')
          to = own || headers.filter(h => h !== cur && (cur.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_PRECEDING) && !h.contains(cur)).pop()
          // NO ACTIVE SESSIONS HEADING (Brett, 2026-11-21): the running sessions
          // sit at the top with no header, and are a section all the same -
          // Page Up from below them lands on the first of them.
          const top = treeRef.current.querySelector('[role="treeitem"]')
          if (!to && top && top !== cur && !top.hasAttribute('data-rail-header')) to = top
          // Into Active sessions, Page Up lands on its FIRST SESSION - the one
          // that replied last (Brett, 2026-10-31); from there, on the header.
          if (to?.getAttribute('data-fui-tree-item-value') === ACTIVE_ID && to.getAttribute('aria-expanded') === 'true') {
            const first = to.querySelector('[role="treeitem"]')
            if (first && first !== cur) to = first
          }
        }
        e.preventDefault()
        if (to) to.focus()
        return
      }
    }

    // If search is NOT active, check for search activation on printable character
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      activateSearch(e.key, selectedId)
    }
  }, [isSearchActive, selectedId, activateSearch, clearSearch, items, searchInputRef])

  // CTRL+UP / CTRL+DOWN: THE PREVIOUS / NEXT UNREAD SESSION (Brett,
  // 2026-11-21). Unread rows are marked data-unread (renderLeafItem). Taken in
  // the capture phase, before Fluent's tree moves one row; at the last or
  // first unread one it stays where it is.
  const handleContainerKeyDownCapture = useCallback((e) => {
    if (isSearchActive || !e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const cur = e.target.closest?.('[role="treeitem"]')
    if (!cur || !treeRef.current) return
    e.preventDefault()
    e.stopPropagation()
    const unread = [...treeRef.current.querySelectorAll('[role="treeitem"][data-unread]')].filter(r => r !== cur)
    const to = e.key === 'ArrowDown'
      ? unread.find(r => cur.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING)
      : unread.filter(r => cur.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_PRECEDING).pop()
    if (to) to.focus()
  }, [isSearchActive])

  // Get status label (for API chat)
  // Note: Colors are handled by CSS using Fluent UI tokens
  const getStatusInfo = (status) => {
    switch (status) {
      case 'active':
        return { label: 'active' }
      case 'idle':
        return { label: 'no session' }
      case 'waiting':
        return { label: 'waiting for input' }
      case 'working':
        return { label: 'processing' }
      default:
        return { label: 'no session' }
    }
  }

  // Get connection status info (for CLI session)
  // Returns: icon (React component or null), label, ariaLabel, isBold, showIcon
  const getConnectionStatusInfo = (connectionStatus, item = null) => {
    switch (connectionStatus) {
      case 'connected':
        return {
          icon: <CheckmarkCircle16Regular />,
          label: 'Ready',
          ariaLabel: 'Status: Ready',
          isBold: true,
          showIcon: true
        }
      case 'working':
        return {
          icon: <Play16Regular />,
          label: 'Working',
          ariaLabel: 'Status: Working',
          isBold: true,
          showIcon: true
        }
      case 'disconnected':
        return {
          icon: <PlugDisconnected16Regular />,
          label: 'Disconnected',
          ariaLabel: 'Status: Disconnected',
          isBold: false,
          showIcon: true
        }
      case 'connecting':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: 'Connecting',
          ariaLabel: 'Status: Connecting',
          isBold: false,
          showIcon: true
        }
      case 'loading':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: RAIL_LOAD_WORDS.loading,
          ariaLabel: `Status: ${RAIL_LOAD_WORDS.loading}`,
          isBold: false,
          showIcon: true
        }
      case 'reconnecting':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: 'Reconnecting',
          ariaLabel: 'Status: Reconnecting',
          isBold: false,
          showIcon: true
        }
      case 'error':
        return {
          icon: <ErrorCircle16Regular />,
          label: 'Error',
          ariaLabel: 'Status: Error',
          isBold: false,
          showIcon: true,
          isError: true
        }
      case 'updating':
        // The session's server is installing an update: it is away on purpose, so the
        // moving arrow the server's own row shows, not an error mark.
        return {
          icon: <ArrowDownload16Regular className="tree-server-updating-icon" style={{ fontSize: '16px' }} />,
          label: 'Updating',
          ariaLabel: 'Status: Updating',
          isBold: false,
          showIcon: true
        }
      case 'starting':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: 'Starting',
          ariaLabel: 'Status: Starting',
          isBold: false,
          showIcon: true
        }
      case 'stopping':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: 'Stopping',
          ariaLabel: 'Status: Stopping',
          isBold: false,
          showIcon: true
        }
      case 'restarting':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: 'Restarting',
          ariaLabel: 'Status: Restarting',
          isBold: false,
          showIcon: true
        }
      case 'disconnecting':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: 'Disconnecting',
          ariaLabel: 'Status: Disconnecting',
          isBold: false,
          showIcon: true
        }
      case 'idle':
        return {
          icon: null,
          label: 'Waiting',
          ariaLabel: 'Status: Waiting',
          isBold: false,
          showIcon: false
        }
      case 'compacting':
        return {
          icon: <BroomRegular style={{ fontSize: '16px' }} />,
          label: 'Compacting',
          ariaLabel: 'Status: Compacting',
          isBold: true,
          showIcon: true
        }
      case 'deleting':
        return {
          icon: <Spinner size="extra-tiny" />,
          label: 'Deleting',
          ariaLabel: 'Status: Deleting',
          isBold: true,
          showIcon: true
        }
      case 'delete-error':
        return {
          icon: <ErrorCircle16Regular />,
          label: 'Delete failed',
          ariaLabel: 'Status: Delete failed',
          isBold: false,
          showIcon: true,
          isError: true
        }
      case 'server-refuses':
        // Its server answers and will not take this browser or page: its words, not "Offline".
        return {
          icon: <LockClosed16Regular style={{ fontSize: '16px' }} />,
          label: item?.serverRefusal || 'Not connected',
          ariaLabel: `Status: ${item?.serverRefusal || 'Not connected'}`,
          isBold: false,
          showIcon: true
        }
      case 'elsewhere': {
        // Another Clarity server on this machine runs it (rc20): where, not an error.
        const where = inUseState(item.elsewhere)
        return {
          icon: <DesktopArrowRight16Regular style={{ fontSize: '16px' }} />,
          label: where,
          ariaLabel: `Status: ${where}`,
          isBold: false,
          showIcon: true
        }
      }
      case 'offline':
        return {
          icon: <CloudOffRegular style={{ fontSize: '16px' }} />,
          label: 'Offline',
          ariaLabel: 'Status: Server offline',
          isBold: false,
          showIcon: true,
          isOffline: true
        }
      default:
        return {
          icon: null,
          label: 'Not connected',
          ariaLabel: 'Status: Not connected',
          isBold: false,
          showIcon: false
        }
    }
  }

  // Helper to render a single leaf item (session or api-chat)
  const isSessionItem = (type) => type === 'session'

  // (A search shows a flat list: no rows inside rows there.)
  // `level` is given only for a group peeked outside its section (see
  // GROUP_PEEK_LEVEL); otherwise the row's place in the tree sets its level.
  const renderLeafItem = (item, index, members = isSearchActive ? null : (membersByLead.get(item.id) || null), level = undefined) => {
    const statusInfo = getStatusInfo(item.status)
    // A group's lead says its group's words also when no member is in its row (all pinned).
    const leadsGroup = !!item.isGroupLead && !isSearchActive
    // A group's lead shows the group's state in its icon (an error or work anywhere in it).
    const shownStatus = (leadsGroup && item.groupStatus) || item.connectionStatus
    // READY, BUT SUB-AGENTS ARE STILL RUNNING (Brett, 2026-11-11): the session is free to
    // talk to, and work is going on - the bot icon instead of the plain check. The
    // count is in the words in EVERY state: a send or a reply hid it.
    const subAgents = isSessionItem(item.type) ? (item.background_agents || 0) : 0
    const baseInfo = shownStatus ? getConnectionStatusInfo(shownStatus, item) : null
    const connectionInfo = baseInfo && subAgents > 0 && item.connectionStatus === 'connected' && shownStatus === 'connected'
      ? { ...baseInfo, icon: <Bot16Regular /> }
      : baseInfo
    const isSelected = item.id === selectedId

    // ONE ORDER, THE STATUS BAR'S (sessionDescription):
    // "Error: <reason>." if any, the state, the name, the sub-agents running -
    // "Working, RecipeBook, 1 sub-agent running". Details go in aria-describedby.
    // The row's own error (its red-bang state) leads; its server's words (a key
    // needed, an HTTP failure) stay in the description.
    const rowError = item.connectionStatus === 'error' ? item.errorMessage : null
    const getAriaLabel = () => {
      if (isSessionItem(item.type)) {
        const state = {
          error: 'Error',              // the red-bang state; the reason is the description
          offline: 'Offline',
          'server-refuses': item.serverRefusal,
          elsewhere: item.elsewhere ? inUseState(item.elsewhere) : null,
          compacting: 'Compacting',
          working: 'Working',
          connected: item.hasUnreadResponse ? 'Unread' : 'Ready',
          // The UI detached but the session KEEPS RUNNING server-side - say so,
          // or it reads as idle.
          disconnected: 'Disconnected, session running',
          // Loading one at a time (services/loadQueue.js): waiting its turn, then its messages.
          connecting: RAIL_LOAD_WORDS.connecting,
          loading: RAIL_LOAD_WORDS.loading
        }[item.connectionStatus]
        // A group's lead: "Ready, GardenApp group, 2 of 4 running".
        const name = leadsGroup && item.groupSummary ? `${item.label} ${item.groupSummary}` : item.label
        return sessionDescription({ error: rowError, state, name, pinned: item.pinned, subAgents })
      }
      return `${item.label}, ${statusInfo.label}`
    }
    const ariaLabel = getAriaLabel()

    // Generate unique IDs for aria-describedby
    const projectInfoId = isSessionItem(item.type) ? `project-info-${item.id}` : undefined
    // The error's full text, unless the name already said all of it.
    const fullError = item.errorMessage && !(rowError && shortReason(rowError) === String(rowError).trim()) ? item.errorMessage : null

    // Build project info text for aria-describedby (comma-separated for speech)
    // Note: Status is already in aria-label, don't duplicate here
    const buildProjectInfoText = () => {
      if (!isSessionItem(item.type)) return null

      const parts = []
      if (fullError) parts.push(fullError)
      // A group's lead: each failing agent's short reason first.
      if (leadsGroup) for (const e of item.groupErrors || []) parts.push(`${e.name}: ${e.message}`)
      if (item.server_name) parts.push(item.server_name)
      if (item.gitRepo) parts.push(item.gitRepo)
      if (item.gitBranch) parts.push(item.gitBranch)

      return parts.length > 0 ? parts.join(', ') : null
    }

    const projectInfoText = buildProjectInfoText()

    // Build project info tooltip for CLI sessions (visual display with newlines):
    // the row's name first, in the one order, then its details.
    const buildProjectTooltip = () => {
      if (!isSessionItem(item.type)) return null

      const lines = [ariaLabel]
      if (fullError) lines.push(fullError)
      // A group's lead: one short line per failing agent (the full text is on its row).
      if (leadsGroup) for (const e of item.groupErrors || []) lines.push(`${e.name}: ${e.message}`)
      if (item.server_name) lines.push(`Server: ${item.server_name}`)
      if (item.gitRepo) lines.push(`Repo: ${item.gitRepo}`)
      if (item.gitBranch) lines.push(`Branch: ${item.gitBranch}`)

      return lines.join('\n')
    }

    const projectTooltipContent = buildProjectTooltip()

    // Render TreeItemLayout content
    const treeItemContent = (
      <TreeItemLayout className="tree-item-layout">
        <div className="tree-item-content">
          {/* Icon in left margin for CLI sessions */}
          {isSessionItem(item.type) && connectionInfo?.showIcon && connectionInfo.icon && (
            <span className={`tree-item-icon${connectionInfo.isError ? ' tree-item-icon-error' : ''}${connectionInfo.isOffline ? ' tree-item-icon-offline' : ''}`}>
              {connectionInfo.icon}
            </span>
          )}
          <div className="tree-item-text">
            {/* The lead's name is bold for its OWN unread; its "4 of 4" for a member's. */}
            <span className={`tree-item-label${item.hasUnreadResponse ? ' tree-item-label-bold' : ''}${isSessionItem(item.type) && !item.hasUnreadResponse ? ' tree-item-label-dimmed' : ''}`}>
              {item.label}
            </span>
            {leadsGroup && (
              <span className={`tree-item-group-count${item.groupUnread ? ' tree-item-label-bold' : ''}`} aria-hidden="true">
                {(item.groupSummary || '').replace(/^group, /, '').replace(/ running.*$/, '')}
              </span>
            )}
          </div>
          {/* The pin (#169), where a server's row has its symbol. The row's words say it. */}
          {item.pinned && (
            <span className="tree-item-server-icon" aria-hidden="true">
              <Pin16Regular />
            </span>
          )}
        </div>
        {/* Hidden project info for aria-describedby */}
        {projectInfoId && projectInfoText && (
          <span id={projectInfoId} style={{ display: 'none' }}>
            {projectInfoText}
          </span>
        )}
      </TreeItemLayout>
    )

    // During search, aria-selected follows highlightedId; otherwise follows selectedId
    const effectiveSelected = isSearchActive ? item.id === highlightedId : isSelected
    // Visual highlight class for the active-descendant item during search
    const searchHighlightClass = isSearchActive && item.id === highlightedId ? ' tree-item-search-highlighted' : ''

    return (
      <TreeItem
        key={item.id}
        id={`treeitem-${item.id}`}
        itemType={members?.length ? 'branch' : 'leaf'}
        aria-level={level}
        value={item.id}
        aria-selected={effectiveSelected || undefined}
        aria-label={ariaLabel}
        aria-describedby={projectInfoText ? projectInfoId : undefined}
        data-unread={item.hasUnreadResponse || item.groupUnread ? '' : undefined}
        className={`tree-item ${isSelected && !isSearchActive ? 'tree-item-selected' : ''}${item.connectionStatus === 'error' ? ' tree-item-error' : ''}${item.connectionStatus === 'offline' ? ' tree-item-offline' : ''}${searchHighlightClass}${members?.length ? ' tree-item-group-lead' : ''}${!isSearchActive && leadIds.has(item.parent_id) ? ' tree-item-group-member' : ''}`}
        onClick={(e) => { if (isOwnRow(e)) onSelect?.(item.id) }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation() // don't let a session's right-click bubble to its parent server row
          if (isSearchActive) searchMenuRef.current = true
          onContextMenu?.(item.id, { x: e.clientX, y: e.clientY })
        }}
        onKeyDownCapture={(e) => handleKeyDown(e, item.id)}
        onFocus={(e) => {
          if (!isOwnRow(e)) return
          // Track the focused leaf BY ID so the roving tabindex (see tabIndex below)
          // follows the user's position even when the session list reorders mid-stream.
          // Active sessions sort to the top during a Copilot session, so without this
          // focusedId stays frozen at the mount-time first item and focus snaps back to
          // the top of the list on every reorder (the bug this restores the fix for).
          setFocusedId(item.id)
          // Show the row's tooltip (rowTooltip). It is hidden until Fluent has
          // placed it (styles.css, data-popper-placement) - no state of ours.
          setTooltipVisibleForItem(item.id)
        }}
        onBlur={hideRowTooltip(item.id)}
        tabIndex={index === focusedIndex ? 0 : -1}
      >
        {projectTooltipContent ? rowTooltip(item.id, projectTooltipContent, treeItemContent) : treeItemContent}
        {members?.length > 0 && (
          <Tree>
            {members.map(({ item: m, index: i }) => renderLeafItem(m, i, undefined, level && level + 1))}
          </Tree>
        )}
      </TreeItem>
    )
  }

  // Render a server group as a proper Fluent UI branch item with nested subtree
  // This gives us: Left/Right arrow expand/collapse, proper aria-level, aria-expanded, role="group"
  const renderServerGroup = (header, sessions) => {
    // Three-state server icon driven by the real connection status (Brett's design):
    //   connected  -> plug (active)   reconnecting/connecting -> spinner (trying)
    //   everything else (stopped/disconnected/error) -> cloud-off (offline)
    const status = header.status || (header.isOffline ? 'disconnected' : 'connected')
    const isOffline = status !== 'connected'
    // "Trying" (spinner) = actively attempting/cycling: connecting, reconnecting, or a transient
    // 'error' mid-retry (a dead server fails fast to 'error' between attempts, but it's still trying).
    // Cloud (offline) is reserved for a SETTLED state: gave up ('stopped') or user-disconnected.
    const isRetrying = status === 'reconnecting' || status === 'connecting' || status === 'error'
    // AN UPDATE IN PROGRESS outranks every other state: the server is
    // expected to go quiet and come back, and the row says so the whole time.
    const updating = header.updating || null
    // NEEDS PAIRING: it answers, and will not take this browser - not
    // offline, not trying. A lock, and words that say what to do.
    const needsKey = !updating && status === 'needs-key'
    // REFUSES THIS PAGE: it answers, and will not take a page from where this
    // one came from (an unlocked server whose list lacks this page's server).
    // Not down and not trying: a lock, and its own words.
    const refused = !updating && status === 'refused'
    // ANOTHER BUILD (shared/config/wireVersion.js): it answers, on a wire this
    // page cannot drive - so nothing of it is loaded, and the row says which side
    // is older ("needs update", or "newer version, reload this page").
    const differentVersion = !updating && status === 'different_version'
    const keyRejected = header.keyStatus === 'rejected'
    // A settled, unreachable server is "Offline".
    // The words come from one place, shared with GET /api/fleet/status.
    // Still trying, and its last attempt failed: "not answering" (Brett, 2026-11-17).
    const state = serverStateOf(status, { updating: !!updating, rejoin: !!header.rejoin })
    const statusWord = serverStateWord(state, { key_rejected: keyRejected, wire_version: header.wireVersion })
    const needsKeyWord = serverStateWord('needs_key', { key_rejected: keyRejected })
    // Its own icon: the spinning arrows already mean "connecting". A download
    // arrow that bobs downward says "installing" (still, with reduced motion).
    const serverIcon = updating
      ? <ArrowDownload16Regular className="tree-server-updating-icon" style={{ fontSize: '16px' }} />
      : needsKey || refused
      ? <LockClosed16Regular style={{ fontSize: '16px' }} />
      : differentVersion
      ? <Info16Regular style={{ fontSize: '16px' }} />   // there, and not this page's to drive: never the retry arrows
      : status === 'connected'
      ? <ServerRegular style={{ fontSize: '16px' }} />   // "the server is there" (original icon)
      : isRetrying
        ? <ArrowSync16Regular className="tree-server-retry-icon" style={{ fontSize: '16px' }} />  // two-arrow sync, line-drawn to match the set (spins via CSS)
        : <CloudOffRegular style={{ fontSize: '16px' }} />
    // Note: Don't include expanded/collapsed in aria-label - aria-expanded attribute handles that
    // A NEW VERSION IS STATE, NOT NAME. It shows as its own icon for
    // scanning, and is spoken as part of the row rather than wedged into
    // the label - where it would truncate in a narrow rail and be re-read
    // on every pass. The actionable detail lives in the right-click menu.
    const updateSuffix = updating
      ? `${updating.to ? ` to ${updating.to}` : ''}, ${updatePhaseWords(updating.phase)}`
      : header.hasUpdate
        ? `, update ${header.updateVersion || 'available'} available`
        : ''
    const ariaLabel = `Server ${header.label}, ${statusWord}, ${sessionCountWords(sessions.length)}${updateSuffix}`

    // THE TOOLTIP SAYS WHAT THE ROW SAYS, THEN THE DETAIL: its state (offline
    // since when; how to fix a missing key), its sessions and how many run, an
    // update, what the last action here ran into (a refused update - spoken when
    // it happened, so not in the row's name), and the builds (Ctrl+Alt+V says both).
    const notice = header.notice || null
    const tooltipContent = serverTooltipText({
      name: header.label, address: header.serverUrl, state, key_rejected: keyRejected, wire_version: header.wireVersion,
      sessions: sessions.length, running: header.running || 0,
      version: header.version, app_version: header.appVersion, last_seen: header.lastSeen,
      updating_detail: updating ? `${updating.to ? `to ${updating.to}, ` : ''}${updatePhaseWords(updating.phase)}` : null,
      update_available: header.hasUpdate ? (header.updateVersion || 'yes') : null,
      notice
    })
    // WHAT IS ON SCREEN IS READ (Brett, 2026-11-21: "if it is on screen and of
    // value the screen reader should read it"). The tooltip's lines that the
    // row's name does not already say - how many run, offline since when, how
    // to fix a key, an update, a notice, the versions - are its description.
    const sameAsName = new Set([`Server: ${header.label}`, `State: ${statusWord}`, `Sessions: ${sessionCountWords(sessions.length)}`])
    const serverDetails = tooltipContent.split('\n').filter(line => !sameAsName.has(line)).join('. ')
    const serverDetailsId = serverDetails ? `server-details-${header.id}` : undefined

    const headerContent = (
      <TreeItemLayout className="tree-item-layout tree-item-server-header">
        <div className="tree-item-server-content">
          {/* The name, then its state words. They sit beside the name when there is room and
              drop UNDER it when the rail is narrow (flex-wrap), so the name is never broken up
              to make room for them. */}
          <span className="tree-item-server-text">
            <span className="tree-item-server-label">
              {header.label}
            </span>
            {statusWord === 'Offline' && (
              <span className="tree-item-server-offline-word" aria-hidden="true">Offline</span>
            )}
            {needsKey && (
              <span className="tree-item-server-offline-word" aria-hidden="true">{needsKeyWord}</span>
            )}
            {(differentVersion || refused) && (
              <span className="tree-item-server-offline-word" aria-hidden="true">{statusWord}</span>
            )}
            {notice && !updating && (
              <span className="tree-item-server-offline-word tree-item-server-notice" aria-hidden="true">{notice.title}</span>
            )}
            {updating && (
              <span className="tree-item-server-offline-word" aria-hidden="true">Updating</span>
            )}
          </span>
          {header.hasUpdate && !updating && (
            <span className="tree-item-server-update-icon" aria-hidden="true"
              title={`Update available: ${header.updateVersion || 'yes'}`}>
              <ArrowDownload16Regular style={{ fontSize: '16px' }} />
            </span>
          )}
          <span className="tree-item-server-icon">
            {serverIcon}
          </span>
        </div>
        {serverDetailsId && (
          <span id={serverDetailsId} style={{ display: 'none' }}>
            {serverDetails}
          </span>
        )}
      </TreeItemLayout>
    )

    return (
      <TreeItem
        key={header.id}
        // A server with nothing under it is not expandable (Brett, 2026-11-19: it
        // said "expanded" with nothing there). It becomes a branch once it has rows.
        itemType={sessions.length ? 'branch' : 'leaf'}
        value={header.id}
        // Set here, not in the Tree's openItems: a row arriving open is drawn
        // open in its first render, so the rows below it never jump.
        open={openServers.has(header.id)}
        aria-label={ariaLabel}
        aria-describedby={serverDetailsId}
        className={`tree-item tree-item-server${isOffline ? ' tree-item-server-offline' : ''}`}
        data-rail-header=""
        // Keep focusedId in sync when a server header is focused too, so no stale leaf
        // retains the tabIndex=0 roving tab-stop while focus is on a branch row.
        onFocus={(e) => { setFocusedId(header.id); showRowTooltip(header.id)(e) }}
        onBlur={hideRowTooltip(header.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onContextMenu?.(header.id, headerMenuPoint(e))
        }}
      >
        {rowTooltip(header.id, tooltipContent, headerContent)}
        {sessions.length > 0 && (
          <Tree>
            {sessions.map(({ item, index }) => renderLeafItem(item, index))}
          </Tree>
        )}
      </TreeItem>
    )
  }

  // The Active sessions header and the running sessions under it (ACTIVE_ID).
  const renderActiveSection = (sessions) => (
    <TreeItem
      key={ACTIVE_ID}
      itemType={sessions.length ? 'branch' : 'leaf'}   // nothing running: nothing to expand
      value={ACTIVE_ID}
      aria-label={`Active sessions, ${sessions.length} session${sessions.length !== 1 ? 's' : ''}`}
      className="tree-item tree-item-server tree-item-active-header"
      data-rail-header=""
      onFocus={() => setFocusedId(ACTIVE_ID)}
      // Its menu: how the sessions under it are ordered (ActiveSessionsMenu).
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onContextMenu?.(ACTIVE_ID, headerMenuPoint(e))
      }}
    >
      <TreeItemLayout className="tree-item-layout tree-item-server-header">
        <div className="tree-item-server-content">
          <span className="tree-item-server-label">Active sessions</span>
        </div>
      </TreeItemLayout>
      {sessions.length > 0 && (
        <Tree>
          {sessions.map(({ item, index }) => renderLeafItem(item, index))}
        </Tree>
      )}
    </TreeItem>
  )

  // Organize items: standalone leaves at top, then server groups as branch items
  // Two-pass approach: first collect server groups, then render in correct order
  // Peek pattern: if an item is peeked and its server is collapsed, render it separately
  // Search mode: when filteredItems is not null, render a flat list of matching sessions only
  const renderItems = () => {
    // Search mode with active query: flat list of matching sessions (no server groups)
    if (isSearchActive && filteredItems) {
      return filteredItems.map((item) => {
        const originalIndex = items.indexOf(item)
        return renderLeafItem(item, originalIndex)
      })
    }

    const result = []

    // First pass: identify server groups and their sessions
    const serverGroups = new Map() // serverId -> { header, sessions: [] }
    const pinnedItems = [] // The pinned sessions (#169)
    const standaloneItems = [] // Items with no parentId: the running sessions

    items.forEach((item, index) => {
      if (item.parent_id && leadIds.has(item.parent_id)) return
      if (item.pinned) {
        pinnedItems.push({ item, index })
      } else if (item.type === 'server-header') {
        serverGroups.set(item.id, { header: item, sessions: [], headerIndex: index })
      } else if (item.parent_id && serverGroups.has(item.parent_id)) {
        // This item belongs to a server group
        serverGroups.get(item.parent_id).sessions.push({ item, index })
      } else {
        // Standalone item (no parent or parent not found)
        standaloneItems.push({ item, index })
      }
    })

    // A PEEKED GROUP KEEPS ITS DEPTH. A peeked row is drawn at the top of the tree, under its closed
    // section; a group's lead brought its members with it, so the lead said
    // level 1 and its members level 2 - not 2 and 3, as in their section. A
    // peeked group says the levels it has in its section.
    const GROUP_PEEK_LEVEL = 2
    // A row on its own says its section's level too (rc16 item 9): at level 1 it read as in no section at all.
    const renderPeeked = ({ item, index }) => renderLeafItem(item, index, undefined, GROUP_PEEK_LEVEL)

    // Second pass: render in correct order
    // The pinned sessions first, in no section, above the Active sessions heading.
    pinnedItems.forEach(({ item, index }) => result.push(renderLeafItem(item, index)))
    // Then the running sessions. The "Active sessions" header around
    // them is optional (Settings > Appearance; services/railPrefs.js, off by
    // default, Brett 2026-11-20): without it they sit at the top level, in the
    // same order (newest reply or name).
    if (showActive) result.push(renderActiveSection(standaloneItems))
    else standaloneItems.forEach(({ item, index }) => result.push(renderLeafItem(item, index)))
    if (peekedItem && peekedItem.serverId === ACTIVE_ID && !activeOpen) {
      const peeked = standaloneItems.find(s => s.item.id === peekedItem.id)
      if (peeked) result.push(renderPeeked(peeked))
    }

    // Then server groups as proper branch items with nested subtrees
    // Fluent UI handles expand/collapse, aria-expanded, Left/Right arrow keys
    serverGroups.forEach(({ header, sessions }) => {
      result.push(renderServerGroup(header, sessions))

      // Peek pattern: if this server is collapsed and has a peeked item, render it separately
      // This shows only the stopped session without expanding the entire branch
      if (peekedItem && peekedItem.serverId === header.id && !openServers.has(header.id)) {
        const peekedSession = sessions.find(s => s.item.id === peekedItem.id)
        if (peekedSession) {
          result.push(renderPeeked(peekedSession))
        }
      }
    })

    return result
  }

  // FOCUS ANYWHERE OUTSIDE THE RAIL CLOSES ITS TOOLTIP.
  // The rail's blur below misses a focused row that is REMOVED (the list is
  // rebuilt as the search clears): a removed element never fires blur, so the
  // rebuilt row showed the tooltip again. focusin on the document fires for
  // wherever focus lands, whatever happened to where it was.
  useEffect(() => {
    const onFocusIn = (e) => {
      if (treeRef.current && !treeRef.current.contains(e.target)) setTooltipVisibleForItem(null)
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [])

  // A MENU OPENED FROM A FILTERED RAIL KEEPS THE FILTER (Brett, 2026-11-07:
  // the list "opens up and is confusing"). Opening a row's menu - right-click,
  // or Shift+F10 from the filter box - moves focus into the menu, which used to
  // count as leaving the rail and cleared the filter, so the whole list came
  // back under the open menu. Now the filter stays while the menu is open; when
  // the menu closes, focus goes back to the filter box - unless the chosen action
  // took focus somewhere else, which ends the filter as leaving the rail does.
  useEffect(() => {
    if (!isSearchActive) { searchMenuRef.current = false; return undefined }
    const onFocusIn = (e) => {
      if (!searchMenuRef.current) return
      const t = e.target
      if (t?.closest?.('[role="menu"]')) return            // still in the menu
      searchMenuRef.current = false
      const inRail = treeRef.current?.contains(t)
      if (inRail || t === document.body) {
        if (t !== searchInputRef.current) requestAnimationFrame(() => searchInputRef.current?.focus())
      } else {
        clearSearch()                                       // the action took you elsewhere
      }
    }
    document.addEventListener('focusin', onFocusIn)
    return () => document.removeEventListener('focusin', onFocusIn)
  }, [isSearchActive, clearSearch, searchInputRef])

  // Focus leaving the sidebar entirely (relatedTarget is the element receiving
  // focus; if it's outside our container — or null — focus has left the rail).
  const handleContainerBlur = useCallback((e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return // focus stayed inside the rail
    // Into a menu opened from the filtered rail: the filter stays (see above).
    if (searchMenuRef.current && e.relatedTarget?.closest?.('[role="menu"]')) { setTooltipVisibleForItem(null); return }
    // Requirement (2026-07-20): a Fluent tooltip must NEVER linger once focus
    // leaves the left rail — clear it here regardless of any per-item blur race
    // (reorder, programmatic focus move, click-away). This is the single
    // authoritative "rail lost focus" signal.
    setTooltipVisibleForItem(null)
    // Also clear the search filter (ESC-from-session bug: a filtered-out item
    // can't receive focus because it's not in the DOM).
    if (isSearchActive) clearSearch()
  }, [isSearchActive, clearSearch])

  return (
    // THE RAIL NEVER SCROLLS SIDEWAYS (Brett, 2026-11-07: with the rail narrow, opening
    // or closing a group shifted every row left and a sideways scrollbar appeared).
    // A row or tooltip wider than the rail made it scrollable, and focus or
    // scrollIntoView then moved it to show the wide part. Rows truncate instead; any
    // sideways push, from anywhere, is put straight back.
    <div className="tree-view-container" ref={treeRef} onKeyDown={handleContainerKeyDown} onKeyDownCapture={handleContainerKeyDownCapture} onBlur={handleContainerBlur}
      onScroll={(e) => { if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0; holdAnchor() }}>
      {/* Search input - visible only when search is active */}
      {isSearchActive && (
        <div className="tree-search-container">
          {/* Fluent's Input. Its native props - role, aria-*, onKeyDown,
              autoFocus - and its ref go to the <input> itself, so the combobox
              and active-descendant behaviour is unchanged. */}
          <Input
            ref={searchInputRef}
            type="text"
            role="combobox"
            aria-label="Filter sessions"
            aria-expanded={true}
            aria-controls="session-tree"
            aria-activedescendant={highlightedId ? `treeitem-${highlightedId}` : undefined}
            className="tree-search-input"
            value={searchQuery}
            onChange={(e, data) => updateQuery(data.value)}
            onKeyDown={handleSearchKeyDown}
            autoFocus
          />
        </div>
      )}
      <Tree
        id="session-tree"
        aria-label="Chats"
        className="tree-view"
        openItems={[...(activeOpen ? [ACTIVE_ID] : []), ...[...openGroups].filter(id => leadIds.has(id))]}
        onOpenChange={handleOpenChange}
      >
        {renderItems()}
      </Tree>
      {isSearchActive && filteredItems && filteredItems.length === 0 && (
        <div className="tree-search-no-results">
          No results for &ldquo;{searchQuery}&rdquo;
        </div>
      )}
      {/* Search announcements use the global #sr-announcements live region
          (same mechanism as the session view) so screen readers actually hear them */}
    </div>
  )
})

TreeView.displayName = 'TreeView'

export default TreeView
