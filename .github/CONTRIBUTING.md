# Contributing to Clarity

Clarity is an accessible front end for AI coding agents. It is built by someone who uses a screen reader every day and has a long history of making applications more accessible for people with disabilities. The goal is to keep building a best-in-class accessible interface for agents.

## What you need

- Windows. It is the only supported platform for now.
- Node.js 22 or later. The browser harness needs 22, because it uses Node's own WebSocket.
- Git.

You do not need Python. You do not need an API key to build, test or run the dev stack.

## Set up

```powershell
git clone https://github.com/Electro-Jam-Instruments/Clarity.git
cd Clarity
npm run setup
copy .env.example .env
```

`npm run setup` installs `clarity-server` and then `frontend`.

The `.env` file goes at the repo root, next to `package.json`. Every line in it is optional.

Set `PROJECTS_ROOT` to a scratch folder for your test projects. Make the folder first, because the server won't start if it's missing. Without `PROJECTS_ROOT`, the dev stack uses the repo folder itself as its projects folder.

## Run your changes beside your own Clarity

Your installed Clarity keeps running while you work. It uses ports 3001 and 3401. A dev or test server from your checkout uses ports of its own, so they all run side by side, and you can try a change without stopping the Clarity you use.

- **Dev, while you edit:** `start-servers.bat dev`. The server runs on 3002, and the page comes from Vite on 5174: open http://localhost:5174. A change to the frontend shows in the page at once, with no rebuild.
- **Test, the built app:** `npm run build`, then `start-servers.bat test`. The server runs on 3003 and serves the built page itself, as an install does: open http://localhost:3003.
- **A release:** to test installing or updating, install a second copy with its own folder and port, for example `-InstallPath C:\Clarity-test -Port 3008` on the installer's command line.

A server refuses to start when another program holds its port, and says which. It stops nothing but an earlier run of the same server.

## If you are an agent

