/**
 * CopilotNormalizer - Transforms ACP streaming events into normalized messages
 *
 * Maps GitHub Copilot CLI ACP events (session/update) to the same normalized
 * message format used by the Claude path, enabling reuse of UnifiedMessageDisplay
 * and all accessibility infrastructure.
 *
 * ACP event kinds mapped:
 *   agent_message_chunk  → ASSISTANT:assistant_text
 *   agent_thought_chunk  → ASSISTANT:thinking
 *   tool_call            → TOOL:tool_call
 *   tool_call_update     → TOOL:tool_result or TOOL:tool_error
 *   plan                 → SESSION:copilot_plan
 *   user_message_chunk   → USER:user_text
 */

let idCounter = 0;

// Thread-status shapes already logged, so an unremarkable heartbeat stays silent
// while a NEW one is reported exactly once. Bounded by the number of distinct
// statuses the agent has, which is small — this is not a cache.
const seenThreadStatuses = new Set();

/** A message id no other message has: the time alone repeats within a millisecond. */
export function generateId(prefix = 'copilot') {
  return `${prefix}-${Date.now()}-${++idCounter}`;
}

/**
 * Normalize an ACP session/update event into one or more standard messages
 *
 * @param {Object} params - The session/update params from ACP
 * @param {string} params.sessionId - ACP session ID
 * @param {Object} params.update - The update payload
 * @param {Object} options - Normalization options
 * @param {boolean} options.isHistory - Whether this is a replayed/historical message
 * @returns {Object[]} Array of normalized messages (usually 1, but may be multiple)
 */
export function normalizeACPEvent(params, options = {}) {
  const { update } = params;
  if (!update) {
    return [];
  }

  // ACP uses the `sessionUpdate` field for the event type
  const eventType = update.sessionUpdate;
  if (!eventType) {
    return [];
  }

  const isHistory = options.is_history || false;

  switch (eventType) {
    case 'agent_message_chunk':
      return [normalizeAgentMessage(update, params.sessionId, isHistory)];

    case 'agent_thought_chunk':
      return [normalizeThought(update, params.sessionId, isHistory)];

    case 'tool_call':
      return [normalizeToolCall(update, params.sessionId, isHistory)];

    case 'tool_call_update':
      return [normalizeToolCallUpdate(update, params.sessionId, isHistory)];

    case 'plan':
      return [normalizePlan(update, params.sessionId, isHistory)];

    case 'user_message_chunk':
      return [normalizeUserMessage(update, params.sessionId, isHistory)];

    // Informational ACP session notifications that carry protocol/UI state, not
    // conversation content (slash-command list, config options). Intentionally
    // ignored so they don't render as chat messages.
    case 'available_commands_update':
    case 'config_option_update':
      return [];

    // Codex's thread-status heartbeat. Measured verbatim 2026-09-07:
    //   { sessionUpdate: 'session_info_update',
    //     _meta: { codex: { threadStatus: { type: 'active', activeFlags: [] } } } }
    //
    // No conversation content, so it does not belong in the transcript — it was
    // rendering as "Unknown event" purely because no other agent sends it.
    //
    // NOT ignored blindly, though: 'active' with no flags is the only value ever
    // observed, and silently dropping a status channel is how you fail to notice
    // the agent telling you something. Anything else is logged ONCE per shape so
    // the value space reveals itself without adding a line per heartbeat.
    case 'session_info_update': {
      const status = update?._meta?.codex?.threadStatus;
      const flags = Array.isArray(status?.activeFlags) ? status.activeFlags : [];
      if (status && (status.type !== 'active' || flags.length > 0)) {
        const shape = `${status.type}:${flags.join(',')}`;
        if (!seenThreadStatuses.has(shape)) {
          seenThreadStatuses.add(shape);
          console.log(`[ACP] codex threadStatus (first sighting): ${JSON.stringify(status)}`);
        }
      }
      return [];
    }

    default: {
      // AN EVENT THIS BUILD HAS NO HANDLER FOR — keep it, WITH ITS PAYLOAD.
      //
      // This used to render the literal string `Unknown event: <type>` and throw
      // the event away, which is the wrong half to keep: the type name tells you
      // something arrived, the payload tells you WHAT, and only the second is
      // any use in working out whether it matters. Codex sends
      // `session_info_update`, which no other agent does, so it appeared the
      // moment a Codex session ran — as an unreadable row with nothing in it.
      //
      // Rendered COLLAPSED (SYSTEM:unknown_event) and announced by name only, so
      // it does not read a protocol frame aloud. Expand it to see the payload.
      let payload;
      try {
        payload = JSON.stringify(update, null, 2);
      } catch {
        // Circular or otherwise unserialisable — say so rather than dropping the
        // message, which would put us right back to knowing nothing.
        payload = '(payload could not be serialised)';
      }

      const summary = `Unknown event: ${eventType}`;
      return [createMessage({
        type: 'system',
        role: 'system',
        primary_category: 'SYSTEM',
        secondary_type: 'unknown_event',
        text_content: `${summary}\n\n${payload}`,
        content: `${summary}\n\n${payload}`,
        is_history: isHistory,
        metadata: { source: 'copilot-cli', raw_kind: eventType, short_summary: summary }
      })];
    }
  }
}

