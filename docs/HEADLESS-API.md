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
3. Use the `/unified` namespace. Every agent uses it: Claude Code, Codex, Grok and Copilot.
4. Join the project, start the session, send a prompt, and listen for `unified:message`.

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

## Sessions: the /unified namespace

Every agent's sessions use this namespace, Claude Code included. The flow is: join, start, send, listen.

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

- `prompt` is text, or a list of blocks: `{ type: 'text', text }` and `{ type: 'image', name?, alt?, source: { type: 'base64', media_type, data } }`. One socket message can be 10 MB at most. `alt` is the picture's alt text, in your own words: up to 1000 characters.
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

The model and effort come from the project.

### Events from the server

Each goes to every connection in the session's room:

- `unified:session-started`.
- `unified:session-model`: `{ session_id, model }`. The model the session now runs: a live change it took, or the model the agent says it ran.
- `unified:message`: one message, in Clarity's own format. See below.
- `unified:working`: whether a turn is in progress.
- `unified:activity`: a turn is alive but quiet.
- `unified:tasks`: sub-agents still running.
- `unified:prompts-withdrawn`: a stop took waiting prompts back.
- `unified:picture`: `{ session_id, project_id, picture_id, alt }`. A picture that came without alt text has some now. It is for every message of the session with that picture. History carries it too.
- `unified:error`: `{ session_id, error, type }`.
- `unified:session-ended`: `{ session_id, project_id, stop_reason }`. `stop_reason` is `idle` when the server stopped a quiet session (`stop_after_idle_minutes`).

### What unified:message carries

Clarity turns each agent's ACP messages into one format:

- `session_id` and `project_id`: the session and project it belongs to. Every message has them, so one connection can follow several sessions.
- `primary_category`: who it is from, such as `ASSISTANT`, `USER`, `SYSTEM`, `TOOL` or `SESSION`.
- `secondary_type`: what it is, such as `assistant_text` for reply text, or `thinking` for the agent's reasoning.
- `content`: the text.
- `metadata.is_delta`: `true` when this is one streamed piece of a longer message.

### Pictures

A message with pictures has `images: [{ id, name, mime, size, url, alt? }]`, live and in history. It never holds the pictures themselves.

- On a person's message: the pictures sent with it. `content` has an `[Image]` text block for each one, in the same order.
- On a reply: each png, jpg, gif, webp or bmp file in the project folder that the reply names by its path, up to 10. It is a copy, made as the reply ended.
- `id` is the SHA-256 of the picture, so the same picture always has the same `id`.
- `name` is the file name, or `null` when the sender gave none. `alt` is there when the sender or the reply gave one, or when the agent has written one since: see `unified:picture`. One the agent wrote ends in " (automatic description)".
- `url` is a path on the same server. Read it with your key, as any other call: see [REST API](./REST-API.md#get-a-picture). It is `null` when the picture could not be kept.
- After a restart, a resumed conversation has the same pictures and names again.
- A picture is kept as long as its conversation. It goes when its project is deleted with its files. Removing or archiving a project keeps it.
- A streamed reply has its `images` on its last piece (`metadata.is_final`).

### Example: start a session and print the replies

```js
import { io } from 'socket.io-client'

const project_id = 'home-server:recipe-book'
const socket = io('http://192.168.1.20:3001/unified', {
  auth: { token: process.env.CLARITY_KEY, client_name: 'recipe-bot' }
})

socket.on('connect', () => {
  socket.emit('unified:join-project', { project_id }, () => {
    socket.emit('unified:start-session', { project_id, resume: true }, (ack) => {
      if (ack.error) throw new Error(ack.error)
      console.log('session', ack.session_id, 'memory', ack.memory)
      socket.emit('unified:send-message', { session_id: ack.session_id, prompt: 'List the files in this project' }, () => {})
    })
  })
})

// A reply streams in pieces. Each message says which session it belongs to.
socket.on('unified:message', (m) => {
  if (m.primary_category === 'ASSISTANT' && m.secondary_type === 'assistant_text') {
    process.stdout.write(m.content)
  }
})
```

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
