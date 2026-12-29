// What Grok used (#171), from each session's usage.json: totals per turn and
// model, with the time the turn ended. So a turn counts whole, by when it ended.
// A sub-agent is a session of its own, named in its parent's subagents folder.
// The effort is the session's. Grok counts cached tokens in its input.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { inRange, sameFolder } from '../../lib/tokenUsage.js';

const read = (...parts) => { try { return JSON.parse(fs.readFileSync(path.join(...parts), 'utf8')); } catch { return null; } };
const list = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const decoded = (name) => { try { return decodeURIComponent(name); } catch { return null; } };

export async function grokUsage({ cwd, from, to }) {
    const root = path.join(process.env.GROK_HOME || path.join(os.homedir(), '.grok'), 'sessions');
    // Named for the folder, encoded; with either slash, so one folder can have two.
    const sessions = list(root).filter(n => sameFolder(decoded(n), cwd)).flatMap(n => list(path.join(root, n)).map(id => ({ id, dir: path.join(root, n, id) })));
    const children = new Set(sessions.flatMap(({ dir }) => list(path.join(dir, 'subagents')).map(s => read(dir, 'subagents', s, 'meta.json')?.child_session_id)));
    return sessions.flatMap(({ id, dir }) => {
        const effort = read(dir, 'summary.json')?.reasoning_effort;
        return (read(dir, 'usage.json')?.turns || []).filter(t => inRange(t.endedAt, { from, to })).flatMap(t =>
            Object.entries(t.modelUsage || {}).map(([model, u]) => ({
                model, effort, sub_agent: children.has(id),
                input_tokens: u.inputTokens - u.cachedReadTokens - u.cacheCreationTokens, output_tokens: u.outputTokens,
                cache_read_tokens: u.cachedReadTokens, cache_write_tokens: u.cacheCreationTokens,
            })));
    });
}
