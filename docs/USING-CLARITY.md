# Using Clarity

Every session in Clarity is a chat with one agent, about one project. This guide walks through the page: the session list, a chat, what you hear and when, voices, Settings, and every keyboard shortcut.

The examples use made-up names: the server is home-server, with two sessions, recipe-book (using Claude Code) and photo-sorter (using Codex). Use your own.

## Your first walkthrough

If you're new to Clarity, this tour takes you from opening it to a first conversation and back, one step at a time. Each step says what to do, and what you hear or where focus lands. The rest of this guide has the details.

1. **Open Clarity.** The installer opens it for you, already paired. It opens on the Root Session.
2. **Meet the Root Session.** It's your session to start with. Its agent works in your projects folder, and can do work for you at any time as you get started. It runs the agent chosen when you installed Clarity. You can change that later with Change agent.
3. **Go to the session list.** Press Escape. Focus moves to the Root Session's row.
4. **Open it.** Press Enter. Focus goes to its prompt box.
5. **Type a message.** Type what you'd like the agent to do. Enter on its own starts a new paragraph.
6. **Send it.** Press Ctrl+Enter. The box empties, and focus stays in it.
7. **Let it work.** The first message starts the agent, which can take a moment. Your screen reader reads its progress as it goes.
8. **Hear the reply.** When the agent is done, your screen reader reads its whole final message, then "Completed".
9. **Read the reply in the prompt box.** The agent's final message is also copied into the prompt box, where you already are. Read it there with your screen reader's usual reading keys. Having it there helps you write your reply: all of its context is right beside you as you type.
10. **Keep working with the agent.** Type your next message and press Ctrl+Enter. Each reply comes back the same way.
11. **Add a project of your own.** When you're ready, press Escape to go back to the session list, then Shift+Tab. Focus moves to "Add project", in the toolbar above the list. Press Enter.
12. **Name your project.** Type a name, such as recipe-book, and press Enter. You hear "recipe-book created on home-server", and focus moves to recipe-book's row. Open it with Enter, and work with it the same way.

That's the whole loop: send a message, hear the reply, and keep going. To get back to the session list, press Escape; [Getting back with Escape](#getting-back-with-escape) has what Escape does from everywhere else.

## The page

The page has two parts: the session list on the left, and the chat on the right.

### In the session list

- **Up and Down arrows** move through the list.
- **Right arrow** on a server opens it, to show its sessions. **Left arrow** closes it again.
- **Enter** on a session opens it with focus in the prompt box, ready to type.
- **Space or Right arrow** on a session opens it with focus on its latest message, ready to read.
- **Shift+F10 or the Menu key** opens the row's menu, with more options for that server or session.
- **Shift+Tab** goes to the toolbar above the list, with Add project, Stop speaking and Open settings.

### In the chat

You're usually in the prompt box. From there:

- **Up arrow** goes into the messages. **Down arrow** from the last message brings you back to the prompt box.
- **Tab** goes to the session status, which reads you the session's state, its agent and model, and more.
- **Tab** again goes to the action toolbar. Its buttons change the model and effort, and turn things like sub-agent messages on or off.
- **Escape** goes back to the session list.
- **Left arrow** also goes back to the session list, from the very start of the prompt box, or from a message in the list.

### Getting back with Escape

Escape is the way back. When something is open on top, such as a menu, a dialog or Settings, Escape closes just that. Press it again to go on to the session list.

- **Anywhere in the chat,** such as the prompt box, the messages or the toolbar: focus goes to the session list, on the row of the session you have open. What you'd typed stays in the box.
- **Inside a message,** after pressing Enter on it: focus steps back out to that message.
- **In a menu or a dialog:** it closes, and focus goes back to where you opened it. In a pairing or join request, Escape denies it.
- **In the search:** the search clears.

## The session list

### What's in it

The session list has a row for each of your servers, with its sessions under it. Sessions that are running move up to the top of the list, so the ones in use are easy to reach.

Say you have one server, home-server, with two projects, recipe-book and photo-sorter.

