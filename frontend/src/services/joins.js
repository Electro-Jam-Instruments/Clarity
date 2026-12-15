// frontend/src/services/joins.js
//
// JOINING SERVERS, AS THE PAGE SAYS IT (TODO 023, 5.3, 6(c), 7.6): the words,
// as pure functions, and what the page does when its server has joined.
//
// The joining server's page asks its OWN server to join another's set; the
// other server makes the code; the decision reaches this page as
// join-decided. Approved, the browser that asked is handed a key from the set
// - one pairing that covers every member (services/pairing.js keepPairedKey).
//
// THE PAGE THAT ASKED COLLECTS ITS RESULT (review M4, 2026-11-21). Its own
// server holds the decision, and the key, until this page collects it with the
// one-time secret its join request was answered with - kept here, in
// localStorage, so a reload does not lose it. Collected on join-decided, when
// the page loads (watchJoinResults), and when Settings > Servers opens
// (JoinServer). An open Join dialog shows the result; otherwise it is said.
//
// EVERY TAB OF THIS BROWSER SHARES THAT SECRET, and the server hands the
// result out once: the tab that collects it tells the others, without the key
// (rc16 item 3). An open Join dialog in any of them shows it - the one that
// asked, or one left open - so none is left on the code with Cancel. A tab
// with no dialog open says nothing: the tab that collected said it.

import { keepPairedKey, clockWords } from './pairing.js'
import { listWords } from './recordCopy.js'
import { collectJoinResult } from './serverKeysApi.js'
import { announce } from './liveRegion'
import { SET_WORDS } from '@shared/config/setWords.js'

const PICKUP_STORAGE = 'clarity_join_pickup'   // { [server url]: collect_secret }
const DONE_STORAGE = 'clarity_join_done'       // set and removed at once: the storage event tells the other tabs
/** window event: { serverUrl, result, said }. An open Join dialog cancels it (preventDefault) and shows it. */
export const JOIN_RESULT = 'clarity-join-result'

export const joinedText = (target, names) =>
  `Joined ${target}. The members are ${listWords(names)}, and this browser is paired with them.`
export const askedText = (target, code, expires_at) =>
  `Asked ${target}. Any device paired with ${target}'s group can approve it. Code: ${code}. The request lasts 5 minutes${expires_at ? `, until ${clockWords(expires_at)}` : ''}.`
export const deniedText = (target) => `${target} denied the request.`
export const expiredText = (target) => `The request to ${target} expired after 5 minutes. Ask again.`
export const alreadyText = (target) => `This server is already joined with ${target}.`
export const needsNetworkText = (target) => `To join ${target}, this server must let other devices reach it. They still need pairing.`
export const notALinkText = 'That isn\'t a join link. Copy it again from Make a join link on the other server.'
export const linkFailedText = "That join link didn't work. It may have been used, or be more than 10 minutes old."
export const joinLinkHint = (expires_at) =>
  `Copy it and paste it into Join a server on the other server. It works once, until ${clockWords(expires_at)}.`

/** The Servers table's "Joined" column (5.3): "Yes, joined 20 Nov", or "No, needs pairing". */
export function joinedWords(member) {
  if (!member) return 'No, needs pairing'
  const d = new Date(member.joined_at)
  return Number.isNaN(d.getTime()) ? 'Yes' : `Yes, joined ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
}

/**
 * The Join dialog, on a server with devices of its own (wording 34), and - for
 * a server already in a set - that joining another means leaving it first.
 */
export function replaceWarning(here, others, leaving = []) {
  const leaves = leaving.length ? ` This server leaves its group first: ${listWords(leaving)} will stop using it.` : ''
  return `${others.length ? SET_WORDS.joinOwnDevicesCome(here, others.length) : ''}${leaves}`.trim() || null
}

// The server joined refused, in its own words (shared/config/setWords.js): already in the set or
// waiting to rejoin it, a server that waits itself or is removing one, a key removed as lost, a full set.
const SET_REFUSALS = ['waiting-to-rejoin', 'waiting', 'removing', 'full', 'lost-key', 'id-taken']

/**
 * What was typed in "Server name, or a join link", as the body of POST
 * /api/fleet/join: a join link; an address - it has a scheme (http://) or a
 * port (home-server:3008) - asked at once; otherwise a name, which the server
 * looks for (clarity-server/lib/joins.js findByName).
 */
export function typedJoin(typed) {
  if (typed.startsWith('clarity-join:')) return { join_link: typed }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) || /^(\[[^\]\s]+\]|[^\s:/[\]]+):\d+$/.test(typed)) return { address: typed }
  return { name: typed }
}

/** What a refusal from POST /api/fleet/join says, under the field. */
export function refusalText(r, target) {
  switch (r.reason) {
    case 'already-member': return r.error || alreadyText(r.target?.server_name || target)
    case 'not-a-join-link': return notALinkText
    case 'link-unknown': return linkFailedText
    case 'rate-limited': return `${r.target?.server_name || target} isn't taking requests from this server until ${clockWords(r.retry_after)}.`
    default: return SET_REFUSALS.includes(r.reason) && r.error ? r.error : `Couldn't join ${target}: ${r.error}`
  }
}

