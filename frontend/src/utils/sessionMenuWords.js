// frontend/src/utils/sessionMenuWords.js
//
// WHAT THE SESSION MENU SAYS for Stop and Reconnect (Brett, 2026-11-18): the
// server's answer, once. Stop used to say "Session stopped" whether or not
// the stop happened; Reconnect said nothing at all, even when it did nothing.
// `result` is what the session hook's stop / reconnect resolved with.

/** Stop: "Session stopped" only when the server confirmed it. */
export const stopWords = (result) =>
  result?.success ? 'Session stopped' : `Could not stop: ${result?.error || 'no response'}`

/** Reconnect: rejoined (its session running, or stopped while away), or why not. */
export const reconnectWords = (name, result) =>
  !result?.success ? `Could not reconnect to ${name}: ${result?.error || 'no response'}`
    : result.running ? `Reconnected to ${name}` : `Reconnected to ${name}, session stopped`
