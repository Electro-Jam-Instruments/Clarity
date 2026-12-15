// clarity-server/lib/platform.js
//
// STARTING AND STOPPING THE AGENT CLIs, IN ONE PLACE (2026-11-13).
//
// On Windows the agents are npm .cmd shims (claude.cmd, copilot.cmd, ...), which
// child_process cannot start without a shell. Each launch site used to pass
// `shell: process.platform === 'win32'`, and Node then joins the arguments with
// plain spaces for cmd.exe: a model id, a project's own CLI arguments or a
// settings path under "C:\Users\Jo Smith" was split, or interpreted, by the
// shell. cross-spawn resolves the shim and quotes every argument for cmd.exe
// properly, so an argument is always exactly one argument.
//
// The one deliberate shell left is the ACP terminal (acpTerminalHandlers.js): an
// agent asks it to run a command line on the user's behalf, and that is what a
// shell is for.
//
// A .cmd is still started through cmd.exe, so proc.pid is the wrapper, and a plain
// kill would orphan the real agent and its tools. killTree takes the whole tree.

import crossSpawn from 'cross-spawn';
import { execFile } from 'child_process';

/** child_process.spawn, but a Windows .cmd shim starts with its arguments intact. */
export function spawnCli(command, args = [], options = {}) {
    return crossSpawn(command, args, { windowsHide: true, ...options });
}

/**
 * Run a CLI to completion. Never rejects: a failure is in `error`, as from execFile.
 * @returns {Promise<{ error: Error|null, stdout: string, stderr: string }>}
 */
export function runCli(command, args = [], { timeout = 0, env, cwd } = {}) {
    return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        let timer = null;
        const done = (error) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            resolve({ error, stdout, stderr });
        };
        let proc;
        try {
            proc = spawnCli(command, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            return done(e);
        }
        proc.stdout?.on('data', (d) => { stdout += d; });
        proc.stderr?.on('data', (d) => { stderr += d; });
        proc.on('error', done);
        proc.on('close', (code) => {
            if (code === 0) return done(null);
            const e = new Error(`${command} exited with code ${code}`);
            e.code = code;
            done(e);
        });
        // A bound on how long a probe may take, not a fix for a missing signal:
        // the CLI's own exit is the signal; this only stops one that hangs.
        if (timeout > 0) {
            timer = setTimeout(() => {
                const e = new Error(`${command} timed out after ${timeout} ms`);
                e.code = 'ETIMEDOUT';
                killTree(proc, 'SIGKILL');
                done(e);
            }, timeout);
        }
    });
}

/**
 * Stop a process and everything it started. On Windows that is taskkill /T /F
 * (the pid may be cmd.exe's); elsewhere, the signal given.
 */
export function killTree(proc, signal = 'SIGTERM') {
    if (!proc || !proc.pid || proc.exitCode !== null && proc.exitCode !== undefined) return;
    if (process.platform === 'win32') {
        try {
            execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
            return;
        } catch { /* fall through to a plain kill */ }
    }
    try { proc.kill(signal); } catch { /* already gone */ }
}
