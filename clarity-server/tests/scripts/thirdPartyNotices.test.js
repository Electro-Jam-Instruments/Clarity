// clarity-server/tests/scripts/thirdPartyNotices.test.js
//
// WHAT SHIPS, AND UNDER WHAT LICENCE. No real build here - small
// fixtures (a fake dist with a source map, a fake node_modules) - so it stays
// inside `npm run verify`. The real builds run the same code (vite.config.js,
// vite.kokoro.config.js) and release.yml runs it with --check.
//
//   - THIRD-PARTY-NOTICES.txt lists every package in the build's source maps,
//     the files shipped beside them, and the server's packages, each licence's
//     full text once;
//   - the check fails on a package with no licence text, a licence outside the
//     allowlist, soundtouchjs built in or not pinned, and GPL code anywhere but
//     the Kokoro voice add-on;
//   - the app's own source never reaches the Kokoro voice's GPL code: only the
//     add-on's worker imports kokoro-js, and nothing in the app imports the worker;
//   - the add-on is packed with everything it needs, and its hash recorded for
//     the server package.

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { collect, render, packageDirOf, writeNotices } from '../../../scripts/third-party-notices.mjs';
import { packAddon, ADDON_REQUIRED } from '../../../frontend/scripts/build-kokoro-addon.mjs';
import { readZip } from '../../lib/zip.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const EXTRA = {
    copyright: { 'no-file-mit': 'Copyright (c) Example Corp' },
    shipped_files: [{ package: 'soundtouchjs', when: 'vendor/soundtouchjs/soundtouch.js' }],
    contains: { phonemizer: { name: 'eSpeak NG', license: 'GPL-3.0-or-later', homepage: 'https://github.com/espeak-ng/espeak-ng', text: 'GPL-3.0.txt' } }
};

let tmp, modules;
function pkg(name, { license = 'MIT', licenceText = `${name} licence text`, version = '1.0.0', author } = {}) {
    const dir = path.join(modules, ...name.split('/'));
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version, license, author }));
    if (licenceText) fs.writeFileSync(path.join(dir, 'LICENSE'), licenceText);
    fs.writeFileSync(path.join(dir, 'dist', 'index.js'), '');
    return dir;
}
/** A dist whose one chunk was built from these packages; `code` is the chunk's text. */
function dist(packages, { code = 'console.log(1)', files = {} } = {}) {
    const d = fs.mkdtempSync(path.join(tmp, 'dist-'));
    fs.mkdirSync(path.join(d, 'assets'));
    fs.writeFileSync(path.join(d, 'assets', 'index.js'), code);
    const sources = packages.map((p) => path.relative(path.join(d, 'assets'), path.join(modules, ...p.split('/'), 'dist', 'index.js')).replace(/\\/g, '/'));
    fs.writeFileSync(path.join(d, 'assets', 'index.js.map'), JSON.stringify({ version: 3, sources: ['../../src/main.jsx', ...sources], mappings: '' }));
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), text); }
    return d;
}
const run = (distDir, kind = 'app', more = {}) => collect({ distDir, kind, extra: EXTRA, modulesDir: modules, frontendPackage: { dependencies: { soundtouchjs: '0.2.3' } }, ...more });

beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-'));
    modules = path.join(tmp, 'node_modules');
    pkg('react');
    pkg('@scope/thing', { license: 'Apache-2.0', licenceText: 'Apache text' });
    pkg('same-text-a', { licenceText: 'Shared MIT text' });
    pkg('same-text-b', { licenceText: 'Shared MIT text' });
    pkg('no-file-mit', { licenceText: null });
    pkg('no-file-anon', { licenceText: null });
    pkg('gpl-thing', { license: 'GPL-3.0' });
    pkg('weird-licence', { license: 'SSPL-1.0' });
    pkg('soundtouchjs', { license: 'LGPL-2.1', version: '0.2.3' });
    pkg('phonemizer', { license: 'Apache-2.0', version: '1.2.1' });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('what the notices list', () => {
    test('every package in the source maps, its own licence text, identical texts once', () => {
        const d = dist(['react', '@scope/thing', 'same-text-a', 'same-text-b']);
        const { entries, problems } = run(d);
        expect(problems).toEqual([]);
        expect(entries.map((e) => e.name)).toEqual(['@scope/thing', 'react', 'same-text-a', 'same-text-b']);
        const text = render({ preamble: 'PREAMBLE', entries });
        expect(text).toMatch(/^PREAMBLE/);
        expect(text).toMatch(/--- For: same-text-a 1\.0\.0, same-text-b 1\.0\.0 ---\n\nShared MIT text/);
        expect(text.match(/Shared MIT text/g)).toHaveLength(1);
    });

    test('a package with no licence file gets the MIT text with its holder', () => {
        const { entries, problems } = run(dist(['no-file-mit']));
        expect(problems).toEqual([]);
        expect(entries[0].text).toMatch(/^MIT License\n\nCopyright \(c\) Example Corp\n/);
    });

    test('the server\'s packages are listed as installed with it', () => {
        const { entries } = run(dist([]), 'app', { serverDirs: [path.join(modules, 'react')] });
        expect(entries).toEqual([expect.objectContaining({ name: 'react', where: 'installed with the server' })]);
    });

    test('a package folder is found from any file under node_modules, scoped or not', () => {
        expect(packageDirOf('/x/node_modules/a/node_modules/@s/b/dist/i.js')).toBe('/x/node_modules/a/node_modules/@s/b');
        expect(packageDirOf('C:\\x\\node_modules\\c\\i.js')).toBe('C:/x/node_modules/c');
        expect(packageDirOf('/x/src/main.jsx')).toBeNull();
    });
});

