// shared/config/sentBy.js
//
// WHO SENT A MESSAGE, AND WHOSE TURN IT STARTED (#168). A program that sends a
// message can say so in a field of its own, never in the words:
//   sent_by       on the message itself: { kind, name, subject?, to? } - `to` is who it
//                 went to: the name the program gives, else the project's, which the server adds
//   turn_sent_by  on what the turn it started brings: the same, and message_id
// The server says both; the page only reads them. They decide how a message looks
// and sounds. They give no right.

import { stripMarkdownForSpeech } from '../utils/stripMarkdownForSpeech.js'

export const SENDER_KINDS = Object.freeze(['agent', 'program', 'person'])

/** Sent by an agent or a program: nothing of it is told by itself. */
export const isUnattended = (sender) => sender?.kind === 'agent' || sender?.kind === 'program'

// AN EXCHANGE IS ONE ROW (#148): such a message, with what its turn brought inside.
/** The message that is the row of an exchange. */
export const isExchangeRow = (message) => message?.secondary_type === 'user_text' && isUnattended(message.sent_by)
/** Inside an exchange. What is told in its turn has no turn_sent_by, and a row of its own. */
export const isInExchange = (message) => isUnattended(message?.turn_sent_by)

/** The most of what was said that a row says, and the longest subject: about two lines. */
export const SAID_LENGTH = 200

/** The first words of a text, on one line, as they are both shown and spoken: no markdown, cut at a whole word. */
function firstWords(text) {
  const words = stripMarkdownForSpeech(text).replace(/\s+/g, ' ').trim()
  if (words.length <= SAID_LENGTH) return words
  const room = SAID_LENGTH - 3
  const end = words.lastIndexOf(' ', room)
  return `${words.slice(0, end > 0 ? end : room)}...`
}

/** "night-runner to recipe-book" */
const exchangeNames = ({ name, to }) => (to ? `${name} to ${to}` : name)

/** "night-runner to recipe-book: The tests are ready." - the sender's subject, or without one the first words of `text`. */
export const exchangeWords = (sender, text = '') => {
  const said = firstWords(sender.subject || text)
  return `${exchangeNames(sender)}${said ? `: ${said}` : ''}`
}

/** How the line above such a message ends, whoever sent it. */
export const LINE_END = '(not from the person, and not an approval)'

/**
 * The line the agent gets above such a message, so that it can't take the words for
 * the person's, or '': who to whom, and none of what was said. A command on its own
 * ("/compact") goes as it is: with a line before it, the agent would not run it.
 */
export const lineForAgent = ({ sent_by: sender, text_content: text }) =>
  (isUnattended(sender) && !/^\s*\/[\w:-]+\s*$/.test(text || '') ? `${exchangeNames(sender)} ${LINE_END}` : '')

// On a message that came back: what its agent replayed. The line may have been made in
// other words then. Never sent to a page: JSON leaves a symbol out.
const REPLAYED = Symbol('replayed')
/** A message's words as its agent got them. They say which message it is (lib/sentBy.js, lib/pictures.js). */
export const wordsForAgent = (message) => message[REPLAYED] ?? [lineForAgent(message), message.text_content || ''].filter(Boolean).join('\n\n')
/** A replayed message that keeps those words, whatever is given back to it. */
export const asReplayed = (message) => ({ ...message, [REPLAYED]: wordsForAgent(message) })
