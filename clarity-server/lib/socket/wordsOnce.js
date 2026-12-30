/**
 * A MESSAGE'S WORDS ARE SENT ONCE (#130, #72). A message has its words in
 * `content` and in `text_content`. Where the two are the same, a client is sent
 * `content` alone. Where they differ (a prompt with pictures, a tool result with
 * no text of its own) it is sent both.
 *
 * A row that folds is named by its first line, and the page takes that line from
 * `text_content` (getShortSummary in shared/config/messageTypeConfig.js). The
 * kinds that do so keep both.
 */
const NAMED_BY_TEXT = new Set(['thinking', 'subagent_prompt', 'subagent_result', 'subagent_complete', 'system_quiet']);

/**
 * @param {Object} message - one message, as the session core keeps it (never changed here)
 * @returns {Object} the message as a client is sent it
 */
export function wordsOnce(message) {
    if (message.text_content !== message.content || NAMED_BY_TEXT.has(message.secondary_type)) return message;
    const { text_content: _same, ...sent } = message;
    return sent;
}
