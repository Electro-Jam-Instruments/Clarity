# Security Policy

## Supported version

Only the latest release is supported. Please update before you report a problem, and say which version you saw it in.

## Reporting a vulnerability

Please report it privately. Do not open a public issue.

Use GitHub's private vulnerability reporting: open the Security tab of this repository and choose "Report a vulnerability". Only you and the maintainers can see the report.

Please include:

- what you found
- the steps to reproduce it
- what an attacker could do with it
- the Clarity version and your Windows version
- a fix, if you have one

We aim to reply promptly. We will tell you when it is fixed, and credit you if you want that.

## Security model

Clarity runs AI coding agents on your machine. An agent can run commands and change files with the rights of the Windows account the server runs as. Read this before you change a default.

The full story, with examples, is in [docs/HOW-ACCESS-WORKS.md](../docs/HOW-ACCESS-WORKS.md).

### Locked or unlocked

A server is either locked or unlocked. There is no third state.

- An install made by the installer starts locked.
- A server with no `CLARITY_ACCESS` setting and no access file is unlocked. That's how a server run from the source code starts.
- The server reads `CLARITY_ACCESS` from its own settings file only. A value inherited from a terminal or a parent process is ignored.
- Any value other than `unlocked` means locked, so a typo never opens a server.
- An access file with no `CLARITY_ACCESS` setting also means locked.
- Locked: every caller needs a key of its own. A caller without one gets only the server's name, its version and the fact that it is locked.
- Unlocked: no keys. Anyone who can reach the server can use it. It listens on its own computer only, and refuses to start on a network address unless `CLARITY_ALLOW_INSECURE_BIND=1` is set.
- A locked server also listens on its own computer only, until you let other devices reach it. Turn on "Let other devices reach this server" in Settings, Security, or run `clarity-access open-network`.
- A `BIND_HOST` set by the way the server is started, such as a Windows service, also decides where a locked server listens.

### Keys and pairing

On a locked server, each device has its own key, made by pairing.

- The server keeps only a one-way hash of each key, in a private access file in the profile of the account that runs it. Never in `.env`.
- There are three ways to pair:
  - A one-time pairing link, made by a paired device, or by `clarity-pair` on the server's own machine. It works once, for 10 minutes. A link made by a device that was later removed stops working.
  - "Ask to pair". The new device shows a 6-digit code. A paired device checks the code and presses Approve.
    - A request lasts 5 minutes.
    - After a denial, that address must wait 10 minutes to ask again. After 3 denials in a day, it must wait 24 hours.
    - At most 3 requests can wait at once, and at most 20 can be made in an hour.
  - On the server's own computer, a browser pairs by itself on its first visit.
- Pairing by itself works only for a page at `localhost` on the server's own computer. The server checks all of these: the connection comes from a loopback address, it carries no proxy header, it names a loopback host on the server's own port, and its page is a loopback page.
- Pairing by itself is loud on purpose. Every paired page hears it, and the control log records it.
- `clarity-pair` works only on the server's own machine. It is loud too.
- Removing a device on any member of a group stops it on every member, and closes its open connections.
- Pairing links and waiting requests live in memory. A restart cancels them.

### Groups of servers

Locked servers can join into a group. A browser paired with one member works on every member.

- Each locked server has its own identity: an Ed25519 key pair, made the first time it starts. The private key stays in its access file. There is no shared group key.
- Every request between members is signed by its sender. The signature covers the method, the path, who it is for, who it is from, a fresh random value, a counter and a hash of the body.
- Every answer is signed too. An unsigned or wrongly signed message is refused.
- A request the receiver has already taken is refused when sent again.
- A join by link needs no approval: having the link is the approval. The link's secret never crosses the network between the two servers. The joining server only proves that it holds it, with an HMAC-SHA256 proof.
- The join link also names the server's identity, so a different server answering at that address is refused.
- A join by code needs a person on a paired device to check the code and press Approve.
- A joining server brings its own paired devices into the group.
- A member can share the server list and device records, and check session passes. It cannot control a session.
- Joining works only between servers on the same port.
- Removing a server starts a fresh signed group without it. Members that answer move to the fresh group.
- A member that was off during a removal comes back, finds its old group closed, and works alone until a person presses Approve for it.
- A server removed as lost or stolen is not contacted during the removal. It cannot join again with the same identity.

