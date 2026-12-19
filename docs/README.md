# Clarity documentation

Every guide, with one line on what it covers. Start with the first section if you are new.

## For people using Clarity

- [Getting started](GETTING-STARTED.md): install Clarity on one computer, start your first chat, choose a model, update it, the installer options, and removing it.
- [Using Clarity](USING-CLARITY.md): a first walkthrough, the session list, a chat, the background voice, screen reader support, Settings and the keyboard shortcuts.
- [Using Clarity from another computer](USING-FROM-ANOTHER-COMPUTER.md): letting other devices reach it, the firewall, pairing a laptop, bookmarking it, connecting from anywhere and getting back in if you're locked out.
- [Several servers](SEVERAL-SERVERS.md): setting up a group of servers, servers listed by hand and several servers on one computer.
- [How access works](HOW-ACCESS-WORKS.md): locked and unlocked, pairing, groups, what the page says about a server, letting sessions control other sessions and where things are today.
- [Troubleshooting](TROUBLESHOOTING.md): what you hear, what to do, where the logs are and reporting a bug.

## For people running a server

- [Configuration](CONFIGURATION.md): the settings files, the settings, the ports, locked or unlocked, the network, HTTPS, the model list and several servers on one computer.
- [The project list](../PROJECTS_JSON.md): the projects.json file, and each project's launch settings.
- [Windows service setup](WINDOWS-SERVICE-SETUP.md): running Clarity as a Windows service that starts with the computer, and the challenges to know before you choose one.
- [Security policy](../.github/SECURITY.md): the security model, and how to report a problem privately.

## For scripts and other programs

- [Headless API](HEADLESS-API.md): drive Clarity from a script or another agent over Socket.IO.
- [REST API](REST-API.md): the server's HTTP API, including pairing, groups and access keys.

## For people working on Clarity

- [Contributing guide](../.github/CONTRIBUTING.md): build from source, the dev server, and sending a change.
- [How we write the docs](DOCS-STYLE.md): the style every page follows, for screen reader listeners first.
- [Architecture](ARCHITECTURE.md): a one-page tour of the server, the web app and how a session flows.
- [Writing a session-type plugin](plugins.md): adding an agent to Clarity, the plugin contract, capabilities, project settings and the test kit.
- [Testing](TESTING.md): the test suites, the headless browser checks and the release gate.
- [Testing speech](TESTING-SPEECH.md): the speech matrix, which checks every line the app gives the screen reader.
- [Changelog](../CHANGELOG.md): what changed in each release.
