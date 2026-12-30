# Instructions for coding agents

Clarity is an accessible web front end and Node server for AI coding-agent CLIs: Claude Code, Codex, GitHub Copilot CLI and Grok. It runs on Windows. It is built by, and used every day by, someone who uses a screen reader.

This file is what an agent needs on top of the human docs. Read these first. They are not repeated here.

- [CONTRIBUTING.md](.github/CONTRIBUTING.md): setup, the gate, accessibility rules, code rules, pull requests.
- [docs/TESTING.md](docs/TESTING.md): every test, the harness, the decision gate, the release gate.
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md): settings, ports, running several servers.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the pieces, how speech works, house rules.
- [docs/DOCS-STYLE.md](docs/DOCS-STYLE.md): how to write any doc, including this one.

## The goal

- Small, plain code with one path for each job. Agents maintain this code, and duplicate paths have broken it many times.
- No back-compatibility shims. When you retire something, remove all of it: code, data fields, settings, docs and tests.
- "It is harmless" is not a reason to keep something. A thing is either needed or deleted.
- A skipped test has a written, current reason, or it is re-enabled or deleted.

## Someone is using this computer

Assume a person is working on the same computer, with a screen reader.

- Nothing you run may put a window, console, browser or tab on their screen.
- Their own Clarity is running. By default it is in `C:\Clarity`, on ports 3001 and 3401.
- Never edit, build, stop, restart or update that install, its folder or its Windows service. A change reaches an install only through a release.
- Ask before you register, start or stop any Windows service.
- Never point a test at the install's real projects folder. A Resume there continues the person's real conversations. Use a scratch folder.

## Starting and stopping servers

- Fence every run that starts a server. Before: `powershell -NoProfile -File scripts\preflight-ports.ps1 -Check -UsingPorts <ports>`. After: `powershell -NoProfile -File scripts\preflight-ports.ps1 -Verify`.
- If `-Verify` fails, your run reached the person's server. Stop and report it.
- For testing, use the headless harness (below). It starts and stops its own servers.
- If you need a dev stack to stay up: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1 -ProjectsRoot <scratch folder>`. Always pass `-ProjectsRoot`: its default is an install's real projects folder.
- `start-dev.ps1` starts the processes detached, so they survive your shell. Processes started any other way from an agent shell can die when that shell ends.
- `start-dev.ps1` stops whatever listens on its ports, at start and with `-Stop`. Run it only on ports you have checked are free or yours.
- Do not use `start-servers.bat dev` from an agent. It runs in the console that started it, and Vite opens a browser window unless `BROWSER=none` is set.
- Do not use `scripts/dev-launcher.mjs` from an agent.
- Stop only processes you started, by the exact process ID you recorded. Never by name, such as `taskkill /IM node.exe`: node and the agent CLIs host the person's live sessions. Never by port.
- If you cannot prove you started a process, do not stop it. Report it.
- If a run is safe only because of a change you made, check that the change is in the files that will actually run, such as a built package. A fix in your working tree protects nothing that runs from a package.
- Health checks use `127.0.0.1`, not `localhost`. The server binds IPv4 by default, and `localhost` can resolve to `::1`.
- In cmd, set variables with quotes: `set "NAME=value"`. Without them a trailing space becomes part of the value.

## Running tests

- Git runs the checks: the quick ones on every commit, and on every push the unit tests the change reaches (docs/TESTING.md, "What runs when"; `.githooks`, switched on by `npm run setup` and `npm run verify`). Never skip them with `--no-verify`.
- Run long commands in the background, with output to a log file. Read the end of the log. Never print a whole suite's output into your context.
- Never run two jest processes at once. They fail with EBUSY on Windows.
- Never run two harness runs at once. They use the same ports.
- Don't run several test-heavy agents in parallel. Read-only work can run alongside one test run.
- If a failure is not caused by your change, or the same failure happens twice, stop and report it. Don't loop.

## The headless harness

- `node scripts/headless-devtest.mjs <mode>`, run as a background command. It shows nothing on screen, uses scratch ports, a scratch projects folder and scratch profiles, and stops only what it started.
- To test a new scenario, add a mode. Don't write a new launcher.
- A mode that prints a PASS or FAIL line goes in `CHECKS` in `scripts/browser-suite.mjs`. Any other goes in `NOT_IN_GATE`, with the reason.
- Some modes start a real, signed-in agent and cost money. They are listed in `REAL_AGENT_MODES` near the top of the harness. Don't run one unless the person asked for it.
- Read a mode's function before you run it.
- Never wait with a pause of so many seconds. Wait for the page: `page.open()`, `page.ready()` after opening a session, `page.quiet()` after a press. `page.later(ms)` runs the page's own long timers now. They are explained above `watchReady` in the harness.
- `npm run test:browser` is the full suite, for a stable release. An alpha or a beta runs part of it: docs/TESTING.md, "The release gate".

## What to test

- Test the change, not the world: its unit tests, plus the harness modes that cover the flows it touches.
- For a dialog, follow `.claude/skills/test-dialog/SKILL.md`: its name, its description, where focus goes as it opens and closes.
- A bug fix comes with a test that fails without the fix. Show that it fails.
- To run a test against the old code, overwrite the file for a moment, or use `git show <commit>:<path>`, then `git checkout -- <path>`.
- Don't use `git stash` for this. The stash list is shared by every worktree and may hold someone else's work.
- For a bug seen in real use, capture the real session events from the server, read-only. Strip anything private. Commit them as a fixture, and replay them live and as history.
- Test the way a person uses Clarity. Pairing, keys, CORS, joins, links and reloads need the real-browser harness modes: separate addresses, worn browser profiles and screen-reader clicks. A stubbed fetch hides what the browser really does.
- A test never reloads the page to see the new state. The page must update itself.
- Never change what the product does just to make a test pass. When they disagree, work out which is right.
- Passing tests are not proof that it works for a screen reader user. Say what you ran, and what still needs a person to check.

## Decisions that belong to the owner

- Don't change, without the owner's approval:
  - what Clarity says or shows, and its wording
  - the order or timing of what is said
  - where focus goes
  - a default
  - a trust or security rule
  - anything that deletes data
- The decision gate in `npm run verify` catches many of these. Not all. Apply the rule even when the gate passes.
- Never record an approval yourself. `decision-gate.mjs --approve` takes the owner's own words.
- If the gate stops your change, say so in the pull request, and list the change as needing a decision.
- List every wording change, old and new, in the pull request.

## Architecture rules

### Speech

- Everything a screen reader hears goes through `announce()` in `frontend/src/services/liveRegion.js`, into the one `#sr-announcements` region.
- No second announcer. No other `aria-live`, `role="alert"` or `role="status"`. The one exception is a modal dialog, through `frontend/src/components/dialogs/useDialogAnnounce.jsx`.
- When something is read twice, fix it at its source. Don't filter it on the way out.
- When someone reports a reading problem, start with the live region path. The Kokoro and Windows voice path is the background one.

