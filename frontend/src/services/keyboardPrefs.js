// frontend/src/services/keyboardPrefs.js
//
// KEYBOARD CHOICES, saved for this browser. One so far:
// how the Up arrow leaves the prompt box for the message list.
//
//   empty  - one Up leaves, only when nothing is typed (default)
//   never  - Up never leaves; Tab or Shift+Tab does
//   double - with text, two quick taps of Up at its very start leave;
//            with nothing typed, one Up does
//
// Read at the moment of the key press (getKeyboardPrefs), so a change applies
// at once, in every open session, without re-rendering the editor.

import { useSyncExternalStore } from 'react'

const STORAGE = 'clarity_keyboard'
const CHANGED = 'clarity-keyboard-changed'

export const UP_FROM_PROMPT = [
  { id: 'empty', name: 'Only when the prompt box is empty' },
  { id: 'never', name: 'Never' },
  { id: 'double', name: 'Double tap when there is text' }
]

export const KEYBOARD_DEFAULTS = { up_from_prompt: 'empty' }

function normalise(p) {
  return {
    up_from_prompt: UP_FROM_PROMPT.some(o => o.id === p?.up_from_prompt) ? p.up_from_prompt : KEYBOARD_DEFAULTS.up_from_prompt
  }
}

function read() {
  try { return normalise(JSON.parse(localStorage.getItem(STORAGE) || '{}')) } catch { return { ...KEYBOARD_DEFAULTS } }
}
let current = read()

export function getKeyboardPrefs() { return current }

export function setKeyboardPrefs(patch) {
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

/** React: the current keyboard choices, re-rendering on any change (this tab or another). */
export function useKeyboardPrefs() {
  return useSyncExternalStore(subscribe, getKeyboardPrefs, getKeyboardPrefs)
}
