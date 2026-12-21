# Several servers

Clarity can run on more than one computer, and more than one Clarity server can run on the same computer. Either way, one page can show all their sessions together, each server under its own heading in the session list.

This guide covers both: servers on several computers first, then several servers on one computer.

The examples use made-up names, so use your own:

- **home-server** is a server, at 192.168.1.20, port 3001. It runs the projects recipe-book and photo-sorter.
- **laptop** is a second server, at 192.168.1.21, port 3001. It runs song-sketch and garden-app.
- **workstation** is the computer you work at.

## Several computers

You type in a browser on workstation. The agents run on the servers:

- **recipe-book and photo-sorter** run on home-server.
- **song-sketch and garden-app** run on laptop.

The browser on workstation talks to each server directly. When you send a message to song-sketch, it goes straight to laptop, and the agent runs there.

### Why a group

Every server you install is locked: it only lets in browsers that have been paired with it. Without a group, you'd pair the browser on workstation with home-server, and then again with laptop, and do the same for every other device.

Locked servers can join together into a group. In a group:

- **You pair once.** A browser paired with any one member works on every member, including members that join later.
- **You remove once.** Removing a device on any member removes it from all of them.
- **Devices come along.** When a server joins, the devices already paired with it work on the whole group, and the group's devices work on it.

### Setting up

1. **Install Clarity on each computer,** as in [Getting started](GETTING-STARTED.md). Each install opens Clarity on its own computer, already paired.
2. **Let each server be reached from the network.** On each one, do steps 1 and 2 of [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md).
3. **Make a group.** This is optional, but recommended. Joining is done from the server that's joining, so to join laptop to home-server's group:
   1. **On laptop,** in its Clarity page, open Settings, Servers, and press "Join a server". A dialog opens with the field "Server name, or a join link". If laptop already has devices paired with it, the dialog says how many, and that they'll work on the whole group.
   2. **Type `home-server` and press Enter.** Clarity looks for it on the network. If it can't be found, a second field asks for its address. Type it with the port, such as `http://192.168.1.20:3001`, and press Enter.
   3. **Laptop's page shows a "Join code",** such as 48 17 93. The request lasts 5 minutes.
   4. **On home-server, or any page paired with it,** an approve dialog opens by itself, for example "Join request 1 of 1, for home-server". It says "A server named laptop, from 192.168.1.21, wants to join.", with the code.
   5. **Make sure the code in the dialog is the same as the one on laptop,** and press Approve. Laptop's page then says, for example, "Joined home-server. The members are home-server and laptop, and this browser is paired with them."

   Do the same on each server after that, joining it to home-server's group.
4. **Pair your browser** on workstation, as in step 3 of [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md). In a group, pairing with any one server lets you in to all of them. Without a group, pair with each server.
5. **Open Clarity.** Each server shows in the session list, with its sessions under it. If this browser isn't paired with a server yet, that server's row says "Needs pairing", and its menu has "Pair this browser".

**Joining by link instead:** on a page paired with home-server, open Settings, Servers, and press "Make a join link". Press "Copy link". You hear "Link copied." Then on laptop, paste the link into "Join a server" and press Enter. There's no code to approve: having the link is the approval, so keep it to yourself. A join link works once, for 10 minutes.

### Remove a server from a group

Do this for a server you no longer use, or one that was lost or stolen.

1. **Find it:** open Settings, Servers, or the server's menu in the session list, and press Remove on laptop. A dialog opens.
2. **Check its devices.** The dialog lists the devices that belong to laptop, all ticked. A ticked device stops working on every server. Untick any you want to keep. The device you're using now is always kept.
3. **If laptop was lost or stolen,** tick the box that says so. The other servers then never contact it again.
4. **Press Remove.** You hear the progress as each of the other servers answers, then one sentence saying how things stand.

The other members move together to a fresh group, without laptop. Laptop itself keeps working on its own, with its own devices. Its sessions leave your session list, but they keep running on laptop.

### A server that was off

If a member was switched off while another server was removed, it can't hear about the change. When it comes back on, it finds the group has changed, and works on its own until someone lets it back in.

To let it back in, open Settings, Servers. Its row says it needs to rejoin, with Approve and Remove buttons. Press Approve to take it back into the group, or Remove if it shouldn't come back.

