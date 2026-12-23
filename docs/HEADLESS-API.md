# Headless API: driving Clarity from a script

You can drive Clarity without a browser. A script, or another agent, connects to the server over Socket.IO, starts a session, sends prompts and reads the replies. This page is the contract for that.

Socket.IO is a messaging library over WebSocket. Any `socket.io-client` works. That includes Node, a browser, or another language's port.

## The example setup

Examples on this page use one made-up setup:

- home-server: an always-on PC running Clarity, at 192.168.1.20. Its sessions are recipe-book on Claude Code and photo-sorter on Codex.
- laptop: also running Clarity, at 192.168.1.21. Its sessions are song-sketch on Grok and garden-app on Copilot.

Wherever you see these, use your own names and addresses.

## The short version

1. Get the project's id from `GET /api/projects`. See [REST API](./REST-API.md).
2. Connect to the server's address, with a key if the server needs one.
3. For a Claude Code project, use the default namespace. For a Codex, Grok or Copilot project, use the `/unified` namespace.
4. Start the session, send input, and listen for the output events.

A namespace is a separate channel on one Socket.IO connection. Its name goes at the end of the address, such as `http://192.168.1.20:3001/unified`.

## Connecting

The server listens for Socket.IO on its own HTTP and HTTPS ports. By default they are 3001 and 3401.

```js
import { io } from 'socket.io-client'

const socket = io('http://192.168.1.20:3001', {
  auth: {
    token: process.env.CLARITY_KEY,   // leave out when the server needs no key
    device_id: 'recipe-bot-01',       // optional label for the server log
    device_name: 'Recipe bot'         // optional
  }
})
```

The handshake's `auth` can carry:

- `token`: the key.
- `device_id`: a label for the server's log. 8 to 64 of `A-Z a-z 0-9 - _`.
- `device_name`: a name for the server's log.
- `server_id`: optional. The `server_id` you expect. A server with another id refuses the connection. This catches an address that now belongs to a different server.
- `client_name`: optional. Your program's name, such as `night-runner`. When your program starts, stops or changes a session, every page says so with this name: "home-server: night-runner stopped recipe-site." Without it, pages say "something other than the app". Up to 40 letters, digits, spaces, dots, dashes and underscores. Over HTTP, send it in the `X-Clarity-Client` header. It is a label only and grants nothing.

### Access

A new install made by the installer is locked. Each device and program is paired with the server, and every connection needs the key it got by pairing. Pairing and groups are explained in [How access works](./HOW-ACCESS-WORKS.md).

- Put the key in the handshake's `auth.token`. A key in the address is never read.
- A connection the server refuses fails with a `connect_error`.
- An unlocked server needs no key. It still refuses a connection from a page of another website, or one that reaches it under a name that isn't its own. A script is not a page, so it gets in.
- A connection with a key can start agents, and the agents run commands on the server's machine. Give a key only to a program you would let run code there.

A session pass can connect too. It can only watch, start, stop, restart, interrupt and send to sessions. Any other request is refused.

## Naming on the wire

- Every field Clarity puts on the wire is snake_case.
- Every event name is kebab-case. On `/unified`, event names start with `unified:`.
- A raw agent payload that Clarity passes through keeps the agent's own field names. Claude Code's stream-json events are an example.
- Every request event takes `(data, ack)`. The `ack` callback receives the answer.
- A request that fails gets `{ success: false, error }` on the default namespace. On `/unified` it gets `{ error }`.
- Every event replayed from history carries `is_history: true`. A live event never does.

## Claude Code projects: the default namespace

### Requests

`join-project`: `{ project_id, with_history? }`

- Puts this connection in the project's room, so it receives that project's events.
- If a session is running, the server sends it `session-started`, `session-usage` and `session-tasks` for that session.
- With `with_history: true` it also sends the newest page of history as `session-history`.
- Then it sends `history-loaded`, and `joined-project`.
- Ack: `{ success, session_id }`. `session_id` is `null` when no session is running.

`start-session`: `{ project_id, prompt?, mode? }`

- `mode: "resume"` is the default. If a session is already running for the project, the connection is attached to it, and no new agent starts. Otherwise the agent starts, and continues the project folder's last conversation.
- `mode: "fresh"` stops every session the project has, then starts a new conversation.
- The model and effort are the project's saved ones. Change them with `PATCH /api/projects/:project_id`, as [REST API](./REST-API.md) explains. Then restart the session.
- Ack: `{ success, session, history, start, older, older_counts, total }`.
- `session` holds `session_id`, `pid`, `working_dir` and `started_at`.
- When it attached to a running session, the ack has `attached: true`, and `session` holds `session_id`, `working_dir` and `project_id`.
- On failure: `{ success: false, error }`. An unknown `project_id` is a failure.
- If another Clarity server on this machine runs the project now, the failure also has `in_use_elsewhere`: `{ project, role, port, server_name }`.

