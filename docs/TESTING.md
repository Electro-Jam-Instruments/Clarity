# Testing Clarity

Clarity has three kinds of tests:

- **`npm run verify`** runs the guards, the unit test suites and the web app build. GitHub runs it on every pull request.
- **The headless browser harness**, `scripts/headless-devtest.mjs`, runs the real server and web app in a real browser that never appears on screen.
- **The speech checks** test what a screen reader user hears. They have their own page, [Testing speech](TESTING-SPEECH.md).

Before a release, run the whole gate in [The release gate](#the-release-gate).

## From a fresh clone

`npm run verify` runs on Windows, Linux and macOS. The browser tests run on Windows only. You need:

- Node.js 22 or later. The browser harness needs 22, because it uses Node's own WebSocket.
- Git.
- For the browser tests, Microsoft Edge or Google Chrome.

Then run these:

```powershell
git clone https://github.com/Electro-Jam-Instruments/Clarity.git
cd Clarity
npm run setup
npm run verify
```

`npm run setup` installs the packages of `clarity-server` and `frontend` from their lockfiles, with `npm ci`. Run it again after a pull that changes a `package-lock.json`. Without it, `npm run verify` stops at once and says to run it.

None of these tests needs an API key, an agent or a sign-in. The tests that start a real agent are left out of every gate. [The modes](#the-modes) lists them.

## npm run verify

At the repo root:

```powershell
npm run verify
```

It runs these steps one after another, and stops at the first failure:

1. The private-details guard, `scripts/private-guard.mjs --check`. It checks that no file git tracks, or would commit, holds private names, paths or keys. New files count before they are added. See [The private-details guard](#the-private-details-guard).
2. The docs rules, `scripts/docs-rules.mjs`. It checks the topics the docs keep in one place, the name of the session list, and issue links.
3. The decision gate, `scripts/decision-gate.mjs`. It checks that nothing the owner hears or sees has changed without the owner's approval. See [The decision gate](#the-decision-gate).
4. The `clarity-server` test suite, in Jest. On Windows it also runs the self-tests of the installer, the updater and the service setup. Those are PowerShell, so on other systems they skip themselves and say so.
5. The web app's test suite, in Jest.
6. The web app's production build. This step also fails on a build warning that names a source file, even when the build finishes.

It passes when it exits with code 0.

Git runs these checks for you. `npm run setup` and `npm run verify` point git at the hooks in `.githooks`:

- Every commit runs the first three steps, which take a few seconds. The private-details guard checks the files as staged, which is what the commit holds. A finding stops the commit.
- Every commit message goes through the private-details guard.
- Every push checks the names of the branches and tags it sends, and the message of every commit it sends. Then it runs what the push needs. See [What runs when](#what-runs-when). A failure stops the push.

Never skip them with `--no-verify`.

## What runs when

Each change is tested by what it can affect, and a commit that passed isn't tested here again. `scripts/what-changed.mjs` decides.

- **A push of a branch:** the guards, and the unit tests that the change since `main` reaches. A test is reached when it changed, when it uses a changed file through any number of files, or when it names one.
- **A pull request:** GitHub runs all of `npm run verify`, on Windows and on Linux. Merge only when both pass.
- **A push to `main`, or of a tag:** the guards alone when GitHub passed that exact commit on both systems. Otherwise everything.
- **An alpha:** the core browser checks, and those of the areas that changed. See [The release gate](#the-release-gate).
- **A beta or a stable version:** the full browser suite.

A change to a package list, a test setting or these checks themselves runs everything. So does a push that GitHub can't be asked about.

## The private-details guard

`scripts/private-guard.mjs` keeps private details out of the public repo. It looks for:

- real machine names, private network addresses, and the names of private networks
- account names, user paths and the maintainer's own folder layout
- secrets, keys and personal email addresses
- example names that are not on the approved list in `scripts/example-names.json`
- the owner's private words

The private words come from a file outside the repo, named by the `CLARITY_PRIVATE_WORDS_FILE` setting. One word or phrase goes on each line. A word of 5 or more letters is found even inside a longer word. A shorter one is found only as a whole word.

Without that setting the guard fails, and says how to go on. If you have no private-words file, as an outside contributor, ask for patterns only once in your clone:

```powershell
git config clarity.guard patterns-only
```

Or add `--patterns-only` to one run. CI and the release workflow run with patterns only. The guard also fails when the setting names a file that is missing or has no words in it.

To check text before it goes on GitHub, such as an issue, a pull request, a comment or release notes:

```powershell
npm run guard:text -- notes.md
```

It also reads the text from stdin. Findings print masked, so the log never repeats them.

The guard's settings for Clarity are in `scripts/private-guard.config.json`: the allowed machine names, the placeholders, the test-file pattern, the fields it checks and the name of the setting. The script itself holds none of these. A reviewed false positive goes in `scripts/private-guard-allow.json`, with the reason.

Each server test file gets its own empty profile folder, from `clarity-server/tests/fixtures/jestScratchProfile.js`. No server test reads or writes your real `~\.clarity-server`, `%APPDATA%` or `%LOCALAPPDATA%`.

The output is long. To keep it and read the end:

```powershell
npm run verify *> verify.log; $LASTEXITCODE
Get-Content verify.log -Tail 40
```

Never run two Jest processes at once. On Windows they collide on temporary files and fail with `EBUSY`. Wait for one run to finish before you start another.

A change to documentation only doesn't need `npm run verify`.

## The decision gate

What the owner hears or sees is the owner's decision. `scripts/decision-gate.mjs` fails `npm run verify`, and so CI, when a change touches any of these. It compares with the baseline commit in `docs/decisions/approved.json`.

- **What is said.** That means:
  - the speech goldens in `scripts/speech-goldens/`
  - the speech test's rules, `scripts/compare-announcements.mjs`
  - the reading code: `frontend/src/reading/`, `liveRegion.js`, `stripMarkdownForSpeech.js` and `streamingPhraseBreaker.js`
  - lines that call `announce`, `announceToScreenReader`, `announceToLiveRegion`, `announceAfterDialogs`, `announcer`, `handleMessageAnnounce`, `speak` or `say...()`
  - `aria-live`, and the alert, status and log roles
  - the server's `tellPages` and `say...()` calls
- **The wording.** That means words in the word files, named `*Words*` or `*Notice*`. It also means words in constants and functions named `..._WORDS`, `...Words`, `...Message`, `...Notice` or `...Text`.
- **What is shown.** That means JSX text and label props, such as `aria-label`, `aria-description`, `title`, `placeholder`, `label` and `hint`. It also means what the installer, updater, service setup and `start-servers.bat` print.
- **Where focus goes.** That means `.focus(`, `focus...()`, `autoFocus`, `tabIndex`, `inertTrapFocus`, `disabledFocusable` and the like.
- **Defaults.** That means `DEFAULT_...` and `...Defaults` objects, `default:` keys, `messageTypeConfig.js`, and the PowerShell scripts' parameter defaults.

Test files, comments and changes of spacing alone don't count.

The gate lists each change by kind, with an id, its file and its line. After the owner says yes to one, record it with the owner's words:

```powershell
node scripts/decision-gate.mjs --approve <id> --note "<the owner's words>"
```

It refuses without `--note`.

- To list what changed since any commit, run `node scripts/decision-gate.mjs --since <commit>`.
- Its own test is `node scripts/decision-gate.selftest.mjs`.
- In CI the checkout fetches the whole history, so the baseline commit is there.

## The headless browser harness

`scripts/headless-devtest.mjs` starts a dev server and the web app. It drives Microsoft Edge in headless mode over the Chrome DevTools Protocol, and checks what happens. Headless means the browser runs with no window. Nothing appears on screen, so you can keep working, with a screen reader or without.

```powershell
node scripts/headless-devtest.mjs smoke
```

The first argument is the mode, which names the test to run. Without one it runs `smoke`. A name it doesn't know also runs `smoke`.

### What it does, every time

- It starts the dev server on port 3002 and the web app on 5174, with hidden windows. Some modes add a second server on 3003.
- It never uses 3001 or 3401, the ports of a normal install.
- It starts Edge or Chrome with a new, throwaway profile, with remote debugging on port 9333.
- It uses a scratch projects folder, never your real one. A Resume in your real projects folder would continue your real conversations.
  - The scratch folder is `clarity-devtest-root`, beside the checkout. `CLARITY_DEVTEST_ROOT` or `--root` picks another.
  - Each mode works in a folder of its own there, `run\<mode>`. It is emptied at every start, so nothing an earlier run left can change the result. With `--root`, the folder is used as it is.
  - It makes the scratch projects a mode needs, such as Crash Lab, Codex Lab and Locked Lab.
- It takes no settings from the Clarity it was started in: no identity, keys, ports or server list.
- It gives every server it starts a scratch profile, the `home` folder in the mode's own folder. Keys, access and server-list files, and the fake agent's transcripts, go there. They never go to your own `~\.clarity-server` or `~\.claude`.
- It runs a fake Claude Code, `clarity-server/tests/fixtures/fake-claude-cli.mjs`, in place of the real one.
- The real-agent modes are the exception to the last two points. They run the real agent, which signs in from your own profile.
- It stops only the processes it started, when it passes, fails or times out.
- It writes a report to `REPORT-<mode>.md` in the scratch folder, and logs to `logs\<mode>\` there.
- A mode that checks something prints `<MODE> RESULT: PASS` or `<MODE> RESULT: FAIL` at the end.

### Options

- `--label <name>` names the report `REPORT-<mode>-<name>.md` and the log folder `logs\<name>\`. Use it to keep two runs apart.
- `--repo <folder>` tests the code in another checkout. By default it tests the checkout the script is in.
- `--root <folder>` picks another scratch folder.

### What it needs

- Windows, and Node.js 22 or later.
- A browser. It uses `EDGE_PATH` if you set it. If not, it looks for Microsoft Edge in `Program Files (x86)` or `Program Files`, then Google Chrome in either.
- Free dev ports: 3002, 3402, 3003, 3403, 5174 and 9333.

### Settings, all optional

- `CLARITY_DEVTEST_ROOT` sets the scratch folder. `--root` wins over it.
- `EDGE_PATH` is the browser to run.
- `CLARITY_SLOW` multiplies the harness's fixed time limits. Those are 40 seconds for a server, 60 for the web app, 20 for the browser, and each mode's hard stop. Use `2` on a slow machine. CI uses `2`.
- `CLARITY_BROWSER_KIT` controls two helper commands, `browser-safe` and `browser-seed`. Some machines have them on `PATH`. They prepare each new browser profile so that Edge makes no failed Windows sign-in when it starts.
  - Unset, the harness uses them when both are on `PATH`, and stops before it starts a browser if they refuse.
  - `1` always uses them.
  - `0` never uses them.
- `CLARITY_NET_TESTS=1` also runs the browser suite steps that need the internet. Today that is `voicefirst`.
- `CLARITY_TEST_CLAUDE_TOKEN_FILE` names a file outside the repo that holds a Claude Code token made for testing with `claude setup-token`. The fresh installs give it to their scratch install, for that run only, so its Claude Code is signed in. Without it, `installfirst` is skipped.

### The modes

Each mode is one branch of the `mode ===` chain near the end of `scripts/headless-devtest.mjs`. The comment at the top of that file describes many of them, one paragraph each. The ones to know first:

- `smoke` checks that the app loads, that a reply pastes into the prompt box correctly, and that the prompt box's Markdown shortcuts and keys work. It uses the fake agent.
- `mdshortcuts` runs only the prompt box part of `smoke`.
- `speechmatrix` is the speech release gate. See [Testing speech](TESTING-SPEECH.md).
- `firstrun` shows what a new install's first page is like. It writes a project list with one Root Session, as the installer does. It reports where focus is on load, after Tab, after Escape and after Shift+Tab. It passes when the session list shows the Root Session. It uses no agent.

Most modes test one feature, or one bug that was fixed. Many use fake agents. Those are small scripts in `clarity-server/tests/fixtures/` that answer like Claude Code or an ACP agent, for free.

Some modes start a real agent. They need that agent installed and signed in. They cost money, a few short turns each. They are the `REAL_AGENT_MODES` list near the top of `scripts/headless-devtest.mjs`:

- `subagent`, `stop` and `restore` use Claude Code.
- `codex-subagent`, `restore-codex` and `codexcompact` use Codex.
- `copilot-resume` uses Copilot.
- `grokusage` uses Grok.
- `modelswitch` uses every signed-in agent.

If you aren't sure whether a mode starts a real agent, read its function before you run it.

### Adding a test

Add a mode to the harness, rather than writing a new launcher. A mode that checks something should end with a `RESULT: PASS` or `RESULT: FAIL` line.

## The release gate

**An alpha** is for testing. It needs two things:

1. Both of GitHub's Verify runs pass on the commit.
2. The known-bug checks for what changed pass. Give the tag of the last release:

```powershell
npm run test:browser -- --alpha v0.9.24-alpha
```

A failure that was there before, and has an issue, doesn't stop an alpha. Name it in the release notes. A new failure does.

**A beta** needs GitHub's runs and every browser check for what changed. Give the tag of the last beta or stable version:

```powershell
npm run test:browser -- --beta v0.9.18-beta
```

**A stable version** needs GitHub's runs and the full browser suite. Nothing else has a full run:

```powershell
npm run test:browser
```

These lists are in `scripts/browser-suite.mjs`:

- `CORE` is the short set that an alpha and a beta always run.
- `KNOWN_BUGS` names the checks of something that went wrong in real use. The other checks show that a feature works as built. A check you add for a bug goes on this list.
- `MODES_BY_AREA` says which checks belong to which files. Every file that ships is in an area: a unit test fails for a new file that isn't, so add it when you make it.

Add `--list` to see the choice without running it.

**The random tests** are a pool of their own: `npm run test:random`. They are the files named `*.random.js`. They try something new each time, so they never stop a commit, a push or a release. When one fails, write its case down as an ordinary test.

The browser test runs the steps in the `CHECKS` list in `scripts/browser-suite.mjs`, in order. That list also says what each step proves.

1. `speechmatrix` runs first. It is the speech gate. See [Testing speech](TESTING-SPEECH.md).
2. Then every other harness mode that runs by itself, costs nothing and prints a PASS or FAIL line. That includes the fresh installs, `installfirst` and `voicefirst`. It also includes the pairing and access modes, `clientlog`, `settings` and `addproject`.

`voicefirst` downloads the voice model from the internet, so it runs only with `CLARITY_NET_TESTS=1`. Without it, the suite prints `SKIP  voicefirst` with the reason, and the summary names it as skipped. Set it for a release.

`installfirst` needs its scratch install's Claude Code signed in, so it runs only when `CLARITY_TEST_CLAUDE_TOKEN_FILE` names a token file. Without it, the suite prints `SKIP  installfirst` with the reason.

The browser test ends with one list of passes and failures. Each step gets its own hidden test servers.

- It takes a long time, so start it when you can leave it running. Each step has its own time limit. The longest is 40 minutes, for `speechmatrix`. `CLARITY_SLOW` multiplies them.
- Each step's whole output is kept in `suite-logs` in the scratch folder.
- Before it starts anything, it checks the ports with `scripts/preflight-ports.ps1`. It refuses to run if it would use the ports of a server in use. It fails if one of those servers changed by the end.
- Some modes are left out. Each one is on the `NOT_IN_GATE` list in `scripts/browser-suite.mjs`, with the reason. They include the modes that start a real agent, which are slow and cost money, and the modes that print no single PASS or FAIL line.
- A unit test, `clarity-server/tests/scripts/browserSuite.test.js`, checks the two lists. It fails if a mode described in the comment at the top of `scripts/headless-devtest.mjs` is in neither list. It also fails if the suite names a mode the harness doesn't have.

When you add a mode that runs by itself and prints a PASS or FAIL line, add it to `CHECKS`. Otherwise, add it to `NOT_IN_GATE` with the reason.

`scripts/flood-check.mjs` isn't in the browser test today. It starts four real servers on this computer that list each other and addresses that never answer. It passes when no server opens more connections than its bound. Run it by hand, on its own:

```powershell
node scripts/flood-check.mjs
```

[Issue 322](https://github.com/Electro-Jam-Instruments/Clarity/issues/322) tracks it.

## In GitHub Actions

`.github/workflows/ci.yml` runs the same commands.

- **Verify (Windows)** runs `npm run setup`, then `npm run verify`, on `windows-latest`.
- **Verify (Linux)** runs `npm run setup`, then `npm run verify`, on `ubuntu-latest`. The PowerShell self-tests skip themselves there.
- **Browser suite (Windows)** runs `npm run test:browser` on `windows-latest` with `CLARITY_SLOW=2`. It runs only when started by hand, from Actions, CI, Run workflow, with its box ticked. It keeps each step's report and log as a download for a week.

In the public repository the two verify jobs run on every push to `main` and every pull request. In any other copy, such as a fork, a push or pull request starts nothing. There the workflow runs only when started by hand.

## Comparing with the code before a change

To show that a change fixes something, run the same mode on the old code and the new. Use a second worktree for the old code, so your own working tree is left alone:

```powershell
git worktree add ..\clarity-before <commit before the change>
npm ci --prefix ..\clarity-before\clarity-server
npm ci --prefix ..\clarity-before\frontend
node scripts/headless-devtest.mjs <mode> --repo ..\clarity-before --label before
node scripts/headless-devtest.mjs <mode> --label after
git worktree remove ..\clarity-before
```

- Every mode takes `--repo` and `--label`.
- Run the two one after another, never at the same time. They use the same ports.
- Then compare `REPORT-repro-before.md` with `REPORT-repro-after.md`.

## The speech checks

How Clarity sounds through a screen reader is the product, so it has its own gate, the speech matrix. [Testing speech](TESTING-SPEECH.md) covers how to run it, what it holds each turn to, how to read a failure and when to update its recordings.

## Dev packages

To build a package from a checkout, run `node scripts/build-dev-package.mjs` at the repository root. It builds the package the same way the release does, without a release, a tag or a push. It leaves the checkout unchanged. It writes these to `clarity-dev-packages`, beside the checkout:

- `clarity-server-<version>.zip`, the package
- `clarity-server-<version>.zip.sha256`, its fingerprint
- `install-<version>.ps1`, the installer to use with it
- `kokoro-<version>\kokoro-voice.zip`, the Kokoro voice add-on built with it

The version is the next patch version after the checkout's, with `-dev.N` on the end. N counts up from the versions already in that folder. For example, a 0.8.21 checkout makes `0.8.22-dev.1`, then `0.8.22-dev.2`. `--version` and `--out` change the version and the folder.

To install one, run the installer it came with, and add `-PackagePath <zip> -PackageSha256 <hash>`.
