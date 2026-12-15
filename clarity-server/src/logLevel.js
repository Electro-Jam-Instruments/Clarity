/**
 * THE SERVER'S LOG VERBOSITY, CHANGEABLE WHILE IT RUNS.
 *
 * Why this exists (2026-10-17): working out what an agent actually sends over
 * ACP needed per-event logging, and the only switch for that was
 * `LOG_LEVEL=debug` read from the environment at each call site — which means a
 * restart, which means the session you wanted to observe is gone. Worse, the
 * one event stream that matters most (`session/update`, every chunk and status
 * notification an agent emits) was not logged at ANY level, deliberately,
 * because it is noisy. So the noisiest channel was also the only invisible one.
 *
 * This holds the level in one place, seeded from LOG_LEVEL and changeable at
 * runtime through /api/log-level. Turn it up, reproduce the thing, turn it back
 * down, read the log.
 *
 * HONEST SCOPE: this gates logging that OPTS IN by asking. The server's several
 * hundred plain console.log calls are not routed through it and still print —
 * 'info' is today's behaviour exactly, and lowering the level will not silence
 * them. What the higher levels add:
 *   debug - one line per streamed event (kind, size). Chatty but bounded.
 *   trace - the same lines WITH their full JSON payload. That includes
 *           conversation text, so a trace log holds whatever the agent said.
 */

/** Lowest to highest. Each level includes everything before it. */
export const LOG_LEVELS = ['error', 'warn', 'info', 'debug', 'trace'];

export const DEFAULT_LOG_LEVEL = 'info';

function normalize(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  return LOG_LEVELS.includes(name) ? name : null;
}

// An unrecognised LOG_LEVEL is NOT an error at startup: a typo in a .env must
// not stop a server from booting. It falls back, and says so, because silently
// running at a level nobody asked for is how you end up trusting an empty log.
function seed() {
  const raw = process.env.LOG_LEVEL;
  const name = normalize(raw);
  if (raw && !name) {
    console.log(`[LOG] unknown LOG_LEVEL "${raw}" — using "${DEFAULT_LOG_LEVEL}" (valid: ${LOG_LEVELS.join(', ')})`);
  }
  return name || DEFAULT_LOG_LEVEL;
}

let current = seed();

/** @returns {string} the active level */
export function getLogLevel() {
  return current;
}

/**
 * Change the level at runtime.
 * @param {string} value
 * @returns {{ok: boolean, level: string, previous: string}} ok:false leaves it unchanged
 */
export function setLogLevel(value) {
  const name = normalize(value);
  const previous = current;
  if (!name) return { ok: false, level: previous, previous };
  current = name;
  // ALWAYS logged, at any level: a long log is unreadable if you cannot see
  // where the verbosity changed.
  if (name !== previous) {
    console.log(`[LOG] level ${previous} -> ${name}`);
  }
  return { ok: true, level: name, previous };
}

/**
 * Is the active level at least this verbose?
 * @param {string} name one of LOG_LEVELS
 */
export function logLevelAtLeast(name) {
  const want = LOG_LEVELS.indexOf(name);
  if (want < 0) return false;
  return LOG_LEVELS.indexOf(current) >= want;
}

/** Re-seed from the environment. Tests only. */
export function __resetLogLevelForTests() {
  current = seed();
}
