# Writing a session-type plugin

A plugin adds an agent to Clarity. Projects name it by its id in `session_type`, and Clarity runs its sessions like any other.

This page is the whole contract, for plugin API version 2. Clarity's own agents use it too: Copilot, Codex and Grok are plugins in `clarity-server/plugins`.

## How it fits together

- **The manifest** is the plugin's main module's default export. It says who the plugin is and what it offers.
- **The connector** is what the manifest's `createConnector(ctx)` returns. It makes the client a session talks to, and has a few optional hooks.
- **The client** speaks the Agent Client Protocol (ACP) for one session. It is `ctx.ACPClient` for an agent with an ACP command, or the plugin's own object with the same methods and events.
- **The session core** is Clarity's. It owns every session from start to end: the prompt queue, streaming, history, stop, resume and every event the page sees. A plugin never subclasses it and never reaches into it.

## Where plugins are loaded from

Clarity's own plugins load first. Then Clarity loads, in this order:

1. Each path in the `CLARITY_PLUGINS` environment variable, separated like `PATH`.
2. Each path in the `plugins` list of `plugins.json` in the server's config folder. That is the folder that holds the server's `.env`.

```json
{ "plugins": ["C:\\tools\\my-agent-plugin"] }
```

- **Absolute paths only.** A relative path is reported and left out.
- **Never from the projects root.** Agents work there, so a path inside it is refused. The operator can allow it with `CLARITY_ALLOW_PLUGINS_IN_PROJECTS_ROOT=1`.
- **A folder or a file.** A folder loads its `package.json` `main`, else `index.js`. A file is a single `.js` or `.mjs` module.
- **A plugin that fails is left out.** The server log says why. The server still starts.
- **Ids and names are unique.** A plugin can't take a built-in agent's id or display name, or an id already loaded.
- **Changes need a restart.** Node caches modules, so changed plugin code takes effect when the server process restarts.

## Trust

A plugin runs inside the server, with all of the server's rights. `ctx` is a contract, not a sandbox. Install only code you would run yourself.

## The manifest

```js
export default {
  apiVersion: 2,
  features: ['projectSettings'],
  id: 'example',
  displayName: 'Example Agent',
  transport: 'acp',
  capabilities: { cancel: false },
  projectSettings: { region: { type: 'enum', values: ['east', 'west'], default: 'east' } },
  createConnector(ctx) { return { createClient: (options, session) => new ctx.ACPClient({ command: 'example-agent', commandArgs: ['--acp'] }) }; },
};
```

- **apiVersion:** the major plugin API version the plugin is written for. It must equal Clarity's, which is 2.
- **features:** optional. The host features the plugin needs, from `ctx.features`. A Clarity without one of them refuses the plugin.
- **id:** the `session_type` projects name it by. 2 to 32 lower-case letters, digits or dashes, starting with a letter.
- **displayName:** what the page shows, and what the screen reader says.
- **transport:** optional. Only `acp` is open to plugins.
- **createConnector(ctx):** required. Returns the connector. See "Time limits".
- **capabilities:** optional. What the plugin's sessions can do. See "Capabilities".
- **projectSettings:** optional. The schema of the project's `plugins.<id>` settings. See "Project settings".
- **queryModels(ctx, opts):** optional. Returns `{ models, default_model, efforts, meta }` for the model menu, or `null` for an agent with no model choice. `models` is a list of model id strings.
- **detect(ctx, { reachable }):** optional. Returns `{ state, detail }`, where `state` is one of `ctx.agentProbe.READY`, `MISSING` or `UNAUTHENTICATED`.
- **programs(ctx):** optional. Returns `[{ name, label, path, found_by, version }]` for the About page.
- **usage(ctx, { cwd, from, to }):** optional. The tokens the agent used in the folder `cwd` from the time `from` until `to`, both a `Date`. Returns a list with one entry per reply, call or turn: `{ model, effort, sub_agent, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens }`. `input_tokens` leaves out the cached ones. Leave out what the agent doesn't record. Never return any words of a conversation.
- **launchOptions:** optional. Which of the shared launch settings the plugin's sessions are given: `context`, `agent`, `alwaysApprove`, `sandbox`.
- **dispose(ctx):** optional. Releases what the plugin holds when it is unloaded.

## What ctx gives a plugin

