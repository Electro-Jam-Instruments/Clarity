// Session capabilities - what a session of an agent can do. The server sends
// each agent's set with its project list (GET /api/projects
// `session_capabilities`, and on each plugin type in `session_types`); the page
// shows controls from these, never from type names. A plugin declares its own
// (docs/plugins.md); missing names take these defaults.

export const CAPABILITY_DEFAULTS = Object.freeze({
  modelChange: true,    // the model can be changed while a session runs
  effortChange: true,   // the reasoning effort can be changed while a session runs
  permissions: true,    // the agent asks permission for tools (Clarity answers)
  images: true,         // prompts may carry images
  resume: true,         // a previous conversation can be resumed
  listSessions: true,   // the agent can list its sessions (resume asks it)
  cancel: true,         // a running turn can be cancelled
  questions: false      // the agent can ask a question; the next message answers it
});

/** A capability set with every name filled in; unknown names are dropped. */
export function normalizeCapabilities(caps) {
  const out = { ...CAPABILITY_DEFAULTS };
  if (caps && typeof caps === 'object') {
    for (const k of Object.keys(CAPABILITY_DEFAULTS)) {
      if (typeof caps[k] === 'boolean') out[k] = caps[k];
    }
  }
  return out;
}
