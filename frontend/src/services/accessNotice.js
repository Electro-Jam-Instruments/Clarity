// frontend/src/services/accessNotice.js
//
// WHAT A LOCKED SERVER TELLS EVERY PAGE ABOUT WHO CAN USE IT (TODO 023, 4.7,
// 4.10, 7.11, 7.12), as one sentence each. One signal per event: these are
// announced, and nothing moves focus. Refusals are never announced (D8).
//
//   pair-link-by-command   assertive: the clarity-pair command made a link
//   key-paired             a device was paired (by a link, or by a clarity-pair link;
//                          one paired by an approved request is the approve dialog's to say);
//                          assertive when "Use this browser" paired it, as loud as clarity-pair
//   key-removed            a device was removed (Settings > Devices > Remove). The copy
//                          another member takes of it (removed_by) is not said: the
//                          server it was removed on says it, once - the lists still update
//   key-merged             a device another member added reached this server: the lists update,
//                          nothing is said - one line per device per member was a burst, and
//                          "works on ... too" claimed what no page had checked (rc16 item 4)
//   member-merged          a server another member passed on is a member here now: "LAPTOP joined
//                          the group, approved on WORKSTATION." ONCE per page, whichever members tell it
//                          (services/recordCopy.js sayJoined), with "Your pairings work on all
//                          4 servers." only when every member holds the same devices
//   listen-changed         the server now lets other devices reach it, or only its own computer
//   server-joined          a server joined this one's set by a join link ("Laptop joined
//                          HOME-SERVER."); one approved here is the approve dialog's to say
//   join-decided           this server's own join: the Join dialog says it (focus moves there)
//   member-removed         a member is no longer one here: the lists update, nothing is said -
//                          set-changed says what happened (identity step 2)
//   set-changed            this server signed a fresh set (identity step 2). The page where the
//                          person pressed Remove says it in its dialog (here); every other page:
//                          "LAPTOP was removed from the set on HOME-SERVER." (wording 21), or
//                          "LAPTOP left the set." (31)
//   set-waiting            THIS server trusts less and works alone: removed ("LAPTOP was removed
//                          from the set on HOME-SERVER. It works alone now."), changed while away
//                          (wording 20), or a tie it cannot settle (24)
//   set-rejoined           THIS server is back in its set (18)
//   set-split              two changes at once were both kept (22), or a rival changed nothing (23)
//   set-progress           a Remove under way: the Remove dialog shows it; when it is done, the one
//                          sentence of what came of it is said here, on the remover's pages
// Every sentence of identity step 2 is in shared/config/setWords.js.
//
// The page that made a change hears it here too, in the same words as every
// other page: it does not say it again itself. A server joining is the one
// exception: it is said once per page (services/recordCopy.js sayJoined).

import { SET_WORDS } from '@shared/config/setWords.js'

/** What a finished removal says (wording 13, 14, 15): who went, and who did not answer and needs to rejoin. */
export function doneWords(gone, here, done) {
  if (done.away?.length) return SET_WORDS.doneSomeOff(gone, done.away)
  if ((done.members || []).length <= 1) return SET_WORDS.doneNoneLeft(gone, here)
  return SET_WORDS.doneAllOn(gone, done.members)
}

/**
 * THE KEY SLOTS A PAGE DROPS (identity step 2): this browser stops offering its key to a
 * server only when its OWN server signed the fresh set that removed it - final for that
 * server (Rule B). Any other notice drops nothing: a server that heard of a removal may
 * still be waiting, and its word is not this page's server's.
 * @returns {string[]} the server ids whose key slots go
 */
export function keySlotsToDrop(serverUrl, event, data, ownUrl) {
  if (event !== 'set-changed' || !serverUrl || serverUrl !== ownUrl) return []
  return (data?.removed || []).map(r => r?.server_id).filter(Boolean)
}

/** Every event this module speaks for. */
export const ACCESS_NOTICE_EVENTS = ['pair-link-by-command', 'key-paired', 'key-removed', 'key-merged', 'member-merged', 'member-removed', 'listen-changed', 'server-joined', 'join-decided',
  'set-changed', 'set-waiting', 'set-rejoined', 'set-split', 'set-progress']