Every member is stable within plugin API 2 unless it says otherwise. New members may be added. None are removed or changed within a major version.

- **apiVersion:** the major plugin API version, 2.
- **features:** the host features this Clarity has: `queryModels`, `detect`, `programs`, `launchOptions`, `pluginSettings`, `dispose`, `projectSettings`, `capabilities`, `questions`, `spawnAgent`, `clientMessages`, `ownConversation`, `usage`. Only ever added to.
- **ACPClient:** Clarity's ACP client over a child process's standard input and output. `new ctx.ACPClient({ command, commandArgs, promptTimeoutMs })`.
- **resolveCommand(options, defaultCommand):** the command to run, from the project's `command` setting. Returns `{ command, prefixArgs }`.
- **applyModel(client, opened, model, { session_id, log }):** sets a model after the session opens. Returns `{ running_model, model_refused }`. Never throws.
- **contextSizeFrom(opened):** the context window from a `session/new` answer's model list, or `null`.
- **runCli(command, args, options):** runs a command and returns its output.
- **onPath(command):** the command's full path, or `null`.
- **commandInstalled(command):** whether the command is installed.
- **queryAcpConfigModels(options):** reads models off a throwaway ACP session. For `queryModels`.
- **agentProbe:** `READY`, `MISSING`, `UNAUTHENTICATED`, `USING_KEY`, `keySet(...names)` and helpers. For `detect`.
- **spawnAgent(command, args, { cwd, env, pass }):** starts the agent's process the one way every agent is started: the server's environment without CLAUDECODE, `env` on top (a key set to undefined is taken out), the window hidden, and the session's pass on a fourth pipe. For a plugin that brings its own client.
- **killTree(child, signal):** ends a process and everything it started.
- **describeModel(id):** a model id in the words the app shows, such as "Opus 5.5 1M". The id itself when the catalog does not have it.
- **ownConversation:** `get(project_id)`, `set(project_id, id)` and `clear(project_id)`: the conversation a project last ran, kept on disk. For `findOwnSession`.
- **log(...args):** writes to the server log, tagged with the plugin's id.

A plugin never imports Clarity's files by path. Everything it uses from Clarity comes from `ctx`.

## The connector

The connector is a plain object. Only `createClient` is required.

### Fields

- **source:** the `metadata.source` tag on the session's messages, such as `example-cli`.
- **logPrefix:** a short prefix for the session's lines in the server log.
- **capabilities:** what the sessions can do. These win over the manifest's.
- **resumeByDefault:** true to resume the folder's last conversation on every start, unless the start says not to.
- **usageClosesMessage:** true if the agent's usage report ends the message it was writing.
- **endsOwnTurns:** true if the agent says when a turn it began on its own is over. It calls `session.endTurn()` then.

### Hooks

Each hook may be `async` unless it says otherwise. `session` is the session handle described below.

- **createClient(options, session):** required and synchronous. Returns the client for one session. Start nothing here. Start it in the client's `start()`.
- **startOptions(options, session):** extra options for `client.start()`, such as `{ env }`.
- **agentDir(options, workingDir):** synchronous. The folder the agent works in, if not the project's folder. Resume looks for sessions there.
- **prepare(client, init, options, session):** runs after `client.start()` and before the session opens. `init` is what `start()` returned. Use it to authenticate, or to settle anything the session needs before it opens.
- **findSession(agentDir, session):** the id of the conversation to resume, for an agent that keeps its own records. Without it, Clarity asks the client's `listSessions()`.
- **findOwnSession(agentDir, session, options):** for a project with `continue: false`, which shares its folder: the id of the conversation this project last ran, or nothing to start fresh. Never the folder's latest, which can be another project's. Without it, such a project always starts fresh.
- **configure(client, opened, options, session):** runs after the session opens. `opened` is the `createSession` or `loadSession` answer. Return `{ model, model_refused, context_size }` to report what is really running, or nothing.
- **pictureOptions(models):** how to look at one picture and write its alt text, for `CLARITY_DESCRIBE_PICTURES`. `models` is the list this agent offers now. Return the start options, with a low-cost `model` when there is one, such as `{ model, effort: 'low' }`. The session gets `look_only: true` as well. Start it without tools. Clarity refuses anything it asks to do. Without this hook, the agent's pictures are not described.
- **startupError(err, options):** synchronous. A clearer message for a start that failed, such as how to install the agent. Return nothing to keep the original.
- **hasResumableSession(workingDir):** synchronous. Whether there is anything to resume, for the page's Resume button. Without it, the answer is yes, and the start decides.
- **isUserEcho(text, session):** synchronous. True to drop a user message the agent echoes back, beyond what Clarity already drops.
- **onNotification(msg, session):** the agent's own notifications that are not session updates.
- **dispose():** releases what the connector holds, such as a shared connection. Runs when the plugin is unloaded or its server stops, after every session is stopped.

