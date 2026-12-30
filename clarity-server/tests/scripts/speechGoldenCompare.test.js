// clarity-server/tests/scripts/speechGoldenCompare.test.js
//
// THE ORDER IS PART OF WHAT IS SAID. The golden comparison accepts no other
// order of the same lines, and the rules hold a queued prompt to its own: the
// turn before it says "Completed", then the prompt says "sent" (issue #131).

import { describe, it, expect, afterAll } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { compareGolden, judgeTurn, GOLDENS, TURNS } from '../../../scripts/speech-matrix.mjs';

const combo = { name: 'locked-own-acp' };
const golden = JSON.parse(fs.readFileSync(path.join(GOLDENS, `${combo.name}.json`), 'utf8'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-compare-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

// The golden with the queue turn's spoken lines changed by `edit`.
function compareWithQueueTurn(edit) {
    const rec = structuredClone(golden);
    const page = rec.turns.find(t => t.prompt === 'queue').pages.page;
    page.said = edit(page.said);
    const file = path.join(dir, `${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(file, JSON.stringify(rec));
    return compareGolden(combo, file);
}

const swap = (said, a, b) => {
    const out = [...said];
    const i = out.findIndex((l, k) => l === a && out[k + 1] === b);
    expect(i).toBeGreaterThanOrEqual(0);
    [out[i], out[i + 1]] = [out[i + 1], out[i]];
    return out;
};

describe('speech golden comparison', () => {
    it('accepts the golden as it is', () => {
        expect(compareWithQueueTurn(s => s).same).toBe(true);
    });

    it('fails "sent" before the "Completed" of the turn before it', () => {
        expect(compareWithQueueTurn(s => swap(s, 'Completed', 'sent')).same).toBe(false);
    });

    it('fails any other reorder', () => {
        expect(compareWithQueueTurn(s => swap(s, 'sent', 'A short second answer.')).same).toBe(false);
        expect(compareWithQueueTurn(s => swap(s, 'queued', 'The second half ends it.')).same).toBe(false);
    });

    it('fails a dropped, added or changed line', () => {
        expect(compareWithQueueTurn(s => s.filter(l => l !== 'queued')).same).toBe(false);
        expect(compareWithQueueTurn(s => [...s, 'Completed']).same).toBe(false);
        expect(compareWithQueueTurn(s => s.map(l => (l === 'sent' ? 'Sent' : l))).same).toBe(false);
    });
});

describe('the queue turn', () => {
    const spec = TURNS.find(t => t.name === 'queue');
    const said = golden.turns.find(t => t.prompt === 'queue').pages.page.said;
    const judge = (lines) => judgeTurn({ said: lines, status: 'Ready' }, spec, 'acp', null);

    it('is right when "Completed" comes right before "sent"', () => {
        expect(judge(said)).toEqual([]);
    });

    it('is wrong when "sent" comes first, or anything stands between them', () => {
        expect(judge(swap(said, 'Completed', 'sent'))).toEqual([expect.stringContaining('did not come right after the "Completed"')]);
        expect(judge(swap(swap(said, 'Completed', 'sent'), 'Completed', 'A short second answer.'))).toHaveLength(1);
    });
});
