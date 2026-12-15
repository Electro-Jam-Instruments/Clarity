# How access works

This guide explains who can use a Clarity server, how they get in, and how to change that. If you just want to use Clarity from a laptop, [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md) has the steps. This guide is the detail behind them.

The examples use made-up names, so use your own:

- **home-server** is a server, at 192.168.1.20, port 3001.
- **laptop** is a second server, at 192.168.1.21, port 3001.
- **workstation** is the computer you work at.

## In short

- **Every server is locked or unlocked.**
- **A locked server** lets in only devices that have their own key to it. A device gets its key by pairing. Every server you install is locked.
- **An unlocked server** has no keys and no pairing: anyone who can reach it can use it. So it only listens on its own computer, unless you deliberately say otherwise.
- **Pairing** gives one browser its key, either with a one-time link, or by asking and having a paired device approve. On the server's own computer, a browser pairs by itself.
- **Groups** join locked servers together, so a browser paired with one member works on all of them.
- **Your browser talks to each server directly.** No server passes messages on for another.

## Locked or unlocked

### A locked server

- **Who can use it:** only paired devices and programs. Each has its own key, and each can be removed on its own without affecting the others.
- **Where it listens:** only on its own computer, until you let other devices reach it.
- **Without a key,** someone who reaches it learns only its name, its version, and that it's locked. Nothing else.
- **What it can do that an unlocked one can't:** pair devices, join a group, and let sessions control other sessions.

### An unlocked server

- **Who can use it:** anyone who can reach it. Keep in mind that sessions run commands on its computer.
- **Which pages it accepts:**
  - its own page
  - a page from a server in its list, under a home-network name
  - a page at `localhost` on a computer in its list
  - any page named in the `CORS_ORIGINS` setting

  Programs that aren't web pages, such as a script, can use it too.
- **Where it listens:** only on its own computer. It refuses to start on a network address unless `CLARITY_ALLOW_INSECURE_BIND=1` is set, so it can't be opened up by accident.
- **What it can't do:** pair, join a group, or let sessions control other sessions. Its list of other servers is kept by hand, as [Several servers](SEVERAL-SERVERS.md) explains.

### Is my server locked?

A new install is always locked.

To check, open Settings, Security. If your server is listed there, it's locked. If it says "None of these servers is locked yet", it's unlocked.

Changing it is a setting in the server's settings file, and needs a restart of Clarity. [Configuration](CONFIGURATION.md) explains how. If you switch a server back to locked, the devices that were paired before work again.

## Letting other devices reach a locked server

A locked server starts out answering only its own computer. To let other devices reach it, you turn on one switch, "Let other devices reach this server", in Settings, Security. Windows may also need a firewall rule. Steps 1 and 2 of [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md) have both.

Even then, every device still has to pair before it can use the server.

## Pairing

### On the server's own computer

Pairing on home-server itself is mostly automatic, because whoever is at its screen can already use it:

- **At install:** once the agent sign-ins are done, the installer opens Clarity with a one-time pairing link. The page asks "Pair this browser with home-server?". Press Pair.
- **Any other browser on home-server** pairs by itself the first time it opens Clarity there, and you hear "This browser is now paired with home-server."
- **Every paired page is told,** so nobody is surprised: "A browser on home-server's own computer was paired."
- **Always at localhost:** a browser on home-server is sent to `http://localhost:3001`, whatever address it opened.
- **When it asks first:** if that browser was removed before, or you pressed "Not now" on a pairing link, the page asks instead: "This is home-server's own computer. Use this browser?" One press pairs it.
- **Only there:** a browser anywhere else is refused, with "A browser pairs without a link only on the server's own computer, at localhost".

### By link

1. **On a paired device,** open Settings, Devices, press "Pair a new device", then "Copy link".
2. **On the new device,** open the link and press Pair.

- **Each link works once, for 10 minutes.**
- **The address in the link:** a link made at `localhost` uses the server's computer name, so it works from other devices. The exception is a server that only listens on its own computer, where `localhost` is the only address that would work.
- **Opening a link doesn't use it up.** Only pressing Pair does, so a link previewed by another app still works.
- **Pasting:** you can also paste a link into "Paste a pairing link", in Settings, Devices. Only links are accepted there, never keys.

### By request

1. **On the new device,** open the server's address. The page says "This server needs pairing".
2. **Press "Ask to pair".** The page shows "Your code".
3. **On every paired page,** an approve dialog opens by itself, with the code.
4. **Make sure it's the same code** the new device shows.
5. **Press Approve.** To refuse instead, press Deny, or Escape.

To stop anyone pestering you with requests, there are limits:

- **A request lasts 5 minutes.**
- **After a denial,** that address must wait 10 minutes to ask again.
- **After 3 denials in a day,** it must wait 24 hours.
- **At most 3 requests** can wait at once, and at most 20 can be made in an hour.

### Device names

Each paired device has a name, so you can tell them apart in Settings, Devices:

- **Paired on the server's own computer:** the browser and the computer, such as "Edge on home-server".
- **Paired anywhere else:** the browser, the system and a short code, such as "Edge on Windows (a7x2)".
- **To rename a device,** go to Settings, Devices on that device, and change "This device's name". Up to 32 characters.

### Removing a device

In Settings, Devices, press Remove on the device's row. It stops working at once on every member of the group, and any connections it has open are closed.

A server always keeps at least one paired device, so you can't lock yourself out by accident. Trying to remove the last one says: "Can't remove the last paired device. Pair another first, or use clarity-pair on the server."