### The session handle

Hooks get a handle for the session, never its internal state.

- **session_id, project_id, working_dir:** read only.
- **acp_session_id:** the agent's own id for the session, once it is open.
- **log(tag, message, data):** writes a line to the server log, tagged with the session.
- **working(on, after):** tells the page a turn of the agent's own started or ended. `after` is a list with the id of each tool call or sub-agent whose work ended before it. When all of that work was started by messages of another agent or a program, this turn is silent too. Leave it out when you don't know: the turn is then told.
- **compacting(on):** tells the page the agent began to compact its conversation, or finished. Without it, a `/compact` turn counts as compacting from start to end.
- **endTurn():** closes the message being streamed, at the end of a turn the agent began on its own.
- **subagentStarted(key, name), subagentFinished(key):** report the agent's sub-agents for the page.

## The client

`ctx.ACPClient` is a client. A plugin may supply its own object with the same shape, for an agent reached some other way.

### Methods

- **start(options):** start the agent. Resolves with the ACP `initialize` answer. Clarity reads `agentCapabilities.loadSession` and `agentCapabilities.sessionCapabilities.list`.
- **createSession(cwd):** resolves with `{ sessionId, availableCommands, models, configOptions }`. Only `sessionId` is required.
- **loadSession(sessionId, cwd):** reopens a conversation. Set `replaying` to true while the agent replays it, so the replay is kept as history.
- **listSessions():** optional. Resolves with `{ sessions: [{ sessionId, cwd, updatedAt }] }`.
- **sendPrompt(sessionId, content):** runs one turn. `content` is a list of ACP content blocks. Resolves with `{ stopReason }` when the turn ends. `stopReason` is `end_turn`, or `cancelled` after a cancel. Rejects if the turn failed. An agent that sums up its own turn adds `_meta.clarity`: `summary`, the text of the end-of-turn row, and `metadata`, added to that row's metadata.
- **cancel(sessionId):** stops the running turn. The pending `sendPrompt` then resolves with `cancelled`.
- **setModel(sessionId, model), setConfigOption(sessionId, key, value):** optional. Reject when the change can't be made.
- **respondToPermission(requestId, optionId), respondWithError(requestId, code, message):** answer the agent's requests.
- **authenticate(methodId):** optional. For `prepare`.
- **destroy():** ends the session's agent. Emit `close` once it is gone.

### Properties

- **state:** `ready` while the client can take prompts. A turn that fails while the state is not `ready` ends the session.
- **replaying:** true while a resumed conversation is being replayed.
- **pendingQuestion:** optional. See "Questions".

### Events

- **session-update:** the ACP `session/update` params, `{ sessionId, update }`. `update.sessionUpdate` is one of `agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage_update`, `available_commands_update`, `config_option_update` or `session_info_update`.
- **request:** a request from the agent, `{ id, method, params }`. Clarity answers file system and terminal requests, and approves `session/request_permission`.
- **notification:** any other notification from the agent. Passed to the connector's `onNotification`.
- **error:** the agent failed. The session ends.
- **close (code, signal):** the agent is gone. The session ends, unless it was already stopped.
- **messages:** a list of messages already in Clarity's shape, for a client that makes its own (Claude Code's are made by `shared/utils/messageNormalizer.js`). They go the way every message goes: an echo of the prompt is dropped, a resume's replay is kept as history. A whole text or thought is its own last piece.
- **stderr, parse-error:** written to the server log.

## Questions

An agent can ask the user a question in the middle of a turn. The turn waits, and the user's next message is the answer.

1. Set `capabilities.questions` to true.
2. Say the question in the transcript, as a `session-update`.
3. While it waits, the client's `pendingQuestion` is the question, a truthy value.
4. Clarity sends the next message to `client.answerQuestion(text)` at once, instead of queuing it behind the waiting turn.
5. `answerQuestion` resolves true when it took the answer. It resolves false when there was no question any more, and the message is sent as a prompt. If it rejects, the user is told the answer was not sent.

