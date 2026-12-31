// clarity-server/lib/pictures.js
//
// THE PICTURES OF A CONVERSATION (#139). A picture's bytes never travel in a
// message or the history: each is kept here once, and the message carries
//   images: [{ id, name, mime, size, url, alt? }]
// so every page and every program following the session can fetch it.
//
// Kept in the account's private folder, one folder per project:
//   <id>                           the bytes. id is their SHA-256, so the same
//                                  picture has the same address live, in history
//                                  and after a restart.
//   <id>.txt                       the alt text an agent wrote for it, when it came
//                                  with none (lib/describePictures.js).
//   conversations/<conversation>.jsonl  each message of it that has pictures, one
//                                  a line, as it was sent.
// A resumed conversation gets its pictures back from that record
// (restorePictures), not from what the agent replays: Copilot replays only the
// words, no agent replays a name, and a file an agent named may have changed.
// A picture stays as long as its conversation does (Brett, 2026-12-24): it goes
// when its project is deleted with its folder (forgetPictures), and only then.
//
// What a picture IS is read from its bytes, never taken from the sender: only
// the five kinds below are kept and served, so none can be a page or a script.

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isInsideFolder } from './insideFolder.js';
import { asReplayed, wordsForAgent } from '../../shared/config/sentBy.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;   // a file an agent names; a sent one is bounded by the socket
const MAX_FILES = 10;                      // pictures one reply can name
const ID = /^[0-9a-f]{64}$/;

let root = null;

/** Where pictures are kept. Never called (tests, temporary runs): a folder of this process, removed as it exits. */
export function initPictures({ dir }) {
    root = dir;
}

function rootDir() {
    if (!root) {
        const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-pictures-'));
        process.once('exit', () => fs.rmSync(temporary, { recursive: true, force: true }));
        root = temporary;
    }
    return root;
}

/** A session's project as this server names it: clients send "<server_id>:<project_id>". */
export const plainId = (key) => String(key).slice(String(key).indexOf(':') + 1);
// Dots and stars encoded too: no id can name another folder.
export const folderName = (id) => encodeURIComponent(id).replace(/[.*]/g, c => `%${c.charCodeAt(0).toString(16)}`);
const projectDir = (projectId) => path.join(rootDir(), folderName(projectId));

function mimeOf(bytes) {
    const text = bytes.subarray(0, 12).toString('latin1');
    if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
    if (text.startsWith('\xff\xd8\xff')) return 'image/jpeg';
    if (text.startsWith('GIF87a') || text.startsWith('GIF89a')) return 'image/gif';
    if (text.startsWith('RIFF') && text.slice(8) === 'WEBP') return 'image/webp';
    if (text.startsWith('BM')) return 'image/bmp';
    return null;
}

/**
 * Keep a picture. One that cannot be kept (not a picture, no project, the disk
 * refused) still has its entry, with no id and no url, so a message's
 * pictures stay in step with its [Image] marks.
 * @returns {{ id: string|null, name: string|null, mime: string|null, size: number, url: string|null, alt?: string }}
 */