`send-input`: `{ session_id, input, client_message_id? }`

- `input` is a string, or a list of content blocks. The blocks are `{ type: "text", text }` and `{ type: "image", source }`.
- The input is also sent to every connection in the room, as a `session-output` event of type `user`.
- Ack: `{ success }`.
- If the session had crashed and the project already has a live session, the input goes to the live one. The ack names it: `{ success, session_id }`.

`interrupt-session`: `{ session_id }`

- Stops the current turn. The session keeps running.

`stop-session`: `{ session_id }`

- Ends the session.

`restart-session`: `{ session_id, prompt?, mode? }`

- Restarts the session with the project's saved model and effort. This is how a new model or effort reaches a running session.
- `mode` is `"resume"` by default.

`join-session`: `{ session_id }`

- Joins the room of a session you already know. Use it after a reconnect.
- Ack: `{ success, history, start, older, older_counts, total, working }`.

`get-history`: `{ project_id, before?, limit? }`

- Reads an older page of history. `before` is an earlier page's `start`.
- The connection must have joined the project first.
- Ack: `{ success, project_id, events, start, older, older_counts, total }`.

`leave-project`: `{ project_id }`

- Stops sending this project's events to this connection. The session keeps running.

`validate-session`: `{ project_id, session_id? }`

- Asks whether a session exists. With `session_id`, it asks about that session. Without it, it asks about the project's running session.
- Ack: `{ success, valid, session_id, is_active }`.

### Events from the server

Each goes to every connection in the project's room:

- `session-started`: `{ session_id, working_dir, pid, project_id, model, effort }`. When it is sent for `join-project`, it has no `pid`.
- `session-output`: one event from the agent, with `project_id` and `session_id` added. See below.
- `session-working`: whether the session is in the middle of a turn.
- `session-usage`: how much of the context window is in use.
- `session-tasks`: the background tasks and sub-agents still running.
- `session-error`: `{ session_id, error, type, crashed_at?, project_id }`.
- `session-ended`: `{ session_id, project_id, exit_code, signal }`.
- `session-restarted`: `{ session_id, mode, restarted_at, project_id }`.

These go only to the connection that asked:

- `session-history`: a page of history, after `join-project` with `with_history`.
- `history-loaded`: `{ project_id, count, project_name, working }`, after `join-project`. With no session running it is `{ project_id, count: 0, working: false }`.
- `joined-project`: `{ project_id, room }`.

### What session-output carries

Each `session-output` is one Claude Code stream-json event. Look at `event.type`:

- `user`: a prompt someone sent. Your own prompts come back this way too.
- `system` with `subtype: "init"`: the session started.
- `assistant`: a message from the agent. `event.message.content` is a list of blocks. The text is in the blocks of type `text`.
- `result`: the end of a turn.
- `system` with `subtype: "progress_summary"`: one summary of the turn's tool use.
- `system` with `subtype: "crash_detected"` or `"restarting"`: the agent crashed. It restarts on the next `send-input`.
- `error`: an error. `recoverable: true` means the agent crashed and restarts on the next `send-input`. `recoverable: false` means the session is ending.

### Example: start a session and print the replies

```js
import { io } from 'socket.io-client'

const socket = io('http://192.168.1.20:3001', { auth: { token: process.env.CLARITY_KEY } })

socket.on('connect', () => {
  socket.emit('start-session', { project_id: 'recipe-book', prompt: 'List the files in this project' }, (ack) => {
    if (!ack.success) throw new Error(ack.error)
    console.log('session', ack.session.session_id)
  })
})

socket.on('session-output', (event) => {
  if (event.type === 'assistant') {
    const text = (event.message?.content || [])
      .filter(b => b.type === 'text').map(b => b.text).join('')
    if (text) console.log(text)
  }
  if (event.type === 'result') {
    // The turn is over. Send the next prompt here for a longer conversation:
    // socket.emit('send-input', { session_id: event.session_id, input: 'Now the README' }, () => {})
  }
})
```

## Codex, Grok and Copilot projects: the /unified namespace

These agents run over the Agent Client Protocol, or ACP. Clarity gives them their own namespace. The flow is the same: join, start, send, listen.

On `/unified`, a project is named `<server_id>:<project_id>`.

- Get `server_id` from `GET /api/projects`, or from `/health`. A locked server gives it only to a caller with a key.
- For photo-sorter on home-server, if its `server_id` is `home-server`, the name is `home-server:photo-sorter`.
- Every `/unified` request that takes a `project_id` needs this full name.

### Requests

`unified:join-project`: `{ project_id, session_type?, with_history? }`

