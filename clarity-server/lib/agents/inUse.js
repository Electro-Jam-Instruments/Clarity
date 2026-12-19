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
import { settingConflicts } from '../config.js';
import { onPath } from './commandInstalled.js';
import { pluginPrograms } from '../plugins.js';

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

/**
 * Every agent: { name, label, path, version, found_by }. A plugin's programs
 * (lib/plugins.js) follow Claude Code's; one whose plugin gave a version - even
 * null, "not known" - is not asked again.
 */
export async function agentsInUse() {
    const claudePath = findClaudeCli();
    // A plugin's program never stands in for one of these, nor for another
    // plugin's: the first name wins, and the updater sees each program once.
    const taken = new Set(['claude', 'gh', 'az']);
    const fromPlugins = new Set((await pluginPrograms())
        .filter(e => !taken.has(e.name) && taken.add(e.name))
        .map(e => ({ ...e })));
    const entries = [
        { name: 'claude', label: 'Claude Code', path: claudePath, found_by: process.env.CLAUDE_CMD_PATH ? 'CLAUDE_CMD_PATH' : "Claude's install locations" },
        ...fromPlugins,
        { name: 'gh', label: 'GitHub CLI', path: await onPath('gh'), found_by: 'PATH' },
        { name: 'az', label: 'Azure CLI', path: await onPath('az'), found_by: 'PATH' }
    ];
    await Promise.all(entries.map(async (e) => {
        try {
            if (!e.path || (path.isAbsolute(e.path) && !fs.existsSync(e.path))) { e.version = null; e.missing = true; return; }
            if (fromPlugins.has(e) && 'version' in e) return;
            e.version = versionIn(await run(e.path, ['--version']));
        } catch {
            e.version = null;   // one program that cannot be read never loses the report
        }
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
