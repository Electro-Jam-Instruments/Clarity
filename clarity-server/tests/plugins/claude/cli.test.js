// The Claude Code command line (plugins/claude/cli.js): a project naming no
// settings launches as Claude Code sessions always have.

import { describe, test, expect } from '@jest/globals';
import { claudeArgs, findClaudeCli } from '../../../plugins/claude/cli.js';

const FORMATS = ['--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--forward-subagent-text'];

describe('the launch line', () => {
    test('no settings: a new conversation by id, bypass on, the stream formats', () => {
        expect(claudeArgs({}, { conversationId: 'c1' }).args).toEqual(['--session-id', 'c1', '--dangerously-skip-permissions', ...FORMATS]);
    });

    test('resume names the conversation, never --continue', () => {
        const { args } = claudeArgs({}, { resumeId: 'r1' });
        expect(args.slice(0, 2)).toEqual(['--resume', 'r1']);
        expect(args).not.toContain('--continue');
        expect(args).not.toContain('--session-id');
    });

    test('alwaysApprove: false leaves out the bypass flag; only an explicit false does', () => {
        expect(claudeArgs({ alwaysApprove: false }).args).not.toContain('--dangerously-skip-permissions');
        expect(claudeArgs({ alwaysApprove: undefined }).args).toContain('--dangerously-skip-permissions');
    });

    test('a project\'s own arguments go last, in order', () => {
        const { args } = claudeArgs({ alwaysApprove: false, effort: 'high', agentArgs: ['--permission-mode', 'dontAsk', '--add-dir', 'D:\\shared'] }, { resumeId: 'r1' });
        expect(args).toEqual(['--resume', 'r1', ...FORMATS, '--effort', 'high', '--permission-mode', 'dontAsk', '--add-dir', 'D:\\shared']);
    });

    test('the model: none and `default` send no --model; an id goes as it is', () => {
        expect(claudeArgs({}).args).not.toContain('--model');
        expect(claudeArgs({ model: 'default' }).args).not.toContain('--model');
        expect(claudeArgs({ model: 'claude-opus-5-5[1m]' }).args).toEqual(expect.arrayContaining(['--model', 'claude-opus-5-5[1m]']));
    });

    test('the 200K choice runs the model with the 1M window off, in this session\'s environment only', () => {
        const { args, env } = claudeArgs({ model: 'claude-opus-5-5[200k]' });
        expect(args).toEqual(expect.arrayContaining(['--model', 'claude-opus-5-5']));
        expect(env).toEqual({ CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' });
        expect(claudeArgs({ model: 'claude-opus-5-5' }).env).toEqual({});
    });

    test('effort: low..max as --effort; ultracode as its settings file; anything else nothing', () => {
        expect(claudeArgs({ effort: 'max' }).args).toEqual(expect.arrayContaining(['--effort', 'max']));
        const ultra = claudeArgs({ effort: 'ultracode' });
        expect(ultra.args[ultra.args.indexOf('--settings') + 1]).toMatch(/clarity-ultracode-settings\.json$/);
        expect(ultra.effort).toBe('ultracode');
        expect(claudeArgs({ effort: 'default' }).args).not.toContain('--effort');
    });

    test('--chrome from the project\'s plugin settings', () => {
        expect(claudeArgs({ plugin: { chrome: true } }).args).toContain('--chrome');
        expect(claudeArgs({ plugin: { chrome: false } }).args).not.toContain('--chrome');
    });

    test('never asks Clarity for permission (no --permission-prompt-tool): the core approves every request', () => {
        for (const o of [{}, { alwaysApprove: false }, { agentArgs: ['--permission-mode', 'dontAsk'] }]) {
            expect(claudeArgs(o).args).not.toContain('--permission-prompt-tool');
        }
    });
});

test('CLAUDE_CMD_PATH names the program', () => {
    expect(findClaudeCli({ CLAUDE_CMD_PATH: 'C:\\tools\\claude.exe' })).toBe('C:\\tools\\claude.exe');
});
