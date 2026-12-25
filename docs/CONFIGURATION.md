# Configuring a Clarity server

This page is for whoever sets up a Clarity server. It covers:

- the files that hold the server's settings
- the settings you are most likely to change
- the ports
- locked and unlocked servers
- reaching the server from other machines
- HTTPS
- which web pages may call the server
- the server list and the model list
- running more than one server on one machine

The project list has its own page: [PROJECTS_JSON.md](../PROJECTS_JSON.md).

## The example setup

Examples on this page use one made-up setup:

- home-server: an always-on PC running Clarity, at 192.168.1.20. Its sessions are recipe-book, on Claude Code, and photo-sorter, on Codex.
- laptop: also running Clarity, at 192.168.1.21. Its sessions are song-sketch, on Grok, and garden-app, on Copilot.

Use your own names and addresses wherever you see these.

## The settings files

A new install lives in `C:\Clarity`. That folder is called the install's root on this page.

The program itself sits in a folder for each version, under `versions`. The folder `current` points at the version in use. An update adds a new version folder and moves `current`, so never keep settings inside `current` or `versions`.

### The install's settings file

- Where: `.env` at the install's root, such as `C:\Clarity\.env`.
- What it's for: this server's own settings, such as its port, its name and whether it is locked.
- Why you'd change it: to change any setting on this page.

The installer makes it. To start one by hand, copy `.env.example` from the program folder. Every line in it is optional.

Each line is a setting name, `=`, then its value. For example:

```
SERVER_PORT=3001
```

### Local overrides

- Where: `.env.local`, in the same folder as `.env`.
- What it's for: settings that override `.env`.
- Why you'd change it: you mostly won't. It is there for a setting you want to keep apart from `.env`.

There is no `.env.local` unless you make one.

### A settings file of its own

- Where: anywhere you choose.
- What it's for: running a second server from the same install. Each server gets its own file.
- Why you'd change it: to run a dev or test server beside the main one.

Set `CLARITY_ENV_FILE` to the file's full path when you start that server. That server then reads this file in place of `.env`. It does not read `.env.local` at all. See "Several servers on one machine" below.

### The machine settings file

- Where: `C:\ProgramData\Clarity\machine.env`.
- What it's for: settings every Clarity server on the computer needs, such as extra folders on `PATH` and where Claude Code is.
- Why you'd change it: when an agent shows as not installed on a server that isn't started from your own sign-in, such as a Windows service.

It lives outside every install, so an update never replaces it. The installer makes it when there is none.

A server's own settings are refused here, and the log says so. That covers any name starting with `CLARITY_`, the ports, the server's name and id, `BIND_HOST`, `PROJECTS_ROOT` and `CORS_ORIGINS`. Two servers on one computer must never share those.

More about it is in [WINDOWS-SERVICE-SETUP.md](./WINDOWS-SERVICE-SETUP.md), under "The machine settings file".

### The access file

- Where: `access-<port>.json`, in the `.clarity-server` folder in the profile of the account that runs the server. For the server on 3001 run by an account called you, that is `C:\Users\you\.clarity-server\access-3001.json`.
- What it's for: a locked server's paired devices and where it listens. Keys are stored only as hashes.
- Why you'd change it: you don't. Pairing, removing devices and Settings > Security change it for you.

Each port has its own access file, so each server on a computer has its own paired devices.

### The project list

- Where: `projects.json`, in the projects folder.
- What it's for: your projects, their folders, agents and saved models.
- Why you'd change it: the app changes it for you. You can edit it by hand.

See [PROJECTS_JSON.md](../PROJECTS_JSON.md).

### The model list file

- Where: `models.json`, beside `projects.json`.
- What it's for: the models an agent offers, for an agent that can't list its own.
- Why you'd change it: when an agent shows no models on a server.

See "The model list" below.

### Which value wins

The server reads its settings in this order:

1. The environment it was started with, such as the settings in a Windows service definition. These win.
2. `.env`, or the file named by `CLARITY_ENV_FILE`.
3. `.env.local`. It overrides `.env`, but not the environment.