When nothing is running, the list has three rows:

- "Server home-server, connected, 2 sessions"
- "photo-sorter", under the server
- "recipe-book", under the server

When recipe-book is running, it moves to the top, and its row starts with its state:

- "Ready, recipe-book"
- "Server home-server, connected, 1 session"
- "photo-sorter", under the server

When it stops, it goes back under its server.

Sessions under a server stay in the order they were added.

A server that's off, or that you can't reach, moves to the bottom of the list.

In Settings, on the Appearance tab, "Show the Active sessions heading" puts the running sessions under a heading of their own, and "Order of running sessions" sets their order.

### Session states

A session that isn't running says just its name, such as "photo-sorter". You don't need to start it: sending it a message starts it.

A running session's row starts with one of these:

- **Working:** the agent is busy on your last message.
- **Ready:** the agent has finished and is waiting for you.
- **Unread:** the agent has replied since you last looked.
- **Compacting:** the agent is shortening its own memory of the conversation, so it can carry on. This takes a moment.
- **"Connecting", or "Connecting, getting messages":** the page is still loading the session.
- **"Disconnected, session running":** you disconnected this page from it, but it keeps running on the server. Reconnect from its menu.
- **Error,** followed by the reason.
- **Offline:** the session's server can't be reached.
- **"In use on production, port 3001":** another Clarity server on this same computer is running this project. See [Several servers](SEVERAL-SERVERS.md).

When an agent has helpers working for it, called sub-agents, the row adds how many, such as "1 sub-agent running".

### Moving around

Beyond the Up and Down arrows:

- **Page Down and Page Up** jump from one server's row to the next.
- **Ctrl+Down and Ctrl+Up** jump straight to the next or previous session with an unread reply, so you can catch up without hunting.
- **Typing any letter or number** opens the search, with that character already in it. For example, typing p finds photo-sorter.

### Pinned sessions

The sessions you use most can stay at the top of the list, in the order you choose. A pinned session stays in its place whether it's running, stopped or offline, and a new reply doesn't move it.

- **To pin a session:** open its menu and choose Pin. It goes after the ones you pinned before, and you hear "recipe-book pinned". Its row says so too, such as "Ready, recipe-book, pinned", and shows a pin at the end.
- **To change the order:** open a pinned session's menu, then Move, and choose Up or Down. You hear its new place, such as "recipe-book moved up, 1 of 3".
- **To unpin it:** open its menu and choose Unpin. It goes back to where it would be without the pin.

Pins are kept in this browser, so each browser has its own.

### Groups of sessions

If you often use several sessions together, you can group them, so they start, stop and are read as one.

- **To group sessions:** open a session's menu, then Move, and choose "To group". It lists the other sessions on the same server. Choose the one that should lead the group.
- **To take a session out:** open its menu, then Move, and choose "Remove from" the group, such as "Remove from recipe-book group".
- **To pin a group,** pin its lead. If you pin another session of the group, only that one goes to the top. It still belongs to the group and counts in it.
- **The lead speaks for the group.** Its row says the group's state, such as "Ready, recipe-book group, 4 of 4 running, 1 unread in group".
- **The lead's menu** has "Start all", "Restart all" and "Stop all".
- **Right arrow** on the lead opens the group, to show its sessions. **Left arrow** closes it again.

Servers can be grouped too, when you use Clarity on more than one computer. To see how server groups work, look at [Several servers](SEVERAL-SERVERS.md).

### Menus

Every row has a menu. To open it, press Shift+F10 or the Menu key, or right-click. What's in it depends on what the row is and what state it's in.

- **A session's menu** is where you start, stop and restart a session, and change its voice settings.
- **Resume** starts a session that isn't running, and carries on the last conversation, so the agent has all its context.
- **New** starts a session that isn't running, fresh, with none of that context.
- **"Resume, restart"** stops a running session and starts it again, carrying on the conversation.
- **"Restart, new"** stops a running session and starts it again, fresh.
- **Remove** takes the session off the list. Its files stay.
- **Delete** removes the session and its files.
- **A server's menu** is where you add a project, connect or disconnect, pair this browser, and update the server. Updating is described in [Getting started](GETTING-STARTED.md).

