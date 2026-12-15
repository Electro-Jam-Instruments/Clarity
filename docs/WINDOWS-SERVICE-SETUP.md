# Running Clarity as a Windows service

A Windows service starts with the computer, before anyone signs in, and runs in the background with no windows. Windows restarts it if it stops unexpectedly. That suits a computer that runs Clarity for you all the time, such as a home server.

You don't need a service to use Clarity. If you just want it running whenever you're signed in, the installer's `-StartAtSignIn` option is simpler, and needs no administrator. [Getting started](GETTING-STARTED.md) has it under "Installer options".

The examples use C:\Clarity, the usual install folder. Use your own.

## Installing as a service

Both ways need an administrator terminal: right-click PowerShell and choose "Run as administrator".

- **A new install:** run the installer with `-Service`. "Installer options" in [Getting started](GETTING-STARTED.md) shows how to download it and run it with options.
- **An install you already have:** run `C:\Clarity\current\setup-service.bat`.

Either way, the setup:

1. Downloads the service wrapper, WinSW, about 18 MB, and checks it's the right file.
2. Writes `ClarityServer.exe` and `ClarityServer.xml` in the install folder, beside its `.env`.
3. Records the service's name in the `.env`, so updates and `start-servers.bat` act on this install's service and no other.
4. Registers the service with Windows, and starts it.

An update changes nothing about the service. It keeps running the version the install points to.

## Which account it runs as

The agents in your sessions run as the same Windows account as the service, and can do anything that account can.

- **By default, it runs as you,** the account that set it up. Your agents' sign-ins, your GitHub access and your files all work as they do when you run Clarity yourself.
- **A separate account** limits what the agents can reach. The agents then have to be installed and signed in as that account, because they can't see sign-ins made under yours. Run the setup with `-UserName` and `-UserProfile`, naming the account and its profile folder, which is under C:\Users.

If GitHub isn't signed in for the service's account, put a `GH_TOKEN` in the `.env`. [Configuration](CONFIGURATION.md) has the details.

## Before you choose a service

A service works differently from Clarity started at your desktop, and some of that catches people out. These are the challenges we've met running Clarity as a service on our own machines:

- **It can't see or use your desktop.** Windows keeps services in a separate, invisible session. An agent that opens a file, a web page or an app opens it there, where nobody can see it. Sound and recording don't reach your speakers or microphone.
- **Sign-ins can't show a window.** Every agent's sign-in has to work without a pop-up, and sign-ins are kept per Windows account, so the service's account needs its own.
- **A session can stop its own Clarity.** If the agent in a session restarts the service, the stop ends that session too, and the start may never run, leaving Clarity off.
- **Windows waits only 30 seconds at start-up.** On a slow or busy computer, Clarity can miss that, and Windows gives up on it. That's [issue 4](https://github.com/Electro-Jam-Instruments/Clarity/issues/4).
- **Laptops sleep,** even when plugged in, and a service on one stops answering while it does.
- **The settings file holds secrets,** and a copy of it can lose the permissions that protect them.
- **Windows can block agent updates.** Smart App Control can block a new version of an agent that isn't signed by its maker.

We'll publish a sample set of the ways we got through these, as the kit we use on our own machines. Making this smoother in Clarity itself is planned, as [issue 3](https://github.com/Electro-Jam-Instruments/Clarity/issues/3).

## Starting, stopping and checking

In an administrator terminal:

- **Start:** `C:\Clarity\current\start-servers.bat service --start`
- **Stop:** `C:\Clarity\current\start-servers.bat service --stop`
- **Restart:** `C:\Clarity\current\start-servers.bat service --restart`
- **Check:** `C:\Clarity\current\start-servers.bat service --status`

You can also use the Services app in Windows. The service is called ClarityServer.

### If it stops by itself

If the server stops unexpectedly, Windows starts it again:

- after 10 seconds the first time
- after 1 minute the second time
- then every 5 minutes

After an hour with no unexpected stop, the count starts again.

## Removing the service

This takes away the service, not Clarity. In an administrator terminal, in the install folder, such as C:\Clarity:

1. Run `.\ClarityServer.exe stop`.
2. Run `.\ClarityServer.exe uninstall`.

Clarity's files, settings and projects stay. Clarity no longer starts with the computer, but you can still start it yourself, or have it start when you sign in. To remove Clarity completely, see "Removing Clarity" in [Getting started](GETTING-STARTED.md).

## Changing the service

The service's settings are in `ClarityServer.xml`. Don't edit it by hand. To change the account or anything else, run the setup again, with the new options. It stops the service, removes it, and sets it up again.

## Production and dev side by side

Each install can be its own service, so one computer can run a production Clarity and a dev Clarity at the same time. The service is named for the install's role:

- production: `ClarityServer`
- dev: `ClarityServer-dev`
- test: `ClarityServer-test`
- or any name you give with `-ServiceName`

The files are named the same way, such as `ClarityServer-dev.exe` and `ClarityServer-dev.xml`.

Each install only ever touches its own service. If a service with its name runs from a different folder, the setup and the updater both refuse, and change nothing. So updating dev never touches production.

For example, a fresh dev install as its own service:

```powershell
.\install.ps1 -InstallPath C:\Clarity-dev -Port 3008 -Role dev -Service
```

[Several servers](SEVERAL-SERVERS.md) covers running more than one server on a computer.

## The machine settings file

Some settings are the same for every server on a computer, such as PATH additions, `CLAUDE_CMD_PATH` and the profile folders. They live in one file for the whole computer:

```
C:\ProgramData\Clarity\machine.env
```

It sits outside every install, so no update or reinstall replaces it.

- **When it's read:** each server reads it when it starts, before its own `.env`.
- **What's in it:** one `NAME=value` per line.
- **A name the server already has** is left as it is.
- **PATH entries in the file** go first, followed by the server's own.
- **A server's own settings are refused,** and the server's log says so. These are `CLARITY_*`, `SERVER_PORT`, `HTTPS_PORT`, `SERVER_NAME`, `SERVER_ID`, `BIND_HOST`, `PROJECTS_ROOT` and `CORS_ORIGINS`. They belong in each install's `.env`, so two installs never share an identity, a port or an access state.

The installer makes the file when there's none, copying the environment from an existing Clarity service, leaving out the server settings. Only the installing account, administrators and SYSTEM can read the folder, because a service's environment can hold tokens. If a service runs as a different account, give that account read access:

```powershell
icacls C:\ProgramData\Clarity /grant "OtherAccount:(OI)(CI)RX"
```

## Logs

The service's logs are in the install's `logs` folder, such as C:\Clarity\logs:

- **ClarityServer.out.log:** what the server printed.
- **ClarityServer.err.log:** errors.
- **ClarityServer.wrapper.log:** the service wrapper's own log.

The server's own log, `clarity-server.log`, is there too. [Troubleshooting](TROUBLESHOOTING.md) has more on logs.

## If something goes wrong

- **The service won't start:** read the last lines of the logs above. They usually name the setting that stopped it.
- **An agent isn't found, or isn't signed in:** the service's account can't see it. Install it, or sign in to it, as that account.
- **Git hangs when pushing:** the service's account has no GitHub sign-in. Put a `GH_TOKEN` in the `.env`, then restart the service.
- **"belongs to another install":** a service with that name runs from a different folder. Give this install its own name with `-ServiceName`.

## About WinSW

The service wrapper is WinSW, an open-source project: https://github.com/winsw/winsw. Clarity downloads a fixed version of it, checked against its fingerprint, only when you set up a service.