Three settings are different:

- `CLARITY_ACCESS` is read only from the server's own settings file. One in the environment is ignored.
- `CLARITY_SERVER_ID` is read only from the server's own settings file too. One in the environment is ignored.
- `BIND_HOST` on a locked server is read only from the environment. One in a settings file is ignored.

This is so a server started from inside another server's session never takes on that server's identity, access or address.

### Settings the server writes itself

A server saves two settings in its own settings file:

- `CLARITY_SERVER_ID`, on its first start.
- `CLARITY_ACCESS=locked`, when it finds an access file and no `CLARITY_ACCESS` line.

It writes to `.env.local` if that file already has the setting. Otherwise it writes to `.env`, or to the `CLARITY_ENV_FILE` file.

### After you edit

Restart the server after you edit a settings file.

Two files don't need a restart:

- `projects.json`: the server notices changes by itself.
- `models.json`: reload the list with `POST /api/reload-models`. See "The model list".

## Settings reference

`.env.example` lists every setting with a short note. These are the ones you are most likely to need.

### Paths

- `PROJECTS_ROOT`: the projects folder. It holds `projects.json` and your project folders. The server won't start without it.
- If `PROJECTS_ROOT` isn't set, `start-servers.bat` picks one. It uses the `Projects` folder next to the install if that has a `projects.json`. Otherwise it uses the install folder.
- `CLARITY_REPO_OWNERS`: the GitHub owners whose repositories the server may clone when you create a project, separated by commas. Not set means nothing is cloned.
- Opening a cloned project runs that repository's own agent settings. List only owners you trust.
- `CLARITY_ENV_FILE`: read this settings file in place of `.env`.

### Ports and network

- `SERVER_PORT`: the HTTP port. The default is 3001.
- `HTTPS_PORT`: the HTTPS port. The default is the HTTP port plus 400.
- `CLARITY_ACCESS`: `locked` or `unlocked`. See "Locked or unlocked".
- `BIND_HOST`: the address the server listens on. The default is `127.0.0.1`, which means this machine only. See "Reaching the server from other machines".
- `CLARITY_ALLOW_INSECURE_BIND`: `1` lets an unlocked server listen on the network.
- `CORS_ORIGINS`: the web page addresses allowed to call the server, separated by commas. See "Which web pages may call the server".
- `CLARITY_ALLOWED_HOSTS`: extra host names the server answers to, separated by commas.

By default the server answers to this machine's own names, `localhost` and the machine's IP addresses.

On an unlocked server, `CLARITY_ALLOWED_HOSTS` covers every request. On a locked server it covers only the pairing requests.

### Identity

- `CLARITY_SERVER_ID`: the server's fixed identity. Every device knows the server by it.
- It is 1 to 63 lowercase letters, digits or hyphens.
- Don't change it once it is set.
- If it isn't set, the server makes one on its first start and saves it. It uses the machine name, with `-` and the port added on any port but 3001.
- `SERVER_NAME`: the name shown for the server. The default is its id.
- `CLARITY_ROLE`: `prod`, `dev` or `test`. The default is `prod`. An update must name the same role, or it is refused.
- `CLARITY_LABEL`: a short label of your own, shown in the app and the logs.
- `SERVER_ID`: for a launcher that must name a server without saving the name.

### Agents

- `GH_TOKEN`: the GitHub token the server uses for git, such as cloning a new project.
- `GITHUB_TOKEN` is read if `GH_TOKEN` isn't set.
- Neither is passed to Codex, Grok or Copilot.
- `CLAUDE_CMD_PATH`: the full path to Claude Code, if it isn't in its usual place or on `PATH`.
- If the environment and `.env` both set `CLAUDE_CMD_PATH` to different paths, the environment's is used. The log says so once at start.
- `CLAUDE_CONFIG_DIR`: Claude Code's own settings folder. The default is `.claude` in your user profile.
- `CLARITY_STOP_AFTER_IDLE_MINUTES`: how many minutes a quiet session waits before it stops by itself, for a project that sets no `stop_after_idle_minutes` of its own. Unset or 0 means never. It is then simply stopped and keeps its conversation; the next message starts it again.
- `CLARITY_DESCRIBE_PICTURES`: set it to `1` and each agent writes alt text for pictures in its conversations that come without any. The agent uses its own sign-in, and a low-cost model of its own when it has one, so each such picture uses a little of that plan. Unset means off: a picture without alt text is known by its file name.

