// clarity-server/lib/kokoroAddon.js
//
// THE KOKORO VOICE, AN OPTIONAL ADD-ON. The Kokoro
// voice needs eSpeak NG (inside the phonemizer package), which is GPL-3.0; Clarity
// is MIT. So the whole Kokoro worker - kokoro-js, phonemizer/eSpeak NG, the ONNX
// runtime and its wasm - is built as its own package, kokoro-voice.zip, published
// in each release channel beside clarity-server.zip. The main app ships none of it.
//
//   - THE SERVER FETCHES IT, from its own channel, when someone asks (Settings >
//     Voice), or as it starts when addons/kokoro.wanted asks for it: the
//     installer leaves that for -WithKokoro, and the updater for an update from
//     an install that had Kokoro (so nobody loses their voice: every version
//     before this one had it built in). Only the updater knows the old install,
//     so it decides (scripts/update-swap.ps1 Copy-KokoroRequest).
//   - IT IS CHECKED AGAINST THE HASH THIS PACKAGE CARRIES (kokoro-addon.json,
//     written by the release from the same build). A zip on the website that is
//     not the one built with this version is refused, so the versions always match.
//   - IT IS KEPT IN THIS INSTALL'S OWN VERSIONED FOLDER (addons/kokoro): removing it
//     is deleting that folder, and an update brings it to the new version.
//   - IT IS SERVED TO THE PAGE at /addons/kokoro/ (routes/kokoroVoice.js), which
//     starts the voice's worker from there.
//
// Every connected page is told each change ('kokoro-voice-state').

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { PAGES_BASE } from '../../shared/config/site.js';
import { getCurrentVersion, channelOf } from './update-checker.js';
import { codeDir } from './installLayout.js';
import { readZip } from './zip.js';

export const ADDON_FILE = 'kokoro-voice.zip';

