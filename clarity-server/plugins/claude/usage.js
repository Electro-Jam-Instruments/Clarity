// What Claude Code used (#171), from its transcripts: each reply has its time,
// model, effort and counts. A sub-agent has a file of its own, in the folder
// named for its conversation. A reply is written on one line per part, each with
// the reply's whole counts, so it is counted once, by its id. A forked sub-agent's
// file also holds its parent's replies: they stay the parent's.

import path from 'path';
import { filesUnder, inRange, recordsOf } from '../../lib/tokenUsage.js';
import { transcriptDir } from './transcripts.js';

export async function claudeUsage({ cwd, from, to }) {
    const dir = transcriptDir(cwd);
    if (!dir) return [];
    const replies = new Map();
    for (const file of filesUnder(dir, n => n.endsWith('.jsonl'), from)) {
        const ownFile = path.dirname(file) !== dir;
        for await (const e of recordsOf(file, ['"assistant"'])) {
            const { id, model, usage } = e.message || {};
            if (e.type !== 'assistant' || !id || !usage || model === '<synthetic>' || !inRange(e.timestamp, { from, to })) continue;
            replies.set(id, {
                model, effort: e.effort || null, sub_agent: (ownFile || !!e.isSidechain) && replies.get(id)?.sub_agent !== false,
                input_tokens: usage.input_tokens, output_tokens: usage.output_tokens,
                cache_read_tokens: usage.cache_read_input_tokens, cache_write_tokens: usage.cache_creation_input_tokens,
            });
        }
    }
    return [...replies.values()];
}
