# Architecture

A short tour of Clarity for contributors. It says where things live and how they fit together. For the details, follow the links.

## The pieces

- **clarity-server/** is the server. It is built on Node.js, Express and Socket.IO.
  - `lib/` holds the server itself. That means the routes, the sockets, access and keys, groups, the folder claims, the updater's server side and the Kokoro add-on.
  - `src/` holds the agent session managers and providers.
  - Every server also serves the web app.
- **frontend/** is the web app. It is built with React, Fluent UI v9 controls and Fluent tokens.
- **shared/** holds code and settings that both the server and the app use.
  - The session state machines are in `shared/lifecycle/`.
  - The history page size is in `shared/config/historyPage.js`.
  - The session types are in `shared/config/sessionTypes.js`.
  - The release site address is in `shared/config/site.json`.
- **Agents run as CLI processes.** The server starts each agent's own command-line program and talks to it.
  - Each agent is a plugin in `clarity-server/plugins/`. Every session runs through one shared core, `src/providers/AcpProviderBase.js`, and pages reach every agent's sessions on the `/unified` socket.
  - Copilot, Grok and Codex talk over ACP, the Agent Client Protocol.
  - Claude Code talks over its stream-json input and output. Its plugin, `plugins/claude/`, starts the `claude` program itself and gives the core the same shape as an ACP agent.
- **The installer and updater** are PowerShell scripts.
  - `install.ps1` installs.
  - `scripts/update-swap.ps1` updates an install in place.
  - `scripts/setup-service.ps1` registers the Windows service.
- **The Kokoro voice add-on** is an optional voice, built as its own package, `kokoro-voice.zip`. The main app ships none of it. The server fetches it on request, checks it and serves it to the page. The code is `lib/kokoroAddon.js`.

## How a session flows

1. **Start.** A page asks the server to start a session for a project. The server first claims the project folder, so only one live session runs per folder per machine. The claims are in `lib/folderClaims.js`. Then the server starts the agent's CLI process.
2. **Stream.** The agent's output is turned into one shared message shape and sent to every page over Socket.IO. Every page connected to the server sees every running session live. The server owns the sessions. No page owns one.
3. **History pages.** Opening a session sends its newest 50 entries. Older pages come 50 at a time, when the message list asks for them.
4. **Reconnect and rejoin.** Each server connection has one state machine, `shared/lifecycle/transportMachine.js`. After a dropped connection the page reconnects and rejoins its sessions. The server replays what the page missed.
5. **Restore after restart.** The server keeps a small record of the sessions that are running, in `lib/sessionRecord.js`. After a restart it resumes each one. An entry stays in the record until its session is back, or could not come back.

## How speech works

- There is one announcement path for the screen reader. Everything that speaks calls `announce()` in `frontend/src/services/liveRegion.js`.
- There is one live region in the page, `#sr-announcements`. Lines are appended, never replaced.
- There are no timers, no queue and no removing of duplicates. The screen reader owns the speech queue.
- The one exception is a modal dialog. While a dialog is open, the screen reader hears only the dialog. So a dialog that must speak has its own small region inside it, from `frontend/src/components/dialogs/useDialogAnnounce.jsx`.
- Only the active session may announce session content.
- Don't add a second announcer or another live region. Fix a double read at its source.

## Servers and groups

- A server is locked or unlocked. A locked server needs a key from each device. Devices get keys by pairing.
- Locked servers can join into a group. The members share their paired devices.
- Each server has its own Ed25519 identity. It signs every request and answer it sends to the others.
- A page talks to every server itself. No server relays for it.
- Several servers can run on one machine on different ports. Each port is its own world for groups.
- The whole story is in [How access works](HOW-ACCESS-WORKS.md).

## Release channels

- Releases are published on GitHub Pages, in three channels: alpha, beta and stable.
- A release is made by pushing a version tag.
  - A tag with `-beta` in it goes to beta.
  - A tag with `-alpha` in it goes to alpha.
  - Any other tag goes to stable.
- A release to one channel leaves the others as they are.
- Each package is published with its SHA-256. The installer and updater refuse a package that does not match.
- The site address lives in one place, `shared/config/site.json`. The test `clarity-server/tests/lib/site.test.js` fails if any script disagrees with it.

## Where tests live

- **Jest suites** are in `clarity-server/tests/` and `frontend/tests/`. `npm run verify` at the repo root runs both, then builds the app.
- **In-process group tests** are in `clarity-server/tests/sets/`. Many servers run in one process on a simulated network, so joins, removals and attacks can be tested quickly.
- **The headless browser harness** is `scripts/headless-devtest.mjs`. It runs a real dev server and the app in headless Edge, with nothing on screen. Each mode tests one flow.
- **The release gate** is `npm run test:browser`, which runs `scripts/browser-suite.mjs`. It is the full browser suite, run before each release.
- How to run them all is in [Testing Clarity](TESTING.md).

## House rules

- **No timers as fixes.** Never add a timeout or a watchdog to fix a stuck stream or lifecycle. Find the real signal that says it ended.
- **One path.** There is one way to do each thing.
  - No second announcer.
  - No back-compatibility shims.
  - No converting names between server and app. Both use the same snake_case names.
- **Test like real use.** Test a flow the way a person meets it. That means real Edge, worn browser profiles, separate addresses, screen-reader presses and no reloads.
- **Never need a reload.** A page must show a change without a reload.

## See also

- [How access works](HOW-ACCESS-WORKS.md) covers locking, pairing, groups and their limits.
- [Configuration](CONFIGURATION.md) covers every setting.
- [REST API](REST-API.md) covers the server's API.
- [Testing Clarity](TESTING.md) covers how to run the tests.
- [Security policy](../.github/SECURITY.md) covers the security model and how to report a problem.