/**
 * agent_message_chunk → ASSISTANT:assistant_text
 *
 * Real ACP format: { content: { role: "assistant", content: [{ type: "text", text: "..." }] } }
 * OR simpler:      { content: { type: "text", text: "..." } }
 */
function normalizeAgentMessage(update, sessionId, isHistory) {
  const textContent = extractText(update);

  return createMessage({
    type: 'text',
    role: 'assistant',
    primary_category: 'ASSISTANT',
    secondary_type: 'assistant_text',
    content: textContent,
    text_content: textContent,
    is_history: isHistory,
    metadata: {
      source: 'copilot-cli',
      session_id: sessionId,
      is_delta: true
    }
  });
}

/**
 * agent_thought_chunk → ASSISTANT:thinking
 *
 * Real ACP format: { content: { type: "text", text: "..." } }
 */
function normalizeThought(update, sessionId, isHistory) {
  // Grok/ACP may send thought text in several shapes:
  //   content: { type:'text', text }
  //   content: [{ type:'text'|'summary_text', text }]
  //   text / thought at top level
  let thought = extractText(update);
  if (!thought && Array.isArray(update.content)) {
    thought = update.content
      .filter(b => b && (b.type === 'text' || b.type === 'summary_text' || typeof b.text === 'string'))
      .map(b => b.text || '')
      .join('');
  }
  if (!thought && typeof update.text === 'string') thought = update.text;
  if (!thought && typeof update.thought === 'string') thought = update.thought;

  return createMessage({
    type: 'thinking',
    role: 'assistant',
    primary_category: 'ASSISTANT',
    secondary_type: 'thinking',
    content: thought,
    text_content: thought,
    is_history: isHistory,
    metadata: {
      source: 'copilot-cli',
      session_id: sessionId,
      is_delta: true
    }
  });
}

/**
 * Extract text from various ACP content structures:
 * - { content: { type: "text", text: "..." } }           — real ACP (flat)
 * - { content: { content: [{ type: "text", text }] } }   — real ACP (nested)
 * - { content: { role: "assistant", content: [...] } }    — spec docs
 */
function extractText(update) {
  const content = update.content;
  if (!content) return '';

  // Flat: { type: "text", text: "..." }
  if (content.type === 'text' && typeof content.text === 'string') {
    return content.text;
  }

  // Nested array: { content: [{ type: "text", text }] }
  const blocks = content.content;
  if (Array.isArray(blocks)) {
    return blocks
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('');
  }

  return '';
}

