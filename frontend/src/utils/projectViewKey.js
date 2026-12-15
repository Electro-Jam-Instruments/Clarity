/**
 * The React key for a project's session view.
 *
 * THE AGENT IS PART OF THE IDENTITY. This exists as its own function, with its
 * own test, because getting it wrong is invisible: the app renders, no error is
 * thrown, and the feature simply does not work.
 *
 * THE BUG IT FIXES (measured 2026-09-07, live). The key was `itemId` alone.
 * Switching a project between two ACP agents — codex to grok — produced the same
 * key AND the same component type (CopilotSessionUI both times), so React
 * reused the existing instance and only updated its props. But useUnifiedSession
 * is initialised with the agent it mounted for: its socket, its session id and
 * its resume behaviour all belong to the old agent. So the server config
 * changed, the props changed, and the running session carried on being Codex.
 *
 * Crossing the Claude boundary (claude to codex) worked, because that swaps
 * RootSessionUI for CopilotSessionUI and React remounts anyway — which is
 * exactly why it looked like agent switching worked when it only half did.
 *
 * @param {object} project - a project from the projects list
 * @returns {string} a key that changes when, and only when, identity does
 */
export function projectViewKey(project) {
  const itemId = project?.composite_key || project?.project_id || ''
  // 'claude' rather than '' for an unset type, so a project that gains an explicit
  // session_type: 'claude' does not needlessly remount — it was already Claude Code.
  return `${itemId}:${project?.session_type || 'claude'}`
}
