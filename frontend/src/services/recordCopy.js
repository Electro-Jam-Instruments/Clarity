// frontend/src/services/recordCopy.js
//
// A SET'S MEMBERS, AS THIS BROWSER SEES THEM (TODO 023, 7.8).
//
// The members copy key records among themselves: a pairing or a removal on any
// member reaches every member from the servers (clarity-server lib/fleet.js,
// Brett 2026-11-21). The browser copies nothing. What is left here:
//
//   - ONE PAIRING COVERS EVERY MEMBER, INCLUDING ONE THAT JOINS LATER
//     (keyMembersOf): this browser's key for a server is kept for each of that
//     server's members it holds no key for, at the addresses the server
//     recorded for it. Asked when the server says a server joined it, and each
//     time this browser's socket to a keyed server connects - so a member that
//     joined while this page was closed gets the key too. And when a key its
//     server refused is dropped: the servers this browser is still paired with
//     are asked again, so the set's key takes its place with no reload.
//   - Which members hold which device (membersHolding, serversWords), for the
//     Servers column in Settings > Devices.

import { getServerKey, setMemberKey, SERVER_KEY_REFUSED } from '../config/serverKeys.js'
import { fleetServers } from './fleet.js'
import { getKeyRecords } from './serverKeysApi.js'
import { SERVER_SOCKET_CONNECTED } from './socketConnection.js'
import { announceAfterDialogs } from './liveRegion'
import { SET_WORDS } from '@shared/config/setWords.js'

/** "A", "A and B", "A, B and C". */
export function listWords(names) {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * OTHER SERVERS THAT WON'T TAKE THIS BROWSER (no key for them, or one they
 * refuse), said as one sentence for all that began at once (rc12): what is
 * wrong, and what to do - never "could not connect", which a server that
 * answered and refused is not.
 *   "Not paired with LAPTOP yet. Pair it, or join it to this group."
 *   "Not paired with LAPTOP and WORKSTATION yet. Pair them, or join them to this group."
 */
/**
 * Of the servers that refuse this page, those to say "Not paired" for: never one this page's own
 * server removed from the group - it is dropped, not unpaired (rc15 item 3).
 */
export function notPairedToSay(urls, idOf, removedIds) {
  return urls.filter(u => !removedIds.has(idOf(u)))
}

export function notPairedText(names) {
  const them = names.length > 1 ? 'them' : 'it'
  return `Not paired with ${listWords(names)} yet. Pair ${them}, or join ${them} to this group.`
}

/** The Servers column: "HOME-SERVER, WORKSTATION. Not yet on Laptop." */
export function serversWords(key_id, here, members) {
  const on = [here, ...members.filter(m => m.active?.has(key_id)).map(m => m.name)]
  const not = members.filter(m => !m.active?.has(key_id)).map(m => m.name)
  return `${on.join(', ')}.${not.length ? ` Not yet on ${not.join(', ')}.` : ''}`
}

const memberName = (m) => m.server_name || m.server_id

/** The address this browser uses for a member and holds a key at - or null. */
function memberUrl(m) {
  const listed = fleetServers().find(s => s.server_id === m.server_id)?.url
  return [listed, ...(m.addresses || [])].filter(Boolean).find(u => getServerKey(u)) || null
}

/** Every member's active key ids, for the Servers column: [{ name, active: Set | null }] (null: not known here). */
export async function membersHolding(url) {
  const got = await getKeyRecords(url)
  if (!got.ok) return []
  return Promise.all(got.members.filter(m => !m.removed_by).map(async (m) => {
    const at = memberUrl(m)
    const theirs = at ? await getKeyRecords(at) : null
    return { name: memberName(m), active: theirs?.ok ? new Set(theirs.records.filter(r => !r.removed_at).map(r => r.key_id)) : null }
  }))
}