/** Where everything about the add-on lives in an install. Pure. */
export function addonPaths(root) {
    return {
        dir: path.join(root, 'addons', 'kokoro'),
        partial: path.join(root, 'addons', 'kokoro.partial'),
        wanted: path.join(root, 'addons', 'kokoro.wanted'),
        expected: path.join(root, 'clarity-server', 'kokoro-addon.json')
    };
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

/** The add-on this package was built with: { version, sha256, bytes }, or null (a build without one). */
export function readExpected(root) {
    const e = readJson(addonPaths(root).expected);
    return e && /^[0-9a-f]{64}$/.test(String(e.sha256)) && e.version ? e : null;
}

/** Is the add-on for `version` unpacked in this install? */
export function isInstalled(root, version) {
    const { dir } = addonPaths(root);
    const m = readJson(path.join(dir, 'manifest.json'));
    return !!m && m.version === version && fs.existsSync(path.join(dir, 'kokoro.worker.js'));
}

/**
 * Where this version's add-on is fetched from: the channel the install came
 * from, or CLARITY_ADDON_BASE (a URL or a folder; a dev package's add-on sits
 * beside it, and the tests' fake channel is a local one). The server's own
 * setting - never anything a caller sends.
 */
export function addonSource(version) {
    const base = String(process.env.CLARITY_ADDON_BASE || '').trim().replace(/[\\/]+$/, '')
        || `${PAGES_BASE}/ClarityServer/${channelOf(version)}`;
    return /^https?:\/\//i.test(base) ? `${base}/${ADDON_FILE}` : path.join(base, ADDON_FILE);
}

// A DROPPED CONNECTION IS CARRIED ON FROM (as the installer's and the
// updater's downloads are): up to DOWNLOAD_TRIES tries, each asking for the rest
// with an HTTP Range request - a server that ignores it sends the whole file,
// which then starts over. An answer (404 and the like) is final.
const DOWNLOAD_TRIES = 4;

async function download(source, onProgress) {
    if (!/^https?:\/\//i.test(source)) return fs.readFileSync(source);
    let chunks = [];
    let got = 0;
    let total = 0;
    let why = '';
    for (let attempt = 1; attempt <= DOWNLOAD_TRIES; attempt++) {
        const headers = { 'User-Agent': 'ClarityServer' };
        if (got > 0) headers.Range = `bytes=${got}-`;
        let res;
        try {
            res = await fetch(source, { headers, cache: 'no-store' });
        } catch (err) {
            why = err.cause?.message || err.message;
            continue;
        }
        if (res.status === 206 && got > 0) {
            // the rest, after what came before
        } else if (res.ok) {
            chunks = [];
            got = 0;
        } else if (res.status >= 500) {
            why = `the release site answered HTTP ${res.status}`;
            continue;
        } else {
            throw new Error(`the release site answered HTTP ${res.status}`);
        }
        const length = Number(res.headers.get('content-length')) || 0;
        if (length) total = got + length;
        try {
            for await (const chunk of res.body) {
                chunks.push(chunk);
                got += chunk.length;
                onProgress(got, total);
            }
        } catch (err) {
            why = err.cause?.message || err.message;
            continue;
        }
        if (total && got < total) { why = `the connection closed after ${got} of ${total} bytes`; continue; }
        return Buffer.concat(chunks);
    }
    throw new Error(`the download did not finish after ${DOWNLOAD_TRIES} tries (${why})`);
}

/**
 * Fetch, check and unpack this version's add-on into the install. Throws, with
 * a reason a person can read, when it cannot - and then nothing in the install
 * has changed.
 * @param {object} o
 * @param {string} o.root     the install
 * @param {string} o.version  this server's version
 * @param {string} [o.source] where the zip is (addonSource by default)
 * @param {(phase: string, percent: number|null) => void} [o.onProgress]
 */
export async function installAddon({ root, version, source = addonSource(version), onProgress = () => {} }) {
    const expected = readExpected(root);
    if (!expected) throw new Error('this build of Clarity has no Kokoro voice to download');
    if (expected.version !== version) throw new Error(`this package's Kokoro record is for ${expected.version}, not ${version}`);

    onProgress('downloading', 0);
    let last = -1;
    const bytes = await download(source, (got, total) => {
        const pct = total ? Math.floor((got * 100) / total) : null;
        if (pct !== last) { last = pct; onProgress('downloading', pct); }
    });
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha !== expected.sha256) throw new Error('the download is not the Kokoro voice built with this version of Clarity, so it was not installed');

    onProgress('installing', null);
    const files = readZip(bytes);
    const manifest = JSON.parse(files.find(f => f.name === 'manifest.json')?.data.toString('utf8') || 'null');
    if (manifest?.version !== version || !files.some(f => f.name === 'kokoro.worker.js')) {
        throw new Error('the download does not hold the Kokoro voice for this version');
    }
    const { dir, partial, wanted } = addonPaths(root);
    fs.rmSync(partial, { recursive: true, force: true });
    for (const f of files) {
        const to = path.join(partial, ...f.name.split('/'));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, f.data);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(partial, dir);
    fs.rmSync(wanted, { force: true });
}

/**
 * Should this install fetch the add-on as it starts? When it has none, this
 * build has one, and addons/kokoro.wanted asks for it (left by the installer's
 * -WithKokoro, or by the updater for an install that had Kokoro).
 */
export function wantedAtStart(root, version) {
    if (isInstalled(root, version) || !readExpected(root)) return false;
    return fs.existsSync(addonPaths(root).wanted);
}

// --- what every page is told ------------------------------------------------

let job = null;          // { phase: 'downloading'|'installing', percent }
let lastError = null;    // why the last attempt failed
let broadcast = () => {};

/** server.js wires this to every connected page. */
export function setKokoroBroadcaster(fn) { broadcast = typeof fn === 'function' ? fn : () => {}; }

/**
 * What a page needs: { state, bytes, percent, message }. state is installed,
 * downloading, installing, failed, absent (can be downloaded) or unavailable
 * (this build has none).
 */
export function kokoroStatus(root = codeDir(), version = getCurrentVersion()) {
    const expected = readExpected(root);
    const bytes = expected?.bytes || null;
    if (job) return { state: job.phase, bytes, percent: job.percent, message: null };
    if (isInstalled(root, version)) return { state: 'installed', bytes, percent: null, message: null };
    if (!expected) return { state: 'unavailable', bytes: null, percent: null, message: null };
    if (lastError) return { state: 'failed', bytes, percent: null, message: lastError };
    return { state: 'absent', bytes, percent: null, message: null };
}

function tell(root, version) {
    try { broadcast('kokoro-voice-state', kokoroStatus(root, version)); } catch { /* telling must never fail the install */ }
}

/**
 * Fetch the add-on, once at a time; every page hears each step. Resolves when
 * it has finished either way (the status says which).
 */
export function startInstall({ root = codeDir(), version = getCurrentVersion(), source, why = 'asked' } = {}) {
    if (job) return job.done;
    job = { phase: 'downloading', percent: 0 };
    lastError = null;
    console.log(`[KOKORO] fetching the voice add-on for ${version} (${why})`);
    tell(root, version);
    job.done = installAddon({
        root, version, source,
        onProgress: (phase, percent) => {
            // Told at each tenth, never every percent.
            const step = percent === null ? null : Math.floor(percent / 10) * 10;
            if (job.phase === phase && job.percent === step) return;
            job.phase = phase;
            job.percent = step;
            tell(root, version);
        }
    }).then(() => {
        console.log('[KOKORO] the voice add-on is installed');
    }, (err) => {
        lastError = err.message;
        console.warn(`[KOKORO] the voice add-on was not installed: ${err.message}`);
    }).finally(() => {
        job = null;
        tell(root, version);
    });
    return job.done;
}

/** At start: fetch it when wanted (see wantedAtStart). Never stops the server starting. */
export function fetchIfWantedAtStart(root = codeDir(), version = getCurrentVersion()) {
    try {
        if (wantedAtStart(root, version)) startInstall({ root, version, why: 'carried forward' });
    } catch (err) {
        console.warn(`[KOKORO] could not check for the voice add-on: ${err.message}`);
    }
}

/** Tests only. */
export function __resetKokoroForTests() { job = null; lastError = null; broadcast = () => {}; }
