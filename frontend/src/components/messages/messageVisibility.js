/**
 * IS THIS MESSAGE SHOWN? ONE answer, for the eye and the ear (Brett,
 * 2026-11-17: "only what is shown on screen is spoken"). He heard a
 * sub-agent's tasks counted out while nothing of it was on his screen.
 *
 * The message list draws its rows by isShownKind (shared/utils/rowKinds.js -
 * the server counts unloaded rows by the same rule), and everything that speaks
 * - a message as it arrives (useSessionView), a sub-agent group's progress and
 * a progress group's steps (UnifiedMessageDisplay) - asks isMessageShown
 * first. There is no second copy of these rules anywhere.
 *
 * show: the toolbar's options - { showToolCalls, showThinking, showSubagents }.
 */
import { isRepeatedReply, isShownKind, isSubagentStart } from '@shared/utils/rowKinds.js'

/**
 * Is a message shown, as its list shows it? A sub-agent's own messages (and its
 * finish) belong to the row of its launch: they are shown when that row is,
 * and never when it is not in the list (its launch dropped off the front, as
 * the oldest messages do) - there is then nothing on screen they belong to.
 * @param {Object} message
 * @param {Object[]} messages - the list the message is in
 * @param {Object} show - the toolbar's show options
 */
export function isMessageShown(message, messages, show) {
  // A turn's end that repeats its reply has no row, but what it says is on screen: the reply's row.
  if (isRepeatedReply(message)) return true
  if (!isShownKind(message, show)) return false
  const agent = message.metadata?.parent_tool_use_id
  if (!agent || isSubagentStart(message)) return true
  const launch = messages.find(m => isSubagentStart(m) && m.metadata?.tool_id === agent)
  return !!launch && isShownKind(launch, show)
}
