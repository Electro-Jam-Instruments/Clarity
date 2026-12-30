// frontend/src/services/accessibilityPrefs.js
//
// WHAT IS SAID, CHOSEN FOR THIS BROWSER (Brett, 2026-12-21): one switch for
// each kind of notice about servers, sessions and startup. Errors and failures
// have no switch: they are always said. "Still waiting" and what programs and
// agents do to sessions start off; the rest start on.
//
// Read at the moment a notice would be said (isSaid), so a change applies at
// once, in every open session.

import { useSyncExternalStore } from 'react'

const STORAGE = 'clarity_accessibility'
const CHANGED = 'clarity-accessibility-changed'

/** The switches, in the order the Accessibility page shows them. */
export const NOTICES = [
  { id: 'still_waiting', on: false, name: 'Say when a server is slow to answer', hint: '"Still waiting for home-server", when an answer takes more than 8 seconds.' },
  { id: 'server_offline', on: true, name: 'Say when a server goes offline', hint: '"home-server went offline".' },
  { id: 'server_back', on: true, name: 'Say when a server connects again', hint: '"home-server connected again".' },
  { id: 'server_unreachable', on: true, name: "Say when a server can't be reached", hint: '"home-server can\'t be reached. Connect from its menu to try again."' },
  { id: 'server_new_address', on: true, name: 'Say when a server answers at a new address', hint: '"home-server answers at a new address now; using that address".' },
  { id: 'server_updates', on: true, name: 'Say how server updates go', hint: 'Each step of an update, and "home-server updated". A failed update is always said.' },
  { id: 'session_connection', on: true, name: 'Say when your session loses its server during a reply', hint: '"Lost home-server, reconnecting." and "Reconnected to home-server." Only the session you are in.' },
  { id: 'project_free', on: true, name: 'Say when a project in use elsewhere is free', hint: '"notes is free now. You can start it here."' },
  { id: 'sessions_resumed', on: true, name: 'Say which sessions resumed at startup', hint: '"home-server is back: 2 sessions resumed". A session that could not resume is always said.' },
  { id: 'program_actions', on: false, name: 'Say when a program or agent acts on a session', hint: '"home-server: night-runner typed into recipe-book." A project deleted with its folder is always said.' }
]

const DEFAULTS = Object.fromEntries(NOTICES.map(n => [n.id, n.on]))

function normalise(p) {
  return Object.fromEntries(NOTICES.map(n => [n.id, typeof p?.[n.id] === 'boolean' ? p[n.id] : n.on]))
}

function read() {
  try { return normalise(JSON.parse(localStorage.getItem(STORAGE) || '{}')) } catch { return { ...DEFAULTS } }
}
let current = read()

export function getAccessibilityPrefs() { return current }

/** Whether this kind of notice is said. */
export function isSaid(id) { return current[id] !== false }

export function setAccessibilityPrefs(patch) {
  current = normalise({ ...current, ...patch })
  try { localStorage.setItem(STORAGE, JSON.stringify(current)) } catch { /* quota */ }
  try { window.dispatchEvent(new Event(CHANGED)) } catch { /* no window */ }
}

function subscribe(cb) {
  const on = () => cb()
  const onStorage = (e) => { if (e.key === STORAGE) { current = read(); cb() } }
  window.addEventListener(CHANGED, on)
  window.addEventListener('storage', onStorage)
  return () => { window.removeEventListener(CHANGED, on); window.removeEventListener('storage', onStorage) }
}

/** React: the current choices, re-rendering on any change (this tab or another). */
export function useAccessibilityPrefs() {
  return useSyncExternalStore(subscribe, getAccessibilityPrefs, getAccessibilityPrefs)
}