### Leave a group

To take one server out of its group yourself:

1. **On the server that should leave,** open Settings, Servers.
2. **Press "Leave this group".** A confirmation, "Leave this group?", explains what happens.
3. **Press Leave.**

From then on, that server works on its own, with the devices paired on it. The other servers stay together as a group.

### Addresses that change

Home networks often hand out addresses that change over time. Clarity copes with that:

- **Each server is listed once,** with all the addresses it's known by: names first, then numbers.
- **It uses the address that last worked.** If that one stops answering, the page tries the others.
- **If another computer takes over an old address,** for example the router gives laptop's old address to a different machine, laptop keeps its own row, and is found again at its other addresses, without you reloading the page.
- **A computer where Clarity was installed again** shows as its new install, not as a stranger. It needs to join the group again.

### Unlocked servers: added by hand, then linked

An unlocked server doesn't use pairing, so it can't be in a group. Instead, each page uses every server in its list, and you add servers to that list yourself. Two unlocked servers can link, so they keep each other's addresses up to date:

- **To add a server:** in Settings, Servers, type any of its addresses, such as `laptop:3001`, and press "Add server".
- **Adding an unlocked server also asks it to link.** Its pages show a link request: approve it there. Nothing links by itself.
- **Linked servers share addresses.** Each tells the other the addresses it has, such as its name and its address on each network it is on. A server also passes on the addresses it holds for the servers it lists, and the other keeps one only if it answers there as that same server. So when one address stops working, the page has others to try.
- **Sharing never adds a server.** A new server comes into a list only when someone adds it. A removed server stays removed.
- **To link servers already in each other's list:** add the server again, by any of its addresses.
- **To remove a server:** press Remove on it. It comes off the list on every device.
- **A page opened at `localhost`** on one of the listed computers can use the other listed servers too.

[How access works](HOW-ACCESS-WORKS.md) explains locked and unlocked servers, and why an unlocked one only listens on its own computer.

## Several servers on one computer

You can run more than one Clarity server on the same computer: for example a production server you use every day, and a dev or test server beside it, to try a new version before you rely on it.

### Install each in its own folder

Each install gets its own folder, port and role. For example, to add a dev server beside the one in C:\Clarity:

```powershell
.\install.ps1 -InstallPath C:\Clarity-dev -Port 3002 -Role dev
```

- **-InstallPath:** its own folder. Updating one install never touches another.
- **-Port:** its own port. The HTTPS port is always this number plus 400, so 3402 here.
- **-Role:** prod, dev or test. It's prod if you leave it out. The session list shows the role after the server's name, such as "home-server (dev)", so you can tell them apart.
- **-Service:** if you add it, each install gets its own Windows service, named for its role, such as ClarityServer-dev.

Each install is a separate server, with its own identity and its own paired devices.

To run the installer with options, download it first. "Installer options" in [Getting started](GETTING-STARTED.md) shows how.

### Share the projects

To have the dev server work on the same projects as production, point it at production's projects folder when you install it:

```powershell
.\install.ps1 -InstallPath C:\Clarity-dev -ProjectsPath C:\Clarity\Projects -Port 3002 -Role dev
```

Both servers then share one project list. Here's how they avoid getting in each other's way:

- **One list:** both servers read and save the same `projects.json`. Saving it takes a lock that every Clarity server on the computer respects, so no change is lost.
- **One running session per project:** if recipe-book is running on production, the dev server won't start it too. If you try, you hear "recipe-book is already running on Clarity production, port 3001. Stop it there first, or use it there."
- **What the dev server shows:** recipe-book's row says "In use on production, port 3001". While it runs there, its settings can only be changed on production.
- **When it stops on production,** you hear "recipe-book is free now. You can start it here."

### Groups and ports

A server only joins servers on its own port. That keeps a test server on port 3003 from ever joining production's group by mistake. To a server on 3001, one on 3002 isn't there at all.

## See also

- [How access works](HOW-ACCESS-WORKS.md): locked and unlocked servers, pairing, groups, and their limits.
- [Configuration](CONFIGURATION.md): ports, settings files, and several servers on one computer.
- [Windows service setup](WINDOWS-SERVICE-SETUP.md): running each server as its own service.