The answer is shown in the chat like any message. The waiting turn ends as usual.

## Session options

`createClient`, `startOptions`, `prepare`, `configure` and `startupError` get the start's options. Each may be missing.

- **project_id:** the project.
- **resume:** true to resume the folder's last conversation.
- **continue:** false when the project turns resume off.
- **model, effort:** the project's model and reasoning effort.
- **command:** the project's command override. Read it with `ctx.resolveCommand`.
- **agentArgs:** extra command-line arguments from the project.
- **promptTimeoutMinutes:** how long a turn may go without activity.
- **context, agent, alwaysApprove, sandbox:** only for a plugin that names them in `launchOptions`.
- **pass:** a credential for the agent's process when sessions may control other sessions. `ctx.ACPClient` handles it.
- **plugin:** the project's `plugins.<id>` settings, checked and with defaults filled in. See "Project settings".

## Project settings

A project can carry settings for one plugin under `plugins.<id>` in `projects.json`. A plugin declares them in `projectSettings`, as setting name to spec.

```js
projectSettings: {
  device: { type: 'string', description: 'The machine to run on.' },
  mode: { type: 'enum', values: ['fast', 'careful'], default: 'fast' },
  retries: { type: 'number', default: 2 },
  verbose: { type: 'boolean' },
  token_name: { type: 'string', required: true },
}
```

- **type:** `string`, `boolean`, `number` or `enum`.
- **values:** for `enum`, the list of allowed strings.
- **default:** used when the project leaves the setting out.
- **required:** true if the project must give it. A setting with a default is never missing.
- **description:** for people reading the plugin.

Clarity checks a project's settings when it loads the project list.

- An unknown key, a value of the wrong type, or a missing required setting gives the project a `launch_error`. The page shows it, and the project can't start until it is fixed.
- A plugin without `projectSettings` gets whatever object the project has.
- Sessions get the checked settings, with defaults filled in, as `options.plugin`.

## Capabilities

Capabilities say what a plugin's sessions can do. The page shows controls from them, never from the agent's name.

- **model_change:** the model can change while a session runs. Default true. When false, the page hides the model menu while a session is running.
- **effort_change:** the reasoning effort can change while a session runs. Default true. When false, the page hides the effort menu while a session is running, and Clarity refuses the change.
- **permissions:** the agent asks permission for tools. Default true. Clarity approves each request today. The page has no permission prompt yet.
- **resume:** a previous conversation can be resumed. Default true. When false, a start never resumes, and the server tells the page there is nothing to resume.
- **list_sessions:** the client's `listSessions()` finds the conversation to resume. Default true.
- **cancel:** a running turn can be stopped. Default true. When false, the page has no Stop button.
- **questions:** the agent asks questions the next message answers. Default false. See "Questions".

Set them on the manifest, the connector or both. The connector's win. Missing names take the defaults.

The server sends each type's capabilities in `GET /api/projects`: on each entry in `session_types`, and in `session_capabilities`, keyed by type.

## What a session emits

The session core emits these to the page. A plugin doesn't emit them itself. They are listed so a plugin author knows what the client's events become.

- **session-started:** `{ session_id, project_id, working_dir, acp_session_id, available_commands, provider }`. `provider` is the plugin's id. With `model` and `model_refused` when `configure` reported a model.
- **session-output:** `{ session_id, event }`, one normalized message. The `event` has `id`, `message_type`, `secondary_type`, `content`, `text_content`, `timestamp` and `metadata`.
  - `secondary_type` is `assistant_text`, `thinking`, `user_text`, `tool_call`, `tool_result`, a sub-agent type, `copilot_plan`, `system_notification`, `session_result` or `unknown_event`.
  - `content` and `text_content` both hold the message's words. The page is sent `text_content` only when it differs from `content`, or when the message is `thinking`, `subagent_prompt`, `subagent_result`, `subagent_complete` or `system_quiet`.
  - `metadata.source` is the connector's `source`.
  - A streamed message ends with one message holding its whole text, with `metadata.is_final` true.
  - Each turn ends with a `session_result` message, whose `metadata.stop_reason` is the turn's stop reason.
