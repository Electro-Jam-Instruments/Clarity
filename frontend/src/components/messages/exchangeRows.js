/**
 * EVERY EXCHANGE HAS ITS ROW (#148). What an agent's or a program's turn brought is
 * inside the row of the message that started it. When that message is not in the
 * list - its page is not loaded yet, or it dropped off the front - its row is made
 * from what the turn says of it (turn_sent_by), with the message's own id: once the
 * message is there it takes that place, and nothing moves.
 *
 * @param {Object[]} messages
 * @param {Object|null} streaming - turn_sent_by of the reply being written
 * @returns {{ messages: Object[], made: number }} the same array when none is made
 */
import { isExchangeRow, isInExchange, isUnattended } from '@shared/config/sentBy.js'

const rowOf = ({ message_id: id, ...sender }) => ({
  id, type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text', message_type: 'USER:user_text',
  content: '', text_content: '', sent_by: sender, is_history: true, metadata: { source: 'user' }
})

export function withExchangeRows(messages, streaming = null) {
  const there = new Set(messages.filter(isExchangeRow).map(m => m.id))
  const out = []
  let made = 0
  const need = (sender) => {
    if (there.has(sender.message_id)) return
    there.add(sender.message_id)
    out.push(rowOf(sender))
    made += 1
  }
  for (const m of messages) {
    if (isInExchange(m)) need(m.turn_sent_by)
    out.push(m)
  }
  if (isUnattended(streaming)) need(streaming)
  return { messages: made ? out : messages, made }
}