### Timers

- No timers as fixes. No timeout, delay, debounce or watchdog to cover a stuck stream, a race or a missed event.
- Find the real signal that says the thing ended: a protocol event, a process exit, a state change.
- Prove the order of events by watching what the agent actually sends. Don't assume it.
- If no such signal exists, say so, with the evidence, before proposing anything based on time.

### Sessions

- The server owns sessions. Every page connects to every running session by itself, and every connected page gets its data live.
- The server says plainly whether a session is running. Never infer that from whether output has arrived, or from a page's own connection.
- Claude Code, Codex, Copilot and Grok behave the same around connecting. A fix for one is a fix for all.
- Resume never destroys anything: it connects to a running session, or brings a stopped one back with its history.
- New replaces the session on purpose. Every other connected page follows it to the new one.
- ACP agents resume with `session/load`, in `clarity-server/src/providers/AcpProviderBase.js`. Never by pasting old history into a prompt: the agent re-runs it as new work.

### The message list

- The reply being streamed is the last item of the mapped message list, with the same key it keeps when it is finished. That way it finishes in place: no remount, no focus jump, no second reading.
- The list uses `aria-activedescendant`. To focus it, focus the listbox, not an option.

### UI

- Fluent UI v9 controls and Fluent tokens. No raw HTML controls, and no hard-coded pixel sizes or colours, in new code or code you touch.
- In a React component, a hook's body and dependency list may use only values declared above it.
- When you remove a parameter, search the whole function for leftover uses, including log lines.

### Server and frontend

- Every field that crosses the wire is snake_case, on both sides. No conversion between camelCase and snake_case.
- When you change a schema, update every place that uses it, in the server and the frontend, in the same change.

### Tool results

Follow Anthropic's rules for tool results:

- `is_error: true` when the tool could not do its job: it threw, a parameter was missing or invalid, or a runtime error stopped it.
- `is_error: false`, or left out, when the tool ran, even if it found nothing. "File not found" is a normal result. "Permission denied" is an error.

## Your own work

- Label a cause you have not checked in the code as a guess. Call it confirmed only when you have read the lines.
- Never call something fixed on the strength of tests alone.
- In anything Clarity shows or speaks, and in the docs, no markdown tables.
- Text for a GitHub issue, pull request, comment or release note goes through `npm run guard:text` before you post it. Give it a file, or the text on stdin.
- Examples use the made-up machines home-server, workstation and laptop. Never a real machine, account, project, person, address or private path. `npm run verify` checks this.
- Before you remove a git worktree, unlink any `node_modules` junctions in it with `cmd /c rmdir <path>`. Never `git worktree remove --force` on one: it follows the junction and empties the folder it points to.
- Commit messages lead with the impact on the user, then the problem. See CONTRIBUTING.md.
