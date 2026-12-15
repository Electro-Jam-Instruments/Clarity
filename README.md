# Clarity: an accessible front end for AI coding agents

Clarity is an accessible interface for AI coding agents: Claude Code, Codex, GitHub Copilot CLI and Grok. It's built for great keyboarding, screen reading, colour contrast and font choice.

I built it for the way I work: with the keyboard and a screen reader, along with larger fonts and zoomed-in views. It's designed to be accessible to as many people as possible. It's open source under the MIT licence, so anyone can fix and improve it as we go.

Install site: [Clarity's install site](https://electro-jam-instruments.github.io/Clarity/)

## A chat app for your coding agents

Every session is a chat, grouped by project. Select one to read back through it, then type to reply, just like any chat app. Pick a project, pick a session, review, reply.

- **Your agents, on your computer:** the agents run on your own machine. Clarity is the page you talk to them through.
- **Review before you reply:** read back through everything the agent did, message by message.
- **Follow along live:** hear progress as the agent works, and when it's done.
- **From any computer:** open your sessions from a laptop or another computer, with all of them in one list.

Clarity in the dark theme:

![Clarity in the dark theme. On the left, the session list: Recipe Site under Active sessions, and Garden Planner, Photo Organizer and Budget Tracker under the server named workstation. On the right, the prompt "Add a shopping list page that groups the ingredients by aisle", Claude's reply listing ingredients by aisle, and the turn's Completed card. At the bottom, the prompt box, the Ready status and the send button.](docs/images/main-dark.png)

And in the light theme:

![The same chat in the light theme: a light grey session list, the prompt in a pale blue card, the reply on white and the Completed card in lilac.](docs/images/main-light.png)

## Built for access

- **Move through everything with the arrow keys:**
  - Up and Down move through sessions and messages.
  - Right arrow opens a long message, so all of it shows. Left arrow closes it.
  - Enter goes inside a message, to read its text and follow its links. Escape comes back out.
- **Colours to suit you:** light or dark, with a High, Medium or Soft contrast level.
- **Themes:** including a black, white and gold High Contrast theme, and low-light themes for dim rooms. One of them, Ember, has no blue light.
- **Text you can read:** fonts including Atkinson Hyperlegible, and text size from 90% to 150%. Messages can have a size of their own.
- **Zoom in as far as you need:** when the page gets narrow, the chat takes the whole width. The session list opens over it when you go to the list, and closes when you open a session.
- **A voice of its own:** Clarity speaks up when a session running in the background finishes or runs into a problem, so you don't have to keep checking.
- **Works with your screen reader:** your screen reader reads each reply as it comes in, then "Completed".

High Contrast: black, white and gold.

![The same chat in the High Contrast theme: black background, white text and outlines, with the prompt and the send button in gold.](docs/images/high-contrast.png)

Ember, a low-light theme with no blue light, at 130% text size.

![The same chat in the Ember theme: warm near-black with copper accents, and all the text larger.](docs/images/ember-large-text.png)

Zooming in to 250% and back out. Escape opens the session list over the chat, the arrow keys move through it, and Enter opens a session and closes the list.

![An animation with a caption under each step. At 100% zoom the session list sits beside the chat. The page zooms in step by step to 250%, where the chat fills the width and the list hides. Escape opens the list over the chat. Down arrow moves to Garden Planner; Enter opens it and the list closes. Escape opens the list again, Up arrow goes back to Recipe Site, and Enter opens it. Then the page zooms back out to 100%, with the list beside the chat again.](docs/images/zoom.gif)

Settings, Appearance: light or dark, contrast, theme, font, text sizes, line width and the focus outline.

![The Appearance tab of Settings, with drop-downs for light or dark, contrast, theme, font, text size, message and prompt text size, line width and focus outline, and a switch for the Active sessions heading.](docs/images/settings-appearance.png)

## Getting started

Clarity runs on Windows for now. The installer sets up anything else it needs.

1. **Install.** On your computer, open PowerShell and run this line:

   ```powershell
   irm https://electro-jam-instruments.github.io/Clarity/ClarityServer/stable/install.ps1 | iex
   ```

   The installer asks its questions first: where to install, which agents, which agent runs the Root Session, the Kokoro voice, and whether to start Clarity when you sign in. Then it installs on its own. It offers to sign you in to each agent, and opens Clarity in your browser, paired and ready to use.
2. **Start a chat.** The Root Session is ready for you. Open it from the session list with Enter, type your message, and press Ctrl+Enter to send.
3. **Add a project.** Choose "Add project" above the session list, give it a name, and press Enter.

[Getting started](docs/GETTING-STARTED.md) has each step, and what you hear.

## Next steps

- [Using Clarity](docs/USING-CLARITY.md): the session list, a chat, what is spoken, and every keyboard shortcut.
- [Using Clarity from another computer](docs/USING-FROM-ANOTHER-COMPUTER.md): letting other devices reach it, the firewall, pairing a laptop, and bookmarking it.
- [Running sessions across several computers](docs/SEVERAL-SERVERS.md): groups, and several Clarity servers.
- [Locking down the connection](docs/HOW-ACCESS-WORKS.md): locked and unlocked servers, pairing, and who can reach Clarity.
- [All documentation](docs/README.md), including [Troubleshooting](docs/TROUBLESHOOTING.md).

## What the agents can do

Agents run with full access and don't ask before acting. An agent can do anything the Windows account running Clarity can do:

- Read, change and delete any file that account can reach, not just the project's folder.
- Run any command or program.
- Use the network, and anything that account is signed in to, such as Git, GitHub or cloud accounts.

Today, only Claude Code projects can be restricted: set `skip_permissions` to false for that project in `projects.json`.

An installed server is locked: every device needs pairing. See [Locking down the connection](docs/HOW-ACCESS-WORKS.md), and read the [security policy](.github/SECURITY.md) before opening Clarity to a network.

## Licence

- Clarity is under the [MIT License](LICENSE). Copyright (c) 2025-2026 Electro Jam Instruments.
- Every build lists the packages Clarity uses, with their licences, in THIRD-PARTY-NOTICES.txt. The same list is in Settings, About.
- soundtouchjs, which changes the speed of Clarity's voice, is under the LGPL-2.1 licence. It ships as its own file, `vendor/soundtouchjs/soundtouch.js`, beside its licence, so you can replace it with your own build.
- The Kokoro voice is an optional add-on, downloaded separately. It includes eSpeak NG, which is GPL-3 code, so it is not part of the main app. Without it, Clarity speaks with the Windows voice.
- The agents are other companies' software, used under their own terms. Clarity bundles none of them.

Clarity is not affiliated with or endorsed by Anthropic, OpenAI, GitHub, Microsoft or xAI. All trademarks belong to their owners.

## Contributing and security

- [Contributing guide](.github/CONTRIBUTING.md): how to build Clarity from source, test it and send a change.
- [Code of conduct](.github/CODE_OF_CONDUCT.md).
- [Security policy](.github/SECURITY.md): the security model, and how to report a problem privately.
