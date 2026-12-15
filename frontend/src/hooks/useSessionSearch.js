import { useState, useRef, useCallback, useMemo, useEffect } from 'react'
import { fuzzyMatchSession } from '../utils/fuzzyMatch.js'
import { announce as announceToLiveRegion } from '../services/liveRegion'

/**
 * useSessionSearch - manages type-ahead search/filter state for the TreeView.
 *
 * Accessibility considerations:
 * - announcementText updates ONLY when the visible count changes (avoids
 *   duplicate live-region announcements on every keystroke that produces
 *   the same count).
 * - clearAnnouncement provides a one-shot "Search cleared" message.
 * - preSearchItemRef remembers where focus was before search started so ESC
 *   can restore it.
 *
 * @param {Array} items - Full list of tree items (includes server-headers).
 * @returns {Object} Search state and control functions.
 */
export function useSessionSearch(items) {
  const [searchQuery, setSearchQuery] = useState('')
  const [isSearchActive, setIsSearchActive] = useState(false)
  const [highlightedId, setHighlightedId] = useState(null)

  // Item that was focused/selected before search started, for ESC restoration
  const preSearchItemRef = useRef(null)
  // Previous count so we only announce when it changes
  const prevCountRef = useRef(null)
  // Ref for the search input element (attached in TreeView)
  const searchInputRef = useRef(null)

  // Leaf items (everything except server-headers)
  const leafItems = useMemo(
    () => items.filter(item => item.type !== 'server-header'),
    [items]
  )

  // Filtered items: null means "show the full tree" (no query or search inactive)
  const filteredItems = useMemo(() => {
    if (!isSearchActive || !searchQuery) {
      return null
    }

    const results = []
    for (const item of leafItems) {
      const match = fuzzyMatchSession(searchQuery, {
        label: item.label,
        working_dir: item.working_dir
      })
      if (match) {
        results.push({ item, ...match })
      }
    }

    // Higher score first
    results.sort((a, b) => b.score - a.score)
    return results.map(r => r.item)
  }, [leafItems, searchQuery, isSearchActive])

  // Write search count directly to the live region when it changes.
  // Using useEffect + direct DOM write avoids React re-render races that
  // can stomp the rAF-based clear/set pattern in TreeView's effect.
  useEffect(() => {
    if (!isSearchActive) {
      prevCountRef.current = null
      return
    }

    const count = filteredItems ? filteredItems.length : leafItems.length
    if (prevCountRef.current === count) return
    prevCountRef.current = count

    const text = count === 0 ? 'No results' : `${count} result${count !== 1 ? 's' : ''}`
    announceToLiveRegion(text)
  }, [filteredItems, isSearchActive, leafItems.length])

  // Auto-highlight: only reset to first item when the current highlight
  // is no longer in the filtered list (e.g. query changed and removed it).
  // Do NOT reset when items update from external status changes — that
  // would steal the user's arrow-key position.
  useEffect(() => {
    if (!isSearchActive || !filteredItems) return
    if (filteredItems.length === 0) {
      setHighlightedId(null)
      return
    }
    // If current highlight is still in the results, keep it
    if (highlightedId && filteredItems.some(i => i.id === highlightedId)) return
    // Otherwise (first search, or highlighted item was filtered out), go to first
    setHighlightedId(filteredItems[0].id)
  }, [filteredItems, isSearchActive])

  // Announce helper — writes directly to the live region
  const announce = useCallback((text) => {
    announceToLiveRegion(text)
  }, [])

  // Open the search overlay and seed it with the first typed character
  const activateSearch = useCallback((initialChar, currentSelectedId) => {
    preSearchItemRef.current = currentSelectedId
    prevCountRef.current = null
    setIsSearchActive(true)
    setSearchQuery(initialChar)
  }, [])

  // Close search and return the pre-search item id (for focus restoration)
  const clearSearch = useCallback(() => {
    const totalSessions = items.filter(i => i.type !== 'server-header').length
    announce(
      `Search cleared, showing all ${totalSessions} session${totalSessions !== 1 ? 's' : ''}`
    )
    setIsSearchActive(false)
    setSearchQuery('')
    setHighlightedId(null)
    prevCountRef.current = null
    return preSearchItemRef.current
  }, [items, announce])

  // Update the query text (used by onChange on the input)
  const updateQuery = useCallback((newQuery) => {
    setSearchQuery(newQuery)
  }, [])

  return {
    searchQuery,
    isSearchActive,
    highlightedId,
    setHighlightedId,
    filteredItems,
    leafItems,
    activateSearch,
    clearSearch,
    updateQuery,
    searchInputRef,
    preSearchItemRef
  }
}
