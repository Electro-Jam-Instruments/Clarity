// The fake Claude CLI (tests/fixtures/fake-claude-cli.mjs) in its real mode,
// driven as the plugin kit's backend (lib/plugin-kit.js BACKEND CONTRACT).

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'fake-claude-cli.mjs');

const ENV_NAMES = ['CLAUDE_CMD_PATH', 'CLAUDE_CONFIG_DIR', 'FAKE_CLI_REAL', 'FAKE_CLI_ECHO', 'FAKE_CLI_ARGV_FILE', 'FAKE_CLI_PROMPTS_FILE',
    'FAKE_CLI_CONTROL_FILE', 'FAKE_CLI_START_FILE', 'FAKE_CLI_PID_FILE', 'FAKE_CLI_BG_MS'];

/** The folder name Claude Code keeps a working folder's transcripts under. */
export const folderName = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

/** Point Claude at the fake: a .cmd shim on Windows, as the real claude.cmd is started there. */
export function installFakeClaude() {
    const saved = Object.fromEntries(ENV_NAMES.map(n => [n, process.env[n]]));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-fake-claude-'));
    let command = FIXTURE;
    if (process.platform === 'win32') {
        command = path.join(root, 'claude.cmd');
        fs.writeFileSync(command, `@node "${FIXTURE}" %*\r\n`);
    }
    process.env.CLAUDE_CMD_PATH = command;
    process.env.FAKE_CLI_REAL = '1';
    process.env.FAKE_CLI_ECHO = '1';
    return {
        root,
        restore() {
            for (const [n, v] of Object.entries(saved)) {
                if (v === undefined) delete process.env[n];
                else process.env[n] = v;
            }
            fs.rmSync(root, { recursive: true, force: true });
        },
    };
}

let made = 0;

/** A fresh backend: its own Claude config folder and control files. */
export function fakeClaudeBackend(root) {
    const dir = path.join(root, `backend-${++made}`);
    fs.mkdirSync(dir, { recursive: true });
    const file = (name) => path.join(dir, name);
    process.env.CLAUDE_CONFIG_DIR = file('claude-home');
    process.env.FAKE_CLI_ARGV_FILE = file('argv.jsonl');
    process.env.FAKE_CLI_PROMPTS_FILE = file('prompts.jsonl');
    process.env.FAKE_CLI_CONTROL_FILE = file('control.json');
    process.env.FAKE_CLI_START_FILE = file('start.json');
    process.env.FAKE_CLI_PID_FILE = file('pid');
    const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
    let n = 0;
    return {
        configDir: file('claude-home'),
        get prompts() { return lines(file('prompts.jsonl')); },
        get argv() { return lines(file('argv.jsonl')); },
        get loaded() { return this.argv.map(a => (a.includes('--resume') ? a[a.indexOf('--resume') + 1] : null)).filter(Boolean); },
        get startReached() { return fs.existsSync(file('argv.jsonl')); },
        hangNext() { fs.writeFileSync(file('control.json'), JSON.stringify({ next: 'hang' })); },
        failNextPrompt(message) { fs.writeFileSync(file('control.json'), JSON.stringify({ next: 'fail', message })); },
        failNextStart(message) { fs.writeFileSync(file('start.json'), JSON.stringify({ fail: message })); },
        holdStart() {
            const release = file('release');
            fs.writeFileSync(file('start.json'), JSON.stringify({ hold: release }));
            return () => fs.writeFileSync(release, '1');
        },
        /** A conversation Claude Code had in this folder before: its transcript. */
        addPriorSession(workingDir, entries = null) {
            const id = `prior-${++n}-${Date.now()}`;
            const folder = path.join(file('claude-home'), 'projects', folderName(workingDir));
            fs.mkdirSync(folder, { recursive: true });
            const rows = entries || [
                { type: 'user', message: { role: 'user', content: 'the old question' } },
                { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'the old answer' }] } },
            ];
            fs.writeFileSync(path.join(folder, `${id}.jsonl`), rows.map(r => JSON.stringify({ sessionId: id, isSidechain: false, ...r })).join('\n') + '\n');
            return id;
        },
        /** The fake's own process id, once it has started. */
        pid() { return fs.existsSync(file('pid')) ? Number(fs.readFileSync(file('pid'), 'utf8')) : null; },
    };
}