function keep(bytes, { name = null, project_id: key }) {
    const mime = mimeOf(bytes);
    const none = { id: null, name, mime, size: bytes.length, url: null };
    if (!mime || !key) return none;
    const projectId = plainId(key);
    const id = crypto.createHash('sha256').update(bytes).digest('hex');
    try {
        const dir = projectDir(projectId);
        const file = path.join(dir, id);
        fs.mkdirSync(dir, { recursive: true });
        if (!fs.existsSync(file)) {
            const tmp = `${file}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, bytes);
            fs.renameSync(tmp, file);
        }
        return withWords({ id, name, mime, size: bytes.length, url: `/api/projects/${encodeURIComponent(projectId)}/images/${id}` }, key);
    } catch (e) {
        console.warn(`[PICTURES] Could not keep a picture (${e.message})`);
        return none;
    }
}

const wordsFile = (key, id) => path.join(projectDir(plainId(key)), `${id}.txt`);

/** The alt text an agent wrote for a kept picture, or null. */
export function pictureWords(key, id) {
    try { return fs.readFileSync(wordsFile(key, id), 'utf8') || null; } catch { return null; }
}

/** Keep the alt text an agent wrote for a picture. */
export function keepPictureWords(key, id, words) {
    fs.writeFileSync(wordsFile(key, id), words, 'utf8');
}

/** A message's picture with the words written for it, unless it came with its own. */
function withWords(picture, key) {
    const alt = picture.id && !picture.alt ? pictureWords(key, picture.id) : null;
    return alt ? { ...picture, alt } : picture;
}

const recordFile = ({ project_id: key, conversation_id: conversation }) =>
    path.join(projectDir(plainId(key)), 'conversations', `${encodeURIComponent(conversation)}.jsonl`);

// Which message this is: whose, its words, and how many before it have the same.
// Agents replay the spaces between a message's pieces in their own ways.
const USER = 'user_text', REPLY = 'assistant_text';
const bare = (text) => String(text || '').replace(/\s+/g, '');
const keyOf = (m) => (m.secondary_type === USER || m.secondary_type === REPLY ? `${m.secondary_type}:${bare(wordsForAgent(m))}` : null);
const NO_WORDS = `${USER}:`;

/**
 * Remember a message that has pictures, for when its conversation is resumed.
 * history: the session's, with the message already in it (a prompt), or not yet (a reply).
 */
export function recordPictures(message, history, where) {
    if (!where.project_id || !where.conversation_id || !message.images?.length) return;
    const own = history.findIndex(m => m.id === message.id);
    const before = own < 0 ? history : history.slice(0, own);
    const nth = (m, list) => list.filter(x => keyOf(x) === keyOf(m)).length;
    const line = { folder: where.folder, key: keyOf(message), nth: nth(message, before), message };
    // WHERE IT GOES, for an agent that leaves the message out (Copilot, one with
    // no words): after this prompt, and after the last answer given by then.
    const p = before.findLastIndex(m => m.secondary_type === USER);
    line.after = {
        prompt: p < 0 ? null : { key: keyOf(before[p]), nth: nth(before[p], before.slice(0, p)) },
        answer: bare(history.slice(p + 1).findLast(m => m.secondary_type === REPLY)?.text_content)
    };
    try {
        const file = recordFile(where);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify(line) + '\n', 'utf8');
    } catch (e) {
        console.warn(`[PICTURES] Could not remember a message's pictures (${e.message})`);
    }
}

function readRecord(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    return text.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });   // a line cut short, the last end
}

const findNth = (list, key, nth) => list.findIndex(m => keyOf(m) === key && nth-- === 0);

/** Put back a message the agent left out. Its place gone too (a shortened conversation): it stays out. */
function putBack(list, { message, after }) {
    const start = after.prompt ? findNth(list, after.prompt.key, after.prompt.nth) : -1;
    if (after.prompt && start < 0) return;
    const next = list.findIndex((m, i) => i > start && m.secondary_type === USER);
    const end = next < 0 ? list.length : next;
    let at = start + 1;
    if (after.answer) {
        const i = list.findIndex((m, n) => n > start && n < end && m.secondary_type === REPLY && bare(m.text_content).startsWith(after.answer));
        if (i < 0) return;
        at = i + 1;
        // With nothing between them, the answer before it and its own arrived as one.
        const whole = String(list[i].text_content);
        let cut = 0;
        for (let seen = 0; seen < after.answer.length; cut++) if (/\S/.test(whole[cut])) seen++;
        if (bare(whole.slice(cut))) {
            const part = (text, over) => ({ ...list[i], content: text, text_content: text, ...over });
            list.splice(i, 1, part(whole.slice(0, cut)), part(whole.slice(cut), { id: `${list[i].id}-2` }));
        }
    }
    list.splice(at, 0, { ...message, is_history: true });
}

/** A resumed conversation's messages, those recorded with pictures as they were sent. */
export function restorePictures(history, where) {
    if (!where.project_id || !where.conversation_id) return history;
    const list = [...history];
    for (const line of readRecord(recordFile(where))) {
        const { key, nth, message } = line;
        message.images = message.images.map(p => withWords(p, where.project_id));
        const i = findNth(list, key, nth);
        if (i >= 0) {
            const { images, content, text_content, sent_by } = message;
            list[i] = message.secondary_type === USER
                ? { ...asReplayed(list[i]), images, content, text_content, ...(sent_by ? { sent_by } : {}) }
                : { ...list[i], images };
        } else if (key === NO_WORDS) putBack(list, line);
    }
    return list;
}

/**
 * A project was deleted with its folder, and so its conversations: their
 * pictures go. Servers of one account share this folder and can each have a
 * project of this id, so only what was said in THAT folder goes, and a picture
 * another conversation has stays.
 */