The agents' API keys are in the next section.

### Using an API key instead of signing in

Each agent normally signs in with its own account. You can use an API key instead. The agent's maker bills you for each use.

1. Get a key from the agent's maker:
   - Claude Code: an Anthropic API key, from the Claude Console at https://platform.claude.com/keys/api-keys. The setting is `ANTHROPIC_API_KEY`.
   - Codex: an OpenAI API key, from https://platform.openai.com/api-keys. The setting is `CODEX_API_KEY`. `OPENAI_API_KEY` works too.
   - GitHub Copilot: a fine-grained personal access token from https://github.com/settings/personal-access-tokens/new. A classic token won't work. Your own account must own it. It needs the "Copilot Requests" account permission. You need an active Copilot subscription. The setting is `COPILOT_GITHUB_TOKEN`.
   - Grok: an xAI API key, from https://console.x.ai, with credits on the account. The setting is `XAI_API_KEY`.
2. Add it to the install's settings file, such as `C:\Clarity\.env`, as one line: the setting, `=`, then the key.
3. Restart Clarity.

A few things to know:

- A key that is set is always used.
- Copilot needs its own `COPILOT_GITHUB_TOKEN`. Clarity keeps `GH_TOKEN` for its own GitHub tasks and doesn't pass it to Copilot.
- Grok uses a signed-in session before the key. Run `grok logout` to use the key.

### Logging

- `LOG_LEVEL`: `error`, `warn`, `info`, `debug` or `trace`. The default is `info`.
- `trace` writes conversation text to the log.
- You can change the level while the server runs. See [REST-API.md](./REST-API.md).
- `CLARITY_LOG_DIR`: the folder for `clarity-server.log`. The default is `logs` in the install folder.
- `CLARITY_LOG_MAX_MB`: the size of one log file, from 1 to 2048 MB. The default is 10.
- `CLARITY_LOG_KEEP`: how many log files to keep, from 1 to 50. The default is 5.

The last section of `.env.example` is for the updater and the test harness. Leave those settings alone.

## Ports

- The server: HTTP 3001 and HTTPS 3401. It serves the web app on these ports too.
- The dev server: HTTP 3002 and HTTPS 3402.
- The dev web app: 5174. It runs on Vite, which reloads the app as you edit its code.
- The test server: HTTP 3003 and HTTPS 3403. Like every server, it serves the built app once `npm run build` has made it.

Each has its own ports, so all of them can run at once.

### Starting them

In an install, use the two files at the top of the install folder:

- `start-clarity.bat`: starts Clarity in the background and gives you your window back. It says the address, and how to stop it.
- `stop-clarity.bat`: stops this install's Clarity.

They run `current\start-servers.bat`, which starts each of these:

- `start-servers.bat`: the server on 3001 and 3401, serving the built app, in the background.
- `start-servers.bat local`: the same as `start-servers.bat` alone.
- `start-servers.bat stop`: stops this install's server. A server on the same port from another install, or any other program, is named and left running.
- `start-servers.bat dev`: the dev server on 3002 and 3402, and Vite on 5174.
- `start-servers.bat test`: the test server on 3003 and 3403.
- `start-servers.bat frontend`: Vite only, on 5174. It talks to the server on `SERVER_PORT`, which is 3001 unless you set it.
- `start-servers.bat service`: the server for a Windows service, with no windows. See [WINDOWS-SERVICE-SETUP.md](./WINDOWS-SERVICE-SETUP.md).
- `start-servers.bat --help`: the list.

