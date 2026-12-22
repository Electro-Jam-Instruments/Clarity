/**
 * THE CLAUDE CODE COMMAND LINE: which program, and with what.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { CONTEXT_200K_SUFFIX, splitContextSuffix } from '../../../shared/config/modelContext.js';

/**
 * The Claude program a session is started with - THE one lookup (sessions, and
 * GET /api/agents/in-use, which the agents' updater reads so it updates exactly
 * this copy). CLAUDE_CMD_PATH overrides everything (also used by tests).
 */
export function findClaudeCli(env = process.env) {
    if (env.CLAUDE_CMD_PATH) return env.CLAUDE_CMD_PATH;
    if (process.platform === 'win32') {
        const paths = [
            path.join(env.USERPROFILE || '', '.local', 'bin', 'claude.exe'),
            path.join(env.LOCALAPPDATA || '', 'bin', 'claude.exe'),
            path.join(env.APPDATA || '', 'npm', 'claude.cmd'),
        ];
        for (const p of paths) {
            if (fs.existsSync(p)) return p;
        }
        return path.join(env.APPDATA || '', 'npm', 'claude.cmd');
    }
    return 'claude';
}

let ultracodeFile = null;

/**
 * 'ultracode' is a Claude Code SETTING (xhigh plus dynamic workflows), turned on
 * with --settings {"ultracode":true}, not an --effort. The settings file is
 * written once.
 */
export function ultracodeSettingsPath() {
    if (ultracodeFile && fs.existsSync(ultracodeFile)) return ultracodeFile;
    const p = path.join(os.tmpdir(), 'clarity-ultracode-settings.json');
    fs.writeFileSync(p, JSON.stringify({ ultracode: true }));
    ultracodeFile = p;
    return p;
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * A model choice as Claude Code takes it: the id for --model (or set_model),
 * and whether it is the 200K choice of a model that is 1M on its own.
 */
export function cliModelOf(model) {
    const { base, suffix } = splitContextSuffix(model || null);
    const without1m = suffix === CONTEXT_200K_SUFFIX;
    return { cliModel: without1m ? base : (model || null), without1m };
}

/**
 * The arguments and environment for one Claude Code process.
 *
 * @param {Object} options - the session's start options (docs/plugins.md "Session options")
 * @param {{ resumeId?: string|null, conversationId?: string|null }} conversation -
 *   resume that conversation (--resume), or start a new one with this id (--session-id)
 * @returns {{ args: string[], env: Object, model: string|null, effort: string|null }}
 */
export function claudeArgs(options = {}, { resumeId = null, conversationId = null } = {}) {
    const args = [];
    if (resumeId) args.push('--resume', resumeId);
    else if (conversationId) args.push('--session-id', conversationId);
    if (options.plugin?.chrome) args.push('--chrome');

    // NO MODEL WRITTEN IN HERE: the server resolves the model (the project's
    // saved one, else this server's default); without one, Claude Code's own
    // default runs and its init says which. `default` is Claude Code's own name
    // for that, and is run by sending no --model.
    //
    // THE 200K CHOICE of a model that is 1M on its own (shared/config/modelContext.js)
    // is that model with CLAUDE_CODE_DISABLE_1M_CONTEXT=1 and
    // CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000 in THIS session's environment: for some
    // models Claude Code does not enforce the first alone. A `[1m]` choice is
    // Claude Code's own id and goes as it is.
    const model = options.model || null;
    const { cliModel, without1m } = cliModelOf(model);
    if (cliModel && cliModel !== 'default') args.push('--model', cliModel);

    // A locked profile turns bypass mode off, and Claude Code refuses to start
    // when given the flag anyway (alwaysApprove: false).
    if (options.alwaysApprove !== false) args.push('--dangerously-skip-permissions');
    // --forward-subagent-text (2.1.211+): without it Claude Code sends a
    // foreground sub-agent's prompt but not its thinking or reply (measured,
    // 2.1.353, #86). With it they come tagged parent_tool_use_id, as rows.
    args.push('--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--forward-subagent-text');

    let effort = null;
    if (options.effort === 'ultracode') {
        args.push('--settings', ultracodeSettingsPath());
        effort = 'ultracode';
    } else if (EFFORTS.includes(options.effort)) {
        effort = options.effort;
        args.push('--effort', effort);
    }

    // LAST, and in order: a project's own flags are never reinterpreted by
    // anything Clarity adds after them.
    if (Array.isArray(options.agentArgs)) args.push(...options.agentArgs);

    const env = without1m ? { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' } : {};
    return { args, env, model, effort };
}