- Ack: `{ ok, running, session_id, buffered_events }`.
- When a session is running, the ack also has `session_type`, `model`, `working`, `usage` and `background_agents`.
- With `with_history: true`, `buffered_events` holds the newest history page, with `start`, `older`, `older_counts` and `total`.
- A running session of a different agent than `session_type` is reported as not running.

`unified:start-session`: `{ project_id, resume? }`

- With `resume: true`, and a session of the project's agent already running, the connection is attached to it. The ack has `attached: true` and `already_running: true`.
- Otherwise any running session is replaced, and a new one starts.
- With `resume: true`, the new one picks up the agent's last conversation in the folder, unless the project has `continue: false`.
- Ack: `{ ok, session_id }`, with the agent's own start details.
- The ack's `memory` says whether the conversation came back: `resumed` (the agent reloaded it), `fresh` (a new one began, so the agent remembers nothing) or `attached` (joined a running session). `acp_session_id` is the agent's own conversation id.
- On failure: `{ error }`. The server also sends `unified:error`.
- If another Clarity server on this machine runs the project now, the failure also has `in_use_elsewhere`.

`unified:send-message`: `{ session_id, prompt, client_message_id? }`

- A message to a stopped session starts it again with its conversation, then is given to it. The ack is then `{ ok: true, started: true, session_id }`, with the new session's id.

- Ack: `{ ok: true }` once the prompt is taken. The reply comes as events.
- On failure: `{ error }`.

`unified:cancel`: `{ session_id }`

- Stops the current turn.
- Ack: `{ ok, returned }`. `returned` holds prompts that were waiting, and were taken back.

`unified:stop-session`: `{ session_id }`

- Ack: `{ ok, stopped }`.

`unified:join-session`: `{ session_id }`

- Rejoins after a reconnect.
- Ack: `{ ok, running, buffered_events, start, older, older_counts, total, working }`.

`unified:get-history`: `{ project_id, before?, limit? }`

- Ack: `{ ok, events, start, older, older_counts, total }`.
- The connection must have joined the session first.

`unified:check-resumable`: `{ project_id }`

- Ack: `{ resumable }`.

`unified:set-effort`: `{ session_id, effort }`

- Ack: `{ applied }`.

`unified:set-model`: `{ session_id, model }`

- Ack: `{ applied }`. False when the agent can't take it while the session runs: restart the session for it.

The model and effort come from the project, as on the default namespace.

### Events from the server

Each goes to every connection in the session's room:

- `unified:session-started`.
- `unified:session-model`: `{ session_id, model }`. The model the session now runs: a live change it took, or the model the agent says it ran.
- `unified:message`: one message, in Clarity's own format. See below.
- `unified:working`: whether a turn is in progress.
- `unified:activity`: a turn is alive but quiet.
- `unified:tasks`: sub-agents still running.
- `unified:prompts-withdrawn`: a stop took waiting prompts back.
- `unified:error`: `{ session_id, error, type }`.
- `unified:session-ended`: `{ session_id, project_id, stop_reason }`. `stop_reason` is `idle` when the server stopped a quiet session (`stop_after_idle_minutes`).

### What unified:message carries

Clarity turns each agent's ACP messages into one format:

- `session_id` and `project_id`: the session and project it belongs to. Every message has them, so one connection can follow several sessions.
- `primary_category`: who it is from, such as `ASSISTANT`, `USER`, `SYSTEM`, `TOOL` or `SESSION`.
- `secondary_type`: what it is, such as `assistant_text` for reply text, or `thinking` for the agent's reasoning.
- `content`: the text.
- `metadata.is_delta`: `true` when this is one streamed piece of a longer message.

## Events for every connection

The server sends these to every connection on the default namespace:

- `projects-config-changed`: `projects.json` changed. Read `GET /api/projects` again.
- `fleet-changed`: the list of servers changed.
- `models-changed`: `{ catalog }`, the new model lists.
- `server-update-state`: an update's progress.
- `server-going-offline`: `{ reason, at }`, as the server shuts down. `reason` is `update` or `shutdown`.
- `sessions-restored`: the sessions this start resumed. It is also sent on `/unified`.

[REST API](./REST-API.md) lists more of them, under "Events".

## Agent sign-in and billing

Clarity needs no API key of its own. Each agent uses its own sign-in, or an API key set under its standard name:

- Claude Code: `ANTHROPIC_API_KEY`.
- Codex: `CODEX_API_KEY` or `OPENAI_API_KEY`.
- Copilot: `COPILOT_GITHUB_TOKEN`.
- Grok: `XAI_API_KEY`.

A key that is set is used, and billed per token. See [Configuration](./CONFIGURATION.md#using-an-api-key-instead-of-signing-in).

The server's own `GH_TOKEN` and `GITHUB_TOKEN` are removed from the environment of Codex, Grok and Copilot.

Claude Code sessions inherit the server's environment, including `GH_TOKEN`. So a Claude Code session can use git with the server's GitHub sign-in.
