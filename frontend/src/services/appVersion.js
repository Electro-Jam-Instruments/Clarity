// frontend/src/services/appVersion.js
//
// THIS MACHINE'S SERVER WAS UPDATED UNDER THE PAGE. When a
// Clarity server serves the app itself, an update replaces the app too - but a
// page already open keeps running the old one. When this machine's server
// answers with a different version than the page was built as, the page says
// so once and reloads itself the next time it is not being looked at (drafts
// survive a reload). Only for a page served by a server: a Vite dev page is
// not tied to one server's version.

import { isServedByServer } from '../config/api.js'
import { noteUpdateReload } from './pageLoad.js'

// eslint-disable-next-line no-undef
export const APP_VERSION = typeof __CLARITY_VERSION__ !== 'undefined' ? __CLARITY_VERSION__ : null

let offered = null

/**
 * This machine's server reported its version.
 * @param {string} version
 * @param {object} [o] - injectable for tests
 */
export function noteOwnServerVersion(version, {
  served = isServedByServer(),
  appVersion = APP_VERSION,
  say = () => {},
  reload = () => window.location.reload(),
  isHidden = () => document.hidden,
  onHidden = (fn) => document.addEventListener('visibilitychange', function once() {
    if (document.hidden) { document.removeEventListener('visibilitychange', once); fn() }
  })
} = {}) {
  if (!served || !appVersion || !version || version === appVersion || offered === version) return false
  offered = version
  const reloadForUpdate = () => { noteUpdateReload(); reload() }
  if (isHidden()) { reloadForUpdate(); return true }
  say(`Clarity on this machine was updated to ${version}. Reload the page to use it - it reloads by itself when you switch away.`)
  onHidden(reloadForUpdate)
  return true
}

/** Tests only. */
export function __resetAppVersionForTests() { offered = null }
