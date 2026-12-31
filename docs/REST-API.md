# REST API reference

Clarity's server answers plain HTTP requests for projects, agents, models, updates and the list of servers.

Sessions are not driven over REST. Starting a session, sending a prompt and reading the reply all go over Socket.IO. See [Headless API](./HEADLESS-API.md).

## The example setup

Examples on this page use one made-up setup:

- home-server: an always-on PC running Clarity, at 192.168.1.20. Its sessions are recipe-book on Claude Code and photo-sorter on Codex.
- laptop: also running Clarity, at 192.168.1.21. Its sessions are song-sketch on Grok and garden-app on Copilot.

Wherever you see these, use your own names and addresses.

## Base address

- HTTP: `http://<host>:3001`.
- HTTPS: `https://<host>:3401`. Only when the server has a certificate.

The HTTPS port is the HTTP port plus 400, unless `HTTPS_PORT` says otherwise. See [Configuration](./CONFIGURATION.md).

```powershell
Invoke-RestMethod http://192.168.1.20:3001/health
```

## Access

A server is either locked or unlocked. Pairing, groups and what each state allows are explained in [How access works](./HOW-ACCESS-WORKS.md).

### On a locked server

Every device and program is paired with the server. A new install made by the installer is locked.

- Every route needs the key that pairing gave the device.
- The exceptions are marked on this page. They are "public", "local only" or "signed".
- A public route needs no key. It has its own checks, such as a rate limit.
- A local-only route answers only a program on the server's own machine. It never answers a browser.
- A signed route answers only another server of the group. See "Signed requests" below.
- A request without a key gets only the public part of `/health`. Every other route answers 401, "This server needs pairing".
- A session pass works only for `GET /api/projects` and `GET /api/fleet`. Every other route refuses it with 403.

### On an unlocked server

There are no keys and no pairing. Every route answers without a key, but only from these callers:

- A program that is not a browser, such as a script.
- The server's own page.
- A page served by a server in its list.
- A page named in `CORS_ORIGINS`.

The request must also reach the server under one of its own names. That is `localhost`, an IP address, the machine's name, a name in its server list or `CORS_ORIGINS`, or a name added in `CLARITY_ALLOWED_HOSTS`. Anything else is refused with 403.

### Sending a key

Send the key in a header:

```
Authorization: Bearer <key>
```

Or:

```
X-Clarity-Token: <key>
```

- A key in the address, such as `?token=`, is never read. Keys in addresses end up in browser history and logs.
- No answer ever contains a key, except the one a device gets when it pairs, once.

### Other headers

A caller can say who it is, for the server's log. These headers are labels, not proof:

- `X-Clarity-Device`: 8 to 64 of `A-Z a-z 0-9 - _`.
- `X-Clarity-Device-Name`: a name, URI-encoded. The log keeps the first 64 characters.

A caller can also say which server a request is meant for:

- `X-Clarity-Server-Id`: the `server_id` the caller expects.
- A server with another id refuses the request with 421 and its own `server_id`. This catches an address that now belongs to a different server.
- `/health` is never refused this way.
- Leave the header out and nothing is checked.

## Answers and errors

- Answers are JSON. Field names are snake_case.
- Most routes answer `success: true` or `ok: true` when they work.
- A failure has an HTTP status and an `error` field. Project routes also give a `message`.
- A request that works but finds nothing is a success with an empty result, not an error.

## Health and updates

### GET /health and GET /api/health

Public. Says the server is alive and what it is.

Every caller gets:

