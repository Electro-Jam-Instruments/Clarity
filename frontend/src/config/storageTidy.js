// frontend/src/config/storageTidy.js
//
// THE PAGE TIDIES ITS OWN STORED DATA AT EVERY START, before it connects
// (main.jsx, first line). A long-lived browser profile carried what older
// builds left: refusal marks kept for good, keys in an older shape, entries for
// servers it no longer lists. The page never needs a reload or its site data
// cleared, so the page itself puts its data right:
//
//   1. THE FORMAT VERSION (clarity_storage_version). Data an older build wrote
//      is converted ONCE, and what it no longer uses is deleted. Nothing is kept
//      for an old build to read.
//   2. ENTRIES FOR SERVERS IN NO LIST are removed, at every start: not this
//      page's server, not in its group, not added by the user - the server list
//      this page last read (clarity_fleet, services/fleet.js). With no list read
//      yet, nothing is removed.
//   3. AN ADDRESS ANOTHER SERVER STATES comes off a key (rc25 Pass A): a slot for
//      an earlier install of a machine kept that machine's addresses, and its key
//      was sent there. The proof is the same list: another server's own statement
//      names the address, and the slot's server - in the list by a statement of
//      its own without it - does not (config/serverKeys.js listedElsewhere). A
//      server that is offline is still listed with the addresses it last stated,
//      so its key keeps them. A slot left with no address goes.
//
// Refusals are never stored (config/serverKeys.js markRefused): every load
// proves again which keys work. A key is dropped only when its server says it
// was removed (dropRevokedKey), or the server was removed (dropServerKey).

const VERSION = 'clarity_storage_version'
export const STORAGE_VERSION = 3

const KEYS = 'clarity_server_keys'
const FLEET = 'clarity_fleet'
const DEVICE = 'clarity_device'

// Version 1 (no version stored): keys no build reads any more.
const LEFTOVERS = ['clarity_key_refused_at', 'clarity_discovery_seen', 'clarity_rail_active_sort', 'clarity_record_copies', 'clarity_show_claude_chat']

// Per server, by id: { [server_id]: ... } maps, [server_id] lists, and one key per server.
const BY_ID_MAPS = [KEYS, 'clarity_fleet_address']
const BY_ID_LISTS = ['clarity_fleet_hidden', 'clarity_fleet_quiet']
const CACHE_PREFIX = 'clarity_server_cache_'
// Per server, by address.
const BY_URL_MAPS = ['clarity_server_status']
const START_PREFIX = 'clarity_server_start:'

import { listedElsewhere } from './serverKeys.js'

const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch { return null } }
const write = (k, v) => localStorage.setItem(k, JSON.stringify(v))
const originOf = (url) => { try { return new URL(url).origin } catch { return null } }
const isOrigin = (name) => /^https?:\/\//.test(name)

/** Version 1 to 2: refusal marks go; a key keeps only a key and the addresses it goes to. */
function fromVersionOne(fleet) {
  for (const k of LEFTOVERS) localStorage.removeItem(k)
  const keys = read(KEYS)
  if (keys && typeof keys === 'object') {
    const next = {}
    for (const [name, e] of Object.entries(keys)) {
      if (!e || typeof e.key !== 'string' || !e.key) continue   // a slot holding only refusal marks
      const { refused, ...entry } = e
      // A key saved before keys knew their addresses: those the list gave its server then, and the
      // page's own address for the page's server - what it was already sent to.
      if (!Array.isArray(entry.addresses)) {
        const listed = (fleet?.servers || []).find(s => s.server_id === name)?.addresses || []
        const own = fleet?.server_id === name && fleet.local ? [originOf(fleet.local)] : []
        entry.addresses = isOrigin(name) ? [name] : [...new Set([...own, ...listed])].filter(Boolean)
      }
      next[name] = entry
    }
    write(KEYS, next)
  }
  // An old default saved as if given ("Browser on Win32", rc16 item 6): not a name a person chose.
  const device = read(DEVICE)
  if (device?.device_id && /^Browser on .+$/.test(device.device_name || '')) write(DEVICE, { device_id: device.device_id })
}

/** Every start: what is kept for a server in no list goes. */
function dropUnlisted(fleet, pageOrigin) {
  if (!Array.isArray(fleet?.servers) || !fleet.servers.length) return
  const ids = new Set([fleet.server_id, ...fleet.servers.map(s => s.server_id)].filter(Boolean))
  const urls = new Set([pageOrigin, originOf(fleet.local), ...fleet.servers.flatMap(s => s.addresses || []).map(originOf)].filter(Boolean))
  const known = (name) => (isOrigin(name) ? urls.has(originOf(name)) : ids.has(name))
  for (const k of BY_ID_MAPS) {
    const map = read(k)
    if (map && typeof map === 'object') write(k, Object.fromEntries(Object.entries(map).filter(([name]) => known(name))))
  }
  for (const k of BY_ID_LISTS) {
    const list = read(k)
    if (Array.isArray(list)) write(k, list.filter(id => ids.has(id)))
  }
  for (const k of BY_URL_MAPS) {
    const map = read(k)
    if (map && typeof map === 'object') write(k, Object.fromEntries(Object.entries(map).filter(([url]) => urls.has(originOf(url)))))
  }
  for (const k of Object.keys(localStorage)) {
    if ((k.startsWith(CACHE_PREFIX) && !ids.has(k.slice(CACHE_PREFIX.length))) || (k.startsWith(START_PREFIX) && !urls.has(originOf(k.slice(START_PREFIX.length))))) localStorage.removeItem(k)
  }
}

/** Every start: an address the list shows is another server's comes off a key's addresses. */
function dropAddressesOfOthers(fleet) {
  const keys = read(KEYS)
  if (!keys || typeof keys !== 'object' || !Array.isArray(fleet?.servers) || !fleet.servers.length) return
  const next = {}
  for (const [name, e] of Object.entries(keys)) {
    const addresses = isOrigin(name) || !Array.isArray(e?.addresses) ? e?.addresses : e.addresses.filter(a => !listedElsewhere(fleet, originOf(a), name))
    if (!Array.isArray(addresses) || addresses.length) next[name] = Array.isArray(addresses) ? { ...e, addresses } : e
  }
  write(KEYS, next)
}

/**
 * Version 2 to 3 (#70): the show buttons are per session, one key each
 * (clarity_show:<project>). The global tool-call and thinking choices go; a
 * session's own sub-agents choice moves into its key.
 */
function fromVersionTwo() {
  localStorage.removeItem('showToolCalls')
  localStorage.removeItem('showThinking')
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith('showSubagents:')) continue
    const project = k.slice('showSubagents:'.length)
    if (localStorage.getItem(k) === 'false' && !localStorage.getItem(`clarity_show:${project}`)) {
      write(`clarity_show:${project}`, { subagents: false })
    }
    localStorage.removeItem(k)
  }
}

/** The start-up step. Never throws: a browser without storage starts as it would have. */
export function tidyStorage(pageOrigin = typeof window !== 'undefined' ? window.location.origin : null) {
  try {
    const fleet = read(FLEET)
    const version = Number(localStorage.getItem(VERSION)) || 1
    if (version < 2) fromVersionOne(fleet)
    if (version < 3) fromVersionTwo()
    localStorage.setItem(VERSION, String(STORAGE_VERSION))
    dropUnlisted(fleet, pageOrigin)
    dropAddressesOfOthers(fleet)
  } catch { /* no storage, or full: nothing to tidy */ }
}
