// frontend/src/config/serverKeys.js
//
// THE ACCESS KEYS THIS BROWSER HOLDS - one per server - and who this device is.
//
// Keyed by the server's IDENTITY (017): one server reached at server-c.local and at
// its Tailscale name is one server with one key. A request is aimed at an
// ORIGIN, so who answers there is looked up - the server's own word on this
// load, else the fleet list (services/fleet.js) - and the key is that server's,
// whatever address reached it; never a slot of an earlier install there (slotFor).
// Every fetch to a server, and every socket to it, carries that server's key
// and nothing else.
//
// A KEY WHOSE SERVER IS NOT KNOWN YET waits under the address it came by: a
// pairing link opened on a fresh browser is redeemed before the fleet list is
// read, and keys saved by older versions were all kept by address. At first
// contact - the fleet list naming that address, or the server answering
// there with its id (services/fleet.js fileWaitingKeys) - it moves under the
// server's id, once. A server that is known is looked up by id only. A client used to hold ONE token, sent over
// HTTP only to its main server, so the rail's calls to every other server went
// out without it.
//
// WHICH ADDRESSES A KEY GOES TO (TODO 023, D22). A key is sent only to the
// addresses this browser KNOWS are its server's: the one it was paired or saved
// at, and the ones that server states about itself, read from it with this key
// (services/fleet.js loadFleet). An address another server's list passes along
// is hearsay - a machine on the tailnet that answers like Clarity could put
// itself in a list under a known server's id - so it gets nothing. A server
// found on Tailscale, or reported by another server, that this browser never
// paired with gets no key at all: it shows "needs pairing". On a single server
// nothing changes - its key goes to the address the page uses for it.
//
// Where a key comes from: pairing with a LOCKED server - a link carrying a
// one-time code, or an approved ask-to-pair, exchanged with that server for a
// key of this browser's own. An UNLOCKED server takes no key. The key itself
// never travels in a link - a key in a URL ends up in history, logs and chat -
// only single-use, short-lived codes do.

const KEYS_STORAGE = 'clarity_server_keys'   // { [server_id, or origin until known]: { key_name, key, addresses, awaiting_copy?, key_id? } }
const FLEET_CACHE = 'clarity_fleet'          // written by services/fleet.js
const DEVICE_STORAGE = 'clarity_device'      // { device_id, device_name? }: a name only when one was given

/**
 * WHERE A KEY OF THIS BROWSER'S WAS REFUSED - THIS PAGE LOAD ONLY. Never
 * stored: every load proves again which keys work. A refusal is not a reason
 * to drop a key - it may be a join's gap, or a server that has not heard yet.
 */
const refusedNow = new Set()   // origins
/** Which slots' keys an origin refused on this load: { origin: Set(slot) }, to choose between claims (slotFor). */
const refusedSlots = new Map()
/**
 * WHO ANSWERED AT AN ORIGIN, IN ITS OWN WORDS, THIS LOAD (rc25 Pass A): a server
 * giving a key says its id, one taking a key says it (whoami), and /health says it
 * to a key holder or on an unlocked server. { origin: server_id }. Never stored,
 * and forgotten when that origin refuses a key (keyRefusedHere): the machine may
 * have been installed again while this page was open.
 */
const answeredAs = new Map()

/** Dispatched on window whenever a stored key changes, so Settings can re-render. */
export const SERVER_KEYS_CHANGED = 'clarity-server-keys-changed'
/** Dispatched on window the first time this load a server refuses this browser's key (markRefused): { serverUrl }. */
export const SERVER_KEY_REFUSED = 'clarity-server-key-refused'

export function originOf(url) {
  try { return new URL(url).origin } catch { return null }
}

/**
 * WHO THE SERVER LIST SAYS ANSWERS AT `origin` (services/fleet.js, the list this
 * page last read): the one server whose own statement names that address - or,
 * at the address this page reaches its own server by, that server. Null when the
 * list names no one there, or more than one. A PREFERENCE, never proof: a list is
 * a copy read earlier, and a server's list may still carry a found server's
 * earlier install (rc25 Pass A).
 */
