// TOKENS USED BETWEEN TWO TIMES (#171), from the records each agent keeps on
// this computer. A plugin's usage() hook reads its agent's own files and gives
// one entry per reply, call or turn in the range; here they are added up per
// model and effort, the sub-agents apart.
//
// Counts only: no entry carries a word of a conversation. A count the agent does
// not keep is null, "not known" - never 0 - and so is a sum it is part of.

import fs from 'fs';
import path from 'path';
import readline from 'readline';

export const COUNTS = Object.freeze(['input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens']);

/** Whether a record's time is in the range: from it, up to but not including to. */
export const inRange = (at, { from, to }) => { const t = Date.parse(at); return t >= from.getTime() && t < to.getTime(); };

/** Every file under a folder that `wanted(name)` takes and that was written since `since`. A missing folder has none. */
export function filesUnder(dir, wanted, since) {
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    return names.flatMap(e => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return filesUnder(full, wanted, since);
        if (!wanted(e.name)) return [];
        try { return fs.statSync(full).mtimeMs >= since.getTime() ? [full] : []; } catch { return []; }
    });
}

/** Whether two folders are the same one, as Windows compares them. */
export const sameFolder = (a, b) => {
    const plain = (p) => { const r = path.resolve(String(p || '.')); return process.platform === 'win32' ? r.toLowerCase() : r; };
    return !!a && !!b && plain(a) === plain(b);
};

/** The records of a .jsonl file whose line has one of `marks`, one at a time: these files can be large. */
export async function* recordsOf(file, marks) {
    const input = fs.createReadStream(file, 'utf8');
    try {
        for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
            if (!marks.some(m => line.includes(m))) continue;
            let record;
            try { record = JSON.parse(line); } catch { continue; }   // a line still being written
            yield record;
        }
    } finally {
        input.destroy();   // the reader may stop early
    }
}

/** The entries added up, one row per model and effort, in the order first seen. */
function rowsOf(entries) {
    const rows = new Map();
    for (const e of entries) {
        const key = JSON.stringify([e.model ?? null, e.effort ?? null]);
        const row = rows.get(key) || { model: e.model ?? null, effort: e.effort ?? null, ...Object.fromEntries(COUNTS.map(c => [c, 0])) };
        for (const c of COUNTS) row[c] = row[c] === null || !Number.isFinite(e[c]) ? null : row[c] + e[c];
        rows.set(key, row);
    }
    return [...rows.values()];
}

/** What GET /api/projects/:project_id/usage says of a plugin's entries. */
export const sumUsage = (entries) => ({
    main: rowsOf(entries.filter(e => !e.sub_agent)),
    sub_agents: rowsOf(entries.filter(e => e.sub_agent)),
});
