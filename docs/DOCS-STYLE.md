# How we write Clarity's docs

Clarity is built for people who use a screen reader. Its docs are too. This guide is how we write them, so every page reads the same way.

## Who we write for

- Someone listening to the page with a screen reader, one line at a time.
- Someone new to Clarity, who wants to get one thing done.
- An AI agent setting up or using Clarity for someone.

A screen reader reads in order and can't glance ahead. So every rule below is about making each line easy to hear and easy to act on.

## One thing at a time

- **One thing per line.** A list item says one thing. A step does one action.
- **A step says what to do, then what happens.** What you hear, or where focus lands. For example: "Press Escape. Focus moves to the Root Session's row."
- **Split long sentences.** If a sentence has "and" joining two separate facts, make it two sentences or two list items.
- **Numbered steps for things done in order.** Bullets for everything else.

## Plain words

- **No brackets in sentences.** Say it as its own sentence, or leave it out. Brackets are fine inside code and inside names shown on screen, such as "Default (Claude Code chooses)".
- **No semicolons.** Use a full stop.
- **No shorthand.** Don't write "does the same" or "as above". Say what it does, in full.
- **Short words, short sentences.** Contractions are fine.
- **Say it once.** Don't repeat a point in other words a line later.

## Keep it short

- **User guides are summaries.** They say what to do and what happens. The full detail lives in [Configuration](CONFIGURATION.md), and in the reference pages for scripts and programs.
- **Don't list every case.** Cover what most people need. Link to the detail for the rest.

## Keep it in one place

- **Each fact lives on one page.** Other pages link to it.
- **But don't make the reader jump.** Moving between pages is slow with a screen reader. If a step needs one fact to be done, put the fact in the step. Link only for more detail.
- **Link text says where it goes,** such as [Configuration](CONFIGURATION.md), not "click here".

## Structure

- **Headings for each part.** Screen reader users move by heading, so a heading should say what's under it.
- **No tables.** A screen reader reads a table cell by cell, with its row and column. Use a list, or short paragraphs.
- **Bold lead-ins** on list items are fine, such as "**Start:** the command to start it."
- **Code in code blocks.** Commands someone types go in their own block, one command per line where possible.

## Say exactly what Clarity says

- **Use the words on screen and the words the screen reader says.** Quote announcements exactly, in double quotes, such as "Completed".
- **Name things as the app names them.** Say "session list", never "rail". Say "action toolbar", "prompt box" and "session status".
- **Keys are written as you press them:** Ctrl+Enter, Shift+Tab, Escape, Up arrow.
- **Say press for keys, and choose for buttons and menu items.**

## The screen reader and the background voice are different things

- **The screen reader** is your own, such as NVDA or JAWS. Clarity gives it what to read.
- **The background voice** is Clarity's own voice, for hearing when a session you're not looking at finishes.

Never mix their wording. A line about one never describes the other.

## Accurate to the code

- **Check the code before you write a claim.** What a button says, what a key does, what a setting's default is.
- **Describe what Clarity does today,** even when it should do better.
- **When the code is wrong, open an issue.** The issue says which doc to update when it's fixed. The doc can link to it.
- **Never change Clarity just to match the docs** without the owner's OK.

## Examples

Use the same made-up setup everywhere:

- **Computers:** home-server, an always-on PC at 192.168.1.20. workstation, the computer you type on. laptop, at 192.168.1.21.
- **Projects:** recipe-book on Claude Code, photo-sorter on Codex, song-sketch on Grok and garden-app on Copilot.
- **Folders:** `C:\Clarity` for the install, and `C:\Clarity\Projects` for projects.

Never use a real computer name, account name, project name, email address, or a path under a real person's `C:\Users` folder. Never show a real key or token.

## Topics with one home

Some topics live in one section only. Other pages link there.

- **Tailscale** is named only in "Connecting from anywhere", in [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md). Clarity works on any network, and Tailscale is one option.
- **Running as a Windows service** is in [Windows service setup](WINDOWS-SERVICE-SETUP.md). It warns about the challenges. It doesn't give workarounds.

## Issues

- **Link an issue by its full address,** such as [issue 2](https://github.com/Electro-Jam-Instruments/Clarity/issues/2). Never a bare number like #2.

## The checks

Two scripts check some of these rules. Both run in `npm run verify`.

- `npm run check:docs` checks the topics with one home, the word "rail", and issue links.
- `npm run guard:private` checks for private details, such as real paths and email addresses.

The rest is up to whoever writes, and whoever reviews.