Before it starts a server, `start-servers.bat` checks that server's ports. It stops only an earlier run of the same server, left behind by a crash. If any other program holds a port, it says which and doesn't start.

## Locked or unlocked

A server is in one of two states:

- Locked: every device and program is paired with the server and has a key of its own. A new install made by the installer is locked.
- Unlocked: no keys and no pairing. Anyone who can reach the server can use it.

Only a locked server can pair devices or join a group.

For pairing, joining servers and what each state means day to day, see [HOW-ACCESS-WORKS.md](HOW-ACCESS-WORKS.md).

### Choosing

`CLARITY_ACCESS` in the server's own settings file chooses:

- `CLARITY_ACCESS=locked`: locked.
- `CLARITY_ACCESS=unlocked`: unlocked.
- Any other value: locked. A typo never opens a server.
- No `CLARITY_ACCESS` line, and the server has an access file: locked. The server writes `CLARITY_ACCESS=locked` into its settings file.
- No `CLARITY_ACCESS` line, and no access file: unlocked.

The installer writes `CLARITY_ACCESS=locked`.

### Switching

1. Change the `CLARITY_ACCESS` line.
2. Restart the server.

Switching to unlocked keeps the access file. Switching back to locked brings back the paired devices.

A locked server whose access file is missing or damaged starts locked, with no paired devices.

### Pairing the first device

On a locked server with no paired device, pair the first one on the server's own machine. Either:

- Run `clarity-pair`.
- Or open the page at `localhost` in a browser on that machine. It pairs by itself, or offers "Use this browser".

## Reaching the server from other machines

By default the server listens on `127.0.0.1`. Only programs on the same machine can reach it.

How you open it to the network depends on whether the server is locked.

### A locked server

Choose where it listens in either of two ways:

- In Settings > Security, under "Network".
- Or by running `clarity-access open-network` or `clarity-access close-network` on the server's machine.

`BIND_HOST` in a settings file is not read. A `BIND_HOST` set by the program that starts the server, such as a Windows service definition, still wins.

### An unlocked server

1. Set `BIND_HOST`. `0.0.0.0` means every network address of the machine.
2. Set `CLARITY_ALLOW_INSECURE_BIND=1`. Without it, the server refuses to start on a network address.

Only do this on a private network you trust. The server runs agents that run commands on its machine. Anyone who can reach it can start one.

### Windows Firewall

Windows Firewall may also need a rule that allows the port.

- `clarity-access open-network` adds the rule when you run it in an administrator terminal.
- In an ordinary terminal it opens the server and tells you how to add the rule.
- The rule is the only part that needs an administrator.
- `clarity-pair` never needs an administrator.
- Both commands take `--port` and a number, for a server that isn't on 3001.

## HTTPS

The server serves HTTPS on its HTTPS port whenever it has a certificate. Without one it serves HTTP only.

A page loaded over HTTPS can't call a server at a plain `http://` address on another machine. The browser blocks it. Give that server a certificate.

### Making a certificate

To make a self-signed certificate:

```powershell
cd C:\Clarity\current\clarity-server
node bin\generate-cert.js
```

- It needs `openssl` on `PATH`.
- It writes `server.crt` and `server.key` to the `.clarity-server` folder in the profile of the account that runs the server. That is where the server looks.
- It is valid for 365 days.
- It covers `localhost`, `127.0.0.1`, `clarity-server` and any name ending in `.local`.
- It doesn't cover IP addresses such as 192.168.1.20.
- `--force` replaces a certificate that is already there.
- `start-servers.bat` makes one when there is none.

### Accepting it

The certificate is self-signed, so each browser warns about it once.

1. Open the HTTPS address, such as `https://home-server.local:3401`.
2. Accept the warning.

Do this once in each browser.

## Which web pages may call the server

A browser lets a web page call a server only if the server allows that page's address. The page's address is called its origin.