/**
 * IS THIS ACP TOOL CALL A SUB-AGENT? (2026-10-03)
 *
 * Sub-agents were invisible for every ACP agent — reported against Codex, but
 * nothing here could ever have shown one. Classification lived only in the
 * CLAUDE path (shared/utils/messageNormalizer keys on the tool being named
 * `Task`/`Agent`), and this file had no notion of a sub-agent at all, so every
 * ACP tool call became TOOL:tool_call. The UI groups and show/hides on
 * primaryCategory === 'SUBAGENT', which this file never produced — so the
 * toggle governed nothing and the work rendered as anonymous tool rows.
 *
 * ACP ITSELF HAS NO SUB-AGENT CONCEPT: its tool `kind` enum is read / edit /
 * delete / move / search / execute / think / fetch / switch_mode / other, and
 * none of those says "this is another agent". Codex therefore carries the fact
 * in `_meta`, which the bridge sets as `_meta.jetbrains.air.subagent === true`
 * (codex-acp dist: `if (facts.subagent) meta = withAirMeta(meta, "subagent",
 * true)`, where the key path is jetbrains → air). It is NOT gated on the client
 * announcing itself as AIR, so we receive it.
 *
 * The flag is the discriminator rather than the title, because the titles are
 * human text that varies by activity ("Start subagent x", "Complete subagent
 * x") and the spawn is the tool name `spawnAgent`. Matching on the flag means a
 * renamed title cannot silently turn sub-agents back into tool rows.
 */
/**
 * THE TITLES ARE THE SIGNAL — measured, not assumed (2026-10-03).
 *
 * The first version of this keyed ONLY on the `_meta` flag, reasoned from the
 * bridge's source. Driving a real Codex session proved that wrong: it ran a
 * sub-agent ("Start subagent pong" … "Complete subagent pong") and `_meta` was
 * ABSENT on every event. The flag is built by codex-acp's AIR extension path
 * and does not reach an ordinary client, so matching it alone classified
 * nothing. scripts/probe-acp-subagents.mjs is that experiment, kept so the next
 * change can be checked against a live agent rather than against the source.
 *
 * So match the titles codex-acp actually puts on the wire — built by
 * SubagentActivityReporter.activityTitle():
 *   "Start subagent <name>"      "Interact with subagent <name>"
 *   "Interrupt subagent <name>"  "Complete subagent <name>"
 * plus the launch tool itself, named `spawnAgent`.
 *
 * The `_meta` flag is still honoured first: it is the unambiguous one, costs
 * nothing, and if a future bridge does send it we are already right.
 */
const SUBAGENT_TITLE = /^(?:start|complete|interact with|interrupt)\s+subagent\b/i;
/** Same shape, capturing the agent's name off the end of the title. */
const SUBAGENT_TITLE_NAME = /^(?:start|complete|interact with|interrupt)\s+subagent\s+(.+)$/i;

function acpSubagentMeta(update) {
  if (update?._meta?.jetbrains?.air?.subagent === true) return true;
  const title = String(update?.title || '');
  return title === 'spawnAgent' || SUBAGENT_TITLE.test(title);
}

/**
 * Tool call ids already known to belong to a sub-agent.
 *
 * A tool_call_update carries NO title — measured: every update in the live run
 * had `title: undefined` — so the only way its result can stay with the
 * sub-agent is to remember the id from the call that opened it. Without this
 * the row that opens a group is hidden by the show/hide toggle while its own
 * result stays on screen, which is the half-hidden state this whole fix exists
 * to avoid.
 *
 * Bounded so a long session cannot grow it without limit; ids are only needed
 * until their result arrives, which is immediately after.
 */
const subagentToolIds = new Set();
const SUBAGENT_ID_LIMIT = 500;

function rememberSubagentId(toolCallId) {
  if (!toolCallId) return;
  if (subagentToolIds.size >= SUBAGENT_ID_LIMIT) {
    // Drop the oldest; Set preserves insertion order.
    subagentToolIds.delete(subagentToolIds.values().next().value);
  }
  subagentToolIds.add(toolCallId);
}

/**
 * Which point of a sub-agent's life this message is, from the bridge's titles.
 *
 * codex-acp builds them in SubagentActivityReporter.activityTitle():
 *   started → "Start subagent <name>"      interacted  → "Interact with subagent <name>"
 *   completed → "Complete subagent <name>" interrupted → "Interrupt subagent <name>"
 * and the launch itself arrives as the tool named `spawnAgent`.
 *
 * Anything unrecognised stays a sub-agent — it is still that agent's work, and
 * falling back to a plain tool row is the bug being fixed.
 */
function acpSubagentSecondaryType(title) {
  const text = String(title || '');
  if (text === 'spawnAgent' || /^Start subagent\b/i.test(text)) return 'subagent_start';
  if (/^Complete subagent\b/i.test(text)) return 'subagent_complete';
  return 'subagent_result';
}

