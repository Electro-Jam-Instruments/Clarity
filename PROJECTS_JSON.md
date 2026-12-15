# projects.json: the project list

`projects.json` tells a Clarity server which projects it has, where their folders are, and how to start an agent in each one. Each server has its own.

You can add, change and remove projects from the app. The app writes this same file.

## The example setup

Examples on this page use one made-up setup:

- home-server: an always-on PC running Clarity, at 192.168.1.20. Its sessions are recipe-book, on Claude Code, and photo-sorter, on Codex.
- laptop: also running Clarity, at 192.168.1.21. Its sessions are song-sketch, on Grok, and garden-app, on Copilot.

Use your own names and addresses wherever you see these.

## Where it lives

The file is `projects.json` in the projects folder, such as `C:\Clarity\Projects\projects.json`. The projects folder is the one named by `PROJECTS_ROOT`, as [Configuration](docs/CONFIGURATION.md) explains. Project folders go in the same folder.

- The server watches the file, and reads it again when it changes. No restart is needed.
- It only watches a file that was there when the server started. If you make the file by hand later, restart Clarity once.
- Launch settings take effect the next time a session starts. A running session keeps the settings it started with.

## What a new install writes

A new install writes a file with one project, the Root Session. It works in the projects folder itself, so its `relative_path` is `null`. Its agent is the one you chose while installing, or the only one installed.

```json
{
  "version": "1.0",
  "projects": [
    {
      "project_id": "root-session",
      "name": "Root Session",
      "relative_path": null,
      "session_type": "codex"
    }
  ]
}
```

The installer never changes a `projects.json` that is already there.

The app can't remove or delete a project whose `relative_path` is `null`.

## A complete file

home-server's file:

```json
{
  "version": "1.0",
  "projects": [
    { "project_id": "recipe-book", "name": "Recipe book", "relative_path": "recipe-book" },
    { "project_id": "photo-sorter", "name": "Photo sorter", "relative_path": "photo-sorter",
      "session_type": "codex" }
  ]
}
```

laptop's file:

```json
{
  "version": "1.0",
  "projects": [
    { "project_id": "song-sketch", "name": "Song sketch", "relative_path": "song-sketch",
      "session_type": "grok" },
    { "project_id": "garden-app", "name": "Garden app", "relative_path": "garden-app",
      "session_type": "copilot" }
  ]
}
```

## The top level

- `version`: required. Any value that isn't empty works. The server writes `"1.0"`.
- `projects`: required. The list of projects.
- Any other top-level key is ignored. You can use a key such as `_doc` for notes.

The file must be valid JSON. That means no comments and no trailing commas.

## When the file can't be used

The server falls back to one project, "Root Session". It runs Claude Code, in the projects folder itself. This happens when:

- the file doesn't exist
- it isn't valid JSON
- `version` or `projects` is missing
- `projects` isn't a list
- any entry has no `relative_path`
- no entry is usable

One entry with no `relative_path` is enough to drop every project, not just that one.

The server log says which, in lines that start with `[CONFIG]`.

This fallback Root Session isn't in any file, so the app can't change its agent, model or effort. To choose its agent, write it into the file as shown in "What a new install writes".

## Fields every project has

- `project_id`: required. The project's fixed identity. Sessions and settings are kept under it, so don't change it.
- `name`: required. The name the app shows.
- `relative_path`: required. The project's folder, inside the projects folder, such as `"recipe-book"`. `null` means the projects folder itself.

An entry with no `project_id` or `name` is skipped, with a warning in the log.

A project whose folder doesn't exist is still listed, with an error the app shows. So is a project whose path leads outside the projects folder.

## Choosing the agent

- `session_type`: which agent runs the project. Leave it out for Claude Code. The values are:
  - `"claude"`: Claude Code.
  - `"codex"`: OpenAI Codex, through the codex-acp bridge.
  - `"grok"`: Grok.
  - `"copilot"`: GitHub Copilot CLI.
- `model`: a model id this server offers for that agent. `null` means the agent's own default. `GET /api/models` lists the ids, as [the REST API page](docs/REST-API.md) explains. A saved model the agent no longer offers starts on the agent's default instead.
- `effort`: how hard the model thinks. `null` means the model's own default. The levels are the ones each model lists in `GET /api/models`, and they differ from model to model.
  - For Claude Code they can be `low`, `medium`, `high`, `xhigh`, `max` and `ultracode`. Only models that take `xhigh` offer `ultracode`.
  - For Grok they are `low`, `medium` and `high`.

The app's agent, model and effort menus change these three fields for you.

- Choosing a new agent clears the model and effort, because the new agent may not have them.
- The app won't change the agent of a project with `skip_permissions` or `continue` set to `false`. Another agent would run its folder without those limits. Change it in this file instead.

Codex, Grok and Copilot talk to Clarity over the Agent Client Protocol, called ACP. It's a standard way for a program to drive a coding agent.

## Claude Code settings

These apply only to Claude Code:

- `skip_permissions`: `true` starts Claude Code with `--dangerously-skip-permissions`, so it never stops to ask permission. That's the default.
  - `false` leaves the flag out. Claude Code then follows its own permission settings, such as a permission mode given in `cli_args`.
  - Clarity has no way to answer a permission prompt. So an action Claude Code would ask about is refused, not asked.
- `chrome`: `true` starts Claude Code with `--chrome`, its browser integration. The default is `false`.
- `cli_args`: a list of extra arguments, added last and in order. Each item is passed as exactly one argument, spaces and all. For example: `["--permission-mode", "dontAsk"]`.
  - Don't add a `--settings` here when `effort` is `ultracode`. Ultracode adds its own.
