// frontend/src/services/serviceWorker.js
//
// THE SERVICE WORKER, AND A NEW APP TAKING OVER (Brett via the admin agent,
// 2026-10-31: a hard reload did not reliably give the latest app after a
// server update). public/sw.js now activates a new version at once and claims
// every open tab. When that happens on a page that was already run by an older
// worker, this page is still the old app:
//   - not touched yet (no key, no click) - the takeover follows the reload that
//     brought the new worker in, so the page reloads once, by itself, and one
//     reload is enough;
//   - already in use - it is never reloaded under you; it says the new version
//     is ready, and the next reload brings it.
// The first worker on a fresh page changes nothing: the page is already new.

import { announce } from './liveRegion'
import { noteUpdateReload } from './pageLoad.js'

/**
 * Register public/sw.js and handle a newer worker taking over.
 * @param {object} [o] - injectable for tests
 */
export function registerServiceWorker({
  sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined,
  win = typeof window !== 'undefined' ? window : undefined,
  say = (text) => announce(text),
  reload = () => window.location.reload()
} = {}) {
  if (!sw || !win) return false
  let touched = false
  const touch = () => { touched = true }
  // A screen reader activating a control sends a click with no keydown or
  // pointerdown, so any of these means the page is in use.
  for (const type of ['keydown', 'pointerdown', 'click', 'focusin', 'input']) win.addEventListener(type, touch, { capture: true, once: true })
  const hadController = !!sw.controller
  let handled = false
  sw.addEventListener('controllerchange', () => {
    if (!hadController || handled) return
    handled = true
    if (!touched) { noteUpdateReload(); reload(); return }
    say('A new version of the Clarity app is ready. Reload the page to use it.')
  })
  const register = () => sw.register('sw.js').catch((e) => console.log('Service Worker registration failed:', e))
  if (win.document?.readyState === 'complete') register()
  else win.addEventListener('load', register, { once: true })
  return true
}