/**
 * tool_call → TOOL:tool_call, or SUBAGENT:* when the agent says it is a sub-agent
 */
function normalizeToolCall(update, sessionId, isHistory) {
  const title = update.title || 'Tool call';
  let toolInput = {};
  try {
    toolInput = update.rawInput ? JSON.parse(update.rawInput) : {};
  } catch {
    toolInput = { raw: update.rawInput };
  }

  const isSubagent = acpSubagentMeta(update);
  if (isSubagent) rememberSubagentId(update.toolCallId);
  const secondaryType = isSubagent ? acpSubagentSecondaryType(update.title) : 'tool_call';

  return createMessage({
    id: update.toolCallId ? `tool-${update.toolCallId}` : undefined,
    type: isSubagent ? secondaryType : 'tool_call',
    role: 'assistant',
    primary_category: isSubagent ? 'SUBAGENT' : 'TOOL',
    secondary_type: secondaryType,
    content: title,
    text_content: title,
    is_history: isHistory,
    metadata: {
      source: 'copilot-cli',
      session_id: sessionId,
      tool_name: title,
      // The UI reads the group's label out of toolInput, so give it the fields
      // it already looks for rather than a second shape to learn. Codex names
      // the agent by its path (SubagentActivityReporter: the last segment of
      // `agentPath`); the spawn itself carries neither, so it falls back to the
      // title, which is at least the honest tool name.
      tool_input: isSubagent
        ? {
          ...toolInput,
          subagent_type: acpSubagentName(toolInput, update.title) || title,
          description: toolInput.agentPath || toolInput.activityKind || undefined
        }
        : toolInput,
      tool_id: update.toolCallId,
      status: update.status || 'pending',
      locations: update.locations || []
    }
  });
}

/**
 * The agent's own name.
 *
 * `agentPath` is the documented source (Codex takes the last segment of it),
 * but the live run carried no rawInput at all — so the TITLE is the only place
 * the name actually appears: "Start subagent pong" -> "pong". Without this the
 * group was labelled with the whole sentence, repeating the verb on every row.
 */
function acpSubagentName(toolInput, title) {
  const segments = String(toolInput?.agentPath || '').split('/').filter(Boolean);
  if (segments.length) return segments[segments.length - 1];

  const named = SUBAGENT_TITLE_NAME.exec(String(title || ''));
  return named ? named[1].trim() : null;
}

/**
 * Extract readable text from a tool_call_update content array. Handles BOTH
 * ACP block shapes seen in the wild:
 *  - copilot: [{ type:'content', content: {type:'text',text} | [blocks] }]
 *  - grok:    [{ type:'text', text }]  (bare ContentBlock, no wrapper)
 *  - plain strings in either position
 */
function extractToolContentText(content) {
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const c of content) {
    if (c == null) continue;
    if (typeof c === 'string') { parts.push(c); continue; }
    if (c.type === 'content' && c.content) {
      const inner = Array.isArray(c.content) ? c.content : [c.content];
      for (const b of inner) {
        if (typeof b === 'string') parts.push(b);
        else if (b?.type === 'text' && b.text) parts.push(b.text);
      }
    } else if (c.type === 'text' && c.text) {
      parts.push(c.text);
    }
  }
  return parts.filter(Boolean).join('\n');
}

/**
 * Pull failure text out of a NON-string rawOutput (grok sends an object here).
 * Tries the common structured fields first, then a truncated JSON dump so a
 * failed tool never renders with empty error text.
 */
function extractRawOutputErrorText(rawOutput) {
  if (!rawOutput || typeof rawOutput !== 'object') return '';
  for (const field of ['error', 'message', 'stderr', 'output', 'text', 'result']) {
    const v = rawOutput[field];
    if (typeof v === 'string' && v.trim()) return v;
    if (v && typeof v === 'object' && typeof v.message === 'string' && v.message.trim()) return v.message;
  }
  try {
    const s = JSON.stringify(rawOutput);
    if (s && s !== '{}' && s !== '[]') return s.length > 2000 ? s.slice(0, 2000) + '…' : s;
  } catch { /* circular — give up, caller falls back */ }
  return '';
}

/**
 * tool_call_update → TOOL:tool_result or TOOL:tool_error
 */
