// shared/config/projectSchema.js
//
// SINGLE SOURCE OF TRUTH for projects.json entries.
//
// The runtime loader (clarity-server/lib/routes/projects.js) is authoritative — it reads
// ONLY the fields below. This module mirrors it exactly and is used to:
//   1. generate the self-documenting `_doc` block written into projects.json, and
//   2. detect the old/stale format and warn at load time.
//
// The server reads ONLY the top-level `projects` array; any top-level key starting with
// "_" (e.g. `_doc`) or `$schema` is ignored, so the file can safely document itself.

// Module-INTERNAL schema table — the only consumer is buildProjectsDoc() below.
// Verified zero external importers (frontend + clarity-server + setup), 2026-07-17.
// (The runtime loader clarity-server/lib/routes/projects.js reads projects.json
// directly and does NOT import this table; the copilot routing test reads this
// file as TEXT, not as a symbol import.)
const PROJECT_FIELDS = {
  project_id:    { required: true,  description: 'Unique project identity (string).' },
  name:          { required: true,  description: 'Display name.' },
  relative_path: { required: true,  description: 'Folder path relative to PROJECTS_ROOT. Use null for the root folder itself.' },
  session_type:  { required: false, default: 'claude', values: ['claude', 'copilot', 'grok', 'codex'], description: 'Agent backend: Claude Code (claude), GitHub Copilot (copilot), Grok CLI (grok), or OpenAI Codex (codex). All but claude run over ACP. Codex needs the codex-acp bridge (npm i -g @agentclientprotocol/codex-acp) and a signed-in Codex (`codex login`). A plugin (docs/plugins.md) may add more; its id is then a valid session_type on the server that loads it.' },
  plugins:       { required: false, default: null, description: "Settings for plugin agents, by plugin id: { \"<plugin id>\": { ... } }. Clarity does not read them; the plugin whose session_type the project runs is given its own object when a session starts. Must be an object of objects. null = none." },
  chrome:        { required: false, default: false,    values: [true, false],        description: 'Launch the session with --chrome (browser integration).' },
  effort:        { required: false, default: null,     description: "Reasoning effort: one of the levels the model lists in this server's model catalog (Claude: low/medium/high/xhigh/max/ultracode; Codex adds ultra). null = the model's own default. Saved by the app's effort picker (PATCH /api/projects/:id) - every device shows it and the server starts sessions on it. For grok maps to --reasoning-effort (xhigh/max → high)." },
  model:         { required: false, default: null,     description: "Model id from this server's model catalog for the project's agent (e.g. 'claude-opus-5-5' or 'grok-4.5'), or null for the agent's default. Saved by the app's model picker (PATCH /api/projects/:id); a new agent clears it." },
  // --- ACP launch tuning (session_type: 'copilot' | 'grok' | 'codex'). Ignored for 'claude'. ---
  agent:         { required: false, default: null,     description: "Copilot custom agent → --agent (e.g. 'helper' or 'plugin:agent'). Resolves to .github/agents/<name>.agent.md or an installed plugin agent. null = none. COPILOT ONLY — not sent for grok or codex." },
  context:       { required: false, default: null,     values: ['default', 'long_context', null], description: "Copilot context window tier → --context. null = CLI default. COPILOT ONLY — not sent for grok or codex." },
  agent_args:    { required: false, default: null,     description: "Array of extra raw CLI flags appended verbatim to the ACP spawn (escape hatch), e.g. [\"--experimental\"]. Applies to every ACP agent. Anything but a list of non-empty strings stops the project starting. null = none." },
  command:       { required: false, default: null,     description: "Override the launch binary for ACP sessions. String (e.g. 'copilot', 'grok', 'codex-acp') or array for a wrapper+subcommand (e.g. [\"mywrapper\",\"copilot\"]). MUST speak ACP over stdio. null = the agent's own default for this session_type. NOTE codex is launched as 'codex-acp' (the separate bridge) — the codex binary itself has no ACP mode." },
  // --- Grok max-open (session_type: 'grok'). Ignored for claude/copilot. ---
  always_approve: { required: false, default: true, values: [true, false], description: "Grok: pass --always-approve so tools run without permission prompts (max autonomy). Default true. Set false to require approvals. Anything but true or false stops the project starting." },
  sandbox:        { required: false, default: null, description: "Grok sandbox profile for FS/network (env GROK_SANDBOX / CLI --sandbox). null, false, or \"\" = NO sandbox (full access). String = profile name. Prefer null for coding agents that need full system access." },
  continue:       { required: false, default: true, values: [true, false], description: "Grok/Copilot: when true, Resume / auto-resume injects prior conversation history for this working directory (Grok: ~/.grok/sessions). When false, always start a blank ACP session. Claude Code: when false, Resume never passes --continue (so it starts a fresh conversation), and crash relaunch only resumes by the exact conversation id — use this for a project that SHARES A FOLDER with another, where 'most recent conversation here' may be someone else's. Must be a real boolean: a malformed value stops the project starting. Default true." },
  skip_permissions: { required: false, default: true, values: [true, false], description: "Claude Code: when false, leave out --dangerously-skip-permissions so permissions are enforced. Required for a locked profile, which disables bypass mode — Claude Code refuses to start when given the flag anyway. Carried through crash relaunch. Must be a real boolean: a malformed value stops the project starting rather than launching it unrestricted. Default true (today's behaviour)." },
  stop_after_idle_minutes: { required: false, default: null, description: "Minutes a quiet session waits before it stops by itself (#108). It is then simply stopped, keeping its conversation; the next message starts it again. Never during a turn, while a sub-agent runs, or while a command it started runs in the background. null = the server's CLARITY_STOP_AFTER_IDLE_MINUTES (unset = never); 0 = never for this project. Decimals allowed." },
  group_with:     { required: false, default: null, description: "Agent groups (docs/research/024): the project_id of the LEAD this project is grouped under, on this server (e.g. 'gardenapp'). The rail shows the lead as one row with its members inside, moving as one; 'Start all' on the lead starts them all. One level: a lead cannot itself be in a group. Set from the app (PUT /api/projects/:id/group). null = not in a group." },
  cli_args:       { required: false, default: null, description: "Claude Code: list of extra flags appended LAST, in order, one list item per word — e.g. [\"--permission-mode\", \"dontAsk\", \"--settings\", \"C:\\path\\profile.json\"]. Carried through crash relaunch. Each item is passed as exactly one argument, spaces and all; anything but a list of non-empty strings stops the project starting. Do not combine a --settings here with effort 'ultracode', which adds its own --settings. null = none. (ACP agents use agent_args for the same idea.)" },
}

// Build the `_doc` object embedded at the top of projects.json so the file is
// self-describing for any tool or agent that reads it.
export function buildProjectsDoc() {
  const fields = {}
  for (const [key, f] of Object.entries(PROJECT_FIELDS)) {
    const parts = [f.required ? 'REQUIRED.' : 'optional.', f.description]
    if (f.values) parts.push(`Values: ${f.values.map(v => JSON.stringify(v)).join(' | ')}.`)
    if ('default' in f) parts.push(`Default: ${JSON.stringify(f.default)}.`)
    fields[key] = parts.join(' ')
  }
  return {
    note: 'Clarity projects config. The server reads ONLY the "projects" array; keys starting with "_" (and "$schema") are documentation and are ignored. Required per project: project_id, name, relative_path.',
    fields,
  }
}
