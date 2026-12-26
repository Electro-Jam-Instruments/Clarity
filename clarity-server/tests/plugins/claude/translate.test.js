// Claude Code's stream-json made into Clarity's messages (plugins/claude/translate.js):
// what the old session manager did around the normalizer, event by event.

import { describe, test, expect } from '@jest/globals';
import { createTranslator, runningAgents } from '../../../plugins/claude/translate.js';

const reply = (used, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: used, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } });

test('init: a turn starts, and its row names the model in the app\'s words, at the session\'s effort', () => {
    const t = createTranslator({ model: 'opus', effort: 'high', describeModel: (id) => (id === 'claude-opus-5-5' ? 'Opus 5.5' : id) });
    const out = t.take({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: ['Read'] });
    expect(out.init).toBeTruthy();
    expect(out.messages[0]).toMatchObject({ secondary_type: 'session_init', metadata: expect.objectContaining({ model_name: 'Opus 5.5', effort: 'high' }) });
});

test('progress is counted, never a row, and said once when the turn ends', () => {
    const t = createTranslator();
    expect(t.take({ type: 'tool_progress', tool_name: 'Read' }).messages).toEqual([]);
    expect(t.take({ type: 'system', subtype: 'task_progress', last_tool_name: 'Grep' }).messages).toEqual([]);
    const end = t.take({ type: 'result', subtype: 'success', result: 'done' });
    expect(end.result).toBeTruthy();
    expect(end.messages.map(m => m.text_content)).toEqual(['Working... 2 tool operations completed (last: Grep)']);
    expect(t.take({ type: 'result', subtype: 'success' }).messages).toEqual([]);
});

test('a sub-agent\'s finish (task_notification) is a row, not progress', () => {
    const t = createTranslator();
    expect(t.take({ type: 'system', subtype: 'task_notification', task_id: 'a1', status: 'completed', summary: 'Done.' }).messages).toHaveLength(1);
});

test('says when a compaction starts and ends: its boundary, its result, or the end of the turn (#151)', () => {
    const t = createTranslator();
    const status = (over) => ({ type: 'system', subtype: 'status', ...over });
    const ends = [{ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } },
        status({ status: null, compact_result: 'failed' }), { type: 'result', subtype: 'success', result: 'ok' }];
    for (const end of ends) {
        expect(t.take(status({ status: 'compacting' })).compacting).toBe(true);
        expect(t.take(status({ status: 'compacting' }))).not.toHaveProperty('compacting');
        expect(t.take(status({ status: 'requesting' }))).not.toHaveProperty('compacting');
        expect(t.take(end).compacting).toBe(false);
        expect(t.take(end)).not.toHaveProperty('compacting');
    }
});

test('one "compacting" per compaction: repeats dropped until its boundary or the result', () => {
    const t = createTranslator();
    const compacting = { type: 'system', subtype: 'status', status: 'compacting' };
    expect(t.take(compacting).messages).toHaveLength(1);
    expect(t.take(compacting).messages).toEqual([]);
    t.take({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } });
    expect(t.take(compacting).messages).toHaveLength(1);
});

test('context used: each main reply\'s request; the window from the result, for the live model; unchanged is not said again', () => {
    const t = createTranslator();
    t.take({ type: 'system', subtype: 'init', model: 'm1' });
    expect(t.take(reply(5000)).usage).toEqual({ used: 5000, size: null });
    expect(t.take(reply(5000)).usage).toBeUndefined();
    expect(t.take(reply(9000, 'toolu_sub')).usage).toBeUndefined();
    expect(t.take({ type: 'result', modelUsage: { m0: { contextWindow: 1 }, m1: { contextWindow: 200000 } } }).usage).toEqual({ used: 5000, size: 200000 });
});

test('a model launched at a chosen size has it from the first reply', () => {
    const t = createTranslator({ model: 'claude-opus-5-5[1m]' });
    expect(t.take(reply(100)).usage).toEqual({ used: 100, size: 1000000 });
});

test('the background tasks: the running sub-agents, never a row; awaited ones and shell tasks are not counted', () => {
    const t = createTranslator();
    const out = t.take({ type: 'system', subtype: 'background_tasks_changed', tasks: [
        { task_id: 'a1', subtype: 'x', subagent_type: 'Explore', description: 'Look' },
        { task_id: 'a2', subagent_type: 'Plan', awaited: true },
        { task_id: 'b1', description: 'npm test' },
    ] });
    expect(out.messages).toEqual([]);
    expect(out.agents).toEqual([{ key: 'a1', name: 'Explore' }]);
    expect(runningAgents(null)).toEqual([]);
});

test('a control response is not a row', () => {
    const t = createTranslator();
    expect(t.take({ type: 'control_response', response: { subtype: 'success' } })).toMatchObject({ messages: [], control: expect.any(Object) });
});