## Groups

- **Joining goes one way:** a server joins another's group. Both must be locked, and able to reach each other.
- **Devices are shared:** pairing or removing a device on any member reaches every member. A server that joins brings its paired devices with it.
- **Catching up:** a member that was off catches up the next time it talks to the others.
- **No shared key:** each server keeps its own identity, and signs every message it sends the others. A member can share the server list and device records, but can't control another member's sessions.
- **Same port only:** a server only joins servers on its own port. Servers on other ports are never contacted, and "Join a server" answers as if they weren't there.
- **Size:** up to 32 servers and 50 devices in a group.

Joining, removing, leaving and letting a server back in are step by step in [Several servers](SEVERAL-SERVERS.md). A few details, as things stand today:

- **A join by link** needs no approval: having the link is the approval. The link's secret is never sent between the servers.
- **A join by code** doesn't protect against someone who can intercept your network traffic. A join by link does.
- **A server removed as lost or stolen** can't join again with the same identity.
- **A server that was off** during a removal might be reached by the removed server first. Until it hears about the removal, the removed server's browser can still use it. Clarity warns you about this when you approve it back in.

## What the page says about a server

The session list and Settings, Servers use the same words for each server's state:

- **connected:** it answers, and accepts this browser.
- **connecting:** Clarity is reaching it for the first time.
- **Needs pairing:** it answers, but this browser has no key it accepts. Just after pairing on another member, this can show for a moment while the members catch up.
- **Key not accepted:** it refuses this browser's key, usually because it was installed again. Pair again.
- **Refuses this page:** it won't take requests from the address this page came from.
- **not answering:** Clarity is still trying to reach it, and shows since when.
- **Offline:** Clarity has stopped trying. Connect from its menu to try again.
- **updating:** it's installing an update, and will be back shortly.
- **needs update:** it's on an older version than this page.
- **newer version, reload this page:** it's on a newer version than this page.
- **needs to rejoin:** a group member that was off during a change. Settings, Servers has Approve and Remove buttons for it.

If the server the page itself came from needs pairing, the whole page becomes "This server needs pairing", with "Ask to pair", "Paste a pairing link" and "Check again".

## Letting sessions control other sessions

This lets the agent in one session work with your other sessions, the way you do from the session list. For example, while you talk to the agent in recipe-book, you could ask it to start photo-sorter, send it a message, and stop it again when it's done.

The agent does this with a command called `clarity-control`. It can:

- **list** the sessions it can reach
- **start** a session, either resuming its last conversation, or fresh
- **restart** a session, resuming or fresh
- **send** a message to a session
- **interrupt** a session's current turn
- **stop** a session

It can't pair, approve, remove, join, change settings or update.

### Turning it on

It's off at first, and only possible on locked servers. Open Settings, Security, and under Session control, turn on "Let sessions control other sessions".

- **Turning it on** restarts the running sessions between turns, resuming each conversation, so each session gets a private pass that lets it use `clarity-control`.
- **Turning it off** cancels every pass at once.
- **Every action is logged and announced,** by the session's name, the same as when you do it yourself. Settings lists "Sessions with a pass".
- **Across a group,** an agent can reach sessions on other members too, if they also have the switch on.
- **Windows only:** the pass reaches the agent through a private pipe, never a file.

## Locked out, or installed again

- **If no browser can get in:** on the server's own computer, open any terminal and run `C:\Clarity\current\bin\clarity-pair.cmd --print`. It prints a one-time pairing link. Use `--open` instead to open the link in the browser there. It needs no key, and every paired page hears that it was used.
- **If the server's access file is damaged:** the server stays locked, with no keys. clarity-pair is the way back in.
- **An update** keeps the server's identity and its paired devices.
- **A fresh install on the same port** is a new server, with no paired devices. The installer asks first, with no as the default, and moves the old access file aside rather than deleting it.
- **Browsers paired with the old server** are told it needs pairing. There's no need to reload or clear anything.

## Where things are today

- **No encryption on the network yet:** across a network, Clarity uses plain http. Traffic between browsers and servers, and between servers, could be read by someone else on the network, keys included. That's [issue 2](https://github.com/Electro-Jam-Instruments/Clarity/issues/2).
- **One pairing per address you open:** your browser treats each address you open as a separate site, so a page at `http://home-server:3001` and a page at `http://192.168.1.20:3001` each need pairing. Bookmark one and use it.
- **The agents in your sessions have the server's rights.** Each session's agent, such as Claude Code or Codex, runs as the same Windows account as the server, and can do anything that account can. Which account that is depends on how you run Clarity:
  - **Started as you,** such as from the installer or at sign-in: the agents can do anything you can, with your files and your signed-in accounts.
  - **As a Windows service:** the agents have the rights of the account the service runs as. A separate account, with only what Clarity needs, limits what they can reach. [Windows service setup](WINDOWS-SERVICE-SETUP.md) explains it.
- **The agent in any session can make a pairing link,** because it can run clarity-pair like anyone at the server's computer. That's why every use of clarity-pair is announced.
- **The agent in any session can act as its server** toward the other members of its group.
- **Kept in memory only:** pairing links, join links and waiting requests end when the server restarts.

## See also

- [Configuration](CONFIGURATION.md): `CLARITY_ACCESS`, where a server listens, `CORS_ORIGINS` and `CLARITY_ALLOWED_HOSTS`.
- [Security policy](../.github/SECURITY.md): the security model, and how to report a problem.
