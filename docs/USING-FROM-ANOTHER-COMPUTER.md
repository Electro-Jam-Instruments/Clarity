# Using Clarity from another computer

Clarity and its agents run on one computer, the server. You can use them from any other computer on your network, such as a laptop, just by opening Clarity in its browser. Nothing is installed on the laptop.

There are five steps. The first two are done once on the server; the rest once for each browser you use.

The examples use made-up names, so use your own:

- **home-server** is the computer that runs Clarity, on port 3001, at the network address 192.168.1.20.
- **laptop** is the computer you want to use it from.

## 1. Let other devices reach the server

A new install only answers its own computer, so nothing else on the network can reach it yet. To change that, on home-server:

1. Open Settings, Security.
2. Under Network, turn on "Let other devices reach this server".

You hear "home-server now lets other devices reach it." It takes effect at once, with no restart.

This doesn't let just anyone in. Other devices can now reach home-server, but each one still has to be paired before it can use it. That's step 3.

If the switch is greyed out and says "Set by the way this server is started.", this setting is decided by how Clarity is started, such as by a Windows service. [Configuration](CONFIGURATION.md) explains how to change it there.

## 2. Open the Windows firewall

Windows may still block other computers from reaching the port. To open it, on home-server, open an administrator terminal (right-click PowerShell, "Run as administrator") and run:

```powershell
C:\Clarity\current\bin\clarity-access.cmd open-network
```

- **What it does:** turns on the switch from step 1, if it isn't on already, and adds a firewall rule called "Clarity server 3001", for ports 3001 and 3401.
- **What you see:** one line for each step, saying PASS or FAIL, so you know what worked.
- **If Clarity isn't on port 3001:** add `--port` and the port number.
- **To undo it later:** run `clarity-access.cmd close-network`. It turns the switch off again. The firewall rule stays.
- **On an unlocked server,** the command refuses, because it only works on a locked server. Every new install is locked.

## 3. Pair the laptop

Pairing gives one browser its own key to home-server. Each browser pairs once. There are two ways to do it; use whichever is easier.

### By link

Use this when you can send something from home-server to the laptop, such as by email or a chat message.

1. **On home-server,** open Settings, Devices, and press "Pair a new device". A dialog shows a pairing link.
2. **Press "Copy link".** You hear "Link copied." Send the link to the laptop however you like.
3. **On the laptop,** open the link and press Pair. You hear "Paired with home-server.", and Clarity opens.

Back on home-server, the dialog shows that the laptop paired. Press Done to close it.

- **Each link works once, for 10 minutes.** Opening it doesn't use it up; only pressing Pair does. If it has run out, the page says "That link didn't work. It may have been used already, or be more than 10 minutes old. Ask for a new one, or ask to pair."
- **The link uses home-server's name,** such as `http://home-server:3001`, even if you made it at `localhost`. Do step 1 first: until then, a link can only point to `localhost`, which on the laptop would mean the laptop itself.

### By request

Use this when you're at the laptop and can walk over to home-server, or have another paired device to hand.

1. **On the laptop,** open `http://home-server:3001`. The page says "This server needs pairing".
2. **Press "Ask to pair".** The page shows "Your code", such as 48 17 93.
3. **On home-server,** or any device already paired with it, an approve dialog opens by itself, for example "Pairing request 1 of 1, for home-server". It names the laptop's browser, where it's asking from, and the code.
4. **Make sure the code in the dialog is the same as the one on the laptop,** then press Approve. The laptop is paired, and Clarity opens there.

The code is how you know the request really is the laptop's. If the codes don't match, or you didn't just ask, press Deny.

A request lasts 5 minutes.

## 4. Open it by name or address

From now on, the laptop opens Clarity at:

- **home-server's name:** `http://home-server:3001`.
- **Or its address,** if the laptop can't find the name: `http://192.168.1.20:3001`.

## 5. Bookmark it

Your browser treats each address you open as a separate site, with its own storage. So if you pair at `http://home-server:3001`, then open `http://192.168.1.20:3001`, that page has no key and asks you to pair again, even though it's the same server.

The easy way round this: pair at the address you'll use, bookmark it, and always open Clarity from that bookmark.

## Connecting from anywhere

The steps above work on your home network. To reach your servers from anywhere in the world, such as from a laptop while you travel, you need a way into your home network.

One option is Tailscale, a service that joins your computers into one private network, wherever they are. Clarity works over it like any other network: wherever these guides use a name such as home-server, use the server's Tailscale name instead. The traffic between your computers is encrypted by Tailscale, and nothing is opened to the internet. Other services like it work the same way.

Don't make Clarity reachable from the internet directly, for example by forwarding a port on your router. Clarity isn't built to face the open internet.

If your servers are in a group, Tailscale adds one thing: they can find each other on it by themselves.

- **Only a locked server in a group looks.** It only adds other locked servers.
- **It looks at three moments:** when the server starts, when a page loads its list of servers, and when you press "Look for servers now" in Settings, Servers. It never checks in the background.
- **Each server it finds is listed once,** with its Tailscale name, short name and address, so the page has more than one to try.
- **A server you removed is never brought back.**
- **On Windows, Tailscale only answers the account that's signed in to it,** so a server running as a Windows service can't look. One member that can look is enough: what it finds reaches every server in the group.

Clarity isn't affiliated with, sponsored by or endorsed by Tailscale. Tailscale is a trademark of Tailscale Inc.

## If you're locked out

If no browser can get in, for example because the only paired browser's data was cleared, you can always make a new pairing link on home-server itself. Open any terminal there, and run this. It doesn't need an administrator.

```powershell
C:\Clarity\current\bin\clarity-pair.cmd --print
```

It prints a pairing link that works once. Open it in a browser and press Pair.

Because anyone at home-server could do this, every paired page is told when it happens: "A pairing link was made on home-server by the clarity-pair command".

## Where things are today

- **The connection isn't encrypted yet.** Across your network, Clarity uses plain http, so the traffic, including the browser's key, could be read by someone else on the network. That's [issue 2](https://github.com/Electro-Jam-Instruments/Clarity/issues/2).
- **More than one server:** to use Clarity on several computers from one page, see [Several servers](SEVERAL-SERVERS.md).
- **The detail:** how pairing works, removing a device, and the limits are in [How access works](HOW-ACCESS-WORKS.md).
