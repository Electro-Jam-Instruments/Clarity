// clarity-server/tests/lib/agentsInUse.test.js
//
// WHAT THIS SERVER LAUNCHES (lib/agents/inUse.js, 2026-10-29). What this protects:
//   - Claude is found by the SAME lookup sessions use (findClaudeCli): the
//     service's CLAUDE_CMD_PATH wins - on Server-C a stale .env named another copy,
//     and the copy sessions run was left on an old version;
//   - each version is read from the program's own words.
import { jest } from '@jest/globals';
import path from 'path';
import os from 'os';
import * as childProcess from 'child_process';

// No program of this computer is looked up or started: which are installed is not what is tested, and az alone takes 10 s to say its version.
const execFile = (...args) => args.at(-1)(new Error('not on this computer'));
jest.unstable_mockModule('child_process', () => ({ ...childProcess, default: { ...childProcess.default, execFile }, execFile }));

const { versionIn, agentsInUse } = await import('../../lib/agents/inUse.js');
const { loadPlugins } = await import('../../lib/plugins.js');
const { findClaudeCli } = await import('../../plugins/claude/cli.js');

describe('what runs', () => {
    it("a version in each program's own words", () => {
        expect(versionIn('2.1.312 (Claude Code)')).toBe('2.1.312');
        expect(versionIn('GitHub Copilot CLI 1.0.105.')).toBe('1.0.105');
        expect(versionIn('azure-cli                         2.91.0')).toBe('2.91.0');
        expect(versionIn('nothing')).toBeNull();
    });

    it('Claude: CLAUDE_CMD_PATH first - the lookup sessions use', () => {
        const svc = path.join(os.tmpdir(), 'svc', 'claude.exe');
        expect(findClaudeCli({ CLAUDE_CMD_PATH: svc })).toBe(svc);
    });

    it('reports every agent, Claude as sessions launch it', async () => {
        const was = process.env.CLAUDE_CMD_PATH;
        const gone = path.join(os.tmpdir(), 'no-such-dir-clarity', 'claude.exe');
        process.env.CLAUDE_CMD_PATH = gone;
        try {
            // Codex's bridge is the shipped Codex plugin's program (plugins/codex).
            await loadPlugins({ paths: [] });
            const list = await agentsInUse();
            expect(list.map(a => a.name)).toEqual(['claude', 'copilot', 'grok', 'codex-acp', 'gh', 'az']);
            expect(list[0]).toMatchObject({ path: gone, found_by: 'CLAUDE_CMD_PATH', version: null, missing: true });
        } finally {
            if (was === undefined) delete process.env.CLAUDE_CMD_PATH; else process.env.CLAUDE_CMD_PATH = was;
        }
    });
});