- `status`: `"ok"`.
- `service`: `"clarity-server"`.
- `version`: the Clarity version.
- `wire_version`: the version of the protocol this build speaks. A page built for another wire version leaves the server alone.
- `server_name`: the name shown for this server.
- `locked`: `true` or `false`.
- `folder_claims`: `true`. This server claims each project folder it runs a session in, machine-wide. The other Clarity servers on the machine can see that without asking. See [Several servers on one machine](./CONFIGURATION.md#several-servers-on-one-machine).

A locked server sends nothing more to a caller without a key.

An unlocked server, or a caller with a key, also gets:

- `server_id`: the server's fixed identity. One server can have many addresses. This is how they are known to be the same server.
- `boot_id`: new on every start.
- `resumes_sessions`: whether this start found sessions to resume.
- `host`: the machine name, in lower case.
- `role`: `prod`, `dev` or `test`, from `CLARITY_ROLE`.
- `label`: the free-text label from `CLARITY_LABEL`, or `null`.
- `instances`: every Clarity server on the same machine, this one first. Each is `{ name, port, https_port, role, label, self }`.
- `update`: the update in progress, or `null`. See "Update progress" below.
- `can_update_agents`: whether this install can update the agents it runs.
- `sessions`: `{ total, running }`.
- `peer_calls`: this server's calls to the other members. Made, in flight and failed. Only a caller with a key gets it, so an unlocked server never sends it.
- `timestamp`.

### GET /api/updates

Checks for a newer release. Add `?force=1` to skip the cached answer.

The answer has these fields:

- `available`, `checked`, `current` and `latest`.
- `channel`: the release channel this version follows.
- `url`: the release page.
- `role`, `label` and `checked_at`: which server answered, and when.

When the check fails, `checked` is `false` and `error` says why. `checked: false` means "not known", never "up to date".

### POST /api/update

Starts an update of this server. The server stops, swaps to the new version and starts again. Running sessions end.

Body:

- `role`: must match this server's role, `prod`, `dev` or `test`. A mismatch is refused with 409. This stops an update aimed at one server from reaching another.
- `when`: `"now"`. Nothing else is supported yet, and anything else gets 501.
- `agents`: optional. `"update"` also updates the agents Clarity runs while the server is stopped. `"only"` updates just the agents and keeps the Clarity version. Any other value gets 400.

The answer comes before the server stops: `{ ok, started, role, label, channel, from, pid, run_id, agents, note }`.

Other refusals:

- 409: an update is already running.
- 409: this server is not in an install made by the installer, such as a copy of the repository.

```powershell
$h = @{ Authorization = "Bearer $key" }
Invoke-RestMethod http://192.168.1.20:3001/api/update -Method Post -Headers $h `
    -ContentType 'application/json' -Body '{"role":"prod","when":"now"}'
```

### GET /api/update/last

`{ result }`: what the last update left behind, or `null`.

- The result has its `runId`, `ok`, `phase`, and the versions involved.
- `ok` is `null` while the update runs.
- Read it after the server comes back.

### Update progress

While an update runs, `/health` carries `update`: `{ phase, from, to, message, started_at, at }`. Each change also reaches every connected app as the Socket.IO event `server-update-state`.

The phases are:

- `starting`, `downloading`, `installing`, `building`, `verifying`.
- `switching`: the server is about to stop.
- `agents`: the server is about to stop to update its agents only.
- `failed`: stopped before the switch. Nothing changed.
- `staged`: built and checked, not switched.

`failed` and `staged` are sent as the event only. After them, `/health` says `update: null`.

`POST /api/update/progress` is how the updater reports its phase. It is local only, and refused with 403 from anywhere else.

### GET /api/activity

Says whether the server is quiet. Quiet means no session is in the middle of a turn and no background task is running. Read-only.

The answer: `{ ok, quiet, app_in_use, clients, checked_at, sessions, processes, task_outputs }`.

- `sessions`: one entry per session, with its project, its agent, and a `state` of `working` or `idle`.
- Projects are named as on `/unified`: `<server_id>:<project_id>`, for every agent.
- `processes`: programs the sessions started that are still running. Each has `pid`, `name`, `command`, `project_id`, `agent` and `reason`. The reason is `task` or `helper`.
- `task_outputs`: background-task output files written in the last two minutes.
- `clients`: the apps connected now.
- `app_in_use`: someone has the app open and in view.

### GET /api/projects/:project_id/usage

The tokens a project's sessions used between two times. Read-only. Needs a key on a locked server.

`?from=2026-01-31T09:00:00Z&to=2026-01-31T10:00:00Z`. Leave out `to` for until now.

The answer: `{ success, project_id, agent, from, to, main, sub_agents }`. `main` is the sessions themselves and `sub_agents` is the agents they started. Each is a list with one entry per model and effort:

- `model` and `effort`. `effort` is `null` when it is not known.
- `input_tokens`: sent to the model and not from the cache.
- `cache_read_tokens`, `cache_write_tokens` and `output_tokens`.

A count is `null` when the agent doesn't record it. It is never 0 for that reason. `main` and `sub_agents` are `null` when the agent's plugin can't say.

The counts come from the records the agent keeps on that computer. A conversation the agent has deleted is not in them. It counts everything the project's agent did in the project's folder, also outside Clarity.

- **Claude Code:** each reply counts by its own time.
- **Codex:** each call to the model counts by its own time.
- **Grok:** a turn counts whole, by the time it ended.
- **Copilot:** older sessions have only `output_tokens`. Sub-agents are counted in `main`.

## Projects

A project is a folder the server can run an agent in. Projects are listed in `projects.json`. See [projects.json](../PROJECTS_JSON.md).

### GET /api/projects

`{ success, server_id, server_name, wire_version, projects, timestamp }`.

Each project has the fields from `projects.json` with their defaults filled in, plus:

- `working_dir`: the full path of its folder.
- `running`: a session is running for it now.
- `working`: that session is in the middle of a turn.
- `session`: the running session, or `null`. Just after a restart, a session is `null` until it is back. It is `{ session_id, conversation_id, memory }`: `conversation_id` is the agent's own id for the conversation, and `memory` is `resumed` or `fresh`, as the start said.
- `elsewhere`: another Clarity server on this machine runs its folder now, or `null`. It is `{ project, role, port, server_name }`.
- `has_error` and `error_message`: its folder is missing or outside the projects folder.
- `launch_error`: a launch setting is malformed. The project will not start until it is fixed.
- `git_branch` and `git_repo`: filled in shortly after the server starts.

### POST /api/projects/:project_id/archive

Takes a project off the list and keeps everything else: its folder, its conversation, and its settings and group, in `projects.json`'s `archived` list. Its running session stops. Only its own: another project in the same folder keeps running.

- A project that leads a group is refused with 409 `leads_group`. Take its projects out of the group first.
- The answer: `{ success, project_id }`.

### POST /api/projects/:project_id/restore

Puts an archived project back on the list as it was. Its next session resumes the conversation in its folder.

- Its group comes back only if its lead is still on the list.
- 404 when no archived project has that id. 409 `project_exists` when it, or a project with its name, is on the list. 409 `folder_missing` when its folder is gone. 409 `folder_in_use` when a project on the list now uses its folder, unless both have `continue: false`.
- The answer: `{ success, project }`.

### GET /api/archived-projects

The archived projects, newest first: `{ success, projects }`. Each has its settings and `archived_at`. `?name=` finds them by any part of the name, in any case.

### GET /api/projects/:project_id

One project: `{ success, project }`. An unknown id gets 404.

### GET /api/projects/:project_id/elsewhere

Asks whether another Clarity server on this machine runs the project now. It claims nothing.

The answer: `{ success, elsewhere }`. `elsewhere` is `{ project, role, port, server_name }`, or `null`.

### POST /api/projects

Creates a project on this server's machine, in its projects folder. The folder is new and empty, or a clone of a GitHub repository. Then the project is added to `projects.json`.

Body:

- `name`: the display name. Required, unless `repo` is given. Then it defaults to the repository name.
- `directory`: one new folder name. Required, unless `repo` is given. Then it defaults to the repository name. An existing folder is never taken over. It gets 409 `directory_exists`.
- `repo`: optional. `owner/name` or `https://github.com/owner/name`.
- `session_type`: optional. `claude`, `codex`, `grok` or `copilot`. Left out, the project runs Claude Code.
- `model`: optional. A model id this server offers for that agent.
- `chrome`: optional. `true` starts Claude Code with `--chrome`.
- `effort`: optional. An effort the model offers. Left out, the model's own default.
- `stop_after_idle_minutes`: optional. Minutes a quiet session waits before it stops by itself, as in PATCH.
- `group_with`: optional. The id of the project to group it under. That project may be in a group itself.
- `copy_from`: optional. The id of a project to copy the agent, model, effort, `chrome` and `stop_after_idle_minutes` from. Anything the body gives itself wins.
- Everything is checked before anything is made. A refusal leaves no folder and no entry.
- `request_id`: optional. A retry with the same id within an hour gets the first answer, so a caller can retry safely.

Cloning rules:

- The owner must be listed in the server's `CLARITY_REPO_OWNERS`. With it unset, nothing is cloned. It gets 403 `repo_not_allowed`.
- The clone uses the server's own GitHub sign-in, `GH_TOKEN`, else `GITHUB_TOKEN`. It goes over HTTPS only. The caller sends no GitHub token.
- GitHub must let the server read the repository. Otherwise it gets 403 `repo_unreadable`.
- A clone that fails, or takes more than 10 minutes, leaves no folder. It gets 502 `clone_failed`.

Other refusals:

- 400 `validation_error`: a missing name, a bad folder name, or an unknown agent or model.
- 409 `project_exists`: the name or id is taken.
- 409 `agent_unavailable`: this server cannot run that agent. The message names the ones it can.
- 429 `too_many`: more than 20 projects created with one key in an hour.
- 500 `root_not_writable`: the server cannot write its projects folder.

The answer is 201 with `{ success, server_id, project }`. Every connected app hears of it at once, through the event `projects-config-changed`.

```powershell
$h = @{ Authorization = "Bearer $key" }
$body = @{ name = 'recipe-book'; session_type = 'claude'; request_id = 'new-recipe-book-1' } | ConvertTo-Json
Invoke-RestMethod http://192.168.1.20:3001/api/projects -Method Post -Headers $h `
    -ContentType 'application/json' -Body $body
```

### PATCH /api/projects/:project_id

Changes a project's agent, model, effort or idle time, and saves it in `projects.json`. Every device then sees the same settings. The server starts sessions with them.

Body: any of `session_type`, `model`, `effort` and `stop_after_idle_minutes`. `null` for `model` or `effort` means the agent's own default.

- `stop_after_idle_minutes`: minutes a quiet session waits before it stops by itself. 0 means never. `null` means the server's `CLARITY_STOP_AFTER_IDLE_MINUTES`. Anything else is refused with 400.

- A new agent ends the project's running session. It also clears the model and effort, unless the body gives new ones.
- A new model or effort does not end the session. It applies when the session next starts or restarts.
- A new model clears a saved effort that the model does not offer.
- A model or effort this server's catalog does not offer is refused with 400.
- A body with none of these fields is refused with 400.
- A project with `skip_permissions: false` or `continue: false` cannot change agent here. It gets 409 `restricted`. Edit `projects.json` instead.
- A project that is not an entry in `projects.json` cannot be changed. It gets 409 `not_in_config`.
- A project that another Clarity server on this machine runs now cannot be changed. It gets 409 `in_use_elsewhere`.

The answer: `{ success, changed, previous_session_type, effort_cleared, project }`. `effort_cleared` is `true` when the new model does not offer the saved effort.

### PUT /api/projects/:project_id/group

Puts a project in a project group, or takes it out.

A project group is one lead project with members under it. The app shows it as one row. It has nothing to do with a group of servers.

Body: `{ "group_with": "<lead project_id>" }`. Or `{ "group_with": null }` to leave the group.

Rules, each refused with 400:

- The lead must be a project on this server.
- The lead cannot be the project itself.
- The lead cannot already be inside this project's group, at any level. No project ends up inside its own group.

Groups can sit inside groups: a project in a group may lead a group of its own, and a project that leads a group may join another. The session list draws each group inside its lead's, one level deeper, and each lead's count covers everyone below it.

The answer: `{ success, changed, project }`.

### DELETE /api/projects/:project_id

Removes a project from `projects.json`. Its files stay on disk.

- With `?deleteFiles=true` it also deletes the project's folder.
- The folder must be inside the projects folder, and not the projects folder itself.
- The root project, with `relative_path: null`, cannot be removed.
- A project that another Clarity server on this machine runs now cannot be removed. It gets 409 `in_use_elsewhere`.

The answer: `{ success, message, files_deleted }`. It adds `file_error` when the folder could not be deleted.

### POST /api/reload-projects

Reads `projects.json` again. The server also does this by itself when the file changes, so this is rarely needed.

### GET /api/cwd

`{ cwd }`: the folder Clarity itself runs from.

### Get a picture

`GET /api/projects/:project_id/images/:image_id`: one picture of a conversation, as its bytes.

- Take the address from the `url` of the message's `images`: see [Headless API](./HEADLESS-API.md#pictures).
- It needs a key, as any other call. A session pass is refused.
- `Content-Type` is what the picture really is: png, jpeg, gif, webp or bmp.
- 404 when the server doesn't have it, as after its project was deleted with its files.

## Agents and models

### GET /api/agents

Which agents this machine can run: `{ agents: { claude, codex, grok, copilot } }`.

Each is `{ state, detail }`. The `state` is one of:

- `ready`: installed and signed in, or an API key is set.
- `unauthenticated`: installed but not signed in.
- `missing`: not installed.

### GET /api/agents/in-use

`{ ok, agents, conflicts }`.

- `agents`: the program each agent runs as, and its version.
- `conflicts`: any setting `.env` gives differently from the way the server was started.

### POST /api/reload-agents

Checks the agents again, without a restart. Use it after signing in to an agent.

### GET /api/models

The model catalog. For each agent, it gives the models, the default model and the efforts each model offers.

Each agent also has a `source`, which says where its list came from:

- `live-query`: asked of the agent itself.
- `local-file`: read from this machine's `models.json`.
- `none`: no list. A `reason` says why, such as "Claude Code is not installed".

Nothing is built in. See [The model list](./CONFIGURATION.md#the-model-list).

### POST /api/reload-models

Asks every agent again, and reads `models.json` again, without a restart. Every connected app gets the new catalog as the Socket.IO event `models-changed`.

The server also asks the agents by itself when it starts, and after the agents are updated. A new catalog never changes a project's saved model. See [The model list](./CONFIGURATION.md#the-model-list).

## The Kokoro voice

- `GET /api/kokoro-voice`: whether this server has the Kokoro voice add-on. The `state` is `installed`, `absent`, `failed`, `unavailable`, or the phase of an install under way.
- `POST /api/kokoro-voice/install`: starts installing it. The answer is 202 with the same status. `unavailable` means this build has no add-on to install, and gets 409.

Each change reaches every connected app as the Socket.IO event `kokoro-voice-state`.

## Logging

### GET /api/log-level and POST /api/log-level

Read or change how much the server logs, without a restart.

- Levels: `error`, `warn`, `info`, `debug`, `trace`. The default is `info`.
- `debug` adds a line for each streamed agent event.
- `trace` adds the full events, which include conversation text.

```powershell
Invoke-RestMethod http://localhost:3001/api/log-level -Method Post -Headers $h `
    -ContentType 'application/json' -Body '{"level":"debug"}'
```

- `GET` answers `{ level, levels, default, note }`.
- `POST` answers `{ ok, level, previous }`.
- An unknown level is refused with 400, with the list of levels.

### POST /api/client-log

Body: `{ tag, data }`. Writes one line to the server's log, for diagnostics from the browser.

- It always answers 204.
- The tag is cut to 60 characters, and the data to 2,000.
- At most 120 entries a minute are written.
- Clarity's own page writes a `page-load` line here each time it loads. See [Why a page loaded](TROUBLESHOOTING.md#why-a-page-loaded).

### POST /api/client-view/request

Asks every page connected to this server to write its server list, as it sees it, to the server's log once.

- The answer: `{ ok, pages }`. `pages` is how many connections were asked.
- On an unlocked server it is local only.

## The server list

Each server keeps a list of the Clarity servers it knows, and shares it with the others. The app's list of servers comes from here.

- There is one entry per server identity, its `server_id`.
- One entry holds every address the server has been reached at.
- Locked servers in one group share the list.
- An unlocked server keeps its own list. Linked unlocked servers share addresses (see "Linking unlocked servers").
- Changes reach connected apps as the Socket.IO event `fleet-changed`.

### GET /api/fleet

`{ ok, server_id, servers, removed, sync_problems, discovery, standing }`. A session pass may read it.

- `servers`: this server first. Each is `{ server_id, name, addresses, adds, self_count, role, found, self }`, and `linked: true` for an unlocked server linked with this one.
- `adds`: the ids of each time the server was listed.
- `removed`: servers taken off the list. Each has the `removes` it names.
- A server is listed while one of its adds is not removed. No clock decides it.
- `sync_problems`: the servers this one cannot share the list with, and why.
- `discovery`: whether this server can find others by itself. See [Connecting from anywhere](USING-FROM-ANOTHER-COMPUTER.md#connecting-from-anywhere).
- `standing`: where this server stands in its group, or `null` on an unlocked server. Its `mode` is `member`, `waiting` or `alone`, with the group's `set_id`. `waiting` means it needs to rejoin.

### The other routes

- `GET /api/fleet/status`: each listed server's state as this server sees it, with its version, session counts and when it last answered. The state is `connected`, `updating`, `needs_key`, `needs_rejoin` or `offline`.
- `GET /api/fleet/probe?server_id=<id>`: this server asks a listed server's `/health`, for a page that cannot reach it directly. It never takes an address from the caller. The answer: `{ ok, reachable, wire_version, version, locked }`.
- `POST /api/fleet/servers/:server_id/check-address` with `{ address }`: this server asks who answers at one of that server's listed addresses. The answer: `{ ok, answers_as }`. An address not listed for that server gets 400.
- `POST /api/fleet/servers` with `{ "address": "http://192.168.1.21:3001" }`: asks that address who it is, then files the address under that server. No Clarity server answering there gets 404. With `"link": true` (the app's Add server), on an unlocked server adding an unlocked one, it also asks that server to link. The answer then has `link: "asked"`, or `link: "linked"` when they already are.
- `POST /api/fleet/discover`: looks for other servers now, as described in [Connecting from anywhere](USING-FROM-ANOTHER-COMPUTER.md#connecting-from-anywhere). A server in no group answers 403.

### Linking unlocked servers

Two unlocked servers link so they keep each other's addresses up to date. A locked server refuses all of these.

- `POST /api/fleet/link-requests` with `{ server_id, server_name, addresses }`: another unlocked server asks to link. Rate-limited like a join request. Every page of this server opens the approve dialog. The answer: `{ ok, request_id, request_secret, expires_at }`.
- `POST /api/fleet/link-requests/:request_id/collect` with `{ request_secret }`: the asking server waits here for the decision. Approved, the answer is `{ decision: "approved", server_id, server_name, addresses, servers }`: this server's own share.
- `POST /api/fleet/link-requests/:request_id/cancel` with `{ request_secret }`.
- `POST /api/fleet/share` with `{ server_id, server_name, addresses, servers }`: a linked server shares, at the same moments a group syncs. Its own `addresses` are taken on its word, and one it no longer states is dropped. Addresses in `servers` are taken only for a server already listed here, and only when they answer here as that server. Never a link-local address. A server that is not linked gets 403. The answer is this server's own share.
- The page decides a link request with `POST /api/auth/pair-requests/:request_id/approve` or `/deny`, as for pairing. On an unlocked server any page may.

## Groups

The join routes exist on a locked server only. An unlocked server answers 404 for them. Groups are explained in [How access works](./HOW-ACCESS-WORKS.md).

### Removing a server, rejoining, leaving

`GET /api/fleet/servers/:server_id/removal` says what removing that server would do, for the Remove dialog.

- For a member: `{ ok, member: true, away: false, set_id, server, here_name, devices, this_device, let_in }`.
- `devices`: the devices that belong to it. Each is `{ key_id, key_name, key_hash, how, from_name, also_held_by }`.
- `how` is `paired-on`, `joined-with` or `paired-from`.
- `this_device`: the caller's own device, when it is one of them. It is not in `devices`, and it stays.
- `let_in`: the servers it let in, and those they let in, each with its devices.
- For a server that needs to rejoin: `{ ok, member: true, away: true, set_id, server, devices }`.
- For any other listed server: `{ ok, member: false, server, devices: [], let_in: [] }`.

`DELETE /api/fleet/servers/:server_id` removes a server. The body is optional:

- `how`: `"lost"` for lost or stolen. Anything else is a plain removal.
- `drop`: the `key_id`s of devices to remove with it.
- `also`: more `server_id`s to remove in the same step, such as servers it let in.
- `expect`: the `set_id` the preview showed. If the group changed since, the removal fails and says so.

What it does depends on the server:

- A member: this server starts a fresh group without it. The answer comes at once: `{ ok, server_id, started: true }`. Progress reaches every page as the Socket.IO event `set-progress`, step by step: `started`, `answered`, `moved`, then `done` or `failed`.
- A server that needs to rejoin: it is not asked back. The answer has `forgotten: true`.
- Any other server, or any server on an unlocked server: it is taken off the list. The answer has `removed: true`.
- A server cannot remove itself. That gets 409.

The other routes:

- `POST /api/fleet/removal/finish`: "Finish without the others". Ends the wait. Members that have not moved need to rejoin.
- `POST /api/fleet/servers/:server_id/approve`: Approve, on a "needs to rejoin" row. Nothing is signed until that server answers. If it is off, it comes back in when it is next on, if it is still waiting.
- `POST /api/fleet/leave`: this server leaves its group and works alone at once. The others stay together.

### Joining

On the server that joins, from its own page:

- `POST /api/fleet/join`: the body is `{ "name": "home-server" }`, `{ "address": "http://192.168.1.20:3001" }` or `{ "join_link": "..." }`.
- Only servers on this server's own port, or its HTTPS partner, are ever contacted. Any other port is treated as nothing there.
- While a person must approve, the answer is `{ request_id, collect_secret, code_spoken, expires_at, target }`.
- For a join link, the answer is `{ decision: "approved", collect_secret, target }`.
- A refusal is 409 with a `reason`, such as `not-found`, `already-member`, `needs-network`, `rate-limited`, `link-unknown` or `not-a-join-link`.
- `POST /api/fleet/join/result` with `{ collect_secret }`: public. The decision, once, for the page that asked. Approved, it carries that browser's new key, which works on every member. Until then the answer is `{ decision: "waiting" }`.
- `DELETE /api/fleet/join`: withdraws a waiting join request.

On the server joined:

- `POST /api/fleet/join-requests`: public, rate-limited. Another server asks to join. This server makes the code, and every paired page opens the approve dialog.
- `POST /api/fleet/join-requests/:request_id/collect`: public. The joining server waits here for the decision. The answer is signed by this server for the asker. It carries the group's members and records, and never a key.
- `POST /api/fleet/join-requests/:request_id/cancel`: public, with the request's secret.
- `POST /api/fleet/join-link`: makes a one-time join link that lasts 10 minutes. The answer: `{ ok, join_link, expires_at }`.

Approve and deny a join request with the "Ask to pair" routes below. A join request has `kind: "server"`.

Refusals are said in words:

- Already in the group.
- Waiting to rejoin.
- A removal is under way.
- A server removed as lost or stolen.
- A full group, of 32 servers.

### Server to server

- `POST /api/fleet/sync`: signed. Carries the sender's server list and its group record. This server merges them and answers with its own.
- `POST /api/fleet/set`: signed. Every other group message. That is signing a fresh group, hearing of one, an offer to rejoin, its welcome, and a leave.

A server the group knows that is not a member now is answered on these two routes only, so it can learn where it stands. That is one that needs to rejoin, or one removed.

### Signed requests

Servers in a group share no key.

- Each locked server has its own identity. It is a key pair the server makes the first time it starts.
- At a join, the joining server learns every member's public key, and the group learns its key.
- A member's request is signed in headers: `X-Clarity-From`, `X-Clarity-To`, `X-Clarity-Nonce`, `X-Clarity-Count`, `X-Clarity-Body-Sha256` and `X-Clarity-Signature`.
- The signature covers the method, the path, who it is for, who it is from, a random value, the request's count and the hash of the body.
- The answer is signed back, for that request's random value.
- A signed request is taken on `GET /health`, `POST /api/fleet/sync`, `POST /api/fleet/set` and `POST /api/fleet/check-pass` only. Anywhere else it gets 401.
- The same request sent again, once that server has taken it, is refused.
- Every signed body is checked against its hash as it arrives.

## Pairing, keys and server security

These routes exist on a locked server only.

- An unlocked server answers 404 for `/api/auth/...`, `/api/security/session-control` and `/api/fleet/check-pass`.
- It answers 409 for `/api/security` and `/api/security/listen`.

### Keys and devices

- `GET /api/auth/whoami`: which key this caller used.
- `GET /api/auth/keys`: the paired devices and programs.
- `GET /api/auth/key-records`: the device records, active and removed, with hashes. It also gives the members of the group, as the members hold them.
- `DELETE /api/auth/keys/:key_id`: removes a device on every member. The last device key cannot be removed this way. That gets 409.

### Pairing

`POST /api/auth/pair` makes a one-time pairing link that lasts 10 minutes.

- The body is optional: `{ label, address }`.
- The link opens the server at the machine's name, even when asked for from a `localhost` page.
- It carries `localhost` only while the server listens on its own computer only.

`POST /api/auth/pair/redeem` is public. It uses a link once.

- Body: `{ code, device_id, device_name }`.
- The answer has the device's new key.
- A link made by a device that was removed since is refused.

`POST /api/auth/pair/this-browser` is public, but only for a page at `localhost` on the server's own computer.

- Body: `{ device_id, device_name, first }`. It pairs that browser with a new key.
- The page calls it by itself on a browser's first visit there, with `first: true`. It also calls it from the "Use this browser" button.
- With `first: true`, a browser whose key was removed here is refused with 409, reason `removed`. It pairs again only by the button.
- From anywhere else it is refused with 403: "A browser pairs without a link only on the server's own computer, at localhost".
- Every paired page hears it.

`POST /api/auth/pair/local` is local only. This is what `clarity-pair` calls.

- Body: `{ first, address, label, account }`. It makes a pairing link.
- Every paired page hears it.
- `first: true` is refused with 409 once a device is paired.

### "Ask to pair" requests

`POST /api/auth/pair-requests` is public and rate-limited.

- Body: `{ device_id, device_name }`. It makes a request and its code.
- A request lasts 5 minutes.
- After a deny, that address waits 10 minutes.
- After 3 denies in a day, it waits 24 hours.
- At most 3 requests wait at once, and at most 20 are made in an hour.
- A refusal is 429, with `retry_after`.

The other routes:

- `GET /api/auth/pair-requests`: the requests waiting, pairing and join requests alike.
- `POST /api/auth/pair-requests/:request_id/approve`: the requester can never approve its own request.
- `POST /api/auth/pair-requests/:request_id/deny`.

If a device pairs another way while its request waits, the request is withdrawn. The requester hears `paired`.

### Where it listens, and session control

- `GET /api/security`: where the server listens, and the session control switch with its passes.
- `PUT /api/security/listen`: needs a key, or a local-only program such as `clarity-access`. The body is `{ "listen": "network" }` or `{ "listen": "this-computer" }`. It takes effect at once. The answer is `{ ok, listen, firewall_rule }`, which says whether the Windows firewall rule is in place.
- `GET /api/security/session-control`: the switch, whether this system can give passes, and the sessions with a pass.
- `PUT /api/security/session-control`: the body is `{ "session_control": true }` or `false`.
- `POST /api/fleet/check-pass`: signed. Body: `{ pass_hash }`. A member asks whether a session pass it was shown is valid, by the pass's hash, never the pass.

Every change to who holds a key, where the server listens, or the session control switch is recorded in the server's control log, with the caller. It is recorded before it runs, so a refused attempt is recorded too.

## Events

Some changes are pushed to every connected app over Socket.IO, rather than polled. These are the ones a program is most likely to need:

- `projects-config-changed`: `projects.json` changed.
- `fleet-changed`: the server list changed.
- `server-update-state`: the update in progress changed.
- `server-going-offline`: `{ reason, at }`, sent as the server shuts down. `reason` is `update` or `shutdown`.
- `sessions-restored`: the sessions this start resumed.
- `models-changed`: `{ catalog }`, after every round of asking the agents for their models.
- `kokoro-voice-state`: the Kokoro voice's status changed.
- `listen-changed`: where the server listens changed.
- `set-progress`: a removal's progress, step by step.
- `set-changed`, `set-waiting`, `set-rejoined`, `member-merged`, `member-removed`: the group changed.
- `key-paired`, `key-removed`: a device was paired or removed.
- `pair-request`: an "Ask to pair" request is waiting.
- `pair-request-decided`, `join-decided`: a pairing or join request was decided. Neither carries a key.
- `pair-link-by-command`: `clarity-pair` made a link.

See [Headless API](./HEADLESS-API.md) for connecting.