- Start the dev stack hidden: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-dev.ps1 -ProjectsRoot <a scratch folder>`. Give it a scratch folder: its default is an installed Clarity's own projects folder, and the person's real sessions. It opens no windows and keeps running after your shell ends. `-Stop` stops what it started.
- To test, use [the headless browser harness](#the-headless-browser-harness), not a visible browser. Nothing may appear on the screen of the person using the computer.
- Leave ports 3001 and 3401 alone: they are the person's own Clarity. `scripts\preflight-ports.ps1 -Check -UsingPorts <ports>` before you start anything and `-Verify` after prove that you didn't touch it.
- Stop only processes you started, by the process ID you recorded. Never by port or by name.

## The gate: npm run verify

This is the whole gate. GitHub runs it on every pull request, on Windows and on Linux. To run it yourself, at the repo root:

```powershell
npm run verify
```

It runs, one at a time:

1. the private-details guard
2. the docs rules
3. the decision gate
4. the `clarity-server` jest suite. On Windows, it includes the installer, updater and service self-tests.
5. the frontend jest suite
6. the frontend production build

The decision gate fails when a change touches what Clarity says or shows, where focus goes, or a default, until the owner has approved that exact change. [The decision gate](../docs/TESTING.md#the-decision-gate) explains it. If it stops your change, say so in the pull request.

On a fresh clone it stops at once and says to run `npm run setup` first.

The private-details guard needs the maintainer's private-words file, which you don't have. Without it the guard stops and says so. Ask for its pattern checks only, once in your clone:

```powershell
git config clarity.guard patterns-only
```

The guard also checks commit messages and, on push, branch names. To check text for an issue or pull request before you post it, run `npm run guard:text -- <file>`. [The private-details guard](../docs/TESTING.md#the-private-details-guard) has the detail.

Never run two jest processes at once. On Windows they collide on temporary files and fail with EBUSY. Wait for one to finish.

Changes to documentation only do not need it.

Every push runs the guards and the unit tests that your change reaches, by itself. [What runs when](../docs/TESTING.md#what-runs-when) has the rules.

[Testing Clarity](../docs/TESTING.md) has every test, and how to run each from a fresh clone.

## The headless browser harness

`scripts/headless-devtest.mjs` tests the real app in a real browser without putting anything on screen.

```powershell
node scripts/headless-devtest.mjs smoke
```

- It starts the servers hidden, on scratch ports, with a scratch projects folder and a scratch profile for every server it starts.
- It drives Edge with `--headless=new` and a throwaway profile. Without Edge it uses Chrome. `EDGE_PATH` names another browser.
- It stops only the processes it started.
- It writes a `REPORT-<mode>.md` in its scratch folder. That's `clarity-devtest-root` beside the checkout, or the folder in `CLARITY_DEVTEST_ROOT`.
- On a slow machine, `CLARITY_SLOW=2` doubles its fixed time limits.

The full browser suite is `npm run test:browser`. [Testing Clarity](../docs/TESTING.md) explains it.

The first argument is the mode. The list of modes, with one line for each, is in the comment at the top of the file. `smoke` is the quickest and starts no agent.

Some modes start a real agent. They need that agent's CLI installed and signed in. They cost money, for a few short turns each. To tell which:

- Read the mode's line in the list at the top of the file. It ends with "(no claude)", "(fake claude, free)" or "(real claude ...)".
- Read the comment above the mode's function. Modes that say "real" run the real agent.
- The real-agent modes are the `REAL_AGENT_MODES` list near the top of the file:
  - Claude Code: `repro`, `subagent`, `stop` and `restore`.
  - Codex: `codex-subagent`, `restore-codex` and `codexcompact`.
  - Copilot: `copilot-resume`.
  - Grok: `grokusage`.
  - Every signed-in agent: `modelswitch`.
- Every other mode runs a fake Claude Code, or none.

If you are not sure, read the function first. Do not run a mode you have not checked.

## Accessibility rules

Accessibility comes first. Every change must work with a screen reader and the keyboard alone, or it is not finished. These rules are not optional.

- Everything spoken to a screen reader goes through `announce()` in `frontend/src/services/liveRegion.js`.
- Nothing writes the live region directly.
- No `aria-live`, `role="alert"` or `role="status"` anywhere else. The one exception is inside a modal dialog, because a screen reader hears only the dialog while it is open.
- Every message starts with a one-sentence summary, so the first line says what happened.
- No markdown tables in anything the app shows or speaks.
- Everything works from the keyboard alone.
- Test with a screen reader if you can. NVDA is the main one.

Describe the accessibility impact of your change in the pull request.

## Code rules

- Use Fluent UI v9 controls and Fluent tokens. No raw HTML controls, and no hard-coded pixel sizes or colours.
- Use snake_case for every field that crosses the wire between the server and the frontend, on both sides. Do not convert between camelCase and snake_case.
- If you change a schema, update every place that uses it, in both the server and the frontend, so they stay the same.
- There is no lint configuration yet. Follow the style of the code around your change.
- Keep the code small and plain. One path for each job.
- No timers as fixes. Do not add a timeout, delay or watchdog to cover a stuck stream, a race or a missed event. Find the real signal that says the thing is done and use that.

## Tests

- Test the change the way a person uses it. A pairing, a link, a reload or a second server needs a test that does those real steps, not a mock that skips them.
- When you fix a bug, add a test that fails without your fix.
- The page must update itself. A test must never need a reload to see the new state.

## Wording

Clarity speaks to people through a screen reader, so its words are part of the interface. That means labels, messages, announcements and errors. If your change adds or changes any of them, list the old and new wording in the pull request. Wording changes are reviewed on their own.

## Commit messages

Lead with the impact on the user. Then the problem. Then any other details.

Example:

```
Escape closes the model menu one level at a time

Impact: a keyboard user no longer loses their place when they press Escape.

Problem: Escape closed the whole menu and put focus on the page.
```

## Pull requests

- Keep each pull request to one change.
- Say what you ran. GitHub's `npm run verify` must pass on both systems.
- Fill in the accessibility section of the template.
- List any wording you added or changed.

## Conduct and security

- Be kind. See the [Code of Conduct](CODE_OF_CONDUCT.md).
- Report vulnerabilities privately. See [SECURITY.md](SECURITY.md). Do not open a public issue for one.

## Licence

Clarity is under the MIT License, in [LICENSE](../LICENSE). By sending a contribution, you agree it is licensed under the same MIT License.
