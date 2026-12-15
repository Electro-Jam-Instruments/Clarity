// scripts/third-party-notices.mjs
//
// THIRD-PARTY-NOTICES.txt, FROM WHAT REALLY SHIPS (licence inventory
// 2026-12-01). The hand-written notices file was already wrong (it named
// licences nothing shipped and missed the GPL code that did), and almost no
// licence text went with the copies users got. This writes the file from:
//   - the built files' source maps: every package built into them;
//   - the server's production packages (npm ls --omit=dev), which the installer
//     installs from npm - listed too, at no cost;
//   - scripts/licences/third-party-extra.json: files the maps cannot see (the
//     font, soundtouchjs's separate file, the ONNX runtime's files), code inside
//     a package under another licence (eSpeak NG in phonemizer), and the
//     copyright holder for a package that ships no licence file;
// with each licence's FULL text, once per distinct text.
//
// It runs at the end of every build (vite.config.js for the app, with the
// server's packages; vite.kokoro.config.js for the Kokoro voice add-on), and
// FAILS THE BUILD on: a shipped package with no licence text, a licence outside
// the allowlist, soundtouchjs built into the app or not pinned to one version,
// or GPL code anywhere but the Kokoro add-on.
//
//   node scripts/third-party-notices.mjs <dist> [--addon] [--server <dir>] [--check]
//     writes <dist>/THIRD-PARTY-NOTICES.txt; with --check, only checks.

import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const LICENCES = path.join(HERE, 'licences');
const FRONTEND_MODULES = path.join(REPO, 'frontend', 'node_modules');

export const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD', 'OFL-1.1', '(MPL-2.0 OR Apache-2.0)']);
const LGPL_ONLY = 'soundtouchjs';          // LGPL-2.1, and only as its own file (vendor/soundtouchjs)
const GPL = /^(A|L)?GPL/i;

const MIT_TEXT = `MIT License

{COPYRIGHT}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
const norm = (t) => t.replace(/\r\n?/g, '\n').replace(/\s+$/, '') + '\n';

function filesUnder(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? filesUnder(p) : [p];
    });
}

/** The package folder a file under node_modules belongs to, or null. Pure. */
export function packageDirOf(file) {
    const f = file.replace(/\\/g, '/');
    const i = f.lastIndexOf('/node_modules/');
    if (i < 0) return null;
    const rest = f.slice(i + '/node_modules/'.length).split('/');
    const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    return `${f.slice(0, i)}/node_modules/${name}`;
}

/** Every package folder built into the files of a dist folder, read from their source maps. */
export function packagesFromMaps(distDir) {
    const dirs = new Set();
    for (const map of filesUnder(distDir).filter((f) => f.endsWith('.map'))) {
        const m = readJson(map);
        for (const s of m.sources || []) {
            const dir = packageDirOf(path.resolve(path.dirname(map), m.sourceRoot || '', s));
            if (dir) dirs.add(path.resolve(dir));
        }
    }
    return [...dirs];
}

/** The server's production packages (npm ls). Throws when they are not installed. */
export function serverPackages(serverDir) {
    const r = spawnSync('npm ls --omit=dev --all --parseable', { cwd: serverDir, encoding: 'utf8', shell: true, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    const lines = String(r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) throw new Error(`Could not list the server's packages in ${serverDir} (run npm ci --omit=dev there): ${String(r.stderr || '').slice(0, 300)}`);
    return lines.slice(1).map((l) => path.resolve(l));
}

function licenceOf(pkg) {
    const l = pkg.license ?? pkg.licence ?? (Array.isArray(pkg.licenses) ? pkg.licenses.map((x) => x.type).join(' OR ') : null);
    return typeof l === 'object' && l ? l.type : l || null;
}

/** A package's facts and licence text: its own file(s), or the MIT text with its holder. */
export function packageInfo(dir, extra = {}) {
    const pkg = readJson(path.join(dir, 'package.json'));
    const info = { name: pkg.name, version: pkg.version, license: licenceOf(pkg), homepage: pkg.homepage || pkg.repository?.url || pkg.repository || '', dir, text: null };
    const names = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying)([.-].*)?$/i.test(f) && !/\.(js|ts|json)$/i.test(f)).sort((a, b) => a.length - b.length);
    const notice = fs.readdirSync(dir).find((f) => /^notice(\..*)?$/i.test(f));
    if (names.length) info.text = norm(fs.readFileSync(path.join(dir, names[0]), 'utf8')) + (notice ? '\n' + norm(fs.readFileSync(path.join(dir, notice), 'utf8')) : '');
    else if (info.license === 'MIT') {
        const holder = extra.copyright?.[pkg.name] || (pkg.author ? `Copyright (c) ${typeof pkg.author === 'string' ? pkg.author : pkg.author.name}` : null);
        if (holder) info.text = MIT_TEXT.replace('{COPYRIGHT}', holder);
    }
    return info;
}

/**
 * Everything a dist folder ships, and what is wrong with it.
 * @param {object} o
 * @param {string} o.distDir
 * @param {'app'|'addon'} o.kind
 * @param {string[]} [o.serverDirs]   the server's package folders (app only)
 * @param {object} [o.extra]          third-party-extra.json
 * @param {string} [o.modulesDir]     where shipped_files packages are found
 * @param {object} [o.frontendPackage] frontend/package.json (the soundtouchjs pin)
 * @returns {{ entries: object[], problems: string[] }}
 */
