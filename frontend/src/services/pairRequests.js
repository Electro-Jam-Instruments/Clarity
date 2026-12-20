// frontend/src/services/pairRequests.js
//
// "ASK TO PAIR" AND THE APPROVE DIALOG (TODO 023, 5.5, 5.6, 7.5, 7.12): the
// words, as pure functions, and the queue the dialog shows.
//
//   pair-request          a device asks: every paired page opens the approve dialog
//   pair-request-decided  approved, denied, expired - or cancelled by the device,
//                         or withdrawn because the device paired another way
//
// A page is never shown its OWN device's request: it can't approve it.
//
// The dialog is the one signal (D11): no separate announcement, no shortcut.

import { clockWords } from './pairing.js'
import { SET_WORDS } from '@shared/config/setWords.js'

/** The socket events a paired page hears (hooks/useClaudeCodeSession relays them). */
export const PAIR_REQUEST_EVENTS = ['pair-request', 'pair-request-decided']

/** "Pairing request 1 of 2, for HOME-SERVER"; a server asking to join: "Join request 1 of 1, for HOME-SERVER"; an unlocked server asking to link (issue #64): "Link request 1 of 1, for HOME-SERVER". */
export function requestTitle(position, total, serverName, kind = 'device') {
  return `${({ server: 'Join', link: 'Link' })[kind] || 'Pairing'} request ${position} of ${total}, for ${serverName}`
}

/** The dialog's text: its accessible description, read when it opens. */
export function requestText(r) {
  if (r.kind === 'link') {
    return `A server named ${r.name}, from ${r.address}, wants to link with this server. Linked servers keep each other's addresses up to date. If you didn't just add it, deny it. It expires at ${clockWords(r.expires_at)}.`
  }
  if (r.kind === 'server') {
    return `A server named ${r.name}, from ${r.address}, wants to join. ${r.replaces_key ? `${SET_WORDS.replacesKey(r.name)} ` : ''}Code ${r.code_spoken}. Approving also pairs the browser that asked. It expires at ${clockWords(r.expires_at)}.`
  }
  return `${r.name}, from ${r.address}, wants to pair. Code ${r.code_spoken}. Check that the new device shows the same code. If you didn't just ask, deny it. It expires at ${clockWords(r.expires_at)}.`
}

/** What the dialog says when the request it shows was decided somewhere else, expired, or was withdrawn. */
export function endedText(r, decided, here = null) {
  const where = decided.by?.key_name
  switch (decided.decision) {
    case 'approved': return r.kind === 'server' ? SET_WORDS.memberJoined(r.name, here || 'another server') : `${r.name} was approved on ${where || 'another device'}.`
    case 'denied': return `${r.name} was denied on ${where || 'another device'}.`
    case 'cancelled': return `${r.name} cancelled the request.`
    case 'paired': return `${r.name} is paired now.`
    default: return 'This request expired.'
  }
}

/**
 * The queue after one event from one server. The request shown (the first)
 * keeps its place when it ends, with its words; one not yet shown just goes.
 * A request this page's own device made is never queued.
 * @param {Array} queue   [{ serverUrl, request_id, name, device_id, address, code_spoken, expires_at, ended? }]
 * @param {string} ownDeviceId  this page's device (config/serverKeys getDevice)
 * @param {string} [here]  the name of the server the request was made to: "LAPTOP joined the group, approved on WORKSTATION."
 */
export function nextQueue(queue, serverUrl, event, data = {}, ownDeviceId = null, here = null) {
  const same = (r) => r.serverUrl === serverUrl && r.request_id === data.request_id
  if (event === 'pair-request') {
    if (ownDeviceId && data.device_id === ownDeviceId) return queue
    return queue.some(same) ? queue : [...queue, { serverUrl, ...data, ended: null }]
  }
  if (event === 'pair-request-decided') {
    return queue.flatMap((r, i) => (!same(r) ? [r] : i === 0 ? [{ ...r, ended: endedText(r, data, here) }] : []))
  }
  return queue
}

/** The requester's words (5.5). */
export const REQUEST_DENIED = 'Your last request was denied.'
export const REQUEST_EXPIRED = 'Your last request expired after 5 minutes.'
export const codeDescription = (expires_at) =>
  `A paired device shows this code and asks to approve it. The request lasts 5 minutes, until ${clockWords(expires_at)}.`
export const rateLimitedText = (serverName, retry_after) =>
  `${serverName} isn't taking requests from this device until ${clockWords(retry_after)}.`
export const cannotReachText = (serverName) => `Couldn't reach ${serverName}. Check this device's connection.`
