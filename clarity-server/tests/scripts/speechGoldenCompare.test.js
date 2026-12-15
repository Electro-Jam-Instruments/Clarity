// clarity-server/tests/scripts/speechGoldenCompare.test.js
//
// ANNOUNCEMENTS ARE SAID AS THEY ARRIVE (2026-12-11). A queued prompt's "sent"
// and the turn before it's "Completed" come from independent sources in the same
// moment, so either may be said first. The golden comparison accepts that one
// adjacent pair either way round - and nothing else.

import { describe, it, expect, afterAll } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { compareGolden, GOLDENS } from '../../../scripts/speech-matrix.mjs';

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

    it('accepts "sent" and "Completed" in either order', () => {
        expect(compareWithQueueTurn(s => swap(s, 'sent', 'Completed')).same).toBe(true);
    });

    it('still fails any other reorder', () => {
        const r = compareWithQueueTurn(s => swap(s, 'Completed', 'A short second answer.'));
        expect(r.same).toBe(false);
        expect(compareWithQueueTurn(s => swap(s, 'queued', 'The second half ends it.')).same).toBe(false);
    });

    it('still fails a dropped, added or changed line', () => {
        expect(compareWithQueueTurn(s => s.filter(l => l !== 'queued')).same).toBe(false);
        expect(compareWithQueueTurn(s => [...s, 'Completed']).same).toBe(false);
        expect(compareWithQueueTurn(s => s.map(l => (l === 'sent' ? 'Sent' : l))).same).toBe(false);
    });
});