export function listedAt(fleet, origin) {
  const ids = new Set((fleet?.servers || []).filter(sv => (sv.addresses || []).some(a => originOf(a) === origin)).map(sv => sv.server_id).filter(Boolean))
  if (fleet?.server_id && fleet.local && originOf(fleet.local) === origin) ids.add(fleet.server_id)
  return ids.size === 1 ? [...ids][0] : null
}

/**
 * THE LIST SHOWS `origin` IS NOT `name`'s (rc25 Pass A): another server states
 * that address for itself, and `name` - not in the list at all, or listed by a
 * statement of its own without it - does not. What proves an earlier install's
 * slot dead at its machine's addresses, at start (config/storageTidy.js) and
 * when a key is chosen (slotFor). A server that is offline is still listed with
 * the addresses it last stated, so it is never shown elsewhere by this.
 */
export function listedElsewhere(fleet, origin, name) {
  const servers = fleet?.servers || []
  const states = (sv) => (sv.addresses || []).some(a => originOf(a) === origin)
  const own = servers.find(sv => sv.server_id === name)
  if (own && states(own)) return false
  if (fleet?.server_id === name && fleet.local && originOf(fleet.local) === origin) return false
  return servers.some(sv => sv.server_id !== name && states(sv))
}

/** Who answers at `origin`: its own word on this load (answeredAs), else the list's preference (listedAt), else null. */
function whoIsAt(origin) {
  if (answeredAs.has(origin)) return answeredAs.get(origin)
  try { return listedAt(JSON.parse(localStorage.getItem(FLEET_CACHE) || 'null'), origin) } catch { return null }
}

/**
 * Where the key for the server at `url` is kept.
 *
 * A KEY SLOT BELONGS TO A SERVER IDENTITY, NOT AN ADDRESS (rc25 Pass A). After a
 * machine is installed again (a new identity at the same addresses), this
 * browser may still hold the earlier install's slot claiming them - a member's
 * key kept for it, awaiting its copy. Picked by address, that slot's key was
 * sent, and the server answered "a key this locked server does not hold" for good.
 * So the slot is chosen by who answers here:
 *   1. the server said who it is here on this load (answeredAs): its slot, or none;
 *   2. else of the slots whose key goes here, never one the list shows is not
 *      there (listedElsewhere) - the one the list names here first, then one this
 *      address has not refused on this load (keyRefusedHere);
 *   3. else a key waiting under the address itself.
 */
function slotFor(url) {
  const origin = originOf(url)
  if (!origin) return null
  let id = answeredAs.get(origin) || null
  if (!id) {
    let map = {}, fleet = null
    try { map = JSON.parse(localStorage.getItem(KEYS_STORAGE) || '{}') || {} } catch { /* none */ }
    try { fleet = JSON.parse(localStorage.getItem(FLEET_CACHE) || 'null') } catch { /* none */ }
    const listed = listedAt(fleet, origin)
    const claims = Object.keys(map)
      .filter(name => !isOriginSlot(name) && map[name]?.key && map[name].addresses?.includes(origin) && !listedElsewhere(fleet, origin, name))
      .sort((a, b) => (b === listed) - (a === listed))
    const refused = refusedSlots.get(origin)
    id = claims.find(name => !refused?.has(name)) || claims[0] || listed
  }
  return { origin, id, name: id || origin }
}

/**
 * THE ADDRESS IS `server_id`'s, by its own word: it comes off every other slot (a
 * slot left with none goes). Returns whether any slot changed.
 */
function settleAt(map, origin, server_id) {
  let changed = false
  for (const other of Object.keys(map)) {
    const at = map[other]?.addresses || []
    if (other === server_id || !at.includes(origin)) continue
    if (at.length > 1) map[other] = { ...map[other], addresses: at.filter(a => a !== origin) }
    else delete map[other]
    changed = true
  }
  return changed
}

/** An address `server_id` may be given: not one where another server answered on this load. */
const mayGoTo = (server_id) => (origin) => { const at = answeredAs.get(origin); return !at || at === server_id }

