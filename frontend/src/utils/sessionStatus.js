// frontend/src/utils/sessionStatus.js
//
// WHAT THE STATUS BAR SAYS - one home for the words, so the
// bar at the bottom of a session and the read-it-out shortcut (Ctrl+Alt+I) can
// never disagree.
//
// Steady by design: nothing here is relative ("12 seconds ago") or ticks on a
// clock. The token count and the time of the last update change only when the
// agent reports in - for Codex every 10-20 seconds while it works, for Claude
// with each reply.

/** Compact a token count: 303201 -> "303k", 940 -> "940". */
export function compactTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return null
  if (n < 1000) return String(Math.round(n))
  if (n < 1000000) return `${Math.round(n / 1000)}k`
  return `${(n / 1000000).toFixed(1)}M`
}

/** Local wall-clock time, fixed 24-hour format so it never shifts. */
function clockTime(at) {
  if (!at) return null
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleTimeString('en-US', { hour12: false })
}

// What socket.io's own disconnect reasons mean, in words. The raw reason
// ("transport close") was read out as it was.
const DISCONNECT_WORDS = {
  'io server disconnect': 'the server closed the connection - it may be restarting',
  'transport close': 'the connection dropped',
  'transport error': 'the network failed',
  'ping timeout': 'the server stopped answering',
  'parse error': 'the server sent something unreadable',
  'xhr poll error': 'the server cannot be reached',
  'websocket error': 'the server cannot be reached',
  'timeout': 'the server did not answer in time'
}

/** A disconnect or connect-error reason, said plainly. Unknown reasons pass through. */
export function describeDisconnect(reason) {
  const r = String(reason || '').trim()
  return DISCONNECT_WORDS[r] || DISCONNECT_WORDS[r.toLowerCase()] || r || 'the connection was lost'
}

/**
 * The session's state in one word, from the view's lifecycle (Claude:
 * idle|starting|active|stopping|restarting|error; ACP: disconnected|connected|
 * starting|ready|streaming) and its flags.
 */
export function sessionStateWord({ lifecycle = null, isBusy = false, isCompacting = false, isConnected = true, connectionStatus = null, connectionError = null, sessionError = null } = {}) {
  // Coming back on its own (the admin agent for Brett, 2026-10-30): "Reconnecting",
  // not a "Disconnected" that reads as final while the pipe is re-dialling.
  if (!isConnected && (connectionStatus === 'reconnecting' || connectionStatus === 'connecting')) return 'Reconnecting'
  if (!isConnected || connectionError) return 'Disconnected'
  if (sessionError || lifecycle === 'error') return 'Error'
  if (isCompacting) return 'Compacting'
  if (lifecycle === 'starting') return 'Starting'
  if (lifecycle === 'stopping') return 'Stopping'
  if (lifecycle === 'restarting') return 'Restarting'
  if (isBusy) return 'Working'
  if (lifecycle === 'active' || lifecycle === 'ready' || lifecycle === 'streaming') return 'Ready'
  return 'Not started'
}

/**
 * Context used, from a usage signal { used, size, at }.
 * @returns {null | { fraction: number|null, percent: number|null, text: string, spoken: string }}
 */
export function contextUse(usage) {
  if (!usage || typeof usage.used !== 'number' || !Number.isFinite(usage.used)) return null
  const used = compactTokens(usage.used)
  if (typeof usage.size === 'number' && usage.size > 0) {
    const fraction = Math.min(1, usage.used / usage.size)
    const percent = Math.round(fraction * 100)
    const size = compactTokens(usage.size)
    // Spoken percentage first, then the tokens (Brett, 2026-10-30).
    return { fraction, percent, text: `${used} of ${size} tokens (${percent}%)`, spoken: `${percent} percent, ${used} of ${size} tokens` }
  }
  return { fraction: null, percent: null, text: `${used} tokens`, spoken: `${used} tokens` }
}

// "Ready" with sub-agents still running is said so: the session itself is free to talk
// to, but work is going on. Said in every state: a send,
// a reply or a notification starting a turn made it Working and hid the count.
export function subAgentWords(n) {
  return n > 0 ? `${n} sub-agent${n === 1 ? '' : 's'} running` : null
}

// An error's short reason: its first sentence, at most 60 characters. Its full
// text is in the session's banner (and the rail row's description).
export function shortReason(text) {
  const s = String(text || 'error').split(/(?<=[.!?])\s/)[0].trim()
  return s.length > 60 ? `${s.slice(0, 59).trimEnd()}…` : s
}

/**
 * ONE ORDER FOR EVERY SESSION DESCRIPTION: the rail
 * row's name, its tooltip and the status sentence (Ctrl+Alt+I) all say a
 * session's parts in this order, so they always agree:
 *   1. the error and its short reason, only if there is one ("Error: <reason>.")
 *   2. the state (an Error state is said by 1)
 *   3. the session's name (a group's lead: with its group summary)
 *   4. "pinned", on a pinned row of the session list
 *   5. the sub-agents running, whenever there are any
 *   6. then each place's own details, in its own order
 * e.g. "Working, RecipeBook, 1 sub-agent running, Claude Code, Opus, context ..."
 */
export function sessionDescription({ error = null, state = null, name = null, pinned = false, subAgents = 0 }, details = []) {
  const reason = error ? shortReason(error).replace(/[.!?]$/, '') : null
  const rest = [reason && state === 'Error' ? null : state, name, pinned ? 'pinned' : null, subAgentWords(subAgents), ...details].filter(Boolean).join(', ')
  return [reason ? `Error: ${reason}.` : null, rest].filter(Boolean).join(' ')
}

/** The whole status as one sentence, for Ctrl+Alt+I and the status bar's stop. */
export function statusSentence({ agentName, model_name: modelName, state, usage, subAgents = 0, name = null, error = null }) {
  const context = contextUse(usage)
  const updated = clockTime(usage?.at)
  return sessionDescription({ error, state, name, subAgents }, [
    agentName,
    modelName,
    context ? `context ${context.spoken}` : 'context not reported yet',
    updated ? `updated ${updated}` : null
  ])
}