/**
 * HOW MANY SERVERS EVERY PAIRING WORKS ON: the number of members when each one
 * answers this browser and holds the same devices as the rest - else 0. Only
 * then may a page say so (rc16 item 1: never claim a device works where it doesn't).
 */
export async function worksEverywhere(url) {
  const members = await membersHolding(url)
  if (members.length < 2 || members.some(m => !m.active)) return 0
  const [first, ...rest] = members.map(m => [...m.active].sort().join(' '))
  return rest.every(a => a === first) ? members.length : 0
}

// A SERVER JOINING IS SAID ONCE PER PAGE (rc16 item 4), whichever says it first:
// the approve dialog that approved it, the one that shows it approved elsewhere,
// or member-merged from any member. Forgotten when it stops being a member, so
// joining again is said again.
const joinsSaid = new Set()
/** The first word of `server_id` joining on this page? Marks it said. */
export function firstOfJoin(server_id) {
  if (!server_id) return true
  if (joinsSaid.has(server_id)) return false
  joinsSaid.add(server_id)
  return true
}
export const forgetJoin = (server_id) => { joinsSaid.delete(server_id) }

/** member-merged: "LAPTOP joined the group, approved on WORKSTATION." - once, after any open dialog, with how far pairings reach when that is true. */
export async function sayJoined(url, { text, joined }) {
  if (!firstOfJoin(joined)) return
  const n = await worksEverywhere(url)
  announceAfterDialogs(n ? `${text} ${SET_WORDS.pairingsEverywhere(n)}` : text)
}

/**
 * THIS BROWSER'S KEY FOR `url`, KEPT FOR EVERY MEMBER OF ITS SET it holds no
 * key for (config/serverKeys.js setMemberKey keeps one it already holds). The
 * members are that server's own record of them (D22). Nothing when this
 * browser holds no key for `url`, or the server cannot be asked. `again`: the group changed, so a
 * member that refused the key, or has not taken it yet, is offered it once more (setMemberKey).
 */
export async function keyMembersOf(url, { again = false } = {}) {
  const mine = getServerKey(url)
  if (!mine) return
  const got = await getKeyRecords(url)
  if (!got.ok) return
  // A removed member's marker is kept in the list: no key goes there (step 2).
  for (const m of got.members || []) {
    if (m?.server_id && !m.removed_by) setMemberKey(m.server_id, { key_name: mine.key_name, key: mine.key, addresses: m.addresses }, { again })
  }
}

/**
 * Keep this browser's key on every member (ServerContext, once): when the group
 * changes - a server joined it or became a member through another, its own join
 * was decided, or a member's devices reached it (the moment a member that
 * refused this browser in the join gap holds the group's record) - offered
 * again; when a socket to a server this browser holds a key for connects; and,
 * when a server first refuses this browser's key on this load (the set's key
 * may take its place: config/serverKeys.js setMemberKey), for every server this
 * browser holds a key for. Returns the stop.
 */
const GROUP_CHANGED = new Set(['server-joined', 'member-merged', 'join-decided', 'key-merged'])

export function watchMemberKeys() {
  const onNotice = (e) => {
    const { serverUrl, event } = e.detail || {}
    if (GROUP_CHANGED.has(event) && serverUrl) keyMembersOf(serverUrl, { again: true })
  }
  const onConnected = (e) => { const url = e.detail?.serverUrl; if (url && getServerKey(url)) keyMembersOf(url) }
  const onRefused = () => { for (const s of fleetServers()) if (s.url && getServerKey(s.url)) keyMembersOf(s.url) }
  window.addEventListener('clarity-access-notice', onNotice)
  window.addEventListener(SERVER_SOCKET_CONNECTED, onConnected)
  window.addEventListener(SERVER_KEY_REFUSED, onRefused)
  return () => {
    window.removeEventListener(SERVER_KEY_REFUSED, onRefused)
    window.removeEventListener('clarity-access-notice', onNotice)
    window.removeEventListener(SERVER_SOCKET_CONNECTED, onConnected)
  }
}