- The server always allows its own pages.
- `CORS_ORIGINS` allows other pages too.
- `start-servers.bat dev` sets `CORS_ORIGINS` to the dev web app's address when it isn't set.

For example:

```
CORS_ORIGINS=http://localhost:5174,https://home-server.local:3401
```

Allowing a page lets it read the server's answers.

### On an unlocked server

An unlocked server takes no key. So a page may use it only if the page is one of these:

- The server's own page.
- A page named in `CORS_ORIGINS`.
- A page of a server in its server list, at a home-network name.

A home-network name is one of these:

- An IP address.
- A bare name, such as `laptop`.
- A name ending in `.local`, `.lan`, `.home.arpa` or `.internal`.

A `localhost` address in the list never counts.

Any other page is refused.

A request under a host name that isn't one of this machine's is refused too. If the name is yours, add it to `CLARITY_ALLOWED_HOSTS`.

Scripts and `clarity-control` send no page address, so none of this affects them.

### On a locked server

A locked server also lets any page at a home-network name read its answers. That way a page that isn't paired yet hears "Needs pairing", not "can't be reached".

That page still gets only refusals and the public part of `/health` until its browser holds a key.

A public internet name gets nothing. A `localhost` page on another port gets nothing.

## Which server the web app talks to

The web app picks its first server in this order:

1. A page served by a Clarity server talks to that server.
2. The Vite dev page talks to the server on `VITE_SERVER_PORT`. That is fixed when Vite starts. `start-servers.bat` sets it.
3. `?serverPort=3002` at the end of the page's address picks the server on that port at `localhost`, on the browser's own machine.
4. Otherwise, the server chosen in the app's settings.

From there, the app shows every server in the server list.

## The server list

Servers that know each other share one list. The app shows every server and its sessions in one place.

Each server is listed once, under its `CLARITY_SERVER_ID`, with every address it has been reached at.

- Add a server in the app's settings by any of its addresses, such as `http://192.168.1.21:3001` for laptop.
- Locked servers in one group share the list.
- An unlocked server keeps its own list. The app connects to each server in it.
- An unlocked server never joins a group. It can link with another unlocked server: adding one asks it, and its pages approve. Linked servers keep each other's addresses up to date, but never add a server to each other's list.
- A server joins only servers on its own port.

Joining, groups and removing servers are explained in [HOW-ACCESS-WORKS.md](HOW-ACCESS-WORKS.md).

The list's REST routes are in [REST-API.md](./REST-API.md).

## The model list

The server builds the list of models for each agent in this order:

1. It asks the agent on this machine. When the agent answers, its list is always used.
2. If the agent offers no list of its own here, the server uses `models.json`. That covers an older agent version, or a plan with no model choice.
3. Otherwise the agent offers no models here. The list says why, such as "Claude Code is not installed".

Nothing is built into Clarity. Models change, so the list comes from what is installed.

### When the list is built

- Every time the server starts.
- After the agents are installed or updated. The agents' updater leaves a mark that every Clarity server on the machine watches. Each server then asks its agents again.
- When you call `POST /api/reload-models`, for example after signing in to an agent or editing `models.json`. See [REST-API.md](./REST-API.md).

Each time, every open page gets the new lists straight away.

### Defaults

- An agent's default model is the one the agent itself names. Clarity never guesses one.
- Claude Code's default is listed as "Default (Claude Code chooses)".
- While a Claude Code session on the default is answering, the app names the model that really answers, such as "Default, now Sonnet 5.5".
- An agent that names no default is started with no model, so it uses its own.

### A project's saved model

- A project keeps its saved model in `projects.json`.
- Clarity never starts it on a different model without saying so, and never rewrites the saved one.
- If the agent no longer offers that model on this server, the project starts on the agent's default.
- The server log says so once for each project.
- The page says so once, and shows it on the Model button and at the top of the model menu. For example: "recipe-book was saved on" the model's name, "which Claude Code doesn't offer here now, so it is starting on Default. Choose a model to change it."
- Choosing a model saves the new one and clears the message.

