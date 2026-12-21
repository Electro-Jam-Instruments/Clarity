// Claude Code's transcripts (plugins/claude/transcripts.js): where a resumed
// session's history comes from.

import { describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { transcriptDir, transcriptFile, latestConversation, transcriptEvents } from '../../../plugins/claude/transcripts.js';

let home, env;
const cwd = 'C:\\work\\40 - Notes App';
const folder = () => path.join(home, 'projects', 'C--work-40---Notes-App');
const write = (id, entries, when) => {
    fs.mkdirSync(folder(), { recursive: true });
    const file = path.join(folder(), `${id}.jsonl`);
    fs.writeFileSync(file, entries.map(e => (typeof e === 'string' ? e : JSON.stringify(e))).join('\n') + '\n');
    if (when) fs.utimesSync(file, when, when);
    return file;
};

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-home-'));
    env = { CLAUDE_CONFIG_DIR: home };
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

test('the folder name: every character that is not a letter or digit is "-"', () => {
    write('a', []);
    expect(transcriptDir(cwd, env)).toBe(folder());
});

test('on Windows the folder is matched without case', () => {
    write('a', []);
    const other = 'c:\\WORK\\40 - notes app';
    expect(transcriptDir(other, env)).toBe(process.platform === 'win32' ? folder() : null);
});

test('no transcripts: nothing to resume', () => {
    expect(transcriptDir(cwd, env)).toBeNull();
    expect(latestConversation(cwd, env)).toBeNull();
    expect(transcriptFile(cwd, 'a', env)).toBeNull();
});

test('the latest conversation is the one written last', () => {
    write('older', [], new Date('2026-12-01'));
    write('newer', [], new Date('2026-12-10'));
    expect(latestConversation(cwd, env)).toBe('newer');
});

test('a conversation id is never a path', () => {
    write('a', []);
    expect(transcriptFile(cwd, '..\\a', env)).toBeNull();
    expect(transcriptFile(cwd, 'a', env)).toBe(path.join(folder(), 'a.jsonl'));
});

test('the events: the main conversation\'s user and assistant entries and compactions; no sub-agent, notes, bookkeeping or broken lines', () => {
    const file = write('a', [
        { type: 'queue-operation', operation: 'enqueue' },
        { type: 'user', message: { role: 'user', content: 'question' }, isSidechain: false },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } },
        { type: 'user', message: { role: 'user', content: 'sub-agent task' }, isSidechain: true },
        { type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>' }, isMeta: true },
        { type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' } },
        '{ not json',
        { type: 'cost-state', totalCostUSD: 1 },
    ]);
    expect(transcriptEvents(file)).toEqual([
        { type: 'user', message: { role: 'user', content: 'question' }, parent_tool_use_id: null },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] }, parent_tool_use_id: null },
        { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } },
    ]);
});
