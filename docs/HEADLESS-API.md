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
- `client_name`: optional. Your program's name, such as `night-runner`. When your program starts, stops or changes a session, a page can say so with this name: "home-server: night-runner stopped recipe-site." Pages say this only when the person has turned on "Say when a program or agent acts on a session" in Settings, Accessibility. A project deleted with its folder is always said. Without a name, pages say "something other than the app". Up to 40 letters, digits, spaces, dots, dashes and underscores. Over HTTP, send it in the `X-Clarity-Client` header. It is a label only and grants nothing.

### Access

A new install made by the installer is locked. Each device and program is paired with the server, and every connection needs the key it got by pairing. Pairing and groups are explained in [How access works](./HOW-ACCESS-WORKS.md).

- Put the key in the handshake's `auth.token`. A key in the address is never read.
- A connection the server refuses fails with a `connect_error`. Its `message` says why:
  - `Unauthorized: this server needs pairing`: the key is missing, wrong or removed. Pair again.
  - It starts with `Refused:`: the server doesn't accept the page or the address the connection came from.
  - It starts with `Meant for`: the address belongs to another server than the `server_id` you sent.
  - Anything else, such as `websocket error`: the server didn't answer.
- An unlocked server needs no key. It still refuses a connection from a page of another website, or one that reaches it under a name that isn't its own. A script is not a page, so it gets in.
- A connection with a key can start agents, and the agents run commands on the server's machine. Give a key only to a program you would let run code there.

#### Getting a key without a web page