### Which pages a server answers

- The Host header must be one of this machine's names. This stops DNS rebinding. The names are:
  - a loopback name
  - an IP address
  - this computer's name, on its own or with a home-network ending such as `.local` or `.lan`
  - a name in the server list or in `CORS_ORIGINS`
  - a name you add in `CLARITY_ALLOWED_HOSTS`
- Pages are judged by their Origin header. A server answers its own pages, the pages of servers in its list, and pages you name in `CORS_ORIGINS`.
- On a locked server, a few routes need no key. They are pairing, "Ask to pair" and join requests. They answer only the server's own pages and pages named in `CORS_ORIGINS`.
- A locked server also lets a page under a home-network name read its answers, without cookies. Every useful answer needs that browser's own key, so such a page can learn only that it needs pairing.
- An unlocked server answers only:
  - its own page
  - a page from a server in its list, under a home-network name
  - a page at `localhost` on a computer in its list
  - pages named in `CORS_ORIGINS`
  - programs with no web page

### Several servers on one machine

- Production, dev and test servers can run side by side on different ports. Each has its own identity, access file and paired devices.
- Before any session starts, the server claims the project folder. There is only one live session per folder per machine. A claim left by a server that crashed is cleared once its process is gone.
- Servers that share one `projects.json` take a machine-wide lock to save it, so no change is lost.

### Downloads and the Kokoro voice

- The installer and the updater check each downloaded package against its published SHA-256 before they use it.
- The Kokoro voice is an optional add-on, not part of the main app. The server fetches it from its own release channel.
- The server checks the add-on against the SHA-256 built into its own package, and refuses anything else.
- The add-on carries its own speech runtime. Nothing is loaded from a public CDN.
- The Kokoro model and voice files are read from Hugging Face at a pinned commit. Each file is checked against its pinned SHA-256 before it is used.

### Agents and permissions

- Anyone who can open a session can run commands as the server's account. Treat access to the server like access to that account.
- Permission prompts are skipped, because answering prompts with a screen reader is impractical.
  - Claude Code sessions use `--dangerously-skip-permissions` by default.
  - Copilot sessions always use `--allow-all`.
  - Grok sessions use `--always-approve` by default.
  - Clarity approves every permission request that Codex, Grok or Copilot sends it.
- To limit what an agent may do in a project, set `skip_permissions` to `false` for it in `projects.json`. This works for Claude Code only. Claude Code then follows its own permission settings, and refuses an action it would have asked about. See [PROJECTS_JSON.md](../PROJECTS_JSON.md).
- "Let sessions control other sessions" is off by default, and exists only on locked servers. When on, each session gets a pass for that one session, handed over through a private pipe. A pass cannot pair, approve, remove, join, change settings or update. Every action it takes is logged and announced.
- Agent sign-ins and API keys belong to the agents and to you. A key that is set is used and billed per token.
- Cloning a project from GitHub is limited to the owners you list in `CLARITY_REPO_OWNERS`. With none listed, nothing can be cloned.
- Opening a cloned project runs that repository's own agent settings.

### Known limits

These are true today. Please don't report them as new findings.

- Traffic on a plain `http://` network can be read by someone on that network, including the key a browser sends. HTTPS is planned, as [issue 2](https://github.com/Electro-Jam-Instruments/Clarity/issues/2).
- Anyone who can reach an unlocked server can use it.
- A browser keeps its pairing per page address. `http://home-server:3001` and `http://192.168.1.20:3001` each need their own pairing.
- A join by the 6-digit code gives no protection against someone in the middle of the network. A join by link does.
- A removed server may reach a member that was away before any honest member does. If that member cannot reach the others, it may go with the removed server. Clarity tells you when you approve it.
- An agent session runs as the server's Windows account. It can run `clarity-pair`. It can also act as that server toward the other members, for example to add a device on every member. Every member announces a device added that way.
- Any caller the server accepts can write lines to the server's log, through `/api/client-log`. It is for diagnostics. Each entry is limited in size, and entries are limited per minute.

More about keys and the API: [docs/REST-API.md](../docs/REST-API.md). Settings: [docs/CONFIGURATION.md](../docs/CONFIGURATION.md).