const name32 = (n, fallback) => String(n || fallback).slice(0, 32)

/** "Phone, Tablet and Browser on LAPTOP" */
const listOf = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

/**
 * @param {string} serverName
 * @param {string} event   one of ACCESS_NOTICE_EVENTS
 * @param {object} data    the event's payload
 * @returns {{ text: string, assertive: boolean } | null}
 */
export function describeAccessNotice(serverName, event, data = {}) {
  const device = String(data.key_name || 'A device').slice(0, 32)
  switch (event) {
    case 'pair-link-by-command':
      return { text: `A pairing link was made on ${serverName} by the clarity-pair command`, assertive: true }
    case 'key-paired':
      // An approved request: the approve dialog is that event's one signal (5.6). A browser paired
      // by a join: the join is the event (server-joined).
      if (data.paired_how === 'request' || data.paired_how === 'join') return null
      if (data.paired_how === 'this-computer') return { text: `A browser on ${serverName}'s own computer was paired.`, assertive: true }
      return data.paired_how === 'command'
        ? { text: `${device} was paired on ${serverName} by a clarity-pair link`, assertive: false }
        : { text: `${device} is paired with ${serverName}.`, assertive: false }
    case 'key-removed':
      if (data.removed_by) return null
      return { text: `${device} removed from ${serverName}.`, assertive: false }
    case 'member-merged':
      return { text: SET_WORDS.memberJoined(name32(data.member_server_name, 'A server'), name32(data.introduced_by_name, 'another server')), assertive: false, joined: data.member_server_id || null }
    case 'set-changed': {
      if (data.here) return null   // the Remove dialog on the page that pressed it says it
      const removed = (data.removed || []).map(r => name32(r.server_name, 'A server'))
      if ((data.removed || []).every(r => r.how === 'left')) return { text: SET_WORDS.left(listOf(removed)), assertive: false }
      return { text: SET_WORDS.removedElsewhere(listOf(removed), name32(data.removed_by_name, 'another server')), assertive: false }
    }
    case 'set-waiting':
      if (data.why === 'removed') return { text: `${serverName} was removed from the group on ${name32(data.removed_by_name, 'another server')}. It works alone now.`, assertive: false }
      if (data.why === 'tie') return { text: SET_WORDS.tie(name32(data.a, 'one server'), name32(data.b, 'another'), serverName), assertive: false }
      return { text: SET_WORDS.waitingHere(serverName, listOf((data.removed || []).map(n => name32(n, 'A server'))) || 'A server', name32(data.made_by_name, 'another server'), (data.approvers || []).map(n => name32(n, 'a server'))), assertive: false }
    case 'set-progress':
      // A Remove pressed on this server, finished: ONE sentence, with who needs to rejoin (wording 13-15; rc15 item 3).
      if (data.step !== 'done') return null
      return { text: doneWords(listOf((data.removing || []).map(n => name32(n, 'A server'))), serverName, data), assertive: false }
    case 'set-rejoined':
      return { text: SET_WORDS.backIn(serverName), assertive: false }
    case 'set-split':
      if (data.why === 'rival') return { text: SET_WORDS.rivalNothing(name32(data.rival_name, 'A server')), assertive: false }
      return { text: SET_WORDS.twoAtOnce(name32(data.winner_name, 'one server'), name32(data.loser_name, 'another'), (data.removed || []).map(n => name32(n, 'a server')), name32(data.winner_name, 'one server')), assertive: false }
    case 'listen-changed':
      return data.listen === 'network'
        ? { text: `${serverName} now lets other devices reach it.`, assertive: false }
        : { text: `${serverName} is now reachable only from its own computer.`, assertive: false }
    case 'server-joined':
      return data.how === 'join-link' ? { text: `${String(data.joined_server_name || 'A server').slice(0, 32)} joined ${serverName}.`, assertive: false } : null
    default:
      return null
  }
}