function isOriginSlot(name) { return /^https?:\/\//.test(name) }

/** A short mark of a key (FNV-1a), so a log line names a key without carrying it. */
function keyMark(key) {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0
  return h.toString(36)
}

/**
 * Move a key waiting under an address to its server's id. The id's own key,
 * if it has one, wins: it was filed by identity, so it is the newer.
 */
function fileUnder(map, origin, id) {
  if (!map[id]) map[id] = map[origin]
  delete map[origin]
}

function readKeys() {
  let map
  try { map = JSON.parse(localStorage.getItem(KEYS_STORAGE) || '{}') || {} } catch { return {} }
  // FIRST CONTACT BY THE FLEET LIST: every waiting key whose address the list
  // now names moves under that server's id. Written without the change event:
  // every key still answers for the same server, and this runs while rendering.
  let moved = false
  for (const name of Object.keys(map)) {
    const id = isOriginSlot(name) && whoIsAt(name)
    if (id) { fileUnder(map, name, id); moved = true }
  }
  if (moved) { try { localStorage.setItem(KEYS_STORAGE, JSON.stringify(map)) } catch { /* quota */ } }
  return map
}

function writeKeys(map) {
  try { localStorage.setItem(KEYS_STORAGE, JSON.stringify(map)) } catch { /* quota: nothing to do */ }
  try { window.dispatchEvent(new Event(SERVER_KEYS_CHANGED)) } catch { /* no window in tests */ }
}

/** { key_name, key } for this server - only at an address this browser knows is its own (D22) - or null. */
export function getServerKey(url) {
  const slot = slotFor(url)
  if (!slot) return null
  const entry = readKeys()[slot.name]
  if (!entry || typeof entry.key !== 'string' || !entry.key || !entry.addresses.includes(slot.origin)) return null
  return { key_name: entry.key_name, key: entry.key }
}

/**
 * Keep the key the server at `url` just gave, for the address it was given at
 * (and those already known for that server).
 *
 * `server_id`: who the server said it is as it gave the key. The key is filed
 * under that id at once, and THIS ADDRESS IS TAKEN FROM EVERY OTHER KEY: the
 * server that answers here now is this one, so a key for a server that used to
 * be here (an older install) no longer goes to it - a pairing link always
 * works, whatever key this browser held for the address.
 */
export function setServerKey(url, { key_name = null, key, server_id = null }) {
  const origin = originOf(url)
  if (!origin || !key) return
  if (server_id) answeredAs.set(origin, server_id)
  const map = readKeys()
  // Who gave it, else who answers here; not known: the key waits under the address (fileWaitingKey).
  const name = server_id || whoIsAt(origin) || origin
  settleAt(map, origin, name)
  const addresses = [...new Set([...(map[name]?.addresses || []), origin])]
  refusedNow.delete(origin)   // the refusal was of the key this one replaces
  refusedSlots.delete(origin)
  writeKeys({ ...map, [name]: { key_name, key, addresses } })
}

/**
 * ONE PAIRING COVERS EVERY JOINED SERVER (TODO 023, D4 "one pairing covers all
 * joined servers"). The key a server gave this browser is kept for each of its
 * members too - at pairing, and for a member that joins later
 * (services/recordCopy.js keyMembersOf) - by the member's id, at the addresses
 * the paired server recorded for it: that server's own record of its member,
 * not another server's list (D22).
 *
 * WHICH KEY WINS when this browser already holds one for the member:
 *   - a key the member has ACCEPTED (any key not awaiting its copy) is kept -
 *     it may be the key this page's own server works with now (review H2,
 *     2026-11-21) - unless the member refused it on this page load (markRefused):
 *     then this key takes its place, awaiting its copy. Nothing is dropped.
 *   - `issued` - the set JUST GAVE this key (a link redeemed, a request
 *     approved, a join: services/pairing.js keepPairedKey): it replaces a key
 *     still awaiting its copy, which no member has taken yet. The addresses
 *     already known for the member are kept, with those recorded now.
 *   - otherwise (a member met later: services/recordCopy.js keyMembersOf): any
 *     key already held is kept.
 *   - `again` - THE GROUP CHANGED (a server joined, a member passed one on, a member's devices arrived:
 *     services/recordCopy.js watchMemberKeys): the key is offered to the member once more, awaiting its
 *     copy, when it is still awaiting it or the member refused it on this load - it may have refused it
 *     only because the group's record had not reached it yet (rc23). The page asks again now.
 *   - never at an address where another server answered on this load: a group that still lists an
 *     earlier install of a machine re-offered that install's key at the machine's addresses on every
 *     change, so its slot outlived the install (rc25 Pass A).
 *
 * The member learns of the key from the server it was paired on, at their next
 * sync (clarity-server lib/fleet.js) - straight away when both are up. Until
 * then it refuses it, and that reads "Needs pairing" - not "Key not accepted" -
 * because the key is AWAITING ITS COPY. The first time the member accepts it
 * (keyAccepted), it is an ordinary key.
 */
export function setMemberKey(server_id, { key_name = null, key, addresses = [] }, { issued = false, replace = false, again = false } = {}) {
  const map = readKeys()
  // Never at an address where another server answered on this load: the group's record of members may
  // still name an earlier install at its machine's addresses, and every group change re-offered that
  // install's key there (rc25 Pass A). A proof gone stale (the machine installed again while this page was
  // open) goes at the next refusal there, and that refusal offers the members' keys again (recordCopy.js).
  const held = map[server_id]
  const here = mayGoTo(server_id)
  const at = [...new Set((addresses || []).map(originOf).filter(Boolean))].filter(here)
  if (!server_id || !key || !at.length) return
  const refused = !!held?.key && held.addresses.some(a => refusedNow.has(a))
  if (held?.key === key && !(again && (held.awaiting_copy || refused))) return
  // A join's key replaces any key held for a member it lists (identity step 2): the join made it the
  // set's key for this page, and an older one the member accepted may be one the set has since dropped.
  if (held?.key && held.key !== key && !replace && !refused && !(issued && held.awaiting_copy)) return
  const addressesNow = [...new Set([...(held?.key ? held.addresses : []), ...at])].filter(here)
  for (const a of addressesNow) refusedNow.delete(a)   // the refusal was of the key this one replaces
  writeKeys({ ...map, [server_id]: { key_name, key, addresses: addressesNow, awaiting_copy: true } })
}

/**
 * WHAT THIS PAGE HOLDS FOR `url`, for the line a refusal writes to the page's
 * own server log (services/serverKeysApi.js keyStatus): the slot the address
 * resolves to, whether a key goes there, the key's name and mark, its marks
 * and addresses. Never the key itself.
 */
export function keySlotReport(url) {
  const slot = slotFor(url)
  if (!slot) return { slot: null }
  const e = readKeys()[slot.name]
  const own = getServerKey(typeof window !== 'undefined' ? window.location.origin : '')
  return { slot: slot.name, answers_here: whoIsAt(slot.origin), sends_key: !!getServerKey(url), key_name: e?.key_name || null, key_mark: e?.key ? keyMark(e.key) : null,
    same_as_own_key: !!(e?.key && own?.key === e.key), awaiting_copy: !!e?.awaiting_copy, refused_now: refusedHere(url), addresses: e?.addresses || [] }
}

/** Is this server's key one a member has not taken yet (setMemberKey)? Its refusal means "needs pairing". */
export function isAwaitingCopy(url) {
  const slot = slotFor(url)
  return !!(slot && readKeys()[slot.name]?.awaiting_copy)
}

/**
 * This server took this browser's key (whoami answered `key_id`): from now on a
 * refusal means it was not accepted. The key's id there is kept, so the server
 * saying that id was removed (dropRevokedKey) is known to mean this key. A
 * refusal earlier on this load is over: the change event dials a refused socket again.
 */
export function keyAccepted(url, key_id = null, server_id = null) {
  const slot = slotFor(url)
  const map = slot ? readKeys() : {}
  const entry = map[slot?.name]
  const wasRefused = refusedNow.delete(slot?.origin)
  if (!entry?.key) return
  refusedSlots.delete(slot.origin)
  // WHO TOOK IT, in its own word (whoami): the address is that server's. Its key is this one - filed
  // under it if the slot was another's (an earlier install's at the same address) - and the address
  // comes off every other slot. A server holding a different key of this browser's is left as it is.
  const name = server_id && (!map[server_id]?.key || map[server_id].key === entry.key) ? server_id : slot.name
  const moved = name !== slot.name
  if (name === server_id) answeredAs.set(slot.origin, server_id)
  const settled = name === server_id && settleAt(map, slot.origin, name)
  if (!moved && !settled && !entry.awaiting_copy && !wasRefused && (!key_id || entry.key_id === key_id)) return
  const { awaiting_copy, ...kept } = entry
  const addresses = moved ? [...new Set([...(map[name]?.addresses || []), slot.origin])] : kept.addresses
  writeKeys({ ...map, [name]: { ...kept, addresses, ...(key_id ? { key_id } : {}) } })
}

/** The addresses this browser sends a server's key to; empty when it holds none for it. */
export function keyAddresses(server_id) {
  const entry = server_id ? readKeys()[server_id] : null
  return entry?.key ? entry.addresses : []
}

/**
 * A SERVER'S OWN STATEMENT OF ITS ADDRESSES, read from it with this browser's
 * key (services/fleet.js): each becomes an address its key may go to. Never
 * from another server's list (D22).
 */
export function noteServerAddresses(server_id, addresses) {
  const map = readKeys()
  const entry = server_id && map[server_id]
  if (!entry?.key) return false
  const next = [...new Set([...entry.addresses, ...(addresses || []).map(originOf).filter(Boolean).filter(mayGoTo(server_id))])]
  if (next.length === entry.addresses.length) return false
  map[server_id] = { ...entry, addresses: next }
  try { localStorage.setItem(KEYS_STORAGE, JSON.stringify(map)) } catch { /* quota */ }
  return true   // the caller re-reads which address it uses (services/fleet.js readFleet)
}

/**
 * THE SERVER AT `url` REFUSED THIS BROWSER'S KEY (its own 401 to a request that
 * carried it: services/serverKeysApi.js keyStatus). Noted for this page load
 * only, and the key is KEPT: a refusal is no proof the key is dead - a
 * join's gap, a member that has not heard yet, a restart - and a dropped
 * working key forces pairing again. Only the server saying the key was removed
 * (dropRevokedKey), or the server itself removed (dropServerKey), drops it.
 * The first refusal this load tells the page (SERVER_KEY_REFUSED), so the set's
 * key can be offered in its place (services/recordCopy.js).
 */
export function markRefused(url) {
  const origin = originOf(url)
  if (!origin || refusedNow.has(origin)) return
  refusedNow.add(origin)
  try { window.dispatchEvent(new CustomEvent(SERVER_KEY_REFUSED, { detail: { serverUrl: url } })) } catch { /* no window in tests */ }
}

/**
 * HAS THIS ADDRESS REFUSED A KEY OF THIS BROWSER'S on this page load (Brett,
 * rc20)? On the server's own computer a browser pairs by itself on its first
 * visit - not after its key was refused there: pairing it again is a press of
 * "Use this browser" (components/pairing/NeedsPairingPage.jsx).
 */
export function refusedHere(url) {
  return refusedNow.has(originOf(url))
}

/**
 * THE SERVER AT `url` SAYS A DEVICE WAS REMOVED (its 'key-removed' notice from
 * its own Remove, Settings > Devices: lib/authKeys.js removeKey) and `key_id`
 * is the id this browser's key has there (keyAccepted). That key is revoked:
 * it is dropped from every server it was kept for - the removal stops it on
 * every member. Returns true when it was dropped.
 */
export function dropRevokedKey(url, key_id) {
  const slot = slotFor(url)
  const map = slot ? readKeys() : {}
  const revoked = key_id && map[slot?.name]?.key_id === key_id ? map[slot.name].key : null
  if (!revoked) return false
  for (const name of Object.keys(map)) if (map[name]?.key === revoked) delete map[name]
  writeKeys(map)
  return true
}

/**
 * THE SERVER AT `url` SAID WHO IT IS (its /health, to a key holder or unlocked):
 * that address is its own - it comes off any other server's key (settleAt), whose
 * own server may still take it at its other addresses (review M1). Its last
 * address gone, that key goes with it.
 */
export function noteAnswer(url, server_id) {
  const origin = originOf(url)
  if (!origin || !server_id) return
  answeredAs.set(origin, server_id)
  const map = readKeys()
  if (settleAt(map, origin, server_id)) writeKeys(map)
}

/**
 * ANOTHER SERVER SAID WHO IT IS AT `url` (its refusal of a request this page
 * meant for a member, clarity-server lib/meantFor.js). The address is taken as
 * that server's for this load - which key goes there, and where a member's key may
 * go (setMemberKey) - but no slot loses it: the member that was there may come back.
 */
export function noteAnsweredAs(url, server_id) {
  const origin = originOf(url)
  if (origin && server_id) answeredAs.set(origin, server_id)
}

/**
 * THE SERVER AT `url` REFUSED THE KEY THIS PAGE SENT ("a key this locked server
 * does not hold"). The slot it came from is passed over at this address for this
 * load, nothing is dropped, and who answered there before is no longer
 * taken as known. Returns true when another slot's key would go there now - the
 * one to try (services/serverKeysApi.js keyStatus).
 */
export function keyRefusedHere(url) {
  const slot = slotFor(url)
  const sent = slot && getServerKey(url)?.key
  if (!sent) return false
  answeredAs.delete(slot.origin)
  refusedSlots.set(slot.origin, new Set([...(refusedSlots.get(slot.origin) || []), slot.name]))
  const next = getServerKey(url)?.key
  return !!next && next !== sent
}

/**
 * A SERVER REMOVED FROM THE SET (step 2): this browser stops offering
 * its key there. The key is dropped from that server's slot, if one is held.
 */
export function dropServerKey(server_id) {
  const map = readKeys()
  if (!server_id || !map[server_id]) return false
  delete map[server_id]
  writeKeys(map)
  return true
}

/**
 * Where this browser is paired: the first address of each server it holds a
 * key for (where it was paired, or saved), except `url`'s own server.
 */
export function pairedElsewhere(url) {
  const own = slotFor(url)?.name
  return Object.entries(readKeys()).filter(([name, e]) => name !== own && e?.key && e.addresses?.length).map(([, e]) => e.addresses[0])
}

/** The addresses whose keys still wait for their server to be known. */
export function waitingKeyOrigins() {
  return Object.keys(readKeys()).filter(isOriginSlot)
}

/** The server at this address said who it is: its waiting key moves under that id. */
export function fileWaitingKey(origin, server_id) {
  const map = readKeys()
  if (!server_id || !map[origin]) return
  answeredAs.set(origin, server_id)
  fileUnder(map, origin, server_id)
  settleAt(map, origin, server_id)
  writeKeys(map)
}

// Random bytes from getRandomValues, which - unlike crypto.randomUUID - also
// works on a plain-http page served from a Tailscale address.
function randomBase64Url(bytes) {
  const buf = new Uint8Array(bytes)
  crypto.getRandomValues(buf)
  let s = ''
  for (const b of buf) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// A DEVICE'S NAME: the one the person gave it, else what is truly known.
// "Browser on Win32" on every Windows machine told none of them apart. The
// browser and the system come from the user agent; the machine is known only
// on the server's own computer (nameDeviceOnServerComputer). Elsewhere a short
// code of the device's own tells two alike apart: "Edge on Windows (k3m9)".
const NAME_CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'   // no look-alikes

function browserName(ua) {
  if (/Edg(A|iOS)?\//.test(ua)) return 'Edge'
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox'
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome'
  if (/Safari\//.test(ua)) return 'Safari'
  return 'Browser'
}

function systemName(ua) {
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/iPad/.test(ua)) return 'iPad'
  if (/Android/.test(ua)) return 'Android'
  if (/CrOS/.test(ua)) return 'ChromeOS'
  if (/Windows/.test(ua)) return 'Windows'
  if (/Macintosh|Mac OS X/.test(ua)) return 'macOS'
  if (/Linux/.test(ua)) return 'Linux'
  return null
}

const userAgent = () => (typeof navigator !== 'undefined' && navigator.userAgent) || ''

function defaultDeviceName(device_id) {
  const ua = userAgent()
  const code = [...device_id.replace(/^dev-/, '').slice(0, 4)].map(c => NAME_CODE_CHARS[c.charCodeAt(0) % NAME_CODE_CHARS.length]).join('')
  const system = systemName(ua)
  return `${browserName(ua)}${system ? ` on ${system}` : ''} (${code})`
}

/** What is kept: { device_id, device_name? } - a name only when one was given. */
function savedDevice() {
  try {
    const saved = JSON.parse(localStorage.getItem(DEVICE_STORAGE) || 'null')
    if (saved && saved.device_id) return saved
  } catch { /* make a new one */ }
  const device = { device_id: `dev-${randomBase64Url(12)}` }
  try { localStorage.setItem(DEVICE_STORAGE, JSON.stringify(device)) } catch { /* ignore */ }
  return device
}

function saveDeviceName(device_name) {
  const { device_id } = savedDevice()
  try { localStorage.setItem(DEVICE_STORAGE, JSON.stringify(device_name ? { device_id, device_name } : { device_id })) } catch { /* ignore */ }
}

/** This device's identity, created on first use. Self-reported, so labels not proof. */
export function getDevice() {
  const { device_id, device_name } = savedDevice()
  return { device_id, device_name: device_name || defaultDeviceName(device_id) }
}

export function setDeviceName(name) {
  saveDeviceName(String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64))
  try { window.dispatchEvent(new Event(SERVER_KEYS_CHANGED)) } catch { /* ignore */ }
}

/**
 * This browser is on the computer of the server named `serverName` (a page at
 * localhost of that server): unless the person named it, it is named after
 * that computer - "Edge on LAPTOP" - and keeps that name everywhere.
 */
export function nameDeviceOnServerComputer(serverName) {
  if (!serverName || savedDevice().device_name) return
  saveDeviceName(`${browserName(userAgent())} on ${serverName}`)
}

/**
 * WHICH SERVER A REQUEST IS MEANT FOR: set by services/fleet.js (meantFor),
 * which knows which member this page uses each address for. Named on every
 * request and socket to that address, so a server that is not that one refuses
 * it (clarity-server lib/meantFor.js). Null: no one in particular.
 */
let meantAt = () => null
export function setMeantFor(fn) { meantAt = typeof fn === 'function' ? fn : () => null }
const MEANT_FOR_HEADER = 'x-clarity-server-id'

/** What a socket presents in its handshake to this server. */
export function socketAuthFor(url) {
  const { device_id, device_name } = getDevice()
  const entry = getServerKey(url)
  const server_id = meantAt(url) || undefined
  return { token: entry ? entry.key : undefined, device_id, device_name, ...(server_id ? { server_id } : {}) }
}

/**
 * A Clarity server this app knows: one in the fleet list, or the one serving
 * this page. Only these are told who this device is.
 */
function isKnownServer(url) {
  const slot = slotFor(url)
  if (!slot) return false
  return !!slot.id || (typeof window !== 'undefined' && slot.origin === window.location.origin)
}

/**
 * Attach the right server's key to every fetch aimed at a server this browser
 * holds a key for - and who this device is to every fetch aimed at a Clarity
 * server it knows, key or not. Nothing is added to requests for any other
 * origin, so neither a key nor the device id ever leaks to a third party.
 *
 * THE DEVICE ID WITHOUT A KEY (2026-11-06): a server takes a change as the
 * app's only when it carries the device id (lib/controlLog.js). Sent only with
 * a key, every change made in the app on a server with no keys - deleting,
 * creating, grouping a project - was announced as "something other than the
 * app" did it.
 * Installed once, at module load, before any request fires.
 */
function installKeyFetch() {
  if (typeof window === 'undefined' || window.__clarityKeyFetch) return
  const original = window.fetch.bind(window)
  window.__clarityKeyFetch = true
  window.fetch = (input, init) => {
    try {
      // A path with no server name ('/api/client-log') is aimed at the server
      // that served this page: read it as the full address, or it would carry
      // no key and a keyed server would refuse it (2026-11-20, the page's
      // error and speech traces were all refused with 401).
      const raw = typeof input === 'string' ? input : (input && input.url) || ''
      const url = raw ? new URL(raw, window.location.href).href : ''
      const entry = url ? getServerKey(url) : null
      const meant = url ? meantAt(url) : null
      if (entry || meant || (url && isKnownServer(url))) {
        const { device_id, device_name } = getDevice()
        const headers = new Headers((init && init.headers) || (typeof input !== 'string' && input.headers) || {})
        if (entry && !headers.has('x-clarity-token') && !headers.has('authorization')) headers.set('x-clarity-token', entry.key)
        if (meant) headers.set(MEANT_FOR_HEADER, meant)
        headers.set('x-clarity-device', device_id)
        headers.set('x-clarity-device-name', encodeURIComponent(device_name))
        if (typeof input === 'string') return original(input, { ...(init || {}), headers })
        return original(new Request(input, { headers }))
      }
    } catch { /* fall through to the unmodified fetch */ }
    return original(input, init)
  }
}

installKeyFetch()
