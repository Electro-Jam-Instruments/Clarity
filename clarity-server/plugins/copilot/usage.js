// What Copilot used (#171), from each session's events. A session that has usage
// records has every count, per call. An older one has only the output tokens of
// each message, and the rest is not known. Copilot counts cached tokens in its
// input. Its records do not say which calls were a sub-agent's.

import os from 'os';
import path from 'path';
import { filesUnder, inRange, recordsOf, sameFolder } from '../../lib/tokenUsage.js';

export async function copilotUsage({ cwd, from, to }) {
    const root = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state');
    const entries = [];
    for (const file of filesUnder(root, n => n === 'events.jsonl', from)) {
        const calls = [], messages = [];
        let ours = false, recorded = false;
        for await (const { type, timestamp, data = {} } of recordsOf(file, ['"session.start"', '"session.usage_record"', '"assistant.message"'])) {
            if (type === 'session.start') {
                ours = sameFolder(data.context?.cwd, cwd);
                if (!ours) break;
            } else if (type === 'session.usage_record') {
                recorded = true;
                const u = data.usage;
                if (inRange(timestamp, { from, to })) {
                    calls.push({
                        model: u.model, effort: u.reasoningEffort,
                        input_tokens: u.inputTokens - u.cacheReadTokens - u.cacheWriteTokens, output_tokens: u.outputTokens,
                        cache_read_tokens: u.cacheReadTokens, cache_write_tokens: u.cacheWriteTokens,
                    });
                }
            } else if (type === 'assistant.message' && inRange(timestamp, { from, to })) {
                messages.push({ model: data.model, output_tokens: data.outputTokens });
            }
        }
        if (ours) entries.push(...(recorded ? calls : messages));
    }
    return entries;
}
