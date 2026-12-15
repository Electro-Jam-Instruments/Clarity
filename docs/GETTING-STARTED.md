# Getting started

This guide installs Clarity on one computer and starts your first chat. To use it from a laptop or another computer as well, see [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md).

The examples use made-up names: the computer is home-server, and the first project is recipe-book. Use your own.

## What you need

- **Windows,** on the computer that runs Clarity.
- **Node.js 20 or later.** If it's missing, the installer offers to install it with winget.
- **Git.** If it's missing, the installer offers to install it with winget.
- **At least one agent:** Claude Code, Codex, GitHub Copilot CLI or Grok. The installer offers each one.

Each agent signs in with its own account. The installer offers each sign-in at the end. To use an API key instead, see "Using an API key instead of signing in" in [Configuration](CONFIGURATION.md#using-an-api-key-instead-of-signing-in).

## Install

On home-server, open PowerShell. It doesn't need to be an administrator terminal. Run:

```powershell
irm https://electro-jam-instruments.github.io/Clarity/ClarityServer/stable/install.ps1 | iex
```

### The questions come first

Each question ends with "Default is yes" or "Default is no". That's the answer you get if you just press Enter. Type y for yes, or n for no.

1. **Where:** "Install Clarity in C:\Clarity? Default is yes". Answer n to type another folder.
2. **Node.js and Git:** asked only if they are missing.
3. **Each agent:** Claude Code, Codex, GitHub Copilot CLI and Grok, one question each. Before each question, it says whose software the agent is and whose terms it's used under. Agents already installed are not asked about.
4. **The Root Session's agent:** asked only when you'll have more than one agent. It asks one agent at a time, such as "Should Codex run the Root Session? Default is yes". If you say no to all but the last, the last one runs it. Then it says which agent the Root Session will run.
5. **The Kokoro voice:** "Install the Kokoro voice? Default is yes". It sounds more natural than the Windows voice. It's about 6 MB, plus a 90 MB speech model the first time it speaks. Without it, Clarity speaks with the Windows voice. You can download Kokoro later in Settings, Voice.
6. **Starting at sign-in:** "Start Clarity when you sign in? Default is no".

### While it installs

Once you've answered the questions, the installer works on its own.

- **First it says** "Installing now. This can take a few minutes; I'll be back when it's done."
- **Then one short line for each stage,** such as "Downloading Clarity." or "Installing Codex.", so you know it's still going.
- **You don't need to do anything** until it finishes.
- **If something goes wrong,** it says so. The full details are in `logs\install.log` inside the install folder.

### When it finishes

1. **It offers to sign you in to your agents.** For each agent that isn't signed in yet, it asks "Sign in to Codex now? Default is yes", naming that agent. Yes runs the agent's own sign-in, which usually opens your browser. You can skip any of them and sign in later. An agent can't work in Clarity until it's signed in.
2. **Clarity opens in your browser.** The page asks "Pair this browser with home-server?" and focus is on the Pair button. Press Pair. You hear "Paired with home-server.", and Clarity is ready.
3. **It finishes with a few lines to read:**
   - **Where Clarity is running:** "Clarity is installed and running at http://localhost:3001, open in your browser."
   - **What agents can do:** "Agents run commands and change files on this computer without asking you first." The next line says how to limit one. "What the agents can do" in the [README](../README.md#what-the-agents-can-do) has more.
   - **A reminder about any agent you skipped signing in to,** or whose sign-in failed, such as "Still to sign in: Codex." It says to sign in later from a terminal, with each agent's own sign-in command.
   - **The command to start Clarity when you sign in to Windows,** only if you said no to that question.

Pairing is what lets a browser use your Clarity. You do it once per browser.

- **If you pressed "Not now",** the page offers "Use this browser" instead. Press it.
- **Any other browser on home-server** pairs by itself the first time it opens `http://localhost:3001`.

### If it didn't finish

If something stops the install part way, the lines before the last one say what went wrong. The last line starts "[ERROR] The install did NOT finish." and gives the exact command to carry on with.

1. **If it says "run this in an administrator terminal",** open one first: right-click PowerShell and choose "Run as administrator".
2. **Run the command it gave you.** Files already downloaded are kept, so they aren't downloaded again.

The full details are in `logs\install.log` in the install folder.

## Your first chat

Every chat in Clarity belongs to a project. A project is a folder on home-server that one agent works in.

### The Root Session

A new install already has one: the Root Session. It's your session to start with. Its agent works in your projects folder, and can do work for you at any time as you get started.

It runs the agent chosen when you installed Clarity. To change it later, use Change agent, in the menu of the model button on the action toolbar.

1. **Open it.** Find the Root Session in the session list and press Enter. Focus goes to its prompt box.
2. **Send a message.** Type what you'd like the agent to do, then press Ctrl+Enter. Enter on its own starts a new paragraph, so you can write a longer message without sending it by accident.

The first message starts the agent, which can take a moment. While it works, you can move around freely.

When it finishes, your screen reader reads the reply, then "Completed". The reply is also put in the prompt box, so you can read it there with your screen reader's usual reading keys.

[Using Clarity](USING-CLARITY.md) covers everything else: the session list, reading replies, voices and every keyboard shortcut.

### A project of your own

1. **Go to "Add project".** Press Escape to go to the session list, then Shift+Tab. Focus moves to "Add project", a small plus button in the toolbar above the list.
2. **Open it.** Press Enter. A dialog called "Add project" opens.
3. **Name it.** In the Name field, type a name, such as recipe-book.
   - If the page uses several servers, there's also a Server list, to choose which one the project goes on.
   - If the agent offers a choice of models, there's a Model list. You can leave it as it is.
4. **Create it.** Press Enter. The Create button names what it will do, such as "Create recipe-book on home-server". You hear "recipe-book created on home-server", and focus moves to recipe-book's row in the session list.
5. **Open it.** Press Enter on recipe-book. Focus goes to its prompt box, and you can send a message as before.

Clarity makes a new folder for the project in your projects folder. The project uses the first agent that server has.

**To choose more when you make a project,** such as which agent it uses, a GitHub repo to start from, or the folder's name, use the "Add Project" button in Settings, Projects instead.

### The model

Each agent can usually answer with more than one model. Some are faster, and some are more capable.

The model button is on the chat's action toolbar. Your screen reader reads it as "Select model, current:" followed by the model in use.

- **What's listed:** the models the agent itself offers on that server. Clarity asks each agent for its list, so the list stays up to date as the agent changes.
- **"Default (Claude Code chooses)":** leaves the choice to Claude Code. Once it has answered, Default names the model that's really answering, such as "Default, now Sonnet 5.5".
- **A model that's gone:** if the agent stops offering the model a project was saved with, the project starts on Default instead. Clarity tells you once, for example: "recipe-book was saved on" that model, "which Claude Code doesn't offer here now, so it is starting on Default. Choose a model to change it."

## The install folder

Everything Clarity needs is in one folder: C:\Clarity, unless you chose another. Inside it:

- **current:** the version in use. It's a link to one of the folders in `versions`, so switching versions is quick.
- **versions:** one folder per version. An update keeps the one before, in case it's needed.
- **Projects:** your projects, one folder each. To keep them somewhere else, install with the `-ProjectsPath` option, in "Installer options" below.
- **logs:** the server's and the installer's logs. Updates keep them. [Troubleshooting](TROUBLESHOOTING.md) says which is which.
- **update:** the updater's working folder. You don't need to touch it.
- **.env:** this server's settings, as plain text. [Configuration](CONFIGURATION.md) lists them.

## Updating

There are two ways to update. Both restart the server. Running sessions pause briefly and pick up again, with their history, when it's back.

### From the app

1. **Find the server's row** in the session list, such as "Server home-server, connected, 2 sessions".
2. **Open its menu.** Press Shift+F10 or the Menu key.
3. **Choose "Check for update".** You hear "Checking home-server for a new version." Then you hear either that it "is up to date", with its version, or that it "can update from" one version "to" the next.
4. **If there's an update,** open the menu again. It now has Update in place of "Check for update".

The menu has these update items:

- **Update:** updates Clarity. Only there when an update has been found.
- **Update with agents:** updates Clarity and the agents. Only there when an update has been found.
- **Update agents:** updates only the agents, and leaves Clarity as it is. It's there whether or not an update was found.

There's no second question: choosing one starts it. You hear what's about to happen, for example "Updating home-server to" the new version, then "The server will restart, and running sessions will pick up again when it's back." When the server is back, you hear "home-server updated to" the new version.

### From PowerShell

Run the same install line you used to install. It finds Clarity in C:\Clarity.

1. **It says which version is installed, and where.**
2. **It lists what can be updated,** under "These can be updated:". That can be Clarity, your agents, Git and Node.js.
3. **It asks "Update all of these? Default is yes".** Press Enter to update them all. Or answer n to be asked about each one in turn.

If Clarity is in another folder, the install line doesn't find it. Run that folder's own installer instead, as in the command below.

To update Clarity without any questions, run:

```powershell
C:\Clarity\current\install.ps1 -Update
```

An update also repairs a broken install.

## Installer options

Most people never need these. They let you answer the installer's questions in advance, or change where things go.

To pass options to an install that's already there, run the installer from the install folder, as in the update command above.

On a computer where Clarity isn't installed yet, download the installer first, then run it with the options you want:

```powershell
irm https://electro-jam-instruments.github.io/Clarity/ClarityServer/stable/install.ps1 -OutFile install.ps1
.\install.ps1 -NoKokoro
```

If PowerShell refuses to run the file, run `powershell -ExecutionPolicy Bypass -File .\install.ps1` followed by the options.

### Where things go

- **-InstallPath, then a folder:** install in that folder, without asking.
- **-ProjectsPath, then a folder:** keep projects in that folder, instead of `Projects` in the install folder.
- **-Port, then a number:** the port the server uses. The default is 3001. The installer sets the HTTPS port to this number plus 400, so 3401.
- **-ServerName, then a name:** the name people see for this server. The default is the computer's name.

### Answering the questions in advance

- **-WithKokoro:** install the Kokoro voice, without asking.
- **-NoKokoro:** don't install the Kokoro voice, and don't ask.
- **-InstallAgents, then names:** on a new install, the agents to install, without asking about any others. The names are claude, codex, copilot and grok, separated by commas, or none.
- **-RootAgent, then a name:** on a new install, the agent that runs the Root Session, without asking. The name is claude, codex, copilot or grok, and it must be an agent the install will have.
- **-StartAtSignIn:** start Clarity when you sign in to Windows. On an install that's already there, this only turns that on.
- **-Yes:** take every default without asking. Start at sign-in still stays off.

### Updating

- **-Update:** update Clarity, without questions.
- **-UpdateAgents:** with `-Update`, update the agents too.
- **-AgentsOnly:** update the agents, and leave Clarity as it is.
- **-InstallAgents, then names:** with `-Update` or `-AgentsOnly`, agents to add if they're missing, such as `codex-acp,gh`.
- **-Channel, then a name:** which releases to follow. stable is the default, with the releases for everyone. beta and alpha are the test channels. beta has the newest releases being tried out. alpha has test builds.

### Other options

- **-Service:** run Clarity as a Windows service, which starts with Windows, before anyone signs in. It needs an administrator terminal. See [Windows service setup](WINDOWS-SERVICE-SETUP.md).
- **-PrintLink:** print the first pairing link, instead of opening it in the browser. Useful when nobody is at home-server's screen.
- **-LogLevel debug:** show every step on screen, including other installers' output, instead of one line per stage.

To run several Clarity servers on one computer, such as a test server beside your everyday one, see [Several servers](SEVERAL-SERVERS.md). It uses the `-Role` and `-Port` options.

## Removing Clarity

There's no uninstaller yet, so removing Clarity is done by hand. An uninstall option is planned, as [issue 12](https://github.com/Electro-Jam-Instruments/Clarity/issues/12). Do the steps that apply to you, in this order:

1. **If you installed it as a service:** open an administrator terminal in the install folder. Run `.\ClarityServer.exe stop`, then `.\ClarityServer.exe uninstall`.
2. **If it starts when you sign in:** open Task Scheduler and delete the task "Clarity (Clarity)". The part in brackets is the install folder's name, so an install in C:\Clarity-dev has the task "Clarity (Clarity-dev)".
3. **Otherwise,** stop Clarity, or just restart the computer.
4. **Keep your projects:** if you want them, move them out of the `Projects` folder first.
5. **Delete the install folder,** such as C:\Clarity.
6. **Tidy up the leftovers, if you want:**
   - The `.clarity-server` folder in your Windows user folder. It holds the server's identity and its paired devices.
   - `C:\ProgramData\Clarity`.
   - The Windows firewall rule "Clarity server 3001", if you added it to use Clarity from another computer.