/**
 * THIS SERVER JOINED: the key handed to this browser is kept for it and for
 * every member, and the sentence to say. Null when it was not approved.
 * @param {string} url   this page's own server
 * @param {object} d     join-decided
 */
export function tookJoin(url, d) {
  if (d?.decision !== 'approved') return null
  const members = d.members || []
  // THE JOIN'S KEY REPLACES THIS PAGE'S KEY for its own server and every member the answer lists (identity step 2).
  if (d.browser_key?.key) keepPairedKey(url, { ...d.browser_key, server_id: d.server_id, members }, { replace: true })
  const target = d.target?.server_name || 'the other server'
  const names = [target, ...members.filter(m => m.server_name !== target).map(m => m.server_name), d.server_name].filter(Boolean)
  return joinedText(target, [...new Set(names)])
}

/** What a decision that was not approved says. */
export function decisionText(d) {
  const name = d?.target?.server_name || 'the other server'
  if (d?.decision === 'refused' && d.error) return d.error   // refused in words when it was approved: the set changed since it asked
  return d?.decision === 'denied' ? deniedText(name) : d?.decision === 'expired' ? expiredText(name) : `Couldn't join ${name}: ${d?.error || d?.decision}`
}

function pickups() {
  try { return JSON.parse(localStorage.getItem(PICKUP_STORAGE) || '{}') || {} } catch { return {} }
}
function writePickups(map) {
  try { localStorage.setItem(PICKUP_STORAGE, JSON.stringify(map)) } catch { /* quota */ }
}

/** POST /api/fleet/join answered with a collect_secret: keep it until the result is collected. */
export function holdJoinPickup(url, collect_secret) {
  if (url && collect_secret) writePickups({ ...pickups(), [url]: collect_secret })
}

const collecting = new Map()   // url -> the collection under way, so one result is said once

/**
 * Collect this page's join result from its server at `url`, if it holds a
 * secret for one: the key is kept (tookJoin), and the result is shown by an
 * open Join dialog or said. Resolves to the result, or null (none, still
 * waiting, or the server could not be asked - the secret is kept for next time).
 */
export function collectJoin(url) {
  const secret = pickups()[url]
  if (!secret) return Promise.resolve(null)
  if (collecting.has(url)) return collecting.get(url)
  const run = (async () => {
    const r = await collectJoinResult(url, secret)
    if (r.ok && r.decision === 'waiting') return null
    if (r.ok || r.status === 404) {
      const map = pickups()
      if (map[url] === secret) { delete map[url]; writePickups(map) }
    }
    if (!r.ok) return null
    const { browser_key, ...told } = r
    try { localStorage.setItem(DONE_STORAGE, JSON.stringify({ serverUrl: url, result: told })); localStorage.removeItem(DONE_STORAGE) } catch { /* quota */ }
    if (!showJoin(url, r)) announce(tookJoin(url, r) || decisionText(r))
    return r
  })().finally(() => collecting.delete(url))
  collecting.set(url, run)
  return run
}

/** Hands a result to this tab's open Join dialog: true when one showed it. */
function showJoin(url, r) {
  const said = tookJoin(url, r) || decisionText(r)
  return !window.dispatchEvent(new CustomEvent(JOIN_RESULT, { cancelable: true, detail: { serverUrl: url, result: r, said } }))
}

/**
 * For the app's lifetime: collect every held result now (a reload), and on
 * each join-decided; and show a result another tab collected. Returns the stop.
 */
export function watchJoinResults() {
  for (const url of Object.keys(pickups())) collectJoin(url)
  const on = (e) => { const { serverUrl, event } = e.detail || {}; if (event === 'join-decided' && serverUrl) collectJoin(serverUrl) }
  const fromTab = (e) => {
    if (e.key !== DONE_STORAGE || !e.newValue) return
    try { const { serverUrl, result } = JSON.parse(e.newValue); if (serverUrl && result) showJoin(serverUrl, result) } catch { /* not ours */ }
  }
  window.addEventListener('clarity-access-notice', on)
  window.addEventListener('storage', fromTab)
  return () => { window.removeEventListener('clarity-access-notice', on); window.removeEventListener('storage', fromTab) }
}
