// clarity-server/lib/sentBy.js
//
// THE SENDER A PROGRAM GIVES WITH A MESSAGE (#168, shared/config/sentBy.js).
//
// KEPT OVER A RESTART. An agent replays a resumed conversation without it, so
// each marked message has one line in the account's private folder:
//   <project>/<conversation>.jsonl   { folder, words, nth, sent_by }
// `words` is a hash of the words its agent got (with the line above them, #148),
// never the words, and nth says which of the messages with those words it is.
// As its turn ends, one more line says how far its answer goes:
//   { folder, words, nth, answer: { length, hash } }
// of all the reply text of the turn, without its spaces. A line that cannot be
// read counts as none. The file goes when its conversation does (forgetSenders).

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { LINE_END, SAID_LENGTH, SENDER_KINDS, isUnattended, wordsForAgent } from '../../shared/config/sentBy.js';
import { clientName } from './controlLog.js';
import { isInsideFolder } from './insideFolder.js';
import { folderName, plainId } from './pictures.js';

/**
 * What unified:send-message's sent_by says, or null: a field that cannot be read
 * (another kind, no name) counts as no field, and the message is still taken.
 * `to` is a name as `name` is; one that cannot be read is left out.
 * @returns {{ kind: string, name: string, subject?: string, to?: string }|null}
 */
export function readSentBy(field) {
    const name = clientName(field?.name);
    if (!SENDER_KINDS.includes(field?.kind) || !name) return null;
    const subject = typeof field.subject === 'string' ? field.subject.replace(/[\s\p{C}]+/gu, ' ').trim().slice(0, SAID_LENGTH).trim() : '';
    const to = isUnattended(field) ? clientName(field.to) : null;
    return { kind: field.kind, name, ...(subject ? { subject } : {}), ...(to ? { to } : {}) };
}

let root = null;

/** Where the senders are kept. Never called (tests, temporary runs): none are. */
export function initSenders({ dir }) {
    root = dir;
}

const fileOf = ({ project_id: key, conversation_id: conversation }) =>
    (root && key && conversation ? path.join(root, folderName(plainId(key)), `${folderName(conversation)}.jsonl`) : null);

// Agents replay the spaces of a text in their own ways, so those do not count.
const bare = (text) => String(text || '').replace(/\s+/g, '');
const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex');
// On a message that came back: that hash, of what the agent replayed. The line may
// have been made in other words then. Never sent to a page: JSON leaves a symbol out.
const REPLAYED = Symbol('words');
/** A message's words, as its agent got them, as a hash. */
export const wordsOf = (m) => m[REPLAYED] ?? hashOf(bare(wordsForAgent(m)));
const isPrompt = (m) => m.secondary_type === 'user_text';
const isReply = (m) => m.secondary_type === 'assistant_text' && !m.metadata?.parent_tool_use_id;

function addLine(where, line) {
    const file = fileOf(where);
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify({ folder: where.folder, ...line }) + '\n', 'utf8');
    } catch (e) {
        console.warn(`[SENT-BY] Could not remember who sent a message (${e.message})`);
    }
}

/**
 * Remember who sent a message, for when its conversation is resumed.
 * @param {Object[]} history - the session's, with the message in it
 * @param {Map<string, number>} [dropped] - messages no longer in it, counted by their words
 * @returns {{ words: string, nth: number }|null} which message it is, for recordAnswer
 */
export function recordSentBy(message, history, dropped, where) {
    if (!message?.sent_by || !fileOf(where)) return null;
    const words = wordsOf(message);
    const before = history.slice(0, Math.max(0, history.findIndex(m => m.id === message.id)));
    const nth = (dropped?.get(words) || 0) + before.filter(m => isPrompt(m) && wordsOf(m) === words).length;
    addLine(where, { words, nth, sent_by: message.sent_by });
    return { words, nth };
}

/**
 * Remember how far the answer to a message goes: all the reply text its turns
 * brought by now. `which` is what recordSentBy gave for it.
 */
