// clarity-server/lib/pictures.js
//
// THE PICTURES OF A CONVERSATION (#139). A picture's bytes never travel in a
// message or the history: each is kept here once, and the message carries
//   images: [{ id, name, mime, size, url, alt? }]
// so every page and every program following the session can fetch it.
//
// Kept in the account's private folder, one folder per project:
//   <id>       the bytes. id is their SHA-256, so the same picture has the same
//              address live, in history and after a restart.
//   <id>.json  its name, and the conversations it is in.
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

function readNote(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

/**
 * Keep a picture. One that cannot be kept (not a picture, no project, the disk
 * refused) still has its entry, with no id and no url, so a message's
 * pictures stay in step with its [Image] marks.
 * @returns {{ id: string|null, name: string|null, mime: string|null, size: number, url: string|null }}
 */
function keep(bytes, { name = null, project_id: key, conversation_id: conversation = null }) {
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
        const note = readNote(`${file}.json`);
        const conversations = note.conversations || [];
        const next = {
            name: name || note.name || null,
            conversations: !conversation || conversations.includes(conversation) ? conversations : [...conversations, conversation]
        };
        if (JSON.stringify(next) !== JSON.stringify(note)) fs.writeFileSync(`${file}.json`, JSON.stringify(next), 'utf8');
        return { id, name: next.name, mime, size: bytes.length, url: `/api/projects/${encodeURIComponent(projectId)}/images/${id}` };
    } catch (e) {
        console.warn(`[PICTURES] Could not keep a picture (${e.message})`);
        return none;
    }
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