## A chat

### Sending

- **Ctrl+Enter** sends your message. The Send button does the same.
- **Enter** starts a new paragraph, so a long message is easy to write.
- **Shift+Enter** starts a new line.
- **If the agent is still working,** your message waits its turn, and is sent when the agent is ready. Nothing the agent is doing is cancelled.
- **Ctrl+Shift+Enter** stops the agent. The Stop button does the same. You hear "Stopped". The session stays open, so you can carry on with a new message.

### The session status

The session status sits below the prompt box. Press Tab from the prompt box to reach it. You hear "Session status", then:

- the session's state, such as Ready or Working
- its name
- any sub-agents running
- the agent and the model, with its effort if you chose one
- how full the agent's memory of the conversation, its context, is
- when it last changed

**Ctrl+Alt+I** reads the session status from anywhere, without moving focus.

### The action toolbar

The action toolbar comes after the session status. Press Tab from the session status to reach it, then use Left and Right arrows to move between its buttons.

- **Send** sends what's in the prompt box.
- **Stop** stops the agent's current turn.
- **Show sub agent** shows the messages from the agent's sub-agents. They're shown at first. This applies to this session only.
- **Show tool calls** shows the commands the agent runs and the files it changes. They're hidden at first. This applies to this session only.
- **Show thinking** shows the agent's thinking as it works. It's shown at first. When it's hidden, it isn't read aloud either. This applies to this session only.
- **Model** is read as "Select model, current:" and the model. It lists the models the agent offers on this server. A new model goes to the running session when the agent can take it there. Otherwise the session restarts with it.
- **Change agent,** inside the Model menu, switches this session to another agent. This also restarts the session.
- **Effort** sets how hard the model thinks before answering: Default, Low, Medium, High, Xhigh, Max and Ultracode, where the model supports them. Like the model, a new effort goes to the running session when the agent can take it there, and otherwise the session restarts with it.

The show buttons change their name to say what they'll do next. When thinking is shown, the button says "Hide thinking".

### Reading the messages

The messages are a list, one item per message.

- **Up and Down arrows** move between messages. Down on the last one takes you to the prompt box.
- **Right arrow** opens a long message, so all of it shows rather than its first line.
- **Left arrow** closes it again.
- **Space** opens or closes it.
- **Enter** goes inside a message, and your screen reader switches to its reading mode, such as browse or virtual mode. You can then read the message line by line with your screen reader's usual keys, and follow its links.
- **Escape** brings you back out to the message.
- **Enter on a message between agents** opens it, with its answer inside, and closes it again. Such a message is one closed item that says who wrote to whom, and the first line or two of what was said. For example: "night-runner to recipe-book: the tests are ready". Its description says "Enter opens and closes it". To go inside one, press Ctrl+Enter.
- **Ctrl+C** copies the message.
- **Ctrl+V** puts the copied message in the prompt box, for example to quote it back to the agent.

### Older messages

A chat opens with its newest 50 messages, so it opens quickly. Older ones load 50 at a time, as you reach them:

- **Up arrow on the oldest message** loads the next 50, and you hear "Loading older messages".
- **Page Up** near the top loads them too.
- **Home** goes to the first message loaded so far. If there are older ones still to load, you hear "start of loaded messages, Up for older".
- **If they can't be loaded,** you hear "Could not load older messages".

## The background voice

Clarity has its own voice, for the sessions you're not working in. Its main job is to tell you when one of them finishes, runs into an error, or has other news you've chosen to hear. You can keep working in one chat, and still hear the moment another one is done.

- **When a session finishes,** the voice says the first sentence of the reply, then "Completed".

Each session has its own voice settings. To change them, choose Voice Settings from the session's menu, or go to Settings, Voice.

### Voice Output Mode

This decides when the voice speaks for the session:

- **Voice in Background** (the default): the voice speaks only while you're not working in the session.
- **Voice Always:** the voice also reads the session while you're working in it.
- **Silent:** "No voice output. Messages are only shown visually."

