// frontend/src/services/pairing.js
//
// PAIRING A DEVICE WITH A LOCKED SERVER (TODO 023). Nobody copies or pastes a
// key. A paired device asks the server for a one-time link; opening it on
// another device exchanges its code for a key of that device's own. What
// travels is the code - single use, short-lived, valid only on the server that
// issued it - never a key.
//
//   <server address>#pair=<base64url of { "server": address, "id": server_id, "code": code }>
//
// IN THE FRAGMENT, NOT THE QUERY (2026-11-13): a browser never sends what
// follows # to a server, so the code stays out of server and proxy logs and out
// of the Referer the page sends. Only this page reads it.
//
// ACROSS ADDRESSES (Brett, 2026-11-04: two machines joined by a Microsoft
// devtunnel). The other machine often reaches the same server at ANOTHER
// address (the tunnel's), and may not be able to open the link's address at
// all. So the link names its server by identity too, the code is redeemed at
// the address THIS browser uses for that server, and the link's text can be
// pasted into Settings > Devices > Paste a pairing link instead of being opened.
//
// The admin agent makes the same link from the vault (POST /api/auth/pair with the
// vault key), so the link format here is the documented one (docs/REST-API.md).

import { getDevice, setServerKey, setMemberKey, nameDeviceOnServerComputer } from '../config/serverKeys.js'
import { fleetServers } from './fleet.js'
import { getApiBase, isServedByServer } from '../config/api.js'

const PARAM = 'pair'

// A CODE IS SPENT THE MOMENT IT IS SENT (rc12): a link is redeemed at
// most once per page. Sending it takes it out of the address bar, and the codes
// this tab has sent are kept for the tab (sessionStorage), so the page never
// offers one again - not on a fragment change, a fresh draw of the gate, or a
// reload that was already under way with the old address (serviceWorker.js
// reloads an untouched page when a new app takes over).
const SPENT = 'clarity_pair_spent'
const spentCodes = () => { try { return JSON.parse(sessionStorage.getItem(SPENT)) || [] } catch { return [] } }
function spend(code) {
  try { sessionStorage.setItem(SPENT, JSON.stringify([...spentCodes(), code])) } catch { /* no storage: the address bar is still cleared */ }
  clearPairingFromUrl()
}

function fromBase64Url(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)))
}

/** A decoded link's { server, id, code }, or null when it is not one. */
function asLink(decoded) {
  if (!decoded || Array.isArray(decoded) || typeof decoded !== 'object') return null
  return typeof decoded.server === 'string' && typeof decoded.code === 'string' ? decoded : null
}

