/**
 * speechTrace - record what this page speaks, in the serving server's log.
 *
 * WHY (Brett, 2026-11-18: "can we track what the voice is reading out?"): what
 * a page says happens in the user's browser, on another machine, through a
 * screen reader or the Kokoro voice. Neither can be watched from here, and a
 * console is no place to ask a screen-reader user to look. So each line the
 * page hands to the screen reader (liveRegion.js) or to the voice
 * (TTSManager.js) is posted to /api/client-log, where it lands in the server's
 * log as "[CLIENT] speech:<via> {...}" and can be read back afterwards.
 *
 * ON ONLY WHERE THE SERVER SAYS SO: a dev or test server marks its page
 * (lib/frontendStatic.js, <meta name="clarity-speech-trace">). Production never
 * does, so what a user hears there is not written anywhere.
 *
 * Fire-and-forget: a diagnostic that makes its caller wait, or throw, changes
 * the behaviour it is observing.
 */

const ENABLED = typeof document !== 'undefined' &&
  document.querySelector('meta[name="clarity-speech-trace"]')?.getAttribute('content') === 'on'

/**
 * ONE LINE TO A SERVER'S LOG, "[CLIENT] <tag> {...}" (routes/clientLog.js) - the
 * one poster every trace here uses. Fire-and-forget. `to`: the server to post
 * to (its address); this page's own server by default. The caller decides
 * whether it may post at all (ENABLED, or the server-list lines that are on
 * everywhere: services/serverView.js).
 */
export function postClientLog(tag, data, { to = '' } = {}) {
  try {
    fetch(`${to}/api/client-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({ tag, data })
    }).catch(() => {})
  } catch { /* a diagnostic never breaks the page */ }
}

/**
 * @param {'screen-reader'|'voice'} via - which output it was handed to
 * @param {string} text - the text as spoken (after markdown stripping)
 * @param {Object} [extra] - e.g. { assertive, session_id }
 */
export function traceSpeech(via, text, extra = {}) {
  if (!ENABLED || !text) return
  postClientLog(`speech:${via}`, { at: new Date().toISOString(), text: String(text).slice(0, 500), ...extra })
}

/**
 * ERRORS TOO (Brett, 2026-11-20: "you should log these errors so you can pick
 * them up"). On a page marked for tracing, every logger.error - the Kokoro
 * voice's failures among them - and every uncaught error or rejected promise
 * is posted to the same server log, as "[CLIENT] error {...}".
 * @param {string} where - what failed (a logger category and subblock, or "uncaught")
 * @param {string} message
 * @param {*} [detail]
 */
export function traceError(where, message, detail) {
  if (!ENABLED) return
  const text = (v) => (v instanceof Error ? `${v.name}: ${v.message}${v.stack ? `\n${v.stack.split('\n').slice(0, 4).join('\n')}` : ''}` : typeof v === 'string' ? v : (() => { try { return JSON.stringify(v) } catch { return String(v) } })())
  postClientLog('error', { at: new Date().toISOString(), where, message: String(message).slice(0, 300), detail: detail === undefined ? undefined : text(detail).slice(0, 1200), page: location.pathname })
}

/**
 * A SERVER REFUSED THIS PAGE'S REQUEST (rc24 on real machines, 2026-12-04: two
 * pages read "Needs pairing" for a member that holds their keys, and nothing
 * said what the page held or sent). One "[CLIENT] key-refused {...}" line per
 * thing held: the member's address, and config/serverKeys.js keySlotReport -
 * the slot, whether a key went, its name, mark, marks and addresses - with the
 * key's id when it is this page's own key (asked of this page's server). Never
 * a key.
 * @param {string} member - the address that refused
 * @param {object} report - keySlotReport(member), and answered_as
 */
const refusalsTraced = new Set()
export function traceKeyRefused(member, report) {
  if (!ENABLED) return
  const seen = JSON.stringify({ member, ...report })
  if (refusalsTraced.has(seen)) return
  refusalsTraced.add(seen)
  ;(async () => {
    let key_id = null
    if (report.same_as_own_key) {
      const r = await fetch('/api/auth/whoami')
      if (r.ok) key_id = (await r.json()).key_id || null
    }
    postClientLog('key-refused', { at: new Date().toISOString(), member, page: location.origin, key_id, ...report })
  })().catch(() => {})
}

/** Wire it up once, at start-up: the logger's errors, and anything uncaught. */
export function installErrorTrace(logger) {
  if (!ENABLED || typeof window === 'undefined') return
  logger.errorSink = ({ category, subblock, message, args }) => traceError(`${category} ${subblock}`, message, args.length ? (args.length === 1 ? args[0] : args) : undefined)
  window.addEventListener('error', (e) => traceError('uncaught', e.message, e.error || `${e.filename}:${e.lineno}`))
  window.addEventListener('unhandledrejection', (e) => traceError('unhandled rejection', e.reason?.message || String(e.reason), e.reason))
}
