/**
 * THE ONE WAY AN AGENT'S PROCESS IS STARTED - every agent, built in or from a
 * plugin (ctx.spawnAgent, docs/plugins.md). ACPClient starts its agents through
 * it, and so does a plugin that brings its own client (Claude Code).
 *
 * - The environment is the server's, with CLAUDECODE taken out (a Claude Code
 *   started from inside another refuses to run), and `env` on top: a key set to
 *   undefined is taken out.
 * - A PASS (lib/sessionPass.js), when Clarity to Clarity control is on: a fourth
 *   pipe only this process holds, and a cmd.exe in front so the agent leaves it
 *   inheritable for its tools. Never in the environment or the arguments.
 * - The window is hidden, and a .cmd shim is started with every argument quoted
 *   (lib/platform.js spawnCli).
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Object, pass?: Object|null }} [options]
 * @returns {import('child_process').ChildProcess}
 */
import { spawnCli, killTree } from './platform.js';
import { deliverPass, LAUNCH as PASS_LAUNCH } from './sessionPass.js';

export function spawnAgent(command, args = [], { cwd, env = {}, pass = null } = {}) {
    const options = {
        stdio: pass ? ['pipe', 'pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
        ...(pass ? PASS_LAUNCH : {}),
        env: { ...process.env, CLAUDECODE: undefined, ...env },
    };
    if (cwd) options.cwd = cwd;
    const child = spawnCli(command, args, options);
    deliverPass(child, pass);
    return child;
}

/** End an agent's process and everything it started (lib/platform.js). */
export { killTree };
