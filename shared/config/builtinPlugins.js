// shared/config/builtinPlugins.js
//
// THE PLUGINS CLARITY SHIPS (clarity-server/plugins/<id>). Plain data, read by
// both ends: ./sessionTypes.js registers these types when it loads, so the page,
// the server and every test know them from the start, exactly as when they were
// written into the type list. What each one DOES lives in its plugin, which the
// server loads at start (clarity-server/lib/plugins.js) and checks against this
// entry.
//
// ORDER IS MEANINGFUL: the agent pickers list them so (after Claude Code), and
// a new project on a machine without the first ones gets the first one present.
// It is the order these agents had when they were built into the core.

export const BUILTIN_PLUGINS = [
    { id: 'claude', display_name: 'Claude Code', transport: 'acp' },
    { id: 'copilot', display_name: 'Copilot', transport: 'acp' },
    { id: 'grok', display_name: 'Grok', transport: 'acp' },
    { id: 'codex', display_name: 'Codex', transport: 'acp' }
]
