# Troubleshooting

Each section starts with what you hear or see, says what it means, then what to do about it.

The examples use made-up names, so use your own:

- **home-server** is a server, at 192.168.1.20, port 3001, installed in C:\Clarity. It has the session recipe-book.
- **laptop** is a second server.

## "Needs pairing"

This means the server is answering, but it doesn't accept this browser. The browser has no key for it, or not one it takes. Pairing fixes it. Which way depends on where you see it:

- **The whole page says "This server needs pairing":** press "Ask to pair", then approve the code on a device that's already paired. Or, if someone has sent you a pairing link, paste it into "Paste a pairing link". [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md) has both, step by step.
- **One row in the session list says "Needs pairing":** press Shift+F10 on that row to open its menu, and choose "Pair this browser".
- **You hear "Not paired with laptop yet. Pair it, or join it to this group.":** this browser works on some of your servers, but not laptop. Either pair this browser with laptop, or join laptop to the group, so one pairing covers both. [Several servers](SEVERAL-SERVERS.md) has the steps.
- **A row says "Key not accepted":** the server no longer accepts this browser's key, usually because Clarity was installed on it again, which makes it a new server. Pair again.

Just after you pair on one member of a group, another member can say "Needs pairing" for a moment while it catches up. Give it a few seconds.

### Locked out completely

If no browser can get in at all, go to the server's own computer and do one of these:

- **Open `http://localhost:3001` in a browser there.** On its own computer, a browser pairs by itself, or offers "Use this browser". Press it.
- **Or run `C:\Clarity\current\bin\clarity-pair.cmd --open`** in any terminal there. It makes a one-time pairing link and opens it. Press Pair.
  - Use `--print` to print the link instead of opening it.
  - Add `--port` and the port number for a server that isn't on 3001.

## "Refuses this page"

You hear, for example: "home-server refuses this page. Add the server this page came from to its server list."

This means home-server answered, but it won't take requests from the address this page was opened at. An unlocked server only takes pages from the servers in its own list.

To fix it, do one of these:

- **Add the server this page came from** to home-server's list. On home-server, in Settings, Servers, type its address and press "Add server".
- **Open Clarity at home-server's own address** instead, such as `http://home-server:3001`.

## A server can't be reached

Its row says "not answering" while Clarity keeps trying, then "Offline" once it gives up. You hear "home-server can't be reached. Connect from its menu to try again."

Work through these in order. The first one that's wrong is usually the answer.

1. **Is Clarity running?** On home-server, open `http://localhost:3001`. If nothing answers there, Clarity isn't running. Start it. If it runs as a service, check it in Windows Services.
2. **Does it let other devices reach it?** On a locked server, open Settings, Security on home-server, and check that "Let other devices reach this server" is on. An unlocked server is set in its settings file instead, as [Configuration](CONFIGURATION.md) explains.
3. **Does the Windows firewall let it through?** On a locked server, open an administrator terminal on home-server and run `C:\Clarity\current\bin\clarity-access.cmd open-network`. It prints PASS or FAIL for each step, so you can see what's wrong.
4. **Can this device find home-server by name?** If `http://home-server:3001` isn't found, try the address instead: `http://192.168.1.20:3001`. A new address needs its own pairing.

Then, on the page, open the server's menu and choose Connect, or "Check again".

## "... is already running on Clarity production, port 3001"

You hear, for example: "recipe-book is already running on Clarity production, port 3001. Stop it there first, or use it there."

This happens when you run more than one Clarity server on the same computer, sharing projects. Another server on this computer is already running that project, and only one may run it at a time.

Your message stays in the prompt box, so nothing is lost. Either use recipe-book on the server that's running it, or stop it there. When it stops, you hear "recipe-book is free now. You can start it here.", and you can send your message.

## "... doesn't offer here now"

You hear that a project "was saved on" a model the agent "doesn't offer here now, so it is starting on Default. Choose a model to change it."

The agent no longer offers the model this project was saved with, perhaps because the agent was updated. Clarity starts the session on Default, so you can carry on, and keeps the saved choice.

- **To pick a model,** use the Model button on the chat's action toolbar.
- **If the model you want should be there,** try updating the agent.

## An agent has no models, or can't be chosen

The model menu says why: the agent isn't installed, isn't signed in, or didn't answer.

- **Install or sign in to the agent** as the Windows account that runs Clarity. If Clarity runs as a service under a different account, it can't see agents you installed or signed in to under your own account.
- **To add agents,** run `C:\Clarity\current\install.ps1 -AgentsOnly -InstallAgents codex-acp,gh`, listing the agents you want.
- **To update the agents already installed,** run `-AgentsOnly` on its own.

