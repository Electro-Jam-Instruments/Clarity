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
//   conversations/<conversation>.jsonl  each message of it that has pictures, one
//                                  a line, as it was sent.
// A resumed conversation gets its pictures back from that record
// (restorePictures), not from what the agent replays: Copilot replays only the
// words, no agent replays a name, and a file an agent named may have changed.
// A picture stays as long as its conversation does (Brett, 2026-12-24). Nothing
// here deletes one.
//
// What a picture IS is read from its bytes, never taken from the sender: only
// the five kinds below are kept and served, so none can be a page or a script.

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isInsideFolder } from './insideFolder.js';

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
const plainId = (key) => String(key).slice(String(key).indexOf(':') + 1);
// Dots and stars encoded too: no id can name another folder.
const projectDir = (projectId) => path.join(rootDir(), encodeURIComponent(projectId).replace(/[.*]/g, c => `%${c.charCodeAt(0).toString(16)}`));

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
 * @returns {{ id: string|null, name: string|null, mime: string|null, size: number, url: string|null }}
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
        return { id, name, mime, size: bytes.length, url: `/api/projects/${encodeURIComponent(projectId)}/images/${id}` };
    } catch (e) {
        console.warn(`[PICTURES] Could not keep a picture (${e.message})`);
        return none;
    }
}

const recordFile = ({ project_id: key, conversation_id: conversation }) =>
    path.join(projectDir(plainId(key)), 'conversations', `${encodeURIComponent(conversation)}.jsonl`);

// Which message this is: whose, its words, and how many before it have the same.
// Agents replay the spaces between a message's pieces in their own ways.
const kindOf = (m) => (m.secondary_type === 'user_text' || m.secondary_type === 'assistant_text' ? m.secondary_type : null);
const keyOf = (m) => `${kindOf(m)}:${String(m.text_content || '').replace(/\s+/g, '')}`;

/** Remember a message that has pictures, for when its conversation is resumed. history: what came before it. */
export function recordPictures(message, history, where) {
    if (!where.project_id || !where.conversation_id || !message.images?.length) return;
    const key = keyOf(message);
    const line = {
        key, nth: history.filter(m => m.id !== message.id && keyOf(m) === key).length, images: message.images,
        ...(kindOf(message) === 'user_text' ? { content: message.content, text_content: message.text_content } : {})
    };
    try {
        const file = recordFile(where);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify(line) + '\n', 'utf8');
    } catch (e) {
        console.warn(`[PICTURES] Could not remember a message's pictures (${e.message})`);
    }
}

/** A resumed conversation's messages, those recorded with pictures as they were sent. */
export function restorePictures(history, where) {
    if (!where.project_id || !where.conversation_id) return history;
    let lines;
    try { lines = fs.readFileSync(recordFile(where), 'utf8').split('\n').filter(Boolean); } catch { return history; }
    const recorded = new Map();
    for (const line of lines) {
        try { const { key, nth, ...had } = JSON.parse(line); recorded.set(`${nth}:${key}`, had); } catch { /* a line cut short */ }
    }
    const seen = new Map();
    return history.map(m => {
        if (!kindOf(m)) return m;
        const key = keyOf(m), nth = seen.get(key) || 0;
        seen.set(key, nth + 1);
        const had = recorded.get(`${nth}:${key}`);
        return had ? { ...m, ...had } : m;
    });
}

/** A kept picture: { bytes, mime }, or null. */
export function readPicture(projectId, id) {
    if (!ID.test(id)) return null;
    try {
        const bytes = fs.readFileSync(path.join(projectDir(projectId), id));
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
        images: blocks.filter(isPicture).map(b => keep(Buffer.from(String(b.source?.data ?? b.data ?? ''), 'base64'), {
            ...where, name: typeof b.name === 'string' && b.name.trim() ? path.win32.basename(b.name.trim()).slice(0, 200) : null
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
