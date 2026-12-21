// A CLAUDE SESSION'S THINKING ROWS (issue #69): live and from the transcript,
// each is classed as thinking, so the Show thinking button hides it and shows
// it again. The rows are made as the plugin makes them (translate.js live,
// transcripts.js as history) and judged by the one rule the list draws by
// (shared/utils/rowKinds.js isShownKind).

import { describe, test, expect, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTranslator, messagesOf } from '../../../plugins/claude/translate.js';
import { transcriptEvents } from '../../../plugins/claude/transcripts.js';
import { isShownKind, isThinking } from '../../../../shared/utils/rowKinds.js';

const assistant = (content, extra = {}) => ({ type: 'assistant', message: { role: 'assistant', content }, ...extra });
const turn = [
    assistant([{ type: 'thinking', thinking: 'Weighing the two files.' }]),
    assistant([{ type: 'text', text: 'The first file is newer.' }])
];
const shownWith = (rows, showThinking) => rows.filter(r => isShownKind(r, { showThinking, showToolCalls: false, showSubagents: true }));

let dir;
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = null; });

describe('Claude thinking rows', () => {
    test('live: classed as thinking, hidden with Show thinking off, shown with it on', () => {
        const { take } = createTranslator();
        const rows = turn.flatMap(e => take(e).messages);
        const thinking = rows.filter(r => /Weighing/.test(r.content));
        expect(thinking).toHaveLength(1);
        expect(isThinking(thinking[0])).toBe(true);
        expect(shownWith(rows, false).map(r => r.content)).toEqual(['The first file is newer.']);
        expect(shownWith(rows, true)).toHaveLength(2);
    });

    test('a sub-agent\'s thinking: classed as thinking too', () => {
        const rows = messagesOf(assistant([{ type: 'thinking', thinking: 'The sub-agent weighs it.' }], { parent_tool_use_id: 'toolu_agent_1' }));
        expect(rows.every(isThinking)).toBe(true);
        expect(shownWith(rows, false)).toHaveLength(0);
    });

    test('from the transcript (a resumed session\'s history): the same', () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-thinking-'));
        const file = path.join(dir, 'conversation.jsonl');
        fs.writeFileSync(file, turn.map(e => JSON.stringify({ ...e, sessionId: 'c1', isSidechain: false })).join('\n') + '\n');
        const rows = transcriptEvents(file).flatMap(e => messagesOf({ ...e, is_history: true }));
        const thinking = rows.filter(r => /Weighing/.test(r.content));
        expect(thinking).toHaveLength(1);
        expect(isThinking(thinking[0])).toBe(true);
        expect(shownWith(rows, false).map(r => r.content)).toEqual(['The first file is newer.']);
        expect(shownWith(rows, true)).toHaveLength(2);
    });
});
