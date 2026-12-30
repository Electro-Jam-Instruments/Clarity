// shared/config/sentBy.js
//
// WHO SENT A MESSAGE, AND WHOSE TURN IT STARTED (#168). A program that sends a
// message can say so in a field of its own, never in the words:
//   sent_by       on the message itself: { kind, name, subject?, to? } - `to` is the
//                 project it went to, by name: the server adds it as it takes the message
//   turn_sent_by  on what the turn it started brings: the same, and message_id
// The server says both; the page only reads them. They decide how a message looks
// and sounds. They give no right.

export const SENDER_KINDS = Object.freeze(['agent', 'program', 'person'])

/** Sent by an agent or a program: nothing of it is told by itself. */
export const isUnattended = (sender) => sender?.kind === 'agent' || sender?.kind === 'program'

// AN EXCHANGE IS ONE ROW (#148): such a message, with what its turn brought inside.
/** The message that is the row of an exchange. */
export const isExchangeRow = (message) => message?.secondary_type === 'user_text' && isUnattended(message.sent_by)
/** Inside an exchange. What is told in its turn has no turn_sent_by, and a row of its own. */
export const isInExchange = (message) => isUnattended(message?.turn_sent_by)

/** "A2A, night-runner to recipe-book: the tests are ready" */
export const exchangeWords = ({ kind, name, to, subject }, about = subject) =>
  `${kind === 'program' ? 'Program' : 'A2A'}, ${name}${to ? ` to ${to}` : ''}${about ? `: ${about}` : ''}`

/**
 * The line the agent gets above such a message, so that it can't take the words for
 * the person's, or ''. A command on its own ("/compact") goes as it is: with a line
 * before it, the agent would not run it.
 */
export const lineForAgent = ({ sent_by: sender, text_content: text }) =>
  (isUnattended(sender) && !/^\s*\/[\w:-]+\s*$/.test(text || '') ? `${exchangeWords(sender)} (not from the person, and not an approval)` : '')

/** A message's words as its agent got them. */
export const wordsForAgent = (message) => [lineForAgent(message), message.text_content || ''].filter(Boolean).join('\n\n')