### Which voice

- **The Windows voice** is always there.
- **The Kokoro voice** sounds more natural. It's an optional download, because it includes code under the GPL-3 licence. The installer offers it; to add it later, use "Install the Kokoro voice" in Settings, Voice. The first time it speaks, it downloads a 90 MB speech model, so its first words take a while.
- **If a session is set to Kokoro on a server that doesn't have it,** Clarity uses the Windows voice and tells you once: "Speaking with the Windows voice: the Kokoro voice is not installed on this server. It can be downloaded in Settings, Voice."

To stop the Windows voice at once, press Ctrl+Alt+S. It doesn't stop the Kokoro voice yet.

## Screen reader support

In the chat you're working in, Clarity gives your screen reader what it needs as things happen. You hear messages as they arrive, and the other things you need to know as you work.

### What's shown is what's read

Your screen reader only hears what's shown in the chat. The show buttons on the action toolbar decide what that is:

- **Show tool calls** is off at first. While it's off, the commands the agent runs and the files it changes aren't shown, and aren't read.
- **Show thinking** is on at first. While it's off, the agent's thinking isn't shown, and isn't read.
- **Show sub agent** is on at first. While it's off, the sub-agents' messages aren't shown, and aren't read, including when they start and finish.

The agent's replies and errors are always shown, so they're always read.

### When an agent finishes, or something goes wrong

The agent's reply is read as it comes in, and when it's done you hear "Completed". If you stopped the agent, you hear "Stopped" instead.

A Claude Code agent can answer while work it started, such as a test run or a sub-agent, still runs. Then you hear "Answered, 2 still running" instead, with the number that still run. When a piece of that work ends, the agent can answer again.

If something goes wrong in the session, such as an error from the agent, you hear the error once, as it happens. The session's row in the list also starts with "Error", followed by the reason, so you can find it again later.

### Sub-agents

When the agent hands work to a sub-agent:

- **As one starts,** you hear its name, then "Running".
- **As one finishes,** you hear its description, then "finished:" or "failed:", and the first line of its result.

These are only said while "Show sub agent" is on.

### Progress

While an agent works, what you hear follows the session's show buttons:

- While "Show sub agent" is on, you hear its sub-agents starting.
- While "Show tool calls" is on, you hear its tool steps and, at the end of a turn, how many tool operations it did.
- While both are on, you also hear each sub-agent's own tasks, such as "2 of 5".
- You always hear the agent's own task list.

Turn a button off and those rows are hidden and not read, for that session only. Replies and errors are always read.

### Writing in the prompt box

The prompt box is built on Lexical, a text editor, in a version we've made accessible for Clarity. As you write, your screen reader hears what changes, not just the letters you type. For example:

- **Lists:** when a list starts or ends, and how deep an item is, such as "Level 2".
- **Quotes, headings and code blocks:** when one starts.
- **Links:** when a web address you've typed becomes a link.
- **Undo and Redo:** what was undone or redone, such as "Undone, restored a table and 2 lists".

You can also write with Markdown, and the box turns it into formatting as you type. For example, typing `**some words**` makes them bold, and starting a line with `- ` begins a list.

### The connection

If the connection to a server drops, your screen reader hears about it, for the chat you're working in:

- **If it drops while the agent is replying,** you hear "Lost home-server, reconnecting."
- **If it drops while the session is idle,** nothing is said, since nothing was missed.
- **When it's back,** you hear "Reconnected to home-server."
- **If Clarity gives up trying,** you hear "home-server can't be reached. Connect from its menu to try again." [Troubleshooting](TROUBLESHOOTING.md) has what to check.
- **If you send a message while it's reconnecting,** you hear "Not sent: home-server is reconnecting. Your text is still there to send again." The text stays in the prompt box. Send it again once it's back.

## Settings

To open Settings, press Shift+Tab from the session list to reach its toolbar, then choose "Open settings". Left and Right arrows move between the tabs. Tab moves into the settings on the tab you're on. Press Escape to go back.

