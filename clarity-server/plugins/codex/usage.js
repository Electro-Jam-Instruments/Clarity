// What Codex used (#171), from its session files: a token_count after each call,
// with the call's own counts and the session's running total. The same total
// again is a repeat of the one before. The model and effort are those of the turn
// it is in. A sub-agent has a session file of its own that names its parent, and
// its parent's total does not include it. Codex counts cached tokens in its input.
// Each turn names the folder it ran in. The session's own is the one it began in,
// which is another once the project's folder has moved (#180).

import os from 'os';
import path from 'path';
import { filesUnder, inRange, recordsOf, sameFolder } from '../../lib/tokenUsage.js';

export async function codexUsage({ cwd, from, to }) {
    const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
    const entries = [];
    for (const file of filesUnder(root, n => n.endsWith('.jsonl'), from)) {
        let meta = null, turn = {}, total = null;
        for await (const { type, timestamp, payload = {} } of recordsOf(file, ['"session_meta"', '"turn_context"', '"token_count"'])) {
            if (type === 'session_meta' && !meta) {
                meta = payload;
            } else if (type === 'turn_context') {
                turn = payload;
            } else if (meta && payload.type === 'token_count' && payload.info && payload.info.total_token_usage.total_tokens !== total) {
                total = payload.info.total_token_usage.total_tokens;
                if (!inRange(timestamp, { from, to }) || !sameFolder(turn.cwd || meta.cwd, cwd)) continue;
                const u = payload.info.last_token_usage, written = u.cache_write_input_tokens ?? 0;
                entries.push({
                    model: turn.model, effort: turn.effort, sub_agent: !!meta.parent_thread_id,
                    input_tokens: u.input_tokens - u.cached_input_tokens - written, output_tokens: u.output_tokens,
                    cache_read_tokens: u.cached_input_tokens, cache_write_tokens: written,
                });
            }
        }
    }
    return entries;
}
