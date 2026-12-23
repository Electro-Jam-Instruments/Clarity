// #120: a project whose folder is still empty keeps its conversation. Claude
// Code keeps the transcript in its own folder, not the project's, so an empty
// project folder says nothing about whether there is a conversation to resume.

import { test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { defineClaudeConnector } from '../../../plugins/claude/index.js';
import { transcriptDir } from '../../../plugins/claude/transcripts.js';

let home, work, saved;

beforeEach(() => {
    saved = process.env.CLAUDE_CONFIG_DIR;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-home-'));
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-project-'));
    process.env.CLAUDE_CONFIG_DIR = home;
});
afterEach(() => {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
});

test('an empty project folder with a conversation resumes it', () => {
    const encoded = path.join(home, 'projects', path.resolve(work).replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(encoded, { recursive: true });
    fs.writeFileSync(path.join(encoded, 'conv-empty.jsonl'), JSON.stringify({ type: 'user' }) + '\n');
    expect(transcriptDir(work)).toBe(encoded);           // the test wrote where Claude Code writes
    expect(fs.readdirSync(work)).toEqual([]);             // and the project folder is empty

    expect(defineClaudeConnector({}).findSession(work)).toBe('conv-empty');
});

test('an empty folder with no conversation has nothing to resume', () => {
    expect(defineClaudeConnector({}).findSession(work)).toBeNull();
});