- `continue`: see "Resume" below.

Claude Code starts like this. Each part in square brackets is added only when the matching setting asks for it:

```
claude [--continue | --resume <id>] [--chrome] [--model <model>]
       [--dangerously-skip-permissions]
       --output-format stream-json --input-format stream-json --verbose
       [--effort <effort> | --settings <file>] [<cli_args>...]
```

- `--continue` is used when you resume, unless the project's folder is empty.
- `--resume` and a conversation id are used when Clarity relaunches a session after a crash.
- `--settings` takes the place of `--effort` when the effort is `ultracode`.

## Codex settings

Codex runs as `codex-acp`, a bridge program, because Codex itself has no ACP mode. Install it with:

```powershell
npm install -g @agentclientprotocol/codex-acp
```

Codex must also be signed in, with `codex login`. Or set `CODEX_API_KEY` or `OPENAI_API_KEY` for the server.

`codex-acp` is started with no arguments. The model and effort are set once the session is open. `command`, below, can name another program.

## Grok settings

These apply only to Grok:

- `always_approve`: `true` passes `--always-approve`, so tools run without asking. That's the default. `false` leaves the flag out.
  - Even then, Clarity approves every permission request Grok sends it. So `false` doesn't make Grok ask you.
- `sandbox`: Grok's file and network sandbox. `null`, `false` or `""` means no sandbox. That's the default. A string names a sandbox profile. It reaches Grok as the `GROK_SANDBOX` environment variable.

Grok starts like this:

```
grok agent [--always-approve] [--reasoning-effort <low|medium|high>] [<agent_args>...] stdio
```

The model is set once the session is open. An effort Grok doesn't have is left out, and the log says so.

## Copilot settings

These apply only to Copilot:

- `agent`: a Copilot custom agent, such as `"reviewer"` or `"plugin:agent"`. It must exist as `.github/agents/<name>.agent.md` in the project, or as an installed plugin agent.
- `context`: `"long_context"` passes `--context long_context`, for a larger context window on models that offer one. `"default"` or `null` passes nothing.

Copilot starts like this:

```
copilot --acp --stdio --allow-all --no-ask-user [--context long_context] [<agent_args>...]
```

The first four flags are always there. You don't set them. `--allow-all` means Copilot never asks permission. The model, effort and custom agent are set once the session is open.

## Settings for the ACP agents

- `command`: the program to start instead of the agent's usual one. It applies to Codex, Grok and Copilot. The program must speak ACP.
  - A string names one program, such as `"copilot"`.
  - A list names a wrapper and its subcommand, such as `["my-wrapper", "copilot"]`.
- `agent_args`: a list of extra arguments, added as given. It applies to Grok and Copilot. Codex takes no arguments, so this setting doesn't reach it.

## Resume

- `continue`: `true` by default.

With `continue: true`, Resume picks up the agent's last conversation in the project's folder.

With `continue: false`, Resume always starts a new conversation. Use it for a project that shares its folder with another, where the folder's last conversation may belong to the other project. For Claude Code, a relaunch after a crash then only ever resumes the exact conversation that crashed.

## Groups

- `group_with`: the `project_id` of a lead project on this server, or `null`.

The app shows a lead and its members as one row. It can start, restart or stop them together. Groups have one level, so a lead can't be in a group itself. The app's "Group with" menu sets this field.

## Settings that stop a project starting

These must be the right type, or the project refuses to start until you fix it. Starting it fails with a message that names the wrong setting. The log says so too.

- `skip_permissions`, `continue` and `always_approve` must be `true` or `false`.
- `cli_args` and `agent_args` must be lists of strings that aren't empty.
- `command` must be a string that isn't empty, or a list of strings that isn't empty.

This is on purpose. A project that asks for restrictions is never started without them.

## Old names

An older install's file may use old names. The server renames them once, at startup. It keeps a copy of the file beside it, named `projects.json.before-rename-<date>-<time>`.

- `copilot_args` becomes `agent_args`.
- `"session_type": "cli"` becomes `"session_type": "claude"`.

While an older Clarity server is running on the same computer, the file isn't rewritten, because the older server reads only the old names. The new server reads the new names in memory instead. It renames the file on a later start.

## Examples

A Claude Code project that runs without skipping permissions, and never continues another project's conversation:

```json
{ "project_id": "recipe-book", "name": "Recipe book", "relative_path": "recipe-book",
  "skip_permissions": false, "continue": false }
```

A Codex project with a chosen model and effort. Use ids from `GET /api/models` on your server:

```json
{ "project_id": "photo-sorter", "name": "Photo sorter", "relative_path": "photo-sorter",
  "session_type": "codex", "model": "<a Codex model id>", "effort": "high" }
```

A Grok project with a chosen effort and a sandbox profile:

```json
{ "project_id": "song-sketch", "name": "Song sketch", "relative_path": "song-sketch",
  "session_type": "grok", "effort": "high", "sandbox": "<a sandbox profile>" }
```

A Copilot project with a custom agent and the long context window:

```json
{ "project_id": "garden-app", "name": "Garden app", "relative_path": "garden-app",
  "session_type": "copilot", "agent": "reviewer", "context": "long_context" }
```

A Copilot project started through a wrapper program, with an extra flag:

```json
{ "project_id": "garden-app", "name": "Garden app", "relative_path": "garden-app",
  "session_type": "copilot", "command": ["my-wrapper", "copilot"],
  "agent_args": ["--experimental"] }
```

## Checking that it worked

- The project appears in the session list, and in `GET /api/projects`.
- When a session starts, the server log shows the settings it used.
- A project that doesn't appear, or doesn't start, has a `[CONFIG]` line in the log saying why.
