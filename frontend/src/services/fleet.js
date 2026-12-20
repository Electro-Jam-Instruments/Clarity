// frontend/src/services/fleet.js
//
// THE SERVER LIST, AS THE APP SEES IT - one entry per server IDENTITY, read
// from the app's own server, which keeps the fleet list and shares it with the
// others (clarity-server/lib/fleet.js; docs/features/017-SERVER_IDENTITY.md).
//
// Each device used to keep its own hand-typed list of addresses, and 0.7.31
// added servers by comparing addresses - so one server listed as server-c.local
// and found as server-c.<tailnet> became two, and every session showed twice.
// Now:
//   - the list comes from the servers; every device shows the same list;
//   - a server is ONE entry with all its addresses under it;
//   - which address to use is chosen here, per device, and is STICKY: the
//     app's own server by the address the page already uses, the others by the
//     address that last worked - changed only when it stops working;
//   - "show in the rail" is this device's own choice, by identity;
//   - the list shown is EVERY reachable server's list combined (2026-10-25):
//     Server-B's server could not exchange lists with the others, and its app
//     showed none of the servers only the others knew;
//   - servers FOUND ON TAILSCALE (2026-10-25) arrive in the list by themselves:
//     each new one is said once, dev and test ones start unchecked, and one
//     you uncheck stays unchecked until you tick it again - nothing here ever
//     ticks it for you. NO KEY IS OFFERED TO ONE (TODO 023, D22): a found or
//     reported server this browser never paired with shows "needs pairing";
//     a key goes only to the addresses this browser knows are its server's
//     (config/serverKeys.js).
//   - a server a PAIRING LINK brings is added and shown, in that one step
//     (addPairedServers, 2026-11-19).

import { getApiBase } from '../config/api.js'
import { getServerKey, waitingKeyOrigins, fileWaitingKey, keyAddresses, noteServerAddresses, originOf, setMeantFor } from '../config/serverKeys.js'
import { announce } from './liveRegion'

const FLEET_CACHE = 'clarity_fleet'            // { server_id, local, servers: [...] } - for an offline start
const ADDRESS_CHOICE = 'clarity_fleet_address' // { [server_id]: url }
const HIDDEN = 'clarity_fleet_hidden'          // [server_id] hidden from the rail on this device, by choice
const QUIET = 'clarity_fleet_quiet'            // [server_id] dev or test servers new to the list: hidden unless this browser is paired with them
const OLD_LIST = 'clarity_servers'             // the old per-browser list, moved over once
const SEEN = 'clarity_fleet_seen'              // [server_id] this device has seen in the list
export const FLEET_CHANGED = 'clarity-fleet-changed'

const read = (k, fallback) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? fallback } catch { return fallback } }
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* quota */ } }
const announceChange = () => { try { window.dispatchEvent(new Event(FLEET_CHANGED)) } catch { /* no window */ } }

/** The app's own server - where the fleet list is read from. */
export function localServerUrl() {
  return getApiBase()
}

export function readFleetCache() {
  return read(FLEET_CACHE, null)
}

/**
 * The list the rest of the app uses: one per server, each with the address
 * chosen for it on this device, whether it is shown, and its identity.
 */
export function fleetServers(cache = readFleetCache()) {
  const local = localServerUrl()
  if (!cache || !Array.isArray(cache.servers) || !cache.servers.length) {
    return [{ url: local, enabled: true, server_id: null, name: null, addresses: [local], self: true, problem: null }]
  }
  const chosen = read(ADDRESS_CHOICE, {})
  const hidden = new Set(read(HIDDEN, []))
  const quietOnes = new Set(read(QUIET, []))
  const problems = cache.problems || {}
  const sameName = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase()
  return cache.servers.map(s => {
    const url = s.self ? local : addressFor(s, chosen[s.server_id])
    // SHOWN unless hidden by choice - or a quiet (dev, test) server new to the
    // list that this browser holds no key for. A member of a set this browser
    // is paired with is shown by default, whenever its key arrives (Part B 6).
    // not_shown: why not, for the page's diagnostics (services/serverView.js).
    const not_shown = replacedBy(s, url, cache.servers, sameName) ? 'replaced'
      : hidden.has(s.server_id) ? 'hidden' : (quietOnes.has(s.server_id) && !keyAddresses(s.server_id).length) ? 'quiet' : null
    // problem: why this machine's server cannot exchange the list with it, if it cannot.
    return { url, enabled: !not_shown, not_shown, server_id: s.server_id, name: s.name, addresses: s.addresses, self: !!s.self,
      role: s.role || null, found: s.found || null, problem: problems[s.server_id] || null, rejoin: s.rejoin === true }
  })
}

