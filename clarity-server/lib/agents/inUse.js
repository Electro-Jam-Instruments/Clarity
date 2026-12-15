// clarity-server/lib/agents/inUse.js
//
// WHAT THIS SERVER ACTUALLY LAUNCHES for each agent (2026-10-29): the program,
// found exactly as a session finds it, and the version that program reports.
// GET /api/agents/in-use answers it; at start it is also written to
// agents-in-use-<port>.json in the config folder, where the agents' updater
// (scripts/update-agents.ps1) reads it - so an update updates the copies
// sessions run, and anyone can check afterwards that what runs is what was
// updated.

import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { findClaudeCli } from '../../src/DirectCliSessionManager.js';
import { resolveGrokCommand } from '../../src/providers/grok/grokCommand.js';
import { settingConflicts } from '../config.js';
import { onPath } from './commandInstalled.js';

// A .cmd runs through cmd.exe with its path quoted (it may hold spaces); the
// arguments here are fixed, never from a caller.
const run = (file, args) => new Promise((resolve) => {
    const viaCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
    const [cmd, argv, opts] = viaCmd
        ? ['cmd.exe', ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`], { windowsVerbatimArguments: true }]
        : [file, args, {}];
    execFile(cmd, argv, { windowsHide: true, timeout: 60000, ...opts },
        (err, out, errOut) => resolve(err ? null : String(out || '') + String(errOut || '')));
});

/** The version in a program's own words. Pure. */
export function versionIn(text) {
    const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?)/.exec(text || '');
    return m ? m[1] : null;
}

function packageVersion(dir, pkg) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', ...pkg.split('/'), 'package.json'), 'utf8')).version || null; } catch { return null; }
}

/** Every agent: { name, label, path, version, found_by }. */
export async function agentsInUse() {
    const claudePath = findClaudeCli();
    const grokPath = resolveGrokCommand();
    const entries = [
        { name: 'claude', label: 'Claude Code', path: claudePath, found_by: process.env.CLAUDE_CMD_PATH ? 'CLAUDE_CMD_PATH' : "Claude's install locations" },
        { name: 'codex-acp', label: 'Codex (Clarity bridge)', path: await onPath('codex-acp'), found_by: 'PATH' },
        { name: 'copilot', label: 'GitHub Copilot CLI', path: await onPath('copilot'), found_by: 'PATH' },
        { name: 'grok', label: 'Grok', path: grokPath === 'grok' ? await onPath('grok') : grokPath, found_by: grokPath === 'grok' ? 'PATH' : "Grok's install folder" },
        { name: 'gh', label: 'GitHub CLI', path: await onPath('gh'), found_by: 'PATH' },
        { name: 'az', label: 'Azure CLI', path: await onPath('az'), found_by: 'PATH' }
    ];
    await Promise.all(entries.map(async (e) => {
        if (!e.path || (path.isAbsolute(e.path) && !fs.existsSync(e.path))) { e.version = null; e.missing = true; return; }
        if (e.name === 'codex-acp') {
            // The bridge carries its own Codex; that is what a Codex session runs.
            const dir = path.dirname(e.path);
            const bridge = packageVersion(dir, '@agentclientprotocol/codex-acp');
            const inner = bridge ? packageVersion(path.join(dir, 'node_modules', '@agentclientprotocol', 'codex-acp'), '@openai/codex') : null;
            e.version = bridge ? (inner ? `${bridge} (Codex ${inner})` : bridge) : null;
            return;
        }
        e.version = versionIn(await run(e.path, ['--version']));
    }));
    return entries;
}

/** Written at start, for the agents' updater. Never fails the start. */
export async function writeAgentsInUse(file) {
    try {
        const agents = await agentsInUse();
        fs.writeFileSync(file, JSON.stringify({ written_at: new Date().toISOString(), pid: process.pid, agents, conflicts: settingConflicts() }, null, 2));
    } catch (e) {
        console.warn(`[AGENTS] Could not write ${file}: ${e.message}`);
    }
}
