// frontend/src/services/railPrefs.js
//
// THE RAIL'S CHOICES, saved for this browser (Brett, 2026-11-19: "I thought I'd
// like it and I don't, but others may want to keep it"). Set in Settings >
// Appearance; the sort can also be chosen from the Active sessions header's menu.
//
//   show_active  - show the "Active sessions" heading over the running sessions
//                  (default OFF, Brett 2026-11-20). Either way the running
//                  sessions are first in the rail, in active_sort order.
//   active_sort  - how running sessions are ordered: 'newest' reply (default)
//                  or 'name'.
//   pinned       - the sessions pinned to the top of the list, by key, in the
//                  order you gave them (#169).

import { useSyncExternalStore } from 'react'

const STORAGE = 'clarity_rail'
const CHANGED = 'clarity-rail-changed'

export const ACTIVE_SORTS = [
  { id: 'newest', name: 'Newest reply first' },
  { id: 'name', name: 'Alphabetical' }
]

export const RAIL_DEFAULTS = { show_active: false, active_sort: 'newest', pinned: [] }

function normalise(p) {
  return {
    show_active: typeof p?.show_active === 'boolean' ? p.show_active : RAIL_DEFAULTS.show_active,
    active_sort: ACTIVE_SORTS.some(s => s.id === p?.active_sort) ? p.active_sort : RAIL_DEFAULTS.active_sort,
    pinned: Array.isArray(p?.pinned) ? [...new Set(p.pinned.filter(k => k && typeof k === 'string'))] : RAIL_DEFAULTS.pinned
  }
}

function read() {
  try { return normalise(JSON.parse(localStorage.getItem(STORAGE) || '{}')) } catch { return { ...RAIL_DEFAULTS } }
}
let current = read()

export function getRailPrefs() { return current }

export function setRailPrefs(patch) {
  current = normalise({ ...current, ...patch })
  try { localStorage.setItem(STORAGE, JSON.stringify(current)) } catch { /* quota */ }
  try { window.dispatchEvent(new Event(CHANGED)) } catch { /* no window */ }
}

/** Pin a session, after the ones already pinned, or unpin it. */
export function setPinned(key, on) {
  const others = current.pinned.filter(k => k !== key)
  setRailPrefs({ pinned: on ? [...others, key] : others })
}

/**
 * Move a pinned session one place up (-1) or down (1).
 * `shown` is the pinned sessions the list shows now, in order: a pin whose
 * session is not there keeps its place and is stepped over.
 * @returns {{ place: number, of: number } | null} where it is now, or null when it cannot go that way
 */
export function movePinned(key, by, shown) {
  const at = shown.indexOf(key)
  const other = at < 0 ? undefined : shown[at + by]
  if (!other) return null
  setRailPrefs({ pinned: current.pinned.map(k => (k === key ? other : k === other ? key : k)) })
  return { place: at + by + 1, of: shown.length }
}

function subscribe(cb) {
  const on = () => cb()
  const onStorage = (e) => { if (e.key === STORAGE) { current = read(); cb() } }
  window.addEventListener(CHANGED, on)
  window.addEventListener('storage', onStorage)
  return () => { window.removeEventListener(CHANGED, on); window.removeEventListener('storage', onStorage) }
}

/** React: the rail's current choices, re-rendering on any change (this tab or another). */
export function useRailPrefs() {
  return useSyncExternalStore(subscribe, getRailPrefs, getRailPrefs)
}