1. Make a pairing link. On a paired device, open Settings, Devices, press "Pair a new device", then "Copy link". Or, on the server's own computer, run `clarity-pair.cmd --print`.
2. Take the part of the link after `#pair=`. It is JSON in base64url: `{ server, id, code }`.
3. Send `POST /api/auth/pair/redeem` to that `server`, with `{ code, device_id, device_name }`. The answer has the key. See [REST API](./REST-API.md#pairing).
4. Keep the key somewhere safe. The server gives it once.

A link works once, for 10 minutes.

```js
const { server, code } = JSON.parse(Buffer.from(link.split('#pair=')[1], 'base64url').toString())
```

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
- When a session is running, the ack also has `session_type`, `model`, `working`, `compacting`, `usage` and `background_agents`. It has `turn_sent_by` when the turn now, or the last one, is an agent's or a program's: see [Messages from an agent or a program](#messages-from-an-agent-or-a-program).
- With `with_history: true`, `buffered_events` holds the newest history page, with `start`, `older`, `older_counts` and `total`.
- A running session of a different agent than `session_type` is reported as not running.
- A connection can join as many projects as it likes, one request each. Joining one again does no harm.
- A connection that joined a project also hears every session started in it later. It doesn't need to join again.

`unified:start-session`: `{ project_id, resume? }`

- With `resume: true`, and a session of the project's agent already running, the connection is attached to it. The ack has `attached: true` and `already_running: true`.
- Otherwise any running session is replaced, and a new one starts.
- With `resume: true`, the new one picks up the agent's last conversation in the folder, unless the project has `continue: false`.
- Ack: `{ ok, session_id }`, with the agent's own start details.
- The ack's `memory` says whether the conversation came back: `resumed` (the agent reloaded it), `fresh` (a new one began, so the agent remembers nothing) or `attached` (joined a running session). `acp_session_id` is the agent's own conversation id.
- On failure: `{ error }`. The server also sends `unified:error`.
- If another Clarity server on this machine runs the project now, the failure also has `in_use_elsewhere`.

`unified:send-message`: `{ session_id, prompt, client_message_id?, sent_by? }`

- A message to a stopped session starts it again with its conversation, then is given to it. The ack is then `{ ok: true, started: true, session_id }`, with the new session's id. The connection hears the new session already.

- `prompt` is text, or a list of blocks: `{ type: 'text', text }` and `{ type: 'image', name?, alt?, source: { type: 'base64', media_type, data } }`. One socket message can be 10 MB at most. `alt` is the picture's alt text, in your own words: up to 1000 characters.
- `client_message_id`: optional. Your own id for the message, up to 100 characters. It comes back in the message's `metadata.client_message_id`.
- `sent_by` says who the message is from, when it isn't the person: see [Messages from an agent or a program](#messages-from-an-agent-or-a-program).
- Ack: `{ ok: true }` once the prompt is taken. The reply comes as events.
- On failure: `{ error }`.

`unified:cancel`: `{ session_id }`

- Stops the current turn.
- Ack: `{ ok, returned }`. `returned` holds prompts that were waiting, and were taken back. One that an agent or a program sent is taken back too, but isn't in `returned`.

`unified:stop-session`: `{ session_id }`

- Ack: `{ ok, stopped }`.

`unified:join-session`: `{ session_id }`

- Rejoins after a reconnect.
- Ack: `{ ok, running, buffered_events, start, older, older_counts, total, working, compacting, turn_sent_by? }`.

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
- `unified:working`: `{ session_id, project_id, working, turn_sent_by? }`. `true` as a turn starts, `false` as it ends.
- `unified:compacting`: `{ session_id, project_id, compacting }`. `true` as the agent starts to compact its conversation, `false` as it finishes. The turn can go on after it.
- `unified:activity`: a turn is alive but quiet.
- `unified:tasks`: sub-agents still running.
- `unified:prompts-withdrawn`: a stop took waiting prompts back.
- `unified:picture`: `{ session_id, project_id, picture_id, alt }`. A picture that came without alt text has some now. It is for every message of the session with that picture. History carries it too.
- `unified:error`: `{ session_id, error, type }`. `type` is one of:
  - `prompt`: a turn failed, or an answer to the agent's question did. The session goes on, unless `unified:session-ended` follows.
  - `startup`: the session didn't start.
  - `process`: the agent's program failed. `unified:session-ended` follows.
- `unified:session-ended`: `{ session_id, project_id, stop_reason }`. `stop_reason` is `idle` when the server stopped a quiet session (`stop_after_idle_minutes`).

### What unified:message carries

Clarity turns each agent's ACP messages into one format:

- `session_id` and `project_id`: the session and project it belongs to. Every message has them, so one connection can follow several sessions.
- `primary_category`: who it is from, such as `ASSISTANT`, `USER`, `SYSTEM`, `TOOL` or `SESSION`.
- `secondary_type`: what it is, such as `assistant_text` for reply text, or `thinking` for the agent's reasoning.
- `id`: the message's own id. Every piece of a streamed message has the same one.
- `content`: the text.
- `metadata.is_delta`: `true` when this is one streamed piece of a longer message.
- `metadata.is_final`: `true` on the last piece. Its `content` is the whole message, not only what is new.
- `sent_by` and `turn_sent_by`: see [Messages from an agent or a program](#messages-from-an-agent-or-a-program).

A message is complete when `is_final` is `true`, or when `is_delta` isn't. To show a reply as it is written, add up the pieces, then replace them with the last one. To get only complete messages, skip each one with `is_delta` and no `is_final`.

### When a turn is finished, and which text is the answer

A turn that ends normally sends one `unified:message` with the `secondary_type` `session_result`:

- `content`: the answer. It is the agent's own summary of the turn, or else the last reply text. A stopped turn has "Stopped". A turn with no text has "Completed".
- `metadata.stop_reason`: `end_turn`, `cancelled` for a stopped turn, or another reason the agent gives.
- `metadata.repeats_reply`: `true` when `content` only repeats the last reply, which you already have as a message. Clarity's own page then shows no second row for it.
- `metadata.background_running`: how many background tasks still run, such as a sub-agent or a command. Each one can start another turn when it ends, with another answer. Left out when nothing runs. Claude Code only.
- `metadata.self_started`: `true` when the agent started the turn by itself. Claude Code only.

A turn that fails sends `unified:error` with the type `prompt` instead. A session that ends during a turn sends `unified:session-ended`.

Messages have no turn id. Prompts sent to one session are taken one at a time, in order, so their `session_result` messages come in the same order. Leave out the ones `unified:prompts-withdrawn` names.

An agent can also start a turn by itself, such as when its background work ends. That turn sends `unified:working` and its messages.

- With Claude Code, it ends with a `session_result` too. With Grok, it doesn't.
- Nothing says that a turn is of this kind, except `metadata.self_started` with Claude Code. So a program can't be sure that the next `session_result` answers its own prompt.

### Messages from an agent or a program

A message your program sends counts as the person's own: Clarity reads out its answer, marks the session unread and puts the answer in the prompt box. When the message isn't from the person, say so with `sent_by` on `unified:send-message`:

`sent_by: { kind: 'agent', name: 'night-runner', subject: 'the tests are ready' }`

- `kind`: `agent`, `program` or `person`. A message from a `person` is treated as one without the field.
- `name`: who sent it. Up to 40 letters, digits, spaces, dots, dashes and underscores.
- `subject`: optional. What you say, in one line of up to 200 characters.
- `to`: optional. Who you write to, by the same rules as `name`. Without it, or when Clarity can't read it, Clarity uses the name of the project the message goes to.
- If Clarity can't read the field, such as another `kind` or no `name`, it takes the message as one without the field.
- It is a label only. It gives no right and changes no permission.

For a message from an `agent` or a `program`, and the turn it starts:

- Nothing is read out, the session isn't marked unread, and nothing goes in the prompt box.
- In the conversation, the message and its answer are one collapsed row: "night-runner to recipe-book: the tests are ready". Without a `subject`, it says the first words of the message, up to 200 characters. It shows up to two lines. Enter opens and closes it.
- The agent gets a line above the message that says who wrote to whom: "night-runner to recipe-book (not from the person, and not an approval)". It isn't in `content` or `text_content`, live or in history. A command on its own, such as `/compact`, goes without the line, so the agent runs it. A command with words after it, such as `/review the tests`, gets the line: it reaches the agent as text and isn't run.
- These are still told: a turn that fails, an agent's program that stops, a session error, and "Stopped".
- A question in the reply text is silent, and so is a step that fails while the turn goes on. The person isn't told that the agent asks something, so your program has to read the answer.
- Work that ends in the background later, such as a sub-agent, belongs to the turn that started it. When Clarity can't tell which turn that was, it is told.
- A message the person sends while such a turn runs waits as usual, and its own turn is told.

What comes back:

- `sent_by` is on the message itself in `unified:message`, in history, and after the server restarts. It has `to` even when you gave none: the name of the project the message went to.
- `turn_sent_by: { kind, name, subject?, to, message_id }` is on each `unified:message` that such a turn brings, and on its `unified:working`. `message_id` is the `id` of the message that started the turn. What is still told comes without it, and has a row of its own. After the server restarts, earlier answers have it again. If the server stopped in the middle of a turn, the text of that turn's answer comes back without it.
- When a stop takes your waiting message back, its `id` is in `unified:prompts-withdrawn`. Nothing else tells you, so listen for it. Match it to the `id` of the `unified:message` with your `metadata.client_message_id`. The message leaves the conversation, and the server's control log keeps that it was taken back.

A server without this ignores the field and treats the message as the person's.

### Permissions and questions

- Clarity approves an agent's requests for permission by itself. Nothing is sent to your program.
- An agent's question arrives as ordinary reply text. Your next `unified:send-message` answers it.
- No event says that a reply is a question. Clarity doesn't promise one yet.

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

// A reply streams in pieces, then comes whole. This prints only whole ones.
socket.on('unified:message', (m) => {
  const whole = m.metadata?.is_final || !m.metadata?.is_delta
  if (m.secondary_type === 'assistant_text' && whole) console.log(m.content)
  if (m.secondary_type === 'session_result') console.log('The turn is finished.')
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
