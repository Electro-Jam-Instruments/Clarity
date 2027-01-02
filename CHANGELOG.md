# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.9.26] - 2027-01-01

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Added
- **The server's log says why each page loaded.** The browser threw it away, Clarity was updated, it was reloaded, or it was a plain load. Nothing is said or shown. (Issue #202.)

### Changed
- **The row of a message between agents says who, to whom, and what was said.** For example: "night-runner to recipe-book: The tests are ready. Two of them were slow." It no longer starts with "A2A" or "Program", and it shows up to two lines. A program can give the name of the one it writes to. (Issue #207.)
- **Installing and updating are about 20 seconds faster.** Unpacking the package took 25 seconds, and now takes about 4. (Issue #209.)

### Fixed
- **After a server restart, messages between agents stay one collapsed row.** A page that was open could show them as plain messages until you reloaded it. (Issue #208.)
- **Add project opens right after you made a project.** Now and then it said that no server is connected. (Issue #210.)

### Known issues
- A page with many sessions still loads slowly, though sooner than before. (Issue #130.)
- When an OpenAI key is set on the computer, starting a Codex session uses it and replaces the saved ChatGPT sign-in. (Issue #123.)
- When a server restarts in the middle of a reply, the reply is lost and nothing says so. (Issue #127.)
- After a server crashes, a project can say it runs elsewhere when nothing runs it. (Issue #199.)

## [0.9.25] - 2026-12-30

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Added
- **Messages between agents stay silent.** A program can say that a message is from an agent. Its answer isn't read out or put in the prompt box, and the session isn't marked unread. Both stay in the conversation, and a failure is still told. (Issue #168.)
- **A message between agents and its answer are one collapsed row.** It says who wrote to whom and what about, such as "A2A, night-runner to recipe-book: the tests are ready". Press Enter to open it and Enter to close it. The agent that gets the message is told that it isn't from you. (Issue #148.)

### Known issues
- A page with many sessions still loads slowly, though sooner than before. (Issue #130.)
- When an OpenAI key is set on the computer, starting a Codex session uses it and replaces the saved ChatGPT sign-in. (Issue #123.)
- When a server restarts in the middle of a reply, the reply is lost and nothing says so. (Issue #127.)
- After a server crashes, a project can say it runs elsewhere when nothing runs it. (Issue #199.)

## [0.9.24] - 2026-12-30

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Added
- **You can pin sessions to the top of the session list.** Choose Pin in a session's menu, and Up or Down under Move to change the order. A pinned session stays in its place whether it's running, stopped or offline, shows a pin at the end of its row, and says "pinned". Pins are kept in this browser. (Issue #169.)

### Changed
- **"Group with" is now "To group", under Move in a session's menu.** "Remove from" a group is there too. (Issue #169.)
- **You no longer hear a line each time a program or an agent acts on a session,** such as "home-server: night-runner typed into recipe-book." To hear them, turn on "Say when a program or agent acts on a session" in Settings, Accessibility. A project deleted with its folder, and changes to who can use a server, are always said. (Issue #181.)

### Fixed
- **Less to load on a page with many sessions.** Each finished reply was sent with its words twice. A program that listens for messages reads the words in `content`, as before. (Issues #130 and #72.)
- **"Completed" always comes before "sent" when a message was queued.** Both come at the same moment, and "sent" was often said first. (Issue #131.)
- **An archived project is said by its name.** When a program archived a project, its internal id was said in place of its name. If a project has no name, you hear "a project". (Issue #132.)
- **The token count includes a Codex session whose project folder was moved.** Its main session was left out. (Issue #180.)
- **The session list stays still while Clarity reconnects.** When a connection dropped and came back, running sessions moved down to their server and up again, one by one, and a screen reader lost its place. Each row now stays where it was until its server has answered. A reply cut off by the drop no longer counts as a new one. (Issue #170.)
- **The background voice reads again after the page has reloaded itself,** as it does after an update. The first key or click in the page brings it back; before, it stayed silent. (Issue #183.)

### Known issues
- A page with many sessions still loads slowly, though sooner than before. (Issue #130.)
- When an OpenAI key is set on the computer, starting a Codex session uses it and replaces the saved ChatGPT sign-in. (Issue #123.)
- When a server restarts in the middle of a reply, the reply is lost and nothing says so. (Issue #127.)

## [0.9.23] - 2026-12-29

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Added
- **A program can tell whether a Claude Code answer may not be the last.** The end of each turn says how many background tasks still run, and whether Claude Code started the turn by itself. (Issue #167.)
- **A program can ask how many tokens a project used between two times,** for each model and effort, with sub-agents apart. (Issue #171.)

### Changed
- **You hear when a Claude Code answer may not be the last:** "Answered, 2 still running" in place of "Completed", while work it started still runs in the background. (Issue #167.)
- **The session status says the effort you chose:** "Fable 5.2 at high, 1M context". On Default it says the model alone, as before. The space over and under the status and buttons is now equal. (Issue #165.)
- **An answer is in the message list once, with every agent.** The row that ended each turn repeated it word for word. That row now appears only when it says something else, such as "Stopped". You still hear "Completed", and the answer still goes into the prompt box. (Issue #42.)
- **Sessions are ready sooner on a slow connection:** what the server sends is now compressed. In a test with 8 running sessions, all were ready in 5.6 seconds instead of 8.6. (Issue #130.)

### Fixed
- **Going back to Default effort keeps a Claude Code session running,** with its messages and its background work. It used to end the session. (Issue #164.)
- **An answer is copied into the prompt box once.** One with a "Summary" heading, or one that read as a question, could be copied twice. (Issue #42.)

### Known issues
- A page with many sessions still loads slowly, though sooner than before. (Issue #130.)
- With a message queued during a Claude Code reply, "Completed" and "sent" are heard in a varying order. (Issue #131.)
- When an OpenAI key is set on the computer, starting a Codex session uses it and replaces the saved ChatGPT sign-in. (Issue #123.)
- When a server restarts in the middle of a reply, the reply is lost and nothing says so. (Issue #127.)

## [0.9.22] - 2026-12-26

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Added
- **Alt text sent with a picture:** a program that sends a picture can send `alt` with it, in its own words. It is used in place of an automatic description. (Issue #152.)

### Fixed
- **A session whose project was archived or removed leaves the open sessions list.** It stayed there, saying "Connecting". (Issue #158.)
- **"Compacting" goes when Claude Code has finished compacting,** and the session says "Working" again. It stayed until the whole turn ended. (Issue #151.)
- **Sessions come back at once after the computer has slept.** Their old connections still looked connected, and it could take up to 45 seconds to notice. (Issue #130.)

### Known issues
- A page with many sessions loads slowly: about half a second for each session. (Issue #130.)
- With a message queued during a Claude Code reply, "Completed" and "sent" are heard in a varying order. (Issue #131.)
- When an OpenAI key is set on the computer, starting a Codex session uses it and replaces the saved ChatGPT sign-in. (Issue #123.)
- When a server restarts in the middle of a reply, the reply is lost and nothing says so. (Issue #127.)

## [0.9.21] - 2026-12-26

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Changed
- **A sub-agent's own tasks are read and shown only while "Show sub agent" and "Show tool calls" are both on.** Its steps, such as "2 of 5", were read whatever the buttons said. With only "Show sub agent" on, you hear each one start and finish. A sub-agent's task list no longer takes the place of the agent's own. (Issue #157.)

### Fixed
- **A session no longer stays on "Connecting"** when the connection drops while the page is loading its sessions: each one that was still waiting is asked for when the server is back. (Issue #154.)

### Known issues
- After a reload on a slow link, sessions load more slowly than in 0.9.18. (Issue #130.)
- With a message queued during a Claude Code reply, "Completed" and "sent" are heard in a varying order. (Issue #131.)
- When Claude Code compacts by itself during a turn, the session goes on saying "Compacting" until the turn ends. (Issue #151.)

## [0.9.20] - 2026-12-25

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Added
- **Pictures in a conversation:** a picture you add, one another program sends, and one an agent's reply names in the project folder now show in the conversation, and still do after a reload. The message says each picture's name. "Show image" in the message menu opens it large, where you can save it. (Issue #139.)
- **Links and pictures inside a message:** press Enter to go into a message, then Tab to each link and picture. Enter opens it. A picture has its own menu, with "Show image" and "Save picture". (Issue #139.)
- **Pictures for other programs:** a message carries the address of each of its pictures, so a program that follows a session can fetch them. `images` replaces `image_count`. (Issue #139.)
- **Alt text for pictures that have none:** the agent in the conversation writes a short description, on a low-cost model of its own when it has one. It ends in "(automatic description)" and arrives without being announced. Off unless `CLARITY_DESCRIBE_PICTURES=1`. (Issue #140.)

### Changed
- **The prompt box takes the room while you write in it:** in a short window it grows with your text, and goes back to its normal size when focus is anywhere else, so the messages get the room. (Issue #149.)
- **The session status is two short lines beside the buttons,** or one line above them when there is no room for both. (Issue #147.)

### Fixed
- **Send and Stop stay in view in a small window,** down to 502 by 360 or 360 by 502 effective pixels. (Issue #149.)
- **An update no longer leaves the server stopped** when one of its Windows service settings can't be changed: the update goes on, and its log has a warning. The updater that comes with 0.9.19 still has the fault, so update from it with this version's updater.

### Known issues
- After a reload on a slow link, sessions load more slowly than in 0.9.18. (Issue #130.)
- With a message queued during a Claude Code reply, "Completed" and "sent" are heard in a varying order. (Issue #131.)
- When Claude Code compacts by itself during a turn, the session goes on saying "Compacting" until the turn ends. (Issue #151.)

## [0.9.19] - 2026-12-23

This alpha is for testing only. Nothing prompts a regular install to update to it.

### Changed
- **Every agent is a plugin, on one session path:** Claude Code, Codex, Copilot and Grok now start, stream, resume and stop through the same code. Claude Code is heard the same as every other agent. The old Claude-only socket calls (`start-session`, `send-input` and the rest of the default namespace) are gone: programs that drive Clarity use the `unified:` calls for every agent. See the Headless API page.
- **Groups inside groups:** a project in a group can lead a group of its own, and a lead can join another group. The inner group sits inside its lead's, one level deeper, and each lead's count covers everyone below it. In Group with, a project that leads a group is a split item: choose its name to join it, or open its "Sub projects" arrow for the projects inside. After a move, focus stays on the project you moved, and its new group opens. (Issues #111, #124, #126, #128.)
- **Pages say which program acted:** a program that drives Clarity can give its name, and pages then say, for example, "home-server: night-runner stopped recipe-site." The words "with no key" are gone. (Issue #117.)

### Added
- **Quiet sessions stop by themselves:** a project's `stop_after_idle_minutes`, or a server default, stops a session that has been quiet that long, never during a turn, a sub-agent or a background command. The next message to it starts it again with its conversation. Off unless set. (Issue #108.)
- **Whether the memory came back:** a start says `memory: resumed`, `fresh` or `attached`, with the agent's own conversation id. (Issue #107.)
- **A ready project in one call:** creating a project takes its effort, its group, its idle time, and settings copied from another project, all checked before anything is made. (Issue #109.)
- **Archive and bring back:** a project can be put away and brought back later with its conversation. (Issue #110.)
- **Every agent message says which session and project it belongs to,** so one connection can follow many sessions. (Issue #104.)

### Fixed
- **A missing agent program no longer stops the whole server:** that one start is refused with "The agent program was not found". (Issue #121.)
- **A project with an empty folder keeps its conversation** after its session stops. (Issue #120.)
- **Changing a project's agent ends the old agent's session,** Claude Code included. (Issue #103.)

### Known issues
- After a reload on a slow link, sessions load more slowly than in 0.9.18. (Issue #130.)
- With a message queued during a Claude Code reply, "Completed" and "sent" are heard in a varying order. (Issue #131.)

## [0.9.18] - 2026-12-21

### Changed
- **Example names in tests and comments:** project names used as examples are now made-up names, and the private-details check lets only approved example names stand for a project, agent or command.

## [0.9.17] - 2026-12-20

### Changed
- **Example names in the settings help:** the examples for a project's Copilot agent and launch command now use made-up names.

## [0.9.16] - 2026-12-20

### Added
- **Unlocked servers link, and keep each other's addresses up to date:** since 0.8.22, unlocked servers shared nothing, so a server set up later was known to the others only by the one address someone typed. When that address stopped working (Tailscale down at the Windows sign-in screen, say), no page could reach it, though it answered at its office address. Now, adding an unlocked server on another (Settings, Servers, Add server) also asks it to link, and its pages show a link request to approve. Linked servers tell each other their own addresses, and pass on the addresses they hold for the servers they list, which are kept only where they answer as that same server. So the page has other addresses to try when one stops working. Nothing links by itself, sharing never adds a server or brings back a removed one, and locked groups are unchanged. To link servers already in each other's list, add the server again. (Issue #64.)

### Changed
- **A pairing, join or link request opens with focus on Deny:** it opened on the request's text. The screen reader still reads the title and the text as it opens, then Deny, and a stray Enter can only deny.

## [0.9.15] - 2026-12-18

### Changed
- **Clarity's service starts after Windows has settled:** a computer could start without Clarity, because Windows gave up waiting for its service while it was still starting everything else. The service is now set to delayed automatic start: a new one when it is set up, and an existing one when Clarity is updated. An update without the right to change the service (Clarity's own update button usually doesn't have it) leaves it as it is and says so, with the command to run in an administrator terminal.

## [0.9.14] - 2026-12-17

### Fixed
- **A locked settings file stays locked:** when Clarity changed a setting in its `.env`, the file lost its own permissions and took the folder's, so a `.env` locked to one account (it can hold sign-in tokens) became readable by any account. Clarity now changes the file in place, and its permissions stay as they were.

### Changed
- **When the installer can't find Clarity:** it now says where it looked, and how to point it at another folder: "No Clarity install at C:\Clarity. If yours is elsewhere, run again with -InstallPath <folder>."

## [0.9.13] - 2026-12-17

### Fixed
- **-Update asks nothing:** on an install that stopped partway, -Update now finishes it without asking anything: the installer's defaults, and no new agents.

## [0.9.12] - 2026-12-17

### Fixed
- **An install that stopped partway can be finished:** an install that stopped before it was set up (as npm's refusal left some on work computers) couldn't be updated ("has no .env - refusing to switch"), and running the installer again tried to update it and failed the same way. Now the installer, with or without -Update, installs it again where it is, and keeps its projects.
- **Updating more than one agent at a time:** picking two or more agents to update left all of them "not asked for". Each one picked is updated now.

## [0.9.11] - 2026-12-16

### Fixed
- **Install and update work on work computers:** Clarity's download now carries everything its server needs, so installing or updating Clarity no longer downloads packages with npm. On a work computer, npm can be set up to use the company's own package server, which refused the download ("npm error E401"), so the install or update stopped. An install left without its packages that way couldn't start ("Cannot find package 'dotenv'"); updating it fixes it.
- **Updating GitHub Copilot CLI and Codex:** on a computer where npm prints warnings, updating them failed with "Illegal characters in path". It works now.

### Changed
- **One step fewer:** the installer no longer says "Installing packages.", and installs and updates are quicker.

## [0.9.10] - 2026-12-15

### Fixed
- **You can always back out of a sign-in:** an agent's sign-in now opens in its own window. Finish it there, or skip it by closing that window or pressing Escape in the installer. Before, the sign-in ran in the installer's window, and backing out of it left the installer stuck, with Ctrl+C not getting you out.
- **No means no:** a sign-in you skip isn't offered again.

## [0.9.9] - 2026-12-15

### Fixed
- **Starting Clarity gives you your window back:** Clarity now starts in the background. When it is up, it says its address and how to stop it, and your window is yours again. Before, the window sat on "Clarity is running" until you pressed Ctrl+C.

### Added
- **Start and stop from the top of the install:** `start-clarity.bat` and `stop-clarity.bat` are in the install folder itself, so you don't need to go into `current`. An update keeps them.

## [0.9.8] - 2026-12-15

### Fixed
- **Clarity opens only when its Root Session can answer:** a new install checks that the Root Session's agent is installed and signed in before it opens the page. If it isn't signed in, the installer offers the sign-in again. If it still can't be used, the installer says what to do instead of opening a page that can't answer.

### Changed
- **Easier to hear:** "Installing now. This can take a few minutes." and "I'll be back when it's done." are now two lines.

## [0.9.7] - 2026-12-15

### Fixed
- **The one-line install works on a new Windows computer:** it no longer stops at "Installing packages" when PowerShell scripts are turned off, as they are on a new computer.
- **A failed install keeps its window open:** run with `irm ... | iex`, the installer no longer closes your PowerShell window, so you can read what went wrong. Your window's own settings are left as they were.
- **Node.js:** when winget can't install Node.js, the installer says so and why, instead of asking you to reopen PowerShell.

### Changed
- **Only the agents you pick:** each agent question now defaults to no. If you pick none, the installer says so and asks again, because Clarity needs at least one.
- **A finished install says so:** the last line is a success line.

## [0.9.5] - 2026-12-14

The first public release of Clarity: an accessible front end for the AI coding agents Claude Code, Codex, GitHub Copilot CLI and Grok. Clarity runs on Windows.

### What's in it
- **A chat app for your agents:** every session is a chat, grouped by project. Read back through it, follow it live, and reply.
- **Built for the keyboard and screen readers:** arrow keys through sessions and messages, replies read as they arrive and then "Completed", and every shortcut listed in one place.
- **Colours and text to suit you:** light and dark themes with three contrast levels, a High Contrast theme, low-light themes, readable fonts and text size from 90% to 150%.
- **A voice of its own:** the optional Kokoro voice says when a background session finishes or runs into a problem.
- **Locked by default:** a new install reaches only its own computer. Other browsers pair with a one-time link, and Settings lists and removes them.
- **From any computer:** open your sessions from a laptop or another computer, and join several Clarity servers into a group so one pairing works on all of them.
- **Sessions that control other sessions:** when you turn it on, a session can start, stop, restart or message another.
- **An installer and updater:** one line in PowerShell installs Clarity, with or without a Windows service, on the port you choose. Updates keep your projects, sessions and voice.