/**
 * Which of a server's addresses this device uses: the one it chose, while that
 * is still usable. For a server this browser holds a key for, only an address
 * the key may go to (D22) - else the key would stay home and the server would
 * read "needs pairing" though it is paired.
 *
 * THE ADDRESS IT WAS PAIRED OR JOINED BY COMES FIRST (2026-11-21): a key's
 * addresses are kept in the order they were learnt - where this browser paired,
 * or the name typed at "Join a server" (the member's first recorded address),
 * then what the server states for itself. The list's own order put a number
 * (http://100.x.x.x:3008) ahead of the name the server was joined by.
 */
function addressFor(s, chosen) {
  const keyed = keyAddresses(s.server_id)
  const all = keyed.length ? keyed : s.addresses
  // Never one where ANOTHER server answered on this load, while it has another.
  const theirs = all.filter(a => !takenHere.has(originOf(a)) || takenHere.get(originOf(a)) === s.server_id)
  // EVERY ADDRESS CAN CHANGE: one the list no longer holds for it -
  // dropped from its own statement, or where another server answers - is not
  // kept as the one in use while the list holds another this page may use.
  const listed = theirs.filter(a => (s.addresses || []).includes(a))
  const usable = listed.length ? listed : theirs.length ? theirs : all
  return chosen && usable.includes(chosen) ? chosen : usable[0]
}

/**
 * AN EARLIER INSTALL OF A MACHINE, REPLACED (joingap "reinstalled"). A
 * machine installed again answers at its old addresses under a NEW identity,
 * and lists still carry the earlier one for a while. When the address this page
 * uses for an entry (`url`: addressFor, which passes over addresses others
 * answered at while it has another) last answered as another listed entry of the
 * SAME NAME - the same machine at the same address - the entry is that machine's
 * earlier install: not shown. The machine is the new one, not "a stranger took
 * its address". Another machine there (a DHCP address handed on) is not this:
 * another name, and the entry keeps its row (not answering). Only the address in
 * use: it is asked at every check while the entry is shown, so what answered
 * there last is current - an address the page stopped asking may hold an answer
 * from an install before. Returns the id that replaced it, or null.
 */
function replacedBy(s, url, servers, sameName) {
  if (s.self) return null
  const by = takenHere.get(originOf(url))
  return by && by !== s.server_id && servers.some(e => e.server_id === by && sameName(e.name, s.name)) ? by : null
}

/**
 * WHO ANSWERED LAST AT EACH ADDRESS THIS PAGE ASKED, THIS LOAD: origin ->
 * the id that answered there, whichever member it was asked for. An address is
 * used for a member only while no one else answered there last (addressFor), and
 * the latest answer decides whose it is - so when two entries share an address
 * (an earlier install and its machine's new one), the one that answers keeps it.
 * Never stored: every load proves it again.
 */
const takenHere = new Map()

/** Tests only. */
export function __resetFleetForTests() { takenHere.clear() }

/**
 * The member `server_id` was asked at `url`, and `answered` (an id) answered.
 * Kept as the latest answer there. Another server: the address is set aside for
 * the member on this page, and this page's own server is asked to look at it
 * itself (checkAddress) - its answer, not this page's word, takes it off the
 * member's listing there, and every page of it hears. The member itself: the
 * address is its again.
 */
