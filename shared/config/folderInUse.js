// shared/config/folderInUse.js
//
// A PROJECT FOLDER IN USE ON ANOTHER CLARITY SERVER ON THIS MACHINE (rc20) -
// the words, in one place, for the server (its refusals) and the app (the
// rail's state, the status line, the settings controls, what a page says).
//
// One live agent session per folder per machine (clarity-server/lib/
// folderClaims.js): production, dev and test servers share one project list,
// and the server running a folder's session owns it until the session ends.
// Who that is travels as { project, role, port }: role is the server's own
// ('prod', 'dev', 'test'), said here as people say it.

const ROLE_WORDS = { prod: 'production', dev: 'dev', test: 'test' }

/** 'prod' -> 'production'. A server that never said its role is production (src/serverRole.js). */
export const roleWord = (role) => ROLE_WORDS[role] || role || 'production'

/** A start refused (owner-approved wording). */
export const alreadyRunningMessage = ({ project, role, port }) =>
  `${project} is already running on Clarity ${roleWord(role)}, port ${port}. Stop it there first, or use it there.`

/**
 * A start refused because another Clarity server runs the folder: its message
 * is the sentence above, and in_use_elsewhere says who - so a page keeps the
 * person's text and says it as a fact, not an error.
 */
export function inUseElsewhereError(who) {
  const e = new Error(alreadyRunningMessage(who))
  e.in_use_elsewhere = who
  return e
}

/** The rail's state, first in a row's name, tooltip and the status line: "In use on production, port 3001". */
export const inUseState = ({ role, port }) => `In use on ${roleWord(role)}, port ${port}`

/** Said once on every page when the other server's session ends. */
export const freeNowMessage = (project) => `${project} is free now. You can start it here.`

/** Why a project's settings can't be changed here (the controls' description, and the server's refusal). */
export const changeItThereMessage = ({ role, port }) => `Running on ${roleWord(role)}, port ${port}: change it there.`
