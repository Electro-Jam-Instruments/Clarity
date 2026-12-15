/**
 * A PROMPT THIS VIEW SENT, KNOWN BY ITS ID. The view puts its own id on every
 * prompt it sends (client_message_id); the server carries it back on the
 * prompt it shows every device (metadata.client_message_id). The sender
 * matches on that id, never on the text: two prompts can say the same thing.
 */

/**
 * A new id for a prompt. Not crypto.randomUUID: that exists only on secure
 * origins, and a phone on the LAN talks plain http.
 * @returns {string}
 */
export function newClientMessageId() {
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Whether `message` is the server's copy of a prompt already in `messages`
 * (the copy this view showed when it sent it).
 * @param {Object} message - a normalized message
 * @param {Object[]} messages - the messages the view shows
 * @returns {boolean}
 */
export function isOwnPromptEcho(message, messages) {
  const id = message?.metadata?.client_message_id
  if (!id || message.type !== 'user') return false
  return messages.some(m => m.metadata?.client_message_id === id)
}