## The install or update didn't finish

The last line starts "The install did NOT finish." or "The update did NOT finish.", and gives a command to carry on with.

- **Run that command.** Files already downloaded are kept, so they aren't downloaded again.
- **If it says "in an administrator terminal",** open one first: right-click PowerShell and choose "Run as administrator".
- **If it says "The server did not start. See"** and a log file, open that file and read its last lines. They usually name the setting that stopped the server.

## The Kokoro voice isn't installed

You hear, once: "Speaking with the Windows voice: the Kokoro voice is not installed on this server. It can be downloaded in Settings, Voice."

A session is set to use the Kokoro voice, but this server doesn't have it, so Clarity speaks with the Windows voice instead. To add Kokoro, do one of these:

- **In the app:** Settings, Voice, "Install the Kokoro voice".
- **In PowerShell:** run `C:\Clarity\current\install.ps1 -Update -WithKokoro`.

Its first words take a while, because the first time it speaks it downloads a 90 MB speech model.

## A session is stuck

If an agent seems stuck, try these in order, from the gentlest:

1. **Stop the turn:** press Ctrl+Shift+Enter in the prompt box, or the Stop button. The session stays open, and you can send a new message.
2. **Restart it and resume:** from the session's menu, choose "Resume, restart". The agent restarts and carries on with the same conversation.
3. **Start fresh:** from the session's menu, choose "Restart, new". It's the same project folder, but a new conversation.

Ctrl+Alt+I tells you the session's state at any time, without moving focus.

## Where the logs are

The logs are in the `logs` folder of the install, such as C:\Clarity\logs:

- **clarity-server.log:** the server's log. When it reaches 10 MB, a new file starts. The 5 before it are kept.
- **install.log:** everything the installer did, in detail.
- **first-run.log:** what the server printed when the installer first started it.
- **For a service** named ClarityServer: `ClarityServer.out.log`, `ClarityServer.err.log` and `ClarityServer.wrapper.log`.

For more detail, add the line `LOG_LEVEL=debug` to the `.env` file at the install's root, such as `C:\Clarity\.env`, and restart Clarity. `LOG_LEVEL=trace` goes further and logs the text of your conversations too, so never share a trace log.

Pairings, removals and session control are also recorded in a file named for the port, such as `control-log-3001.jsonl`. It's in the `.clarity-server` folder of the Windows account that runs Clarity.

## Why a page loaded

Each time the Clarity page loads, it writes one line in its own server's log. The line is written once that server answers and accepts the browser, so a page that is closed or loaded again before then leaves none. Search `clarity-server.log` for `[CLIENT] page-load`.

```text
[CLIENT] page-load {"at":"2026-12-31T18:20:05.000Z","reason":"discarded","navigation":"back_forward","before":{"open_seconds":5400,"hidden":true,"js_memory_mb":310,"noted_seconds_ago":1260}}
```

`at` is when the page loaded, in UTC. `reason` is one of these:

- **discarded:** the browser had thrown the page away, usually to save memory. Edge and Chrome say so. Other browsers may not.
- **update:** Clarity loaded the page again by itself, after an update.
- **reload:** the page was reloaded.
- **plain:** any other load, such as a new tab.

`navigation` is the browser's own word for the kind of load.

`before` is about the Clarity page that was in the same tab before this one. That page writes a note when it's hidden, frozen or left. The browser gives no sign at the moment it throws a page away, so these are the values from the last note:

- **open_seconds:** how long the page had been open.
- **hidden:** whether the page was hidden, such as behind another tab.
- **js_memory_mb:** roughly how much memory the page's scripts used, in megabytes. The whole tab uses more. Only Edge and Chrome say it.
- **noted_seconds_ago:** how long before this load the note was written.

What isn't known is left out. A new tab has no `before`. A page that crashed while you were looking at it leaves none either.

A `[CLIENT] page-woken` line means the browser had frozen the page and woke it again, without a load. `frozen_seconds` says for how long.

The lines hold no names, addresses or text from your sessions.

## Reporting a bug

Use the "Bug report" form on GitHub. It asks for:

- what you did, including the keys you pressed
- what you heard or saw, in your screen reader's words if you can
- what you expected to happen instead
- your screen reader and browser, with their versions
- the Clarity version: press Ctrl+Alt+V to hear it, or use "Copy versions" in Settings, About
- how many servers the page uses, and which agent

Never paste keys, pairing or join codes, tokens, or anything from `.env`. Take your own names, folder paths and addresses out of any logs you share.

For a security problem, please don't open an issue. Follow the [security policy](../.github/SECURITY.md) instead.
