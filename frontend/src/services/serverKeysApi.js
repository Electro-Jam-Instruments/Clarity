// frontend/src/services/serverKeysApi.js
//
// A LOCKED server's access-key API (docs/REST-API.md), as the app
// calls it. Nothing here is app-only: these are the same documented requests a
// script on another machine would make. fetch carries this browser's key for
// the server automatically (config/serverKeys.js).

import { getServerKey, isAwaitingCopy, keyAccepted, markRefused, noteAnswer, keyRefusedHere, keySlotReport } from '../config/serverKeys.js'
import { traceKeyRefused } from '../utils/speechTrace.js'
import { fetchFromServer, SERVER_ANSWER_LIMIT_MS } from './socketConnection.js'

async function call(url, method, path, body, send = fetch) {
  try {
    const response = await send(`${url}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) return { ...data, ok: false, status: response.status, error: data.error || `HTTP ${response.status}` }
    return { ...data, ok: true, status: response.status }
  } catch (e) {
    return { ok: false, status: 0, error: e.message || 'Could not reach the server' }
  }
}

// Asked by every health check (keyStatus), so bounded as that check is: given
// up after SERVER_ANSWER_LIMIT_MS while no socket to the server is connected.
export const whoami = (url) => call(url, 'GET', '/api/auth/whoami', undefined,
  (resource, init) => fetchFromServer(url, resource, SERVER_ANSWER_LIMIT_MS, init))

// A LOCKED server (TODO 023, 7.4, 7.7, 7.10): a one-time pairing link, its
// paired devices, removing one, and where it listens.
// `label`: a name for the device the link pairs, given on purpose; without one it is named by its own name.
export const makeLink = (url, { label = null, address }) => call(url, 'POST', '/api/auth/pair', { ...(label ? { label } : {}), address })
export const listDevices = (url) => call(url, 'GET', '/api/auth/keys')
export const removeDevice = (url, key_id) => call(url, 'DELETE', `/api/auth/keys/${encodeURIComponent(key_id)}`)
export const getSecurity = (url) => call(url, 'GET', '/api/security')
export const setListen = (url, listen) => call(url, 'PUT', '/api/security/listen', { listen })
// "Ask to pair" (7.5): an unpaired device asks; a paired one approves or denies.
export const askToPair = (url, { device_id, device_name }) => call(url, 'POST', '/api/auth/pair-requests', { device_id, device_name })
export const approvePairRequest = (url, request_id) => call(url, 'POST', `/api/auth/pair-requests/${encodeURIComponent(request_id)}/approve`)
export const denyPairRequest = (url, request_id) => call(url, 'POST', `/api/auth/pair-requests/${encodeURIComponent(request_id)}/deny`)
// The records and members a server holds (7.8): which member holds which device, and the members this browser's key is kept for.
export const getKeyRecords = (url) => call(url, 'GET', '/api/auth/key-records')
// Joining servers (7.6): on THIS server, join another's set; on the other, a one-time join link.
export const joinServer = (url, body) => call(url, 'POST', '/api/fleet/join', body)
export const cancelJoin = (url) => call(url, 'DELETE', '/api/fleet/join')
export const collectJoinResult = (url, collect_secret) => call(url, 'POST', '/api/fleet/join/result', { collect_secret })
export const makeJoinLink = (url) => call(url, 'POST', '/api/fleet/join-link')

/**
 * A server that refuses this browser: 'rejected' when the key it holds was
 * refused; 'missing' when it holds none - or holds a member's key still
 * awaiting its record's copy (one pairing covers every joined server), which
 * reads "Needs pairing" until the member takes it.
 */
export function refusedKeyStatus(url) {
  return getServerKey(url) && !isAwaitingCopy(url) ? 'rejected' : 'missing'
}

/** The server answers, but will not take this browser: no key, or a key it refuses. */
export function isKeyRefused(key_status) {
  return key_status === 'missing' || key_status === 'rejected'
}

/** What the row's menu and the announcement say about a refusing server, after its name. */
export function needsKeyMessage(key_status) {
  return key_status === 'rejected'
    ? "did not accept this browser's key"
    : 'needs pairing: this browser has no key for it'
}

/**
 * How THIS browser stands with a server: 'none' when it is unlocked (no keys);
 * when locked, 'keyed' (it takes this browser's key) or 'missing'. null if the
 * server could not be asked.
 *
 * A KEY THE SERVER REFUSES IS KEPT: the refusal is noted for this page
 * load (config/serverKeys.js markRefused), and the row reads "Key not accepted"
 * - or "Needs pairing" for a member's key still awaiting its record's copy -
 * until the server takes it. Only the server saying the key was removed drops
 * it.
 *
 * WHO ANSWERS HERE DECIDES WHICH KEY GOES (rc25 Pass A). `answered_as`, the id
 * /health gave here, makes this address that server's (noteAnswer). A key sent
 * and refused ("a key this locked server does not hold") is passed over at this
 * address for this load, and the key of another slot that claims it is tried -
 * each once (keyRefusedHere); the one taken says who answered (whoami's
 * server_id), and the address is that server's from then on.
 */
const MAX_SLOT_TRIES = 4   // each slot claiming the address is tried at most once a load; this bounds a damaged store

export async function keyStatus(url, locked, answered_as = null, { onOther = null } = {}) {
  if (!locked) return 'none'
  if (answered_as) noteAnswer(url, answered_as)
  for (let tries = 0; ; tries++) {
    const sent = getServerKey(url)?.key || null
    const me = await whoami(url)
    if (me.ok) {
      keyAccepted(url, me.key_id || null, me.server_id || null)
      return 'keyed'
    }
    // MEANT FOR ANOTHER SERVER (clarity-server lib/meantFor.js): the server
    // there says who it is - a locked server's public /health does not. Told to
    // the caller, which decides what that address is for its member.
    if (me.status === 421 && me.server_id) { onOther?.(me.server_id); return null }
    if (me.status !== 401) return null
    traceKeyRefused(url, { answered_as, ...keySlotReport(url) })
    if (sent && tries < MAX_SLOT_TRIES && keyRefusedHere(url)) continue
    if (sent && !isAwaitingCopy(url)) markRefused(url)
    return refusedKeyStatus(url)
  }
}

// CLARITY TO CLARITY CONTROL on a locked server (TODO 023, 4.5, 7.10).
export const getSessionControl = (url) => call(url, 'GET', '/api/security/session-control')
export const setSessionControl = (url, on) => call(url, 'PUT', '/api/security/session-control', { session_control: on === true })