export function recordAnswer(which, messageId, history, where) {
    if (!which) return;
    const text = history.filter(m => isReply(m) && m.turn_sent_by?.message_id === messageId).map(m => bare(m.text_content)).join('');
    addLine(where, { ...which, answer: { length: text.length, hash: hashOf(text) } });
}

function readLines(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    return text.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } }).filter(l => l && typeof l === 'object');
}

/**
 * A replayed message without the line its agent got above it. The line is known by
 * how it ends: what comes before that is as it was when the message was sent.
 */
function withoutLine(message) {
    const lineEnd = bare(LINE_END);
    const cut = (text) => {
        const start = bare(text).indexOf(lineEnd);
        if (start < 0) return text;
        let at = 0;
        for (let seen = 0; seen < start + lineEnd.length; at++) if (/\S/.test(text[at])) seen++;
        return text.slice(at).trimStart();
    };
    const { content } = message;
    const first = Array.isArray(content) ? content.findIndex(b => b?.type === 'text') : -1;
    return {
        ...message, text_content: cut(message.text_content || ''),
        content: typeof content === 'string' ? cut(content) : first < 0 ? content : content.map((b, i) => (i === first ? { ...b, text: cut(b.text) } : b))
    };
}

/**
 * A resumed conversation's messages, the marked ones with their sender again, and
 * what their turns brought with whose turn it was (turn_sent_by), as it was live.
 */
export function restoreSentBy(history, dropped, where) {
    const file = fileOf(where);
    const senders = new Map(), answers = new Map();
    for (const { words, nth, sent_by: sentBy, answer } of file ? readLines(file) : []) {
        const which = `${words} ${nth}`;
        const sender = readSentBy(sentBy);
        if (sender) senders.set(which, { ...sender, ...(typeof sentBy.to === 'string' ? { to: sentBy.to } : {}) });
        if (Number.isInteger(answer?.length)) answers.set(which, [...(answers.get(which) || []), answer]);
    }
    if (!senders.size) return history;
    const seen = new Map(dropped);
    const list = [...history];
    const calls = new Map();   // tool call -> the turn it was made in: a sub-agent's work is of that one
    let turn = null, end = -1;
    for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (isPrompt(m)) {
            const words = wordsOf(m);
            const nth = seen.get(words) || 0;
            seen.set(words, nth + 1);
            const which = `${words} ${nth}`;
            const sender = senders.get(which);
            // One with its sender already came back with its pictures, as it was sent: no line.
            if (sender && !m.sent_by) {
                const back = { ...m, sent_by: sender, [REPLAYED]: words };
                list[i] = isUnattended(sender) ? withoutLine(back) : back;
            }
            turn = isUnattended(sender) ? { ...sender, message_id: m.id } : null;
            end = turn ? answerEnd(list, i, answers.get(which) || []) : -1;
            continue;
        }
        // Past the answer it is a turn of the agent's own, or one whose message the
        // agent left out: shown. No end known: the steps are the turn's, its text is shown.
        if (turn && (end >= 0 ? i > end : isReply(m))) turn = null;
        const parent = m.metadata?.parent_tool_use_id || m.metadata?.agent_work;
        const owner = calls.has(parent) ? calls.get(parent) : turn;
        if (m.type === 'tool_call' && m.metadata?.tool_id) calls.set(m.metadata.tool_id, owner);
        if (owner && m.message_type !== 'SYSTEM:error') list[i] = { ...m, turn_sent_by: owner };
    }
    return list;
}

/** Where the answer to the message at `start` ends: the last message of it, or -1 when no kept answer is there. */
function answerEnd(list, start, answers) {
    let text = '', end = -1;
    for (let i = start + 1; i < list.length && !isPrompt(list[i]); i++) {
        if (!isReply(list[i])) continue;
        text += bare(list[i].text_content);
        if (answers.some(a => a.length > 0 && a.length <= text.length && hashOf(text.slice(0, a.length)) === a.hash)) {
            if (end < 0 || answers.some(a => a.length === text.length && hashOf(text) === a.hash)) end = i;
        }
    }
    return end;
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
