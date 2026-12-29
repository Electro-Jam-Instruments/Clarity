# Testing speech: the speech matrix

How Clarity sounds through a screen reader is the product. The speech matrix is the release gate for it. It records every line the app gives the screen reader. It fails when any of these happens:

- Something is said that should not be.
- Something that must be said is missing.
- What is said differs from the reviewed recording.

## Running it

```powershell
node scripts/headless-devtest.mjs speechmatrix
```

- It runs hidden, like every mode of the headless harness. [Testing Clarity](TESTING.md) says what the harness needs.
- It uses fake agents only, so it costs nothing.
- It takes several minutes. Its time limit is 40 minutes.
- It ends with `SPEECHMATRIX RESULT: PASS` or `SPEECHMATRIX RESULT: FAIL`.

It is also the first step of `npm run test:browser`.

## What it covers

It tests every combination of three things:

- **Access:** locked or unlocked. The list is `AUTH_MODES` in `scripts/speech-matrix.mjs`.
- **Where the session is:** `own` means the server that served the page, on port 3002. `other` means a second server in the same server list, on port 3003.
- **Agent:** `claude` is the fake Claude Code, `clarity-server/tests/fixtures/fake-claude-cli.mjs`. `acp` is the fake ACP agent, `fake-acp-agent.mjs` with `fake-acp-script.json`.

Each combination is named from the three, such as `unlocked-own-claude`. Each plays the same turns on one session:

- **reply:** a reply with Markdown in it.
- **queue:** a slow reply, and a second message sent while it plays.
- **stop:** a slow reply, stopped with the Stop button.
- **error:** a turn the agent fails.
- **offscreen:** a session on the other server replies while it isn't on screen.

## What each turn is held to

What must be said:

- "sending" first, when a message is sent.
- "sent" for each message, for an ACP agent only.
- The reply, including its last sentence.
- "Completed" once at the end of each turn that finishes. While Claude Code still has work in the background, "Answered, 2 still running" is said in its place, with the number. Neither is ever said after Stop or an error.
- "queued" when a message is sent during a reply.
- "Stopping" and then "Stopped" for Stop.
- The error, once.

What must never be said:

- The user's own prompt. Every prompt carries the token `ZEBRA-ECHO-91`, so a prompt read back is easy to find.
- Any line twice in one turn.
- The last turn's reply, when sending again.
- Anything from a session that isn't on screen.
- Markdown syntax, such as `**`, `__`, backticks or `#` headings.

State:

- The status says Ready after every turn.
- Both server rows say connected. Not connecting, and not asking for a key.

The rules are `TURNS` and `judgeTurn` in `scripts/speech-matrix.mjs`. The browser and server driving is `speechMatrixCheck` in `scripts/headless-devtest.mjs`.

## Golden recordings

A golden recording is the reviewed list of what the screen reader should be given.

- Each combination's spoken lines are kept in order, without timing, in `scripts/speech-goldens/<combination>.json`. They are committed.
- Every run compares what was said with them, using `scripts/compare-announcements.mjs`.
- Any difference fails the run, even when every rule above passes.
- There is one allowed difference. A queued prompt's "sent" and the previous turn's "Completed" arrive at the same moment, from separate sources. So the comparison accepts that one pair of lines in either order.

A change to what is said is a decision a person makes, never a side effect.

## Reading a failure

Each failure is one line. It is in the output, and in `REPORT-speechmatrix.md` in the harness's scratch folder. By default that folder is `clarity-devtest-root`, beside the checkout.

```
FAIL unlocked-own-claude - queue: "queued" said 0 time(s), expected 1
```

That line gives the combination, the turn, and what was wrong. Above it, the turn's `[queue] said: [...]` line shows everything the screen reader was given in that turn.

A difference from the golden prints the lines that differ:

```
turn 2: queue / page page / SAID
  - [3] "queued"
  + [3] "sending"
SAID for unlocked-own-claude: 2 line(s) differ from the baseline (- only in the baseline, + only in the new run)
```

- A line marked `-` is in the golden, and wasn't said this time.
- A line marked `+` was said this time, and isn't in the golden.
- The number is the line's place in the turn.

Each run's full recordings are in `logs\speechmatrix\<combination>.json` in the scratch folder. They include when each line came, as `said_ms`, in milliseconds after the send. To see the timing beside the golden:

```powershell
node scripts/compare-announcements.mjs scripts/speech-goldens/<combination>.json ..\clarity-devtest-root\logs\speechmatrix\<combination>.json --timing
```

## Updating the goldens

Do this only when what is said is meant to change.

1. Run the matrix with `--update-goldens`. It rewrites every golden from the run, and says so for each one.

   ```powershell
   node scripts/headless-devtest.mjs speechmatrix --update-goldens
   ```

2. Review the change before it is committed. Read every changed line as the screen reader will say it.

   ```powershell
   git diff scripts/speech-goldens
   ```

3. Commit the goldens in the same commit as the change that made them differ. Say in the commit message what is now said, and why.

A changed golden also needs the owner's approval in the decision gate. [The decision gate](TESTING.md#the-decision-gate) says how to record it.