export function noteAnswerAt(server_id, url, answered) {
  const origin = originOf(url)
  if (!origin || !server_id || !answered || takenHere.get(origin) === answered) return
  const before = takenHere.get(origin)
  takenHere.set(origin, answered)
  // Nothing set aside before and the member itself answered: nothing changes.
  if (before || answered !== server_id) announceChange()
  if (answered !== server_id) call('POST', `/api/fleet/servers/${encodeURIComponent(server_id)}/check-address`, { address: url })
}

/**
 * Several servers' lists, combined - by the servers' own rule, per identity:
 * the newest statement a server made about itself (the highest self_count, its
 * own counter - never a clock) gives its name,
 * role and addresses, so an address it dropped stays dropped; copies of the
 * same statement add the addresses carried since; an older copy adds nothing.
 * LISTED WITH NO CLOCK (step 2): each list names the adds of a server it
 * lists, and the removals of one it removed; a server is listed while one of
 * its adds, from any list, is not removed in any. So a removal one server has
 * heard of hides it, even from a list that has not. The app's own server first.
 * @param {string} ownId - the app's own server
 * @param {Array<{servers?: object[], removed?: object[]}>} lists
 */
export function mergeFleetLists(ownId, lists) {
  const byId = new Map()
  const removes = new Map()
  for (const list of lists) {
    for (const s of list?.servers || []) {
      if (!s?.server_id) continue
      const at = Number.isSafeInteger(s.self_count) && s.self_count > 0 ? s.self_count : 0
      const e = byId.get(s.server_id)
      // rejoin: it needs to rejoin the set - this page's own server's word on it (the first list), never another's.
      const rejoin = list === lists[0] && s.rejoin === true
      if (!e) { byId.set(s.server_id, { server_id: s.server_id, name: s.name, addresses: [...(s.addresses || [])], role: s.role, found: s.found, at, adds: new Set(s.adds || []), rejoin }); continue }
      e.rejoin = e.rejoin || rejoin
      if (at > e.at) {
        e.at = at
        e.addresses = [...(s.addresses || [])]
        e.name = s.name || e.name
        e.role = s.role || e.role
      } else if (at === e.at) {
        e.addresses = [...new Set([...e.addresses, ...(s.addresses || [])])]
      }
      e.role = e.role || s.role
      e.found = e.found || s.found
      for (const a of s.adds || []) e.adds.add(a)
    }
    for (const r of list?.removed || []) {
      if (!r?.server_id) continue
      const held = removes.get(r.server_id) || new Set()
      for (const a of r.removes || []) held.add(a)
      removes.set(r.server_id, held)
    }
  }
  const listed = (e) => e.server_id === ownId || !removes.has(e.server_id) || [...e.adds].some(a => !removes.get(e.server_id).has(a))
  return [...byId.values()]
    .filter(listed)
    .sort((a, b) => (a.server_id === ownId ? -1 : b.server_id === ownId ? 1 : String(a.name).localeCompare(String(b.name))))
    .map(e => ({ server_id: e.server_id, name: e.name, addresses: e.addresses, role: e.role || null, found: e.found || null, self: e.server_id === ownId, ...(e.rejoin ? { rejoin: true } : {}) }))
}

// Another server's list, at the address this device uses for it. A server that
// does not answer in a few seconds adds nothing this time.
async function listFrom(url) {
  try {
    const r = await fetch(`${url}/api/fleet`, AbortSignal.timeout ? { signal: AbortSignal.timeout(4000) } : undefined)
    if (!r.ok) return null
    const data = await r.json()
    return Array.isArray(data?.servers) ? data : null
  } catch { return null }
}