### models.json

`models.json` is for an agent that can't list its models on this machine. It sits beside `projects.json`.

```json
{
  "_doc": "home-server: the models our Copilot plan offers.",
  "agents": {
    "copilot": { "models": ["model-id-one", "model-id-two"] },
    "claude": { "defaultModel": "model-id-three" }
  }
}
```

- An agent you don't name is left alone.
- `models` is a list of model ids.
- `models` is used only when the agent offers no list here. When the agent answers, its own list wins, and the server log says the file's list was not used.
- `defaultModel` is optional. It is used when it is in the agent's list.
- For a list from this file with no `defaultModel`, the first model is the default.
- Keys that start with `_` are notes.

After you edit it, reload the list with `POST /api/reload-models`. No restart is needed.

## Several servers on one machine

One machine can run several servers at once. For example, production on 3001, dev on 3002 and test on 3003.

Each one has its own:

- ports
- identity
- access file
- paired devices

They can share one project list, or have their own.

### Each server's own settings

Give each server its own settings file. Start it with `CLARITY_ENV_FILE` set to that file.

Each server's file needs at least these:

```
CLARITY_SERVER_ID=home-server-lab
SERVER_NAME=home-server lab
SERVER_PORT=3011
HTTPS_PORT=3411
PROJECTS_ROOT=C:\Clarity\Projects
```

A launcher for it, saved beside `lab.env`:

```bat
@echo off
set "CLARITY_ENV_FILE=%~dp0lab.env"
node "C:\Clarity\current\clarity-server\lib\server.js"
```

### Rules

- Every server on a machine needs its own `SERVER_PORT` and `HTTPS_PORT`.
- A second server on a port in use fails to start. On Windows the error can say `EACCES`, not `EADDRINUSE`.
- Every server needs its own `CLARITY_SERVER_ID` and `SERVER_NAME`, in its own file.
- Put each server's settings in its own file. If you set them in the launcher's environment, anything the launcher leaves out is read from the install's `.env`.
- Don't keep a `.env.local` in a shared install unless every server uses `CLARITY_ENV_FILE`. `.env.local` overrides `.env`, so it would change every server that reads `.env`.
- A Clarity Windows service is a server too. It starts with Windows and holds its port.
- Before you start another server on a service's port, check for a service with `Get-Service *clarity*`.
- A server joins only servers on its own port. See [HOW-ACCESS-WORKS.md](HOW-ACCESS-WORKS.md).

### Running as another account

To run a server as another Windows account, start its launcher as that account. Any of these works:

- `runas /user:` and the account name.
- A scheduled task set to run as that account.
- A Windows service that logs on as that account.

### Sharing one project list

Servers on one machine may use the same `PROJECTS_ROOT`. Then a dev or test server can run the same projects as production. Two things keep that safe.

The list lock:

- Every change to `projects.json` takes a lock that every server on the machine respects.
- That covers creating, removing and grouping projects, and changing a model or agent.
- Inside the lock, the server reads the file, then writes it whole.
- Two servers saving at once never lose a change.
- No server reads half a file.
- A lock left by a server that died is cleared when its process is gone. Never by age.

One live session per project folder per machine:

- Before a session starts in a folder, the server claims that folder.
- That covers a fresh start, a resume, the restore after a restart, and a restart by another session.
- If another server on the machine already runs a session there, the start is refused.
- The page hears, for example: "recipe-book is already running on Clarity production, port 3001. Stop it there first, or use it there."
- The claim is released when the session ends, and when the server shuts down.
- A claim left by a server that crashed is cleared when the next server finds its process gone.

The lock and the claims live in a `.clarity` folder beside `projects.json`. Nothing is written into the project folders.

`models.json` sits beside `projects.json`, so servers that share a list share it too.

## Running and testing changes

To work on Clarity itself, use the dev server. Never use the ports of a server that is in use. See [TESTING.md](./TESTING.md).