export function collect({ distDir, kind, serverDirs = [], extra = readJson(path.join(LICENCES, 'third-party-extra.json')), modulesDir = FRONTEND_MODULES, frontendPackage = null }) {
    const problems = [];
    const built = packagesFromMaps(distDir);
    const files = filesUnder(distDir).map((f) => path.relative(distDir, f).replace(/\\/g, '/'));
    const shipped = (extra.shipped_files || []).filter((s) => files.some((f) => f.startsWith(s.when))).map((s) => path.join(modulesDir, s.package));

    const byKey = new Map();
    const add = (dir, where) => {
        let info;
        try { info = packageInfo(dir, extra); } catch (e) { problems.push(`${dir}: cannot read its package.json (${e.message})`); return; }
        const key = `${info.name}@${info.version}`;
        if (!byKey.has(key)) byKey.set(key, { ...info, where: new Set() });
        byKey.get(key).where.add(where);
    };
    for (const d of built) add(d, 'built in');
    for (const d of shipped) add(d, 'shipped as its own files');
    for (const d of serverDirs) add(d, 'installed with the server');

    const entries = [];
    for (const e of byKey.values()) {
        const where = [...e.where].join(', ');
        if (e.name === '' || !e.name) continue;
        if (!e.text) problems.push(`${e.name} ${e.version} (${e.license || 'no licence'}) ships with no licence text`);
        if (e.name === LGPL_ONLY) {
            if (e.where.has('built in')) problems.push(`${e.name} is built into the app; LGPL-2.1 allows it only as its own replaceable file`);
        } else if (GPL.test(String(e.license)) || !ALLOWED.has(e.license)) {
            if (!(kind === 'addon' && GPL.test(String(e.license)))) problems.push(`${e.name} ${e.version} is under ${e.license || 'no stated licence'}, which is not allowed in ${kind === 'addon' ? 'the Kokoro add-on' : 'Clarity'}`);
        }
        entries.push({ name: e.name, version: e.version, license: e.license, homepage: String(e.homepage).replace(/^git\+/, ''), where, text: e.text });
        const inside = extra.contains?.[e.name];
        if (inside) {
            if (GPL.test(inside.license) && kind !== 'addon') problems.push(`${inside.name} (${inside.license}) is in the app, through ${e.name}; GPL code may ship only in the Kokoro add-on`);
            entries.push({ name: inside.name, version: `inside ${e.name} ${e.version}`, license: inside.license, homepage: inside.homepage, where, text: norm(fs.readFileSync(path.join(LICENCES, inside.text), 'utf8')) });
        }
    }

    if (kind === 'app') {
        for (const f of files.filter((f) => /\.(m?js|wasm)$/.test(f))) {
            if (/espeak/i.test(fs.readFileSync(path.join(distDir, f), 'latin1'))) problems.push(`${f} contains eSpeak NG (GPL-3.0); it may ship only in the Kokoro add-on`);
        }
        const fe = frontendPackage || readJson(path.join(REPO, 'frontend', 'package.json'));
        const range = fe.dependencies?.[LGPL_ONLY];
        const st = entries.find((e) => e.name === LGPL_ONLY);
        if (range && !/^\d+\.\d+\.\d+$/.test(range)) problems.push(`soundtouchjs must be pinned to one version in frontend/package.json, not "${range}"`);
        else if (range && st && st.version !== range) problems.push(`soundtouchjs ${st.version} ships, but frontend/package.json pins ${range}`);
    }
    entries.sort((a, b) => a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)));
    return { entries, problems };
}

/** The notices file's text. Pure. */
export function render({ preamble, entries }) {
    const out = [norm(preamble), '', '=== WHAT SHIPS ===', ''];
    for (const e of entries) out.push(`${e.name} ${e.version} - ${e.license}${e.homepage ? ` - ${e.homepage}` : ''} (${e.where})`);
    out.push('', '=== LICENCE TEXTS ===');
    const groups = new Map();
    for (const e of entries) {
        if (!e.text) continue;
        if (!groups.has(e.text)) groups.set(e.text, []);
        groups.get(e.text).push(`${e.name} ${e.version}`);
    }
    for (const [text, users] of groups) out.push('', `--- For: ${users.join(', ')} ---`, '', text.trimEnd());
    return out.join('\n') + '\n';
}

/**
 * Check, then write <dist>/THIRD-PARTY-NOTICES.txt (and the font's licence beside
 * it). Throws, listing every problem, without writing - so a build that ships
 * something it may not fails.
 */
export function writeNotices({ distDir, kind, serverDir = null, check = false, ...rest }) {
    const serverDirs = serverDir ? serverPackages(serverDir) : [];
    const { entries, problems } = collect({ distDir, kind, serverDirs, ...rest });
    if (problems.length) throw new Error(`Third-party licences: ${problems.length} problem(s):\n  - ${problems.join('\n  - ')}`);
    if (check) return { entries };
    const preamble = fs.readFileSync(path.join(LICENCES, kind === 'addon' ? 'preamble-addon.txt' : 'preamble-app.txt'), 'utf8');
    fs.writeFileSync(path.join(distDir, 'THIRD-PARTY-NOTICES.txt'), render({ preamble, entries }));
    const extra = rest.extra || readJson(path.join(LICENCES, 'third-party-extra.json'));
    for (const s of extra.shipped_files || []) {
        const e = s.licence_beside && entries.find((x) => x.name === s.package);
        if (e) fs.writeFileSync(path.join(distDir, s.licence_beside), e.text);
    }
    return { entries };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
    const distDir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--server');
    try {
        const r = writeNotices({ distDir: path.resolve(distDir), kind: args.includes('--addon') ? 'addon' : 'app', serverDir: opt('--server') ? path.resolve(opt('--server')) : null, check: args.includes('--check') });
        console.log(`Third-party licences OK: ${r.entries.length} entries${args.includes('--check') ? '' : `, written to ${path.join(distDir, 'THIRD-PARTY-NOTICES.txt')}`}`);
    } catch (e) {
        console.error(`[ERROR] ${e.message}`);
        process.exit(1);
    }
}
