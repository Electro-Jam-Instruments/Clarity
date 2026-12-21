/**
 * CLAUDE CODE'S OWN RECORD OF EACH CONVERSATION: a transcript file per
 * conversation, <config>/projects/<folder>/<conversation id>.jsonl, where
 * <config> is CLAUDE_CONFIG_DIR or ~/.claude and <folder> is the working folder
 * with every character that is not a letter or digit made '-' (measured,
 * Claude Code 2.1.353). The folder name's case follows how the folder was
 * written, so on Windows it is matched without case.
 *
 * Claude Code in stream-json mode does not replay a conversation it resumes,
 * so this is where a resumed session's history comes from. Each 'user' and
 * 'assistant' entry carries message.content blocks in the shape stream-json
 * sends; a sub-agent's own entries (isSidechain) and Claude Code's own notes
 * (isMeta) are not part of the conversation shown. Every other entry type is
 * bookkeeping and skipped.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

const folderName = (cwd) => String(cwd || '').replace(/[^a-zA-Z0-9]/g, '-');

/** Where Claude Code keeps its transcripts for a working folder, or null when there are none. */
export function transcriptDir(cwd, env = process.env) {
    const root = path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
    const want = folderName(cwd);
    let names;
    try { names = fs.readdirSync(root); } catch { return null; }
    const insensitive = process.platform === 'win32';
    const found = names.find(n => (insensitive ? n.toLowerCase() === want.toLowerCase() : n === want));
    return found ? path.join(root, found) : null;
}

/** A conversation's transcript file, or null when it has none. */
export function transcriptFile(cwd, conversationId, env = process.env) {
    if (!conversationId || /[\\/]/.test(conversationId)) return null;
    const dir = transcriptDir(cwd, env);
    const file = dir && path.join(dir, `${conversationId}.jsonl`);
    return file && fs.existsSync(file) ? file : null;
}

/**
 * The folder's most recent conversation: the transcript written last, as
 * Claude Code's own --continue picks. null when there is none.
 */
export function latestConversation(cwd, env = process.env) {
    const dir = transcriptDir(cwd, env);
    if (!dir) return null;
    let newest = null;
    for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith('.jsonl')) continue;
        let mtime;
        try { mtime = fs.statSync(path.join(dir, name)).mtimeMs; } catch { continue; }
        if (!newest || mtime > newest.mtime) newest = { id: name.slice(0, -'.jsonl'.length), mtime };
    }
    return newest?.id || null;
}

/**
 * The conversation as stream-json events, oldest first, ready for the
 * normalizer: the user and assistant entries of the main conversation, and its
 * compaction boundaries. Lines that do not parse are skipped.
 * @returns {Object[]}
 */
export function transcriptEvents(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    const events = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        if (entry.isSidechain || entry.isMeta) continue;
        if ((entry.type === 'user' || entry.type === 'assistant') && entry.message) {
            events.push({ type: entry.type, message: entry.message, parent_tool_use_id: null });
        } else if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
            events.push({ type: 'system', subtype: 'compact_boundary', compact_metadata: entry.compactMetadata || entry.compact_metadata });
        }
    }
    return events;
}
