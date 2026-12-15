// frontend/src/services/controlNotice.js
//
// SAY IT WHEN SOMETHING OTHER THAN THE APP DRIVES A SESSION (stage 1).
//
// The server records every control action and tells every page about one that
// did not come from the app (clarity-server/lib/controlLog.js: no browser
// Origin, no device id - what an agent's script looks like). This turns that
// notice into one sentence. Nothing is blocked yet; nothing is silent.
//
// The same notice twice in a row is said once: an agent typing into a session
// sends one notice per message, and the first one is the news.

const VERBS = {
  'start-session': 'started',
  'unified:start-session': 'started',
  'stop-session': 'stopped',
  'unified:stop-session': 'stopped',
  'restart-session': 'restarted',
  'interrupt-session': 'interrupted',
  'unified:cancel': 'cancelled the turn in',
  'send-input': 'typed into',
  'unified:send-message': 'typed into',
  'clear-session-history': 'cleared the history of',
  'unified:set-effort': 'changed the effort of',
  'update': 'asked to update',
  'key-retire': 'retired an access key on',
  'pair-code-issued': 'made a pairing code for',
  'pair-code-redeemed': 'used a pairing code on',
  // Projects (Brett, 2026-11-01: a project appeared on Server-C and nothing said who made it).
  'project-create': 'created the project',
  'project-change': 'changed the settings of',
  'project-remove': 'removed from the list the project',
  'project-delete': 'deleted, with its folder, the project',
  'project-group': 'put into a group the project',
  'project-ungroup': 'took out of its group the project'
}

// Actions on the server itself rather than one session.
const SERVER_ACTIONS = new Set(['update', 'key-retire', 'pair-code-issued', 'pair-code-redeemed'])

/** One sentence for a notice from the server named serverName. */
export function describeControlNotice(serverName, notice = {}) {
  const verb = VERBS[notice.action] || `did ${notice.action || 'something'} to`
  const target = SERVER_ACTIONS.has(notice.action)
    ? 'this server'
    : (notice.project_name || notice.project_id || 'a session')
  const key = notice.key_name ? `, with key ${notice.key_name}` : ', with no key'
  return `${serverName}: something other than the app ${verb} ${target}${key}.`
}

/** Says each notice once, and a repeat of the last one not at all. */
export function controlNoticeSpeaker(say) {
  let last = null
  return (serverName, notice) => {
    const text = describeControlNotice(serverName, notice)
    if (text === last) return null
    last = text
    say(text)
    return text
  }
}