export function forgetPictures(projectId, folder) {
    const dir = projectDir(projectId);
    const records = path.join(dir, 'conversations');
    const same = (a) => typeof a === 'string' && isInsideFolder(a, folder) && isInsideFolder(folder, a);
    try {
        if (!fs.existsSync(dir)) return;
        const still = new Set();
        for (const name of fs.existsSync(records) ? fs.readdirSync(records) : []) {
            const file = path.join(records, name);
            const lines = readRecord(file);
            if (lines.length && lines.every(l => same(l.folder))) fs.rmSync(file);
            else for (const l of lines) for (const p of l.message?.images || []) still.add(p.id);
        }
        for (const name of fs.readdirSync(dir)) if (ID.test(name.replace(/\.txt$/, '')) && !still.has(name.replace(/\.txt$/, ''))) fs.rmSync(path.join(dir, name));
        if (!still.size) fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
        console.warn(`[PICTURES] Could not remove the pictures of a deleted project (${e.message})`);
    }
}

/** A kept picture: { bytes, mime }, or null. */
export function readPicture(key, id) {
    if (!ID.test(id)) return null;
    try {
        const bytes = fs.readFileSync(path.join(projectDir(plainId(key)), id));
        return { bytes, mime: mimeOf(bytes) };
    } catch { return null; }
}

const isPicture = (b) => b?.type === 'image';
export const hasPictures = (content) => Array.isArray(content) && content.some(isPicture);

/**
 * A person's message with its pictures kept: each image block becomes an
 * [Image] mark, and `images` has them in the same order.
 * @param {Object[]} blocks - { type: 'image', source: { data } } or ACP's { type: 'image', data }, either with a name
 */
export function takePictures(blocks, where) {
    return {
        content: blocks.map(b => (isPicture(b) ? { type: 'text', text: '[Image]' } : b)),
        images: blocks.filter(isPicture).map(b => ({
            ...keep(Buffer.from(String(b.source?.data ?? b.data ?? ''), 'base64'), {
                ...where, name: typeof b.name === 'string' && b.name.trim() ? path.win32.basename(b.name.trim()).slice(0, 200) : null
            }),
            // The sender's own words for it always win over ones an agent wrote (#152).
            ...(typeof b.alt === 'string' && b.alt.trim() ? { alt: b.alt.replace(/\s+/g, ' ').trim().slice(0, 1000) } : {})
        }))
    };
}

const EXT = '\\.(?:png|jpe?g|gif|webp|bmp)';
// Markdown ![alt](path) and [words](path), `path`, and a bare path without spaces.
const NAMED = new RegExp([
    `(!?)\\[([^\\]\\n]*)\\]\\((?:<([^>\\n]+${EXT})>|([^)\\s]+${EXT}))(?:\\s+"[^"\\n]*")?\\)`,
    `\`([^\`\\n]+${EXT})\``,
    `((?:[A-Za-z]:)?[\\w.\\-\\\\/]+${EXT})(?![\\w/\\\\])`
].join('|'), 'gi');

/**
 * The pictures a reply names by their path in the project folder, kept as they
 * are now. Only files really inside the folder: links are followed first, then
 * checked. A web address, a missing file and anything else are left as text.
 */
export function picturesNamed(text, workingDir, where) {
    const found = new Map();   // real path -> entry
    if (!workingDir) return [];
    for (const [, bang, words, angled, target, coded, bare] of String(text || '').matchAll(NAMED)) {
        if (found.size >= MAX_FILES) break;
        let named = angled || target || coded || bare;
        if (angled || target) { try { named = decodeURIComponent(named); } catch { /* a plain % in a name */ } }
        named = named.replace(/^file:\/\/\/?/i, '');
        if (/^[a-z][a-z0-9+.-]+:/i.test(named) || named.startsWith('//') || named.startsWith('\\\\')) continue;
        try {
            const file = fs.realpathSync(path.resolve(workingDir, named));
            if (found.has(file) || !isInsideFolder(file, fs.realpathSync(workingDir), { allowSame: false })) continue;
            const { size } = fs.statSync(file);
            if (size > MAX_FILE_BYTES) continue;
            const picture = keep(fs.readFileSync(file), { ...where, name: path.basename(file) });
            if (picture.url) found.set(file, bang && words.trim() ? { ...picture, alt: words.trim() } : picture);
        } catch { /* no such file: it is only text */ }
    }
    return [...found.values()];
}
