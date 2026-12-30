// shared/config/sentBy.js
//
// WHO SENT A MESSAGE, AND WHOSE TURN IT STARTED (#168). A program that sends a
// message can say so in a field of its own, never in the words:
//   sent_by       on the message itself: { kind, name, subject? }
//   turn_sent_by  on what the turn it started brings: { kind, name, message_id }
// The server says both; the page only reads them. They decide how a message looks
// and sounds. They give no right.

export const SENDER_KINDS = Object.freeze(['agent', 'program', 'person'])

/** Sent by an agent or a program: nothing of it is told by itself. */
export const isUnattended = (sender) => sender?.kind === 'agent' || sender?.kind === 'program'
