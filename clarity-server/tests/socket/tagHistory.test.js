/**
 * tagHistory — the ONE replay-tagging home (docs/research/011 inv5, P6).
 *
 * Every replay entry point (join-project room replay, start-session ack,
 * join-session ack, unified:join-session bufferedEvents) routes its buffer
 * through tagHistory. Property P6: for ANY buffer, every replayed event
 * arrives isHistory:true with its original fields preserved.
 */

import fc from 'fast-check';
import { tagHistory } from '../../lib/socket/tagHistory.js';

describe('tagHistory', () => {
    it('tags every event isHistory:true and preserves original fields', () => {
        const events = [
            { type: 'assistant', content: 'one', project_id: 'p1' },
            { type: 'result', content: 'two' }
        ];
        expect(tagHistory(events)).toEqual([
            { type: 'assistant', content: 'one', project_id: 'p1', is_history: true },
            { type: 'result', content: 'two', is_history: true }
        ]);
    });

    it('merges extra fields onto every event (join-project adds project_id)', () => {
        expect(tagHistory([{ type: 'assistant' }], { project_id: 'p9' })).toEqual([
            { type: 'assistant', project_id: 'p9', is_history: true }
        ]);
    });

    it('isHistory always wins — an event pre-tagged false is corrected', () => {
        expect(tagHistory([{ type: 'assistant', is_history: false }])).toEqual([
            { type: 'assistant', is_history: true }
        ]);
    });

    it('handles null/undefined/empty buffers as empty arrays', () => {
        expect(tagHistory(null)).toEqual([]);
        expect(tagHistory(undefined)).toEqual([]);
        expect(tagHistory([])).toEqual([]);
    });

    it('does not mutate the input events (shallow copies)', () => {
        const original = { type: 'assistant', content: 'x' };
        tagHistory([original]);
        expect(original).toEqual({ type: 'assistant', content: 'x' });
    });

    // P6 (011 §5): random buffers through the ONE tagging fn — every replayed
    // event isHistory:true, original fields intact, extra fields merged.
    it('P6: any random buffer comes out fully isHistory-tagged with fields preserved', () => {
        const eventArb = fc.record({
            type: fc.constantFrom('assistant', 'user', 'result', 'system', 'tool_call'),
            content: fc.string(),
            is_history: fc.option(fc.boolean(), { nil: undefined }),
            project_id: fc.option(fc.string({ minLength: 1 }), { nil: undefined })
        }, { requiredKeys: ['type'] });

        fc.assert(
            fc.property(
                fc.array(eventArb, { maxLength: 50 }),
                fc.option(fc.record({ project_id: fc.string({ minLength: 1 }) }), { nil: undefined }),
                (buffer, extra) => {
                    const tagged = extra ? tagHistory(buffer, extra) : tagHistory(buffer);
                    expect(tagged).toHaveLength(buffer.length);
                    tagged.forEach((event, i) => {
                        expect(event.is_history).toBe(true);
                        // every original field except isHistory (and extra overrides) preserved
                        for (const [key, value] of Object.entries(buffer[i])) {
                            if (key === 'is_history') continue;
                            if (extra && key in extra) continue;
                            expect(event[key]).toEqual(value);
                        }
                        if (extra) {
                            expect(event.project_id).toBe(extra.project_id);
                        }
                    });
                }
            ),
            { numRuns: 200 }
        );
    });
});
