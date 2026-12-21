/**
 * THE KOKORO VOICE ADD-ON, FROM THE PAGE'S SIDE.
 *
 * The Kokoro voice is an optional download: its worker carries eSpeak NG
 * (GPL-3.0), so it is never built into the app. A server that has it serves it
 * at /addons/kokoro/ (clarity-server/lib/kokoroAddon.js); the page's own server
 * (config/api.js getApiBase - the one that served it, or the one the GitHub
 * Pages copy is pointed at) is the one asked.
 *
 * This module knows that server's add-on state, from its socket: each server
 * sends 'kokoro-voice-state' as a page connects and at every change, and
 * useServerConnections relays it as the window event 'clarity-kokoro-voice-state'.
 * Nothing polls. Kokoro voices are offered, and used, only while it is installed;
 * otherwise speech uses the Windows voice (TTSManager).
 */

import { getApiBase } from '../../config/api.js'

// unknown until the server says; then installed, downloading, installing,
// failed, absent (can be downloaded) or unavailable (that build has none).
let status = { state: 'unknown', bytes: null, percent: null, message: null }
const listeners = new Set()

export function getKokoroVoiceStatus() { return status }
export function isKokoroInstalled() { return status.state === 'installed' }

/** Subscribe to changes. Returns the unsubscribe function. */
export function onKokoroVoiceChange(cb) {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** A state from a server; only the page's own server's counts. */
export function applyKokoroVoiceState(serverUrl, next) {
  if (!next || typeof next.state !== 'string') return
  if (serverUrl && serverUrl.replace(/\/+$/, '') !== getApiBase()) return
  status = { state: next.state, bytes: next.bytes ?? null, percent: next.percent ?? null, message: next.message ?? null }
  for (const cb of [...listeners]) {
    try { cb(status) } catch { /* one listener failing must not stop the others */ }
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('clarity-kokoro-voice-state', (e) => {
    const { serverUrl, ...next } = e.detail || {}
    applyKokoroVoiceState(serverUrl, next)
  })
}

/**
 * Ask the server to fetch the add-on. Its progress arrives as states.
 * @returns {Promise<void>} rejects with the server's reason when it refuses
 */
export async function installKokoroVoice() {
  const res = await fetch(`${getApiBase()}/api/kokoro-voice/install`, { method: 'POST' })
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.error || body?.message || `the server answered ${res.status}`)
  applyKokoroVoiceState(null, body)
}

/**
 * The Kokoro worker, started from the server's add-on. A worker must come from
 * the page's own origin, and the Pages copy and a dev page are not the server's:
 * so a one-line module started from a Blob imports the add-on's worker from the
 * server (which allows any origin to read it). Its runtime files load beside it.
 */
export function createKokoroWorker() {
  const url = `${getApiBase()}/addons/kokoro/kokoro.worker.js`
  const boot = URL.createObjectURL(new Blob([`import ${JSON.stringify(url)};\n`], { type: 'text/javascript' }))
  return new Worker(boot, { type: 'module' })
}
