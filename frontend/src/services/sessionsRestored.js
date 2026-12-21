// frontend/src/services/sessionsRestored.js
//
// WHAT TO SAY WHEN A SERVER COMES BACK AND RESUMES ITS SESSIONS. The
// server resumes what was running before it stopped and sends
// 'sessions-restored'; this is the one sentence it becomes, and when to say it.
// The sessions themselves reach the session list the usual way.

import { isSaid } from './accessibilityPrefs.js'

const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)
const hhmm = (at) => {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
}

/** e.g. "server-a is back (restarted at 10:49): 2 sessions resumed, SongSketch and Garden App." */
// `resumed` false (the "sessions resumed" switch off): only what could not
// resume is said - a failure is always said.
export function sessionsRestoredWords({ server_name, server_started_at, restored = [], failed = [] } = {}, { resumed = true } = {}) {
  const time = server_started_at ? hhmm(server_started_at) : null
  const server = `${server_name || 'The server'} is back${time ? ` (restarted at ${time})` : ''}`
  const parts = []
  const saidResumed = resumed && restored.length > 0
  if (saidResumed) {
    parts.push(`${server}: ${restored.length} session${restored.length === 1 ? '' : 's'} resumed, ${list(restored.map(r => r.name))}.`)
  }
  if (failed.length) {
    parts.push(`${saidResumed ? '' : `${server}. `}Could not resume ${list(failed.map(f => `${f.name} (${f.error})`))}.`)
  }
  return parts.join(' ')
}

// A restart this recent is news even to a page that did not see it happen.
const RECENT_RESTART_MS = 15 * 60 * 1000

/**
 * When to say it: once per server restart, in this browser - even when the page
 * reloaded during it (an update does; Brett, 2026-10-24: "after the restart I
 * don't see any of the messages", and no notice either). The browser remembers
 * the last restart it has said (storageKey), so another tab or a later reload
 * stays quiet. Said by a page that saw the server go, or when the restart is
 * recent (RECENT_RESTART_MS) - a page opened long afterwards is not told old
 * news. The server sends the notice to every client connected when its
 * sessions come back, and again to each that connects later.
 * @param {(words: string) => void} say
 * @param {string} storageKey - per server
 */
export function restoreNoticeListener(say, storageKey) {
  let sawServerGo = false
  return {
    disconnected: () => { sawServerGo = true },
    restored: (data = {}) => {
      const start = data.server_started_at
      if (!start) return
      let said = null
      try { said = localStorage.getItem(storageKey) } catch { /* no storage */ }
      if (said === start) return
      try { localStorage.setItem(storageKey, start) } catch { /* no storage */ }
      const recent = Date.now() - Date.parse(start) < RECENT_RESTART_MS
      if (!sawServerGo && !recent) return
      const words = sessionsRestoredWords(data, { resumed: isSaid('sessions_resumed') })
      if (words) say(words)
    }
  }
}