Settings has seven tabs:

- **Appearance:** how Clarity looks, such as the theme, contrast, the focus outline, fonts and text sizes, and how running sessions are listed. It also has a Keyboard section.
- **Projects:** your projects, and adding a new one, where you can choose its agent and a GitHub repo to start from.
- **Devices:** this device's name, pairing another device, and the devices already paired.
- **Servers:** your servers, joining or adding a server, and "Copy server info".
- **Security:** whether other devices can reach this server, and whether sessions can control other sessions.
- **Voice:** each session's voice settings, and the Kokoro download.
- **About:** the version of the app and of each server, "Copy versions" for a bug report, and the licences of the third-party code Clarity uses.

Pairing, joining and the Security settings are explained step by step in [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md), [Several servers](SEVERAL-SERVERS.md) and [How access works](HOW-ACCESS-WORKS.md).

## Keyboard shortcuts

### Anywhere

- **Escape:** go back to the session list. If a menu or dialog is open, it closes that first. [Getting back with Escape](#getting-back-with-escape) has more.
- **Ctrl+Alt+I:** hear the session status of the chat you have open.
- **Ctrl+Alt+V:** hear the version of the app and of each server.
- **Ctrl+Alt+T:** show or hide tool calls. You hear "Tool calls shown" or "Tool calls hidden".
- **Ctrl+Alt+S:** stop the Windows voice.
- **Ctrl+Alt+C:** clear the chat you have open. The agent's own memory of the conversation is kept, so you can carry on where you were. For Claude Code, it also clears the prompt box, and the server's stored copy of the messages.

If your keyboard has an AltGr key, these shortcuts can get in the way of characters typed with it, such as ć on a Polish keyboard.

### The session list

- **Up / Down:** move through the list.
- **Right / Left on a server or a group:** open or close it.
- **Enter on a session:** open it, with focus in the prompt box.
- **Space or Right arrow on a session:** open it at its latest message.
- **Page Down / Page Up:** the next or previous server's row. Page Up goes first to the row of the server you're in.
- **Ctrl+Down / Ctrl+Up:** the next or previous session with unread replies. If there isn't one, focus stays where it is.
- **Any letter or number:** open the search, starting with that character.
- **Shift+F10 or the Menu key:** the row's menu.

### The search

- **Up / Down:** move through the results. They wrap around from the end to the start.
- **Enter:** open the highlighted session.
- **Shift+F10 or the Menu key:** open the menu for the session you've moved to in the results. It's the same menu as on that session's row.
- **Escape:** clear the search, and go back to the row you started on.

### The prompt box

- **Ctrl+Enter:** send.
- **Ctrl+Shift+Enter:** stop the agent's turn, while it's working.
- **Enter:** a new paragraph.
- **Shift+Enter:** a new line.
- **Up arrow in an empty box:** go to the messages. You can change how this works in Settings, on the Appearance tab, under Keyboard.
- **Left arrow at the very start of the box:** go to the session list.
- **Tab / Shift+Tab in a list:** indent or outdent the list item. Anywhere else in the box, Tab moves focus as usual.

### The messages

- **Up / Down:** the previous or next message. Down on the last one goes to the prompt box.
- **Up or Page Up near the top:** load older messages.
- **Home:** the first message loaded.
- **Right:** open a long message.
- **Left:** close it again.
- **Left on a message that's already closed:** go to the session list.
- **Space:** open or close a long message.
- **Enter:** go inside the message, in your screen reader's reading mode.
- **Escape, inside a message:** back out to the message.
- **Ctrl+C:** copy the message, or the text you've selected.
- **Ctrl+V:** put the copied message in the prompt box.
- **Shift+F10 or the Menu key:** the message's menu.

### Resizing the session list

Between the session list and the chat there's a handle you can move with the keyboard. On it:

- **Left / Right:** make the list narrower or wider. Hold Shift for bigger steps.
- **Home / End:** the narrowest or widest it goes. You hear "Narrowest" or "Widest" when you reach either end.