describe('what fails the build', () => {
    test('a package with no licence text', () => {
        expect(run(dist(['no-file-anon'])).problems).toEqual([expect.stringMatching(/no-file-anon 1\.0\.0 .* ships with no licence text/)]);
    });

    test('a licence outside the allowlist, and GPL in the app', () => {
        const { problems } = run(dist(['weird-licence', 'gpl-thing']));
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringMatching(/weird-licence .* SSPL-1\.0/),
            expect.stringMatching(/gpl-thing .* GPL-3\.0, which is not allowed in Clarity/)
        ]));
    });

    test('soundtouchjs built into the app (LGPL allows it only as its own file), or not pinned', () => {
        expect(run(dist(['soundtouchjs'])).problems).toEqual([expect.stringMatching(/soundtouchjs is built into the app/)]);
        const separate = dist([], { files: { 'vendor/soundtouchjs/soundtouch.js': '' } });
        expect(run(separate).problems).toEqual([]);
        expect(run(separate, 'app', { frontendPackage: { dependencies: { soundtouchjs: '^0.2.1' } } }).problems)
            .toEqual([expect.stringMatching(/pinned to one version/)]);
    });

    test('eSpeak NG (GPL) in the app - through phonemizer, or in the bytes - but not in the Kokoro add-on', () => {
        const d = dist(['phonemizer'], { code: 'var espeakEVENT_PHONEME = 1' });
        expect(run(d).problems).toEqual(expect.arrayContaining([
            expect.stringMatching(/eSpeak NG .* is in the app, through phonemizer/),
            expect.stringMatching(/assets\/index\.js contains eSpeak NG/)
        ]));
        const addon = run(d, 'addon');
        expect(addon.problems).toEqual([]);
        expect(addon.entries.find((e) => e.name === 'eSpeak NG').text).toMatch(/GNU GENERAL PUBLIC LICENSE\s+Version 3/);
    });

    test('a failing check writes nothing', () => {
        const d = dist(['gpl-thing']);
        expect(() => writeNotices({ distDir: d, kind: 'app', extra: EXTRA, modulesDir: modules, frontendPackage: { dependencies: {} } })).toThrow(/gpl-thing/);
        expect(fs.existsSync(path.join(d, 'THIRD-PARTY-NOTICES.txt'))).toBe(false);
    });
});

describe('the Kokoro voice stays out of the app', () => {
    const GPL_ENTRY = /from\s+['"](kokoro-js|phonemizer|@huggingface\/transformers|onnxruntime-[a-z]+)['"]|\.\/kokoro\.worker\.js|kokoroPins/;
    const ADDON_ONLY = new Set(['services/tts/kokoro.worker.js', 'services/tts/kokoroPins.js']);
    function sources(dir, rel = '') {
        return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
            const r = rel ? `${rel}/${e.name}` : e.name;
            return e.isDirectory() ? sources(dir, r) : /\.(m?js|jsx)$/.test(e.name) ? [r] : [];
        });
    }

    test('only the add-on\'s worker imports kokoro-js and its runtime; the app never imports the worker', () => {
        const src = path.join(REPO, 'frontend', 'src');
        const offenders = sources(src).filter((f) => !ADDON_ONLY.has(f) && GPL_ENTRY.test(fs.readFileSync(path.join(src, f), 'utf8')));
        expect(offenders).toEqual([]);
        expect(fs.readFileSync(path.join(src, 'services', 'tts', 'kokoro.worker.js'), 'utf8')).toMatch(/from 'kokoro-js'/);
    });

    test('the app\'s build config does not bundle kokoro-js', () => {
        expect(fs.readFileSync(path.join(REPO, 'frontend', 'vite.config.js'), 'utf8')).not.toMatch(/include:\s*\[[^\]]*kokoro-js/);
    });

    test('the add-on is packed with all it needs, source maps left out, and its hash recorded', () => {
        const d = fs.mkdtempSync(path.join(tmp, 'addon-'));
        for (const f of ADDON_REQUIRED) fs.writeFileSync(path.join(d, f), f === 'manifest.json' ? JSON.stringify({ version: '9.9.9' }) : `contents of ${f}`);
        fs.writeFileSync(path.join(d, 'kokoro.worker.js.map'), '{}');
        const record = path.join(tmp, 'kokoro-addon.json');
        const r = packAddon({ distDir: d, outDir: tmp, recordFile: record });
        const zip = fs.readFileSync(r.zip);
        expect(readZip(zip).map((f) => f.name).sort()).toEqual([...ADDON_REQUIRED].sort());
        const sha = crypto.createHash('sha256').update(zip).digest('hex');
        expect(JSON.parse(fs.readFileSync(record, 'utf8'))).toEqual({ version: '9.9.9', sha256: sha, bytes: zip.length });
        expect(fs.readFileSync(`${r.zip}.sha256`, 'utf8')).toBe(`${sha}  kokoro-voice.zip\n`);

        fs.rmSync(path.join(d, 'THIRD-PARTY-NOTICES.txt'));
        expect(() => packAddon({ distDir: d, outDir: tmp, recordFile: record })).toThrow(/no THIRD-PARTY-NOTICES\.txt/);
    });
});