function normalizeToolCallUpdate(update, sessionId, isHistory) {
  const isError = update.status === 'failed';
  const secondaryType = isError ? 'tool_error' : 'tool_result';

  // Log raw payload for errors so we can diagnose missing info
  if (isError) {
    const rawPreview = typeof update.rawOutput === 'string'
      ? update.rawOutput.slice(0, 200)
      : extractRawOutputErrorText(update.rawOutput).slice(0, 200);
    console.warn('[CopilotNormalizer] tool_call_update FAILED — raw keys:', Object.keys(update).join(', '),
      '| toolCallId:', update.toolCallId,
      '| title:', update.title,
      '| error:', update.error,
      '| errorMessage:', update.errorMessage,
      '| message:', update.message,
      '| rawOutput:', rawPreview);
  }

  // Extract text content: content blocks win (both copilot's wrapped and grok's
  // bare shapes), then string rawOutput. rawOutput can be a non-string
  // (object/array — grok) — never let it flow into the rendered message raw:
  // it used to crash the UI's .substring() calls.
  let textContent = extractToolContentText(update.content);
  if (!textContent && typeof update.rawOutput === 'string') {
    textContent = update.rawOutput;
  }

  // For errors, try the copilot-style flat fields, then grok's object rawOutput
  if (isError && !textContent) {
    textContent = update.error
      || update.errorMessage
      || update.message
      || update.reason
      || extractRawOutputErrorText(update.rawOutput)
      || (update.title ? `${update.title} failed` : '');
  }

  // If still empty, provide a minimal description
  if (!textContent) {
    textContent = isError ? 'Tool execution failed (no details provided by agent)' : '';
  }

  // Protocol / client-capability failures (e.g. "Method not supported: terminal/create")
  // are agent-integration noise, not user-facing task errors. Mark internal so the UI
  // can hide them from assertive announcements (still logged server-side above).
  const isProtocolNoise = isError && /method not supported|not implemented|capability/i.test(textContent);

  // A sub-agent's own result must stay SUBAGENT, or the row that opened the
  // group would be hidden by the toggle while its result stayed on screen.
  const isSubagent = acpSubagentMeta(update)
    || (update.toolCallId ? subagentToolIds.has(update.toolCallId) : false);

  return createMessage({
    id: update.toolCallId ? `result-${update.toolCallId}` : undefined,
    type: isError ? 'error' : 'tool',
    role: 'assistant',
    primary_category: isSubagent ? 'SUBAGENT' : 'TOOL',
    secondary_type: isSubagent
      ? (isError ? 'subagent_result' : acpSubagentSecondaryType(update.title))
      : (isProtocolNoise ? 'tool_result' : secondaryType),
    content: textContent,
    text_content: textContent,
    is_history: isHistory,
    metadata: {
      source: 'copilot-cli',
      session_id: sessionId,
      tool_id: update.toolCallId,
      tool_name: update.title || undefined,
      status: update.status || 'completed',
      content_types: update.content?.map(c => c.type) || [],
      // UI: skip assertive tool_error treatment for client protocol gaps
      internal: isProtocolNoise || undefined,
      protocol_noise: isProtocolNoise || undefined
    }
  });
}

/**
 * plan → SESSION:copilot_plan
 */
function normalizePlan(update, sessionId, isHistory) {
  const entries = update.entries || [];

  // Build text representation
  const textContent = entries.map(e => {
    const icon = e.status === 'completed' ? '✓' :
                 e.status === 'in_progress' ? '◐' : '○';
    return `${icon} ${e.content}`;
  }).join('\n');

  const completed = entries.filter(e => e.status === 'completed').length;

  return createMessage({
    type: 'copilot_plan',
    role: 'system',
    primary_category: 'SESSION',
    secondary_type: 'copilot_plan',
    content: textContent,
    text_content: textContent,
    is_history: isHistory,
    metadata: {
      source: 'copilot-cli',
      session_id: sessionId,
      subtype: 'copilot_plan',
      entries,
      completed_count: completed,
      total_count: entries.length
    }
  });
}

/**
 * user_message_chunk → USER:user_text
 */