- **session-working:** `{ session_id, project_id, working }`. A turn started or ended.
- **session-compacting:** `{ session_id, project_id, compacting }`. The agent began to compact its conversation, or finished.
- **session-error:** `{ session_id, error, type }`.
  - `startup`: the start failed. The message is the connector's `startupError` if it gave one.
  - `prompt`: one turn failed. The session lives on unless a `session-ended` follows.
  - `process`: the agent failed. The session ends.
- **session-ended:** `{ session_id, project_id, stop_reason }`, once per session. With `exit_code` and `signal` when the agent's process ended.
- **permission-request:** `{ session_id, request_id, tool_call, options, auto_approved }`.

A stop while the session is starting ends the start with no `session-error`. The start's caller is told it was stopped.

## Time limits

- **createConnector(ctx)** must be synchronous and do no input or output. It runs while the server starts. Clarity refuses a plugin whose `createConnector` returns a promise.
- **Loading the module** may take up to 10 seconds. A plugin that takes longer is left out.
- **queryModels** may take up to 60 seconds.
- **detect, programs and dispose** may each take up to 30 seconds.
- **Connector hooks** are not timed. A start that hangs can be stopped by the user. Keep `prepare` and `configure` short, and give network calls their own time limits.

## Unloading and dispose

When a server stops, or a plugin is unloaded:

1. Every session of the plugin is stopped.
2. The connector's `dispose()` runs.
3. On unload only, the manifest's `dispose(ctx)` runs.

When plugins load again, every installed plugin is unloaded first, so one no longer listed is gone. Each `dispose` may take up to 30 seconds. A failure in one is written to the server log and does not stop the others.

## Versions

- `apiVersion` is the major version. A plugin loads on any Clarity with the same major.
- Additions within a major are named in `ctx.features`. A plugin that needs one lists it in its manifest's `features`.
- A Clarity with a different major refuses the plugin, and says which version each side has.

## Testing a plugin

Clarity's plugin kit is `clarity-server/lib/plugin-kit.js`. It is the one Clarity file a plugin's tests import. Run the tests with the Jest of a Clarity checkout.

- **providerForManifest(manifest, ctx):** the session core Clarity would build for the manifest, checked as a load checks it. `ctx` replaces parts of the plugin context, such as `ACPClient`.
- **fakeAcpBackend():** a scripted ACP agent. Hand its `ACPClient` to `providerForManifest`.
- **runPluginConformance(harness, { describe, test, expect }):** the shared suite. Clarity runs it on its own plugins.
- **loadPlugins, createPluginProviders, pluginSettingsProblem, pluginProjectSettings, pluginCapabilities:** the loader itself, to test the plugin loaded from its folder exactly as a server loads it.

```js
import { describe, test, expect } from '@jest/globals';
import { providerForManifest, fakeAcpBackend, runPluginConformance } from '<clarity-server>/lib/plugin-kit.js';
import plugin from '../index.js';

runPluginConformance({
  name: plugin.id,
  create() {
    const backend = fakeAcpBackend();
    return { provider: providerForManifest(plugin, { ACPClient: backend.ACPClient }), backend };
  },
}, { describe, test, expect });
```

The suite checks a session that:

- starts and says so
- streams a reply and ends the turn
- stops a running turn when cancelled
- ends cleanly when stopped while starting
- resumes the prior conversation
- takes the next message as the answer to a question
- turns a failed prompt into a `prompt` error, and lives on
- turns a failed start into a `startup` error
- turns an agent failure into a `process` error, then ends
- ends once when stopped

A scenario the plugin's capabilities rule out is skipped.

A plugin with its own client fakes its own backend instead. `create()` must be synchronous. The backend must follow the contract at the top of `plugin-kit.js`:

- Every prompt is answered with text containing "echo: " and the prompt.
- `prompts` lists the prompts the agent got.
- `hangNext()`, `failNextPrompt(message)` and `failNextStart(message)` script the next prompt or start.
- `holdStart()` holds the next start until the function it returns is called. `startReached` is true once the start is held.
- For resume: `addPriorSession(workingDir)` returns the id of a conversation to resume, and `loaded` lists the ids loaded.
- For questions: `askNext()` makes the next prompt ask a question, and `answers` lists the answers given.
- Optional: `crash()` makes the agent fail.
