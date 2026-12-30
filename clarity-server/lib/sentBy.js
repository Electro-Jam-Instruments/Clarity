// clarity-server/lib/sentBy.js
//
// THE SENDER A PROGRAM GIVES WITH A MESSAGE (#168, shared/config/sentBy.js).
//
// KEPT OVER A RESTART. An agent replays a resumed conversation without it, so
// each marked message has one line in the account's private folder:
//   <project>/<conversation>.jsonl   { folder, words, nth, sent_by }
// `words` is a hash of the message's words, never the words, and nth says which
// of the messages with those words it is. A line that cannot be read counts as
// no mark. The file goes when its conversation does (forgetSenders).

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { SENDER_KINDS } from '../../shared/config/sentBy.js';
import { clientName } from './controlLog.js';
import { isInsideFolder } from './insideFolder.js';
import { folderName, plainId } from './pictures.js';

const SUBJECT_LENGTH = 100;

/**
 * What unified:send-message's sent_by says, or null: a field that cannot be read
 * (another kind, no name) counts as no field, and the message is still taken.
 * @returns {{ kind: string, name: string, subject?: string }|null}
 */
export function readSentBy(field) {
    const name = clientName(field?.name);
    if (!SENDER_KINDS.includes(field?.kind) || !name) return null;
    const subject = typeof field.subject === 'string' ? field.subject.replace(/[\s\p{C}]+/gu, ' ').trim().slice(0, SUBJECT_LENGTH).trim() : '';
    return { kind: field.kind, name, ...(subject ? { subject } : {}) };
}

let root = null;

/** Where the senders are kept. Never called (tests, temporary runs): none are. */
export function initSenders({ dir }) {
    root = dir;
}

const fileOf = ({ project_id: key, conversation_id: conversation }) =>
    (root && key && conversation ? path.join(root, folderName(plainId(key)), `${folderName(conversation)}.jsonl`) : null);

/** A message's words as a hash. Agents replay the spaces in it in their own ways, so those do not count. */
export const wordsOf = (m) => crypto.createHash('sha256').update(String(m.text_content || '').replace(/\s+/g, '')).digest('hex');
const isPrompt = (m) => m.secondary_type === 'user_text';

/**
 * Remember who sent a message, for when its conversation is resumed.
 * @param {Object[]} history - the session's, with the message in it
 * @param {Map<string, number>} [dropped] - messages no longer in it, counted by their words
 */
export function recordSentBy(message, history, dropped, where) {
    const file = message?.sent_by ? fileOf(where) : null;
    if (!file) return;
    const words = wordsOf(message);
    const before = history.slice(0, Math.max(0, history.findIndex(m => m.id === message.id)));
    const nth = (dropped?.get(words) || 0) + before.filter(m => isPrompt(m) && wordsOf(m) === words).length;
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify({ folder: where.folder, words, nth, sent_by: message.sent_by }) + '\n', 'utf8');
    } catch (e) {
        console.warn(`[SENT-BY] Could not remember who sent a message (${e.message})`);
    }
}

function readLines(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    return text.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } }).filter(l => l && typeof l === 'object');
}

/** A resumed conversation's messages, the marked ones with their sender again. */
export function restoreSentBy(history, dropped, where) {
    const file = fileOf(where);
    const senders = new Map();
    for (const { words, nth, sent_by: sentBy } of file ? readLines(file) : []) {
        const sender = readSentBy(sentBy);
        if (sender) senders.set(`${words} ${nth}`, sender);
    }
    if (!senders.size) return history;
    const seen = new Map(dropped);
    return history.map(m => {
        if (!isPrompt(m)) return m;
        const words = wordsOf(m);
        const nth = seen.get(words) || 0;
        seen.set(words, nth + 1);
        const sender = senders.get(`${words} ${nth}`);
        return sender ? { ...m, sent_by: sender } : m;
    });
}

/**
 * A project was deleted with its folder, and so its conversations: their senders
 * go. Another server of this account can have a project of this id elsewhere, so
 * only what was said in THAT folder goes.
 */
export function forgetSenders(projectId, folder) {
    if (!root) return;
    const dir = path.join(root, folderName(projectId));
    const same = (a) => typeof a === 'string' && isInsideFolder(a, folder) && isInsideFolder(folder, a);
    try {
        if (!fs.existsSync(dir)) return;
        for (const name of fs.readdirSync(dir)) {
            // No line can be read: it marks nothing, for anyone.
            if (readLines(path.join(dir, name)).every(l => same(l.folder))) fs.rmSync(path.join(dir, name));
        }
        if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    } catch (e) {
        console.warn(`[SENT-BY] Could not remove the senders of a deleted project (${e.message})`);
    }
}
