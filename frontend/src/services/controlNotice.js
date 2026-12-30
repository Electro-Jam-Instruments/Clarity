// frontend/src/services/controlNotice.js
//
// SAY IT WHEN SOMETHING OTHER THAN THE APP DRIVES A SESSION (stage 1).
//
// The server records every control action and tells every page about one that
// did not come from the app (clarity-server/lib/controlLog.js: no browser
// Origin, no device id - what an agent's script looks like). This turns that
// notice into one sentence. Nothing is blocked yet.
//
// What a program does to a session or a project is said only when the person
// chose it ("program_actions" in accessibilityPrefs.js, off at first). A project
// deleted with its folder, an action on the server itself and one this page does
// not know are always said. The server's control log keeps every one.
//
// The same notice twice in a row is said once: an agent typing into a session
// sends one notice per message, and the first one is the news.

import { isSaid } from './accessibilityPrefs.js'

// Short, same verbs (Brett, 2026-12-23: "server: who did what to which session").
const VERBS = {
  'unified:start-session': 'started',
  'unified:stop-session': 'stopped',
  'unified:cancel': 'interrupted',
  'unified:send-message': 'typed into',
  'unified:set-effort': 'changed the effort of',
  'unified:set-model': 'changed the model of',
  'update': 'asked to update',
  'key-retire': 'retired an access key on',
  'pair-code-issued': 'made a pairing code for',
  'pair-code-redeemed': 'used a pairing code on',
  'project-create': 'created',
  'project-change': 'changed',
  'project-remove': 'removed',
  'project-delete': 'deleted with its folder',
  'project-group': 'grouped',
  'project-ungroup': 'took out of its group',
  'project-archive': 'archived',
  'project-restore': 'brought back'
}

// Actions on the server itself rather than one session.
const SERVER_ACTIONS = new Set(['update', 'key-retire', 'pair-code-issued', 'pair-code-redeemed'])

const alwaysSaid = (action) => SERVER_ACTIONS.has(action) || action === 'project-delete' || !VERBS[action]

/**
 * One sentence for a notice from the server named serverName:
 * "server: who did what to which session". Who is the program's own name when
 * it gave one; the key is named only when one was used.
 */
export function describeControlNotice(serverName, notice = {}) {
  const who = notice.client_name || 'something other than the app'
  const verb = VERBS[notice.action] || `did ${notice.action || 'something'} to`
  const target = SERVER_ACTIONS.has(notice.action)
    ? 'this server'
    : (notice.project_name || (!notice.project_id ? 'a session' : 'a project'))   // an id is never said
  const key = notice.key_name ? `, with key ${notice.key_name}` : ''
  return `${serverName}: ${who} ${verb} ${target}${key}.`
}

/** Says each notice the person wants to hear once, and a repeat of the last one not at all. */
export function controlNoticeSpeaker(say) {
  let last = null
  return (serverName, notice) => {
    if (!alwaysSaid(notice.action) && !isSaid('program_actions')) return null
    const text = describeControlNotice(serverName, notice)
    if (text === last) return null
    last = text
    say(text)
    return text
  }
}