function normalizeUserMessage(update, sessionId, isHistory) {
  const textContent = extractText(update);

  return createMessage({
    type: 'user',
    role: 'user',
    primary_category: 'USER',
    secondary_type: 'user_text',
    // A replayed picture stays a block, for the session core to keep (lib/pictures.js).
    content: update.content?.type === 'image' ? [update.content] : textContent,
    text_content: textContent,
    is_history: isHistory,
    metadata: {
      source: 'copilot-cli',
      session_id: sessionId,
      // Which message a replayed piece is of: Codex gives its id, Grok its prompt's number.
      piece_of: update.messageId ?? update._meta?.promptIndex ?? null
    }
  });
}

/**
 * Create a normalized message with defaults
 */
function createMessage(overrides) {
  const now = new Date().toISOString();
  const msg = {
    id: overrides.id || generateId(),
    type: overrides.type || 'text',
    role: overrides.role || 'system',
    content: overrides.content || '',
    // textContent MUST always be a string — consumers call .substring() on it.
    // Safety net so no normalize branch can ever emit a non-string and crash the UI.
    text_content: typeof overrides.text_content === 'string' ? overrides.text_content : '',
    timestamp: now,
    primary_category: overrides.primary_category || 'SYSTEM',
    secondary_type: overrides.secondary_type || 'system_notification',
    message_type: `${overrides.primary_category || 'SYSTEM'}:${overrides.secondary_type || 'system_notification'}`,
    context: overrides.is_history ? ['history'] : [],
    is_history: overrides.is_history || false,
    metadata: {
      ...overrides.metadata
    }
  };
  return msg;
}

/**
 * Build a turn-completion message that mirrors the Claude path's
 * SESSION:session_result "end of turn" marker.
 *
 * ACP signals turn completion via the session/prompt response (`stopReason`)
 * rather than a session/update event, so there's no streaming event to normalize.
 * This synthesizes the equivalent end marker so Copilot turns flow through the
 * same 🏁 rendering and "Completed" announcement / TTS path as Claude.
 *
 * @param {Object} opts
 * @param {string} [opts.stopReason='end_turn'] - ACP StopReason for the turn
 * @param {Object|null} [opts.usage=null] - Latest ACP usage_update ({ used, size, cost })
 * @param {string} [opts.summary='Completed'] - Short completion text (read aloud)
 * @returns {Object} Normalized SESSION:session_result message
 */
export function buildSessionResultMessage({
  stop_reason: stopReason = 'end_turn',
  usage = null,
  summary = 'Completed',
  source = 'copilot-cli',
  extra_metadata: extraMetadata = null
} = {}) {
  return createMessage({
    type: 'session_result',
    role: 'assistant',
    primary_category: 'SESSION',
    secondary_type: 'session_result',
    content: summary,
    text_content: summary,
    is_history: false,
    metadata: {
      source,
      // Parity with the Claude session_result message metadata so downstream
      // dedup/announcement/edit-field logic treats this as the final result.
      session_complete: true,
      is_final_result: true,
      stop_reason: stopReason,
      usage,
      ...(extraMetadata && typeof extraMetadata === 'object' ? extraMetadata : {})
    }
  });
}

/**
 * "Compacting conversation..." - the same notice the Claude family shows and
 * reads when it compacts (shared/utils/messageNormalizer.js). The ACP agents
 * send nothing while they compact, so the provider says it as a /compact
 * turn begins.
 */
export function buildCompactingMessage({ source = 'copilot-cli' } = {}) {
  return createMessage({
    type: 'system',
    role: 'system',
    primary_category: 'SYSTEM',
    secondary_type: 'system_notification',
    content: 'Compacting conversation...',
    text_content: 'Compacting conversation...',
    is_history: false,
    metadata: { source, is_compacting_status: true }
  });
}

/**
 * Re-tag normalized ACP messages with a different source metadata value.
 * Used by non-Copilot ACP providers (e.g. Grok) that share this normalizer.
 * @param {Object[]} messages
 * @param {string} source - e.g. 'grok-cli'
 * @returns {Object[]}
 */
export function withSource(messages, source) {
  if (!source || !Array.isArray(messages)) return messages || [];
  return messages.map(m => ({
    ...m,
    metadata: { ...(m.metadata || {}), source }
  }));
}

/**
 * Reset the ID counter (for testing)
 */
export function resetIdCounter() {
  idCounter = 0;
  subagentToolIds.clear();
}
