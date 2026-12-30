// frontend/src/services/sessionControlNotice.js
//
// WHAT EVERY PAGE HEARS ABOUT CLARITY TO CLARITY CONTROL (TODO 023, 4.10, 5.4,
// 5.9, 7.12). Polite, one signal per event, nothing moves focus.
//
//   session-control-changed     "On. 4 running sessions will restart between turns
//                               to get a pass." / "Off. 3 passes cancelled."
//   session-restarted-for-pass  said ONCE, from the last one (restarts_waiting 0),
//                               which carries the whole batch: "Restarted
//                               GardenApp, PhotoSorter and Admin agent with passes."
//   control-by-session          what one session did over one connection (one
//                               clarity-control command), sent by the server once
//                               that connection closes, with its actions: one
//                               sentence, "GardenApp restarted PhotoSorter on WORKSTATION."
//                               Only when the person chose to hear it ("program_actions"
//                               in accessibilityPrefs.js, off at first).
//
// No timer and nothing gathered here: each event already is the batch (Brett's
// rule - no timers as fixes; this replaced a 3-second page-side delay).

import { isSaid } from './accessibilityPrefs.js'

export const SESSION_CONTROL_EVENTS = ['session-control-changed', 'session-restarted-for-pass', 'control-by-session']

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
const clean = (s, dflt) => String(s || dflt).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 32)

/** "On. 4 running sessions will restart between turns to get a pass." (5.4) */
export function describeSwitch(data = {}) {
  if (!data.session_control) return `Off. ${plural(data.passes_cancelled || 0, 'pass', 'passes')} cancelled.`
  const n = (data.restarts_waiting || []).length
  return n
    ? `On. ${plural(n, 'running session', 'running sessions')} will restart between turns to get a pass.`
    : 'On. No session is running, so none needs to restart.'
}

/**
 * One sentence for one session's actions on one server, in order:
 * "GardenApp restarted PhotoSorter on WORKSTATION and sent it 2 messages."
 * A stop then a start of the same session is said as "restarted".
 */
export function describeActions(sessionName, serverName, actions) {
  const targets = []
  for (const a of actions) {
    const name = clean(a.project_name || a.project_id, 'a session')
    let t = targets.find(x => x.name === name)
    if (!t) targets.push(t = { name, verbs: [], sent: 0 })
    if (a.words === 'sent a message to') t.sent++
    else if (a.words === 'started' && t.verbs.at(-1) === 'stopped') t.verbs[t.verbs.length - 1] = 'restarted'
    else if (t.verbs.at(-1) !== a.words) t.verbs.push(a.words)
  }
  const parts = targets.map(t => {
    const named = `${t.name} on ${serverName}`
    const said = t.verbs.map((v, i) => (i === 0 ? `${v} ${named}` : `${v} it`))
    if (t.sent) said.push(t.verbs.length ? `sent it ${plural(t.sent, 'message', 'messages')}` : `sent ${named} ${plural(t.sent, 'message', 'messages')}`)
    return list(said)
  })
  return `${clean(sessionName, 'A session')} ${parts.join('; ')}.`
}

/**
 * @param {(text: string) => void} say   the one live region, politely
 * @returns {(serverName: string, event: string, data: object) => boolean}  true when the event was one of these
 */
export function sessionControlSpeaker(say) {
  return (serverName, event, data = {}) => {
    if (event === 'session-control-changed') {
      say(describeSwitch(data))
      return true
    }
    if (event === 'session-restarted-for-pass') {
      if ((data.restarts_waiting || 0) > 0) return true
      const ok = (data.restarted || []).map(n => clean(n, 'A session'))
      const failed = (data.failed || []).map(n => clean(n, 'A session'))
      const said = []
      if (ok.length) said.push(`Restarted ${list(ok)} with passes.`)
      if (failed.length) said.push(`Couldn't restart ${list(failed)} to give ${failed.length === 1 ? 'it' : 'them'} a pass.`)
      if (said.length) say(said.join(' '))
      return true
    }
    if (event === 'control-by-session') {
      if (isSaid('program_actions') && Array.isArray(data.actions) && data.actions.length) say(describeActions(data.session_name, serverName, data.actions))
      return true
    }
    return false
  }
}
