// frontend/src/services/pageLoad.js
//
// WHY THIS PAGE LOADED, IN ITS SERVER'S LOG (issue #202): one
// "[CLIENT] page-load {...}" line for each load, so that a page the browser threw
// away to save memory can be told from a reload. Nothing is said or shown.
// How to read the line: docs/TROUBLESHOOTING.md, "Why a page loaded".
//
// THE PAGE BEFORE leaves a note in this tab's own storage each time it is hidden,
// frozen or left, for the browser gives no sign when it throws a page away. The next
// page in the tab reads it, once. Looked at again, the page takes its note back:
// from then on it would no longer be true.
//
// SENT when this page's own server has answered and takes this browser
// (contexts/ServerContext.jsx): before that, a locked server would refuse it.

import { getApiBase } from '../config/api.js'
import { postClientLog } from '../utils/speechTrace.js'

const NOTE = 'clarity_page_before'

let line = null         // this load's line, until it is sent
let mayWrite = false
let forUpdate = false   // this page is about to load itself anew, after an update
let left = false        // the page has been left: its note is final
let writeNote = () => {}

function takeNote() {
  try {
    const note = JSON.parse(sessionStorage.getItem(NOTE))
    sessionStorage.removeItem(NOTE)
    return note
  } catch { return null }
}

const seconds = (ms) => Math.round(ms / 1000)

/** Once, as the page starts (main.jsx). The options are for tests. */
export function watchPageLoad({
  win = window,
  doc = document,
  navigation = performance.getEntriesByType?.('navigation')[0]?.type,
  memory = () => performance.memory?.usedJSHeapSize,   // Edge and Chrome only
  now = Date.now
} = {}) {
  mayWrite = false
  forUpdate = false
  left = false
  const opened = now()
  const before = takeNote()
  line = {
    at: new Date(opened).toISOString(),
    reason: doc.wasDiscarded ? 'discarded' : before?.for_update ? 'update' : navigation === 'reload' ? 'reload' : 'plain',
    navigation,
    ...(before ? {
      before: {
        open_seconds: seconds(before.noted - before.opened),
        hidden: before.hidden,
        js_memory_mb: before.js_memory_mb,
        noted_seconds_ago: seconds(opened - before.noted)
      }
    } : {})
  }

  writeNote = () => {
    if (left) return
    const bytes = memory()
    try {
      sessionStorage.setItem(NOTE, JSON.stringify({
        opened, noted: now(), hidden: doc.hidden, for_update: forUpdate,
        js_memory_mb: bytes ? Math.round(bytes / 1048576) : undefined
      }))
    } catch { /* no storage: the next line says nothing of this page */ }
  }

  // Leaving a page hides it too, after 'pagehide': that is not "hidden at the end".
  const onVisibility = () => {
    if (left) return
    if (doc.hidden) writeNote()
    else takeNote()
  }
  doc.addEventListener('visibilitychange', onVisibility)
  win.addEventListener('pagehide', () => { writeNote(); left = true })
  // Also a page that loads hidden, and one the browser kept whole and shows again.
  win.addEventListener('pageshow', () => { left = false; onVisibility() })

  // FROZEN AND WOKEN with no load (Page Lifecycle).
  let frozen = null
  doc.addEventListener('freeze', () => { frozen = now(); writeNote() })
  doc.addEventListener('resume', () => {
    if (mayWrite && frozen !== null) send('page-woken', { at: new Date(now()).toISOString(), frozen_seconds: seconds(now() - frozen) })
    frozen = null
  })
}

const send = (tag, data) => postClientLog(tag, data, { to: getApiBase() })

/** This page's own server takes this browser. Every health check says so; the line goes once. */
export function pageMayWrite() {
  mayWrite = true
  if (!line) return
  send('page-load', line)
  line = null
}

/** Called right before the page loads itself anew after an update. */
export function noteUpdateReload() {
  if (left) return   // the person's own reload or leaving: hiding the page woke the one that waited
  forUpdate = true
  writeNote()
}
