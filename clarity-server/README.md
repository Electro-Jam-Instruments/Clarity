# clarity-server

The Clarity server: it runs the AI agents (Claude Code, Codex, GitHub Copilot CLI
and Grok) on this machine and serves the Clarity app to the browser.

It is installed and updated as part of Clarity (see the main README), not on its
own. It is not published to npm.

## Running it

From this folder:

```bash
npm start               # node lib/server.js
```

`start-servers.bat` at the repo root starts it the way an install does.

## HTTPS certificate

```bash
node bin/generate-cert.js           # make the self-signed certificate (add --force to replace it)
```

The server serves HTTPS on its own whenever the certificate is there.

## Configuration

Settings come from the `.env` file at the repo (or install) root and the process
environment. See `.env.example`.

- `SERVER_PORT` - the server's port (default 3001; HTTPS is this + 400)
- `PROJECTS_ROOT` - the folder holding `projects.json`
- `CORS_ORIGINS` - extra app pages allowed to use this server (comma-separated)
- `CLAUDE_CMD_PATH` - the Claude Code CLI, if it is not on PATH

## Requirements

- Windows (the only supported platform for now)
- Node.js 20 or later
- At least one of the agent CLIs installed and signed in

## License

MIT