/** The address's fragment as parameters ("#pair=...&x=1"). */
const fragmentParams = (url) => new URLSearchParams(url.hash.replace(/^#/, ''))

/** What follows "pair=" in this page's address, decoded; null when there is none or it is damaged. */
function linkInUrl(href) {
  try {
    const raw = fragmentParams(new URL(href)).get(PARAM)
    return raw ? JSON.parse(fromBase64Url(raw)) : null
  } catch {
    return null
  }
}

/**
 * A LOCKED SERVER'S LINK in this page's address (TODO 023, 5.5): its one
 * { server, id, code }, or null. Opening the page uses nothing: the link page
 * asks first, and only "Pair" redeems it - so a link previewed or opened in
 * another app's own browser is not burned.
 *
 * FOR THE SERVER THAT SERVED THIS PAGE: the page came
 * by the link's own address - or, on the server's own computer, by its
 * redirect to http://localhost:<port> (clarity-server/lib/frontendStatic.js
 * localhostAddressFor). Either way it is the link's server's page, and a page
 * may use only its own server at its own origin (lib/requestGuard.js); so its
 * server is the page's own. A locked server tells an unpaired page no id to
 * compare, so this is how it is known.
 */
export function readLinkFromUrl(href = window.location.href) {
  const link = asLink(linkInUrl(href))
  if (link && spentCodes().includes(link.code)) { clearPairingFromUrl(); return null }
  return link && isServedByServer() ? { ...link, server: getApiBase() } : link
}

/** "3:42 pm": the time a link or a request lasts until, as the screens say it. */
export function clockWords(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase()
}

/**
 * A server's name, as its public /health gives it (a locked server says its
 * name to anyone, D1); the address's host name when it does not answer.
 */
export async function serverNameAt(address) {
  const host = (() => { try { return new URL(address).hostname } catch { return address } })()
  try {
    const r = await fetch(`${address}/health`)
    const data = await r.json()
    return (typeof data?.server_name === 'string' && data.server_name) || host
  } catch {
    return host
  }
}

/**
 * Pasted text that is a pairing link (whole, or just what follows "pair="):
 * its one pair, in a list for redeemPairing; anything else, null.
 */
export function parsePairingText(text) {
  const t = String(text || '').trim()
  if (!t) return null
  const m = t.match(/#(?:[^#]*&)?pair=([A-Za-z0-9_-]+)/)
  try {
    const link = asLink(JSON.parse(fromBase64Url(m ? m[1] : t)))
    return link ? [link] : null
  } catch { return null }
}

/**
 * The address this browser uses for a pair's server: this page's own server at
 * its own origin (readLinkFromUrl); else by identity; else the link's.
 */
function addressFor(pair, servers) {
  if (pair.server === getApiBase()) return pair.server
  const mine = pair.id && servers.find(s => s.server_id === pair.id)
  return mine?.url || pair.server
}

/**
 * THE ONE PLACE A KEY A SERVER JUST GAVE THIS BROWSER IS KEPT (a link redeemed,
 * an "Ask to pair" approved, a join): for that server at `url`, and - one
 * pairing covers every joined server - for each member the answer lists
 * (config/serverKeys.js setMemberKey).
 * @param {string} url
 * @param {{ key_name?: string, key: string, server_id?: string, members?: Array<{ server_id, addresses }> }} answer
 */
export function keepPairedKey(url, { key_name = null, key, server_id = null, members = [] }, { replace = false } = {}) {
  setServerKey(url, { key_name, key, server_id })
  for (const m of members || []) {
    // In place of a key still awaiting its copy; never one the member accepted (H2) - except a JOIN's key
    // (`replace`), which takes the place of this page's key on every member the join lists (identity step 2).
    if (m?.server_id && m.server_id !== server_id) setMemberKey(m.server_id, { key_name, key, addresses: m.addresses }, { issued: true, replace })
  }
}

/** Take the codes out of the address bar and history - they are spent either way. */
export function clearPairingFromUrl() {
  try {
    const u = new URL(window.location.href)
    const params = fragmentParams(u)
    if (!params.has(PARAM)) return
    params.delete(PARAM)
    const rest = params.toString()
    window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}${rest ? `#${rest}` : ''}`)
  } catch { /* nothing to clear */ }
}

const LOOPBACK_PAGE_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Is `url` this page's own server, opened at localhost on its own computer?
 * Only there is "Use this browser" offered - and only there does the server
 * take it (clarity-server/lib/localTrust.js isThisComputerPage).
 */
export function isThisComputerPage(url, location = window.location) {
  try {
    return new URL(url).origin === location.origin && LOOPBACK_PAGE_HOSTS.has(location.hostname)
  } catch { return false }
}

/** Who this device is, pairing with `url`: on that server's own computer, named after it. */
function deviceFor(url, serverName) {
  if (isThisComputerPage(url)) nameDeviceOnServerComputer(serverName)
  return getDevice()
}

/**
 * THIS BROWSER, ON THE SERVER'S OWN COMPUTER: paired by itself on the first
 * visit, or by "Use this browser" after a removal. The key is kept as any
 * pairing's is (keepPairedKey).
 * @param {string} url
 * @param {string} serverName  the server's name, as its page shows it
 * @param {{ first?: boolean }} [opts]  first: the first visit's own pairing, no press - the server
 *   refuses it (reason 'removed') for a browser whose key it removed: that one is asked
 * @returns {Promise<{ ok: true, key_name: string } | { ok: false, error: string, reason: string|null }>}
 */
export async function pairThisBrowser(url, serverName, { first = false } = {}) {
  const { device_id, device_name } = deviceFor(url, serverName)
  try {
    const r = await fetch(`${url}/api/auth/pair/this-browser`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id, device_name, ...(first ? { first: true } : {}) })
    })
    const data = await r.json().catch(() => ({}))
    if (!r.ok || !data.key) return { ok: false, error: data.error || `HTTP ${r.status}`, reason: data.reason || null }
    keepPairedKey(url, data)
    return { ok: true, key_name: data.key_name }
  } catch (e) {
    return { ok: false, error: e.message || 'Could not reach the server' }
  }
}

/**
 * Exchange each code for its server's key and store the keys. A failure carries
 * the server's own words and reason (null when it gave none); status 0: it did
 * not answer. `serverName`: the name of the server the link is for, as the
 * page shows it - the device's name when the page is on that server's computer.
 * @returns {Promise<Array<{ server, ok, key_name?, status?, reason?, error? }>>}
 */
export async function redeemPairing(pairs, { servers = fleetServers(), serverName = null } = {}) {
  const out = []
  for (const pair of pairs) {
    const p = { ...pair, server: addressFor(pair, servers) }
    const { device_id, device_name } = deviceFor(p.server, serverName)
    spend(p.code)
    try {
      const r = await fetch(`${p.server}/api/auth/pair/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: p.code, device_id, device_name })
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok || !data.key) { out.push({ server: p.server, ok: false, status: r.status, reason: data.reason || null, error: data.error || null }); continue }
      keepPairedKey(p.server, data)
      out.push({ server: p.server, ok: true, key_name: data.key_name })
    } catch (e) {
      out.push({ server: p.server, ok: false, status: 0, error: e.message || 'Could not reach the server' })
    }
  }
  return out
}