async function call(method, path, body) {
  try {
    const r = await fetch(`${localServerUrl()}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await r.json().catch(() => ({}))
    return r.ok ? { ...data, ok: true } : { ok: false, status: r.status, error: data.error || `HTTP ${r.status}` }
  } catch (e) {
    return { ok: false, status: 0, error: e.message || 'Could not reach this machine\'s server' }
  }
}

/**
 * Read the fleet from the app's own server and from every other server it
 * lists, combine them, and remember the result.
 *
 * ONE READ IN FLIGHT PER PAGE (the flood of 2026-11-21). A read asks every
 * listed server, and a page hears 'fleet-changed' from every server that took
 * the change - so each push used to start its own read of all of them, side by
 * side. A call while a read runs folds into ONE follow-up read, however many
 * calls there were, and every caller is answered by a read that began after it
 * asked. No timer.
 */
let reading = null
let readAgain = false
export function loadFleet() {
  if (reading) { readAgain = true; return reading }
  reading = (async () => {
    let result
    do {
      readAgain = false
      result = await readFleet()
    } while (readAgain)
    return result
  })().finally(() => { reading = null })
  return reading
}

async function readFleet() {
  const r = await call('GET', '/api/fleet')
  if (!r.ok || !Array.isArray(r.servers)) return { ok: false, error: r.error }
  // An app whose own server has not joined other servers (unlocked, or locked
  // and joined to none) takes no part either (Brett, 2026-10-25): it shows that
  // server's own list, never the others'.
  const problems = r.sync_problems || {}
  const others = problems[r.server_id] ? [] : fleetServers({ servers: r.servers }).filter(s => !s.self)
  const lists = await Promise.all(others.map(s => listFrom(s.url)))
  const keyMoved = noteOwnStatements([[localServerUrl(), r.server_id, r], ...others.map((s, i) => [s.url, s.server_id, lists[i]])])
  const servers = mergeFleetLists(r.server_id, [r, ...lists])
  const before = JSON.stringify(readFleetCache())
  // `local`: the address this page reaches its own server by (often localhost,
  // which the server does not list for itself) - so keys for it are kept by identity.
  // standing: where this page's own server stands in its set (identity step 2) - a member, waiting, or alone.
  const cache = { server_id: r.server_id, local: localServerUrl(), servers, problems, discovery: r.discovery || null, standing: r.standing || null }
  noteNewServers(servers)
  // A key that may now go to a new address of its server is a change too: the
  // address in use is chosen again (addressFor), though the list reads the same.
  if (JSON.stringify(cache) !== before || keyMoved) {
    write(FLEET_CACHE, cache)
    announceChange()
  }
  await fileWaitingKeys(servers)
  return { ok: true, servers }
}

/**
 * EACH SERVER'S OWN WORD ON ITS ADDRESSES (D22): read from that server, with
 * this browser's key for it - so from the server itself, at an address the key
 * already goes to - its own entry's addresses become addresses the key may go
 * to. What a server says about ANOTHER server is not used.
 * @param {Array<[string, string, object|null]>} answers  [address asked, server_id, its /api/fleet answer]
 */
function noteOwnStatements(answers) {
  let moved = false
  for (const [url, server_id, list] of answers) {
    if (!list || !getServerKey(url)) continue
    const own = (list.servers || []).find(e => e.self && e.server_id === server_id)
    if (own) moved = noteServerAddresses(server_id, own.addresses) || moved
  }
  // A MEMBER THAT MOVED: its own signed statement, checked by this page's
  // own server against the key pinned at its join, comes in that server's list as
  // `stated` - the member's word, not the list's. A member at a new address is
  // reached there as soon as the servers learn it, with no reload and no new
  // pairing; read only from this page's own server, with its key.
  const [ownUrl, , ownList] = answers[0] || []
  if (!ownList || !getServerKey(ownUrl)) return moved
  for (const e of ownList.servers || []) if (!e.self && e.server_id && Array.isArray(e.stated)) moved = noteServerAddresses(e.server_id, e.stated) || moved
  return moved
}

/**
 * FIRST CONTACT AT AN ADDRESS THE LIST DOES NOT NAME. A key still waiting under
 * an address (config/serverKeys.js) - redeemed there before the list was read,
 * or saved there by an older version - is shown to the server at that address;
 * if it answers as a server in this list, the key moves under its id, so it is
 * found at whichever address the rail uses. One that does not answer is asked
 * again at the next load.
 */
async function fileWaitingKeys(servers) {
  const ids = new Set(servers.map(s => s.server_id))
  for (const origin of waitingKeyOrigins()) {
    try {
      const r = await fetch(`${origin}/api/health`, AbortSignal.timeout ? { signal: AbortSignal.timeout(4000) } : undefined)
      const h = r.ok ? await r.json() : null
      if (ids.has(h?.server_id)) fileWaitingKey(origin, h.server_id)
    } catch { /* not reachable now */ }
  }
}

const quiet = (s) => s.role === 'dev' || s.role === 'test'

/**
 * Servers new to this device's list: a dev or test one starts unchecked, and
 * each one found on Tailscale and shown is said once. The first time (nothing
 * seen yet) what is already listed is not news.
 */
function noteNewServers(servers) {
  const seenBefore = read(SEEN, null)
  const seen = new Set(seenBefore || [])
  const fresh = servers.filter(s => !s.self && !seen.has(s.server_id))
  write(SEEN, [...new Set([...seen, ...servers.map(s => s.server_id)])])
  if (!seenBefore || !fresh.length) return
  const quietOnes = new Set(read(QUIET, []))
  for (const s of fresh) if (quiet(s)) quietOnes.add(s.server_id)
  write(QUIET, [...quietOnes])
  const news = fresh.filter(s => s.found === 'tailscale' && !quiet(s)).map(s => s.name || s.server_id)
  if (news.length) announce(`Found ${news.length === 1 ? 'a new server' : `${news.length} new servers`} on Tailscale: ${news.join(', ')}`)
}

/** "Look for servers now": this machine's server asks every online Tailscale machine again. */
export async function lookForServers() {
  const r = await call('POST', '/api/fleet/discover')
  if (r.ok) await loadFleet()
  return r
}

/**
 * A server this page cannot reach directly, asked through the page's own
 * server: an older build sends no CORS header for this page, so its health
 * check fails as a dead server's does. `{ ok, reachable, wire_version, version, locked }`.
 */
export function probeServer(server_id) {
  return call('GET', `/api/fleet/probe?server_id=${encodeURIComponent(server_id)}`)
}

/** Add a server by any of its addresses. The server's identity decides where it goes. */
/** A person's Add server: two unlocked servers are also asked to link (issue #64). */
export async function addServer(address) {
  const r = await call('POST', '/api/fleet/servers', { address, link: true })
  if (r.ok) await loadFleet()
  return r
}

/**
 * SERVERS A PAIRING LINK BROUGHT (Brett, 2026-11-19: one page, no Settings, no
 * tick boxes). Each is added to the fleet at the address it was paired at and
 * SHOWN in the rail on this device - a dev or test server too, which otherwise
 * starts hidden (noteNewServers) - and counted as seen, so it is not news
 * either. The page's own server is already listed. Returns those that could not
 * be added, with why.
 */
export async function addPairedServers(urls) {
  const failed = []
  const hidden = new Set(read(HIDDEN, []))
  const quietOnes = new Set(read(QUIET, []))
  const seen = read(SEEN, null)
  for (const url of urls) {
    if (url === localServerUrl()) continue
    const r = await call('POST', '/api/fleet/servers', { address: url })
    if (!r.ok) { failed.push({ url, error: r.error }); continue }
    hidden.delete(r.server_id)
    quietOnes.delete(r.server_id)
    if (seen) seen.push(r.server_id)
  }
  write(HIDDEN, [...hidden])
  write(QUIET, [...quietOnes])
  if (seen) write(SEEN, [...new Set(seen)])
  await loadFleet()
  return failed
}

/**
 * What removing a server would do, for the Remove dialog (identity step 2):
 * `{ ok, member, away, set_id, server, devices, this_device, let_in }` - each
 * device that belongs to it, where another server also holds one, and the
 * servers it let in, to the end of the chain.
 */
export function removalPreview(server_id) {
  return call('GET', `/api/fleet/servers/${encodeURIComponent(server_id)}/removal`)
}

/**
 * Remove a server from the fleet - on every device. A member: a fresh set
 * without it, started at once (its progress is told as set-progress); the
 * ticked devices (`drop`, key ids) and let-in servers (`also`) go with it;
 * `how: 'lost'` contacts it not at all; `expect`: the set the dialog was
 * opened on. A server that needs to rejoin: its row's Remove (a forget).
 */
export async function removeServer(server_id, { how = 'removed', drop = [], also = [], expect = null } = {}) {
  const r = await call('DELETE', `/api/fleet/servers/${encodeURIComponent(server_id)}`, { how, drop, also, expect })
  if (r.ok && !r.started) await loadFleet()
  return r
}

/** "Finish without the others": the Remove waiting for servers stops waiting. */
export function finishRemoval() {
  return call('POST', '/api/fleet/removal/finish', {})
}

/** Approve on a "needs to rejoin" row: { state: 'back' | 'marked' | 'captured' | 'refused', ... }. */
export async function approveServer(server_id) {
  const r = await call('POST', `/api/fleet/servers/${encodeURIComponent(server_id)}/approve`, {})
  if (r.ok) await loadFleet()
  return r
}

/** This page's own server leaves its set. */
export async function leaveSet() {
  const r = await call('POST', '/api/fleet/leave', {})
  if (r.ok) await loadFleet()
  return r
}

/** Show or hide a server in the rail - this device only. */
export function setShown(server_id, shown) {
  const hidden = new Set(read(HIDDEN, []))
  if (shown) hidden.delete(server_id); else hidden.add(server_id)
  write(HIDDEN, [...hidden])
  if (shown) write(QUIET, read(QUIET, []).filter(id => id !== server_id))
  announceChange()
}

/** Make this address the one used for that server, on this device. */
export function chooseAddress(server_id, url) {
  write(ADDRESS_CHOICE, { ...read(ADDRESS_CHOICE, {}), [server_id]: url })
  announceChange()
}

/**
 * ANOTHER SERVER ANSWERED AT A MEMBER'S ADDRESS: its answer (/health,
 * /api/projects) names an id that is not the member's. A laptop's DHCP address
 * handed to another server while the laptop slept answers as that server, and a
 * page that took the answer as the laptop's showed the other server under the
 * laptop's name - and lost the laptop's row. The page's own server is whoever
 * serves the page, so it is never asked this. The servers' own rule (clarity-server
 * lib/fleet.js peerHealth) is the same.
 * @param {{ server_id?: string, self?: boolean }|null} member - the fleet entry the address is used for
 * @param {{ server_id?: string }|null} answer
 */
export const answeredAsOther = (member, answer) =>
  !!(member?.server_id && !member.self && answer?.server_id && answer.server_id !== member.server_id)

/**
 * THE ENTRY AN ANSWER AT `url` IS CHECKED AGAINST. Two entries can share
 * an address - a machine's earlier install and its new one - and a status is
 * kept per address: the answer is the entry's that it names, when one there is
 * named so; else this page's own server, else the one shown, else the first.
 * @param {Array} servers - the fleet entries (fleetServers)
 * @param {string} url
 * @param {string|null} [answered] - the id that answered, when it said one
 */
export function memberAt(servers, url, answered = null) {
  const at = (servers || []).filter(s => s.url === url)
  return at.find(s => answered && s.server_id === answered) || at.find(s => s.self) || at.find(s => s.enabled) || at[0] || null
}

/**
 * HOW LONG ONE ADDRESS MAY KEEP THE SWITCHER WAITING. This bounds a probe
 * of an address that sends no answer at all - a 169.254 or virtual-adapter
 * address held the switch for ~21 s, Windows' connect timeout - and is not a
 * timer standing in for a signal: an address that never answers gives none.
 */
const PROBE_LIMIT_MS = 4000

/** The /health answer at `url`, or null: no answer in PROBE_LIMIT_MS, or not ok. */
async function healthAt(url) {
  const controller = new AbortController()
  const limit = setTimeout(() => controller.abort(), PROBE_LIMIT_MS)
  try {
    const r = await fetch(`${url}/api/health`, { signal: controller.signal })
    const h = r.ok ? await r.json() : null
    return h?.status === 'ok' ? h : null
  } catch { return null } finally { clearTimeout(limit) }
}

/**
 * The address in use does not answer as this server (no answer, or another
 * server's): ask its other addresses - those its key may go to, when this
 * browser holds one (addressFor) - all at once, and stay on the first, in the
 * list's order, that answers as THE SAME server. Returns the new address, or
 * null. Never switches to an address that answers as someone else, or names no one.
 */
export async function findWorkingAddress(server) {
  const keyed = keyAddresses(server.server_id)
  const others = (keyed.length ? keyed : server.addresses || []).filter(u => u !== server.url)
  const answers = await Promise.all(others.map(healthAt))
  others.forEach((u, j) => { if (answers[j]?.server_id) noteAnswerAt(server.server_id, u, answers[j].server_id) })
  const i = answers.findIndex(h => !!h?.server_id && h.server_id === server.server_id)
  if (i < 0) return null
  chooseAddress(server.server_id, others[i])
  return others[i]
}

/**
 * WHICH SERVER A REQUEST TO `url` IS MEANT FOR: the one member of the list
 * this page uses that address for - never its own server, which is whoever
 * serves the page. Every request and socket to it names that server
 * (config/serverKeys.js), and another server answering there refuses it
 * (clarity-server lib/meantFor.js), so nothing meant for one member reaches another.
 */
export function meantFor(url) {
  const origin = originOf(url)
  // Never at the address of this page's own server: whoever serves the page is
  // its server - a list cached before that machine was installed again still
  // names the earlier install there.
  if (!origin || origin === originOf(localServerUrl()) || (typeof location !== 'undefined' && origin === location.origin)) return null
  const ids = new Set(fleetServers().filter(s => !s.self && s.server_id && originOf(s.url) === origin).map(s => s.server_id))
  return ids.size === 1 ? [...ids][0] : null
}
setMeantFor(meantFor)

/**
 * THE ONE-TIME MOVE from the old per-browser list. Every address in it is
 * handed to the fleet, which files it under the identity that answers - so
 * duplicates collapse by themselves. Returns what happened, for one
 * announcement. Servers that did not answer stay in the old list for next
 * time; the old list is retired once nothing is left to move.
 */
// One move at a time: a second caller (React runs start-up effects twice in
// development) waits for the first instead of moving - and announcing - again.
let moving = null
export function moveOldList() {
  if (!moving) moving = moveOnce().finally(() => { moving = null })
  return moving
}

async function moveOnce() {
  const old = read(OLD_LIST, null)
  if (!old || !Array.isArray(old.servers) || !old.servers.length) return null
  const local = localServerUrl()
  const ids = new Map()     // server_id -> [addresses]
  const left = []
  for (const s of old.servers) {
    if (!s?.url) continue
    if (s.url === local) continue                       // this machine's own server
    const r = await call('POST', '/api/fleet/servers', { address: s.url })
    if (!r.ok) { left.push(s); continue }
    if (!ids.has(r.server_id)) ids.set(r.server_id, [])
    ids.get(r.server_id).push(s.url)
    if (s.enabled === false) setShown(r.server_id, false)
    if (s.url !== local && !r.self) chooseAddress(r.server_id, ids.get(r.server_id)[0])
  }
  if (left.length) write(OLD_LIST, { ...old, servers: left })
  else localStorage.removeItem(OLD_LIST)
  await loadFleet()
  const duplicates = [...ids.entries()].filter(([, a]) => a.length > 1).map(([id, a]) => ({ server_id: id, addresses: a }))
  return { moved: ids.size, duplicates, left: left.map(s => s.url) }
}
