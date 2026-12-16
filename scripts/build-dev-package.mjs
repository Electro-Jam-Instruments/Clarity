#!/usr/bin/env node
// scripts/build-dev-package.mjs
//
// A DEV PACKAGE FROM THIS CHECKOUT (2026-11-21), built the way
// .github/workflows/release.yml builds the release's clarity-server.zip, so a
// dev install is installed and updated exactly as production is. No release,
// no tag, no push - and the checkout itself is not changed: the files are
// copied to a scratch folder, the version is set there, and the app is built
// there (with this checkout's frontend node_modules).
//
//   node scripts/build-dev-package.mjs [--version 0.8.22-dev.3] [--out <folder>]
//
// The version defaults to the next patch after this checkout's, as -dev.N, N one
// past the highest already in the output folder. The folder defaults to
// clarity-dev-packages beside this checkout. It gets:
//   clarity-server-<version>.zip         the package
//   clarity-server-<version>.zip.sha256  its fingerprint, as sha256sum writes it
//   install-<version>.ps1                this checkout's installer, to install it with
//   kokoro-<version>\kokoro-voice.zip     the Kokoro voice add-on built with it; an
//                                        install of this package fetches it from there when
//                                        its .env says CLARITY_ADDON_BASE=<that folder>
//
// The files are the tracked files of PACKAGE_PATHS, read from the working tree
// - release.yml's zip list (tests/scripts/buildDevPackage.test.js keeps the two
// the same) - with the app built for the server as frontend/dist.

import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What release.yml zips, in its order. */
export const PACKAGE_PATHS = [
    'clarity-server/', 'frontend/', 'shared/', 'bin/', 'install.ps1',
    'scripts/update-swap.ps1', 'scripts/update-agents.ps1', 'scripts/preflight-ports.ps1', 'scripts/setup-service.ps1', 'scripts/server-ports.ps1',
    'scripts/start-background.ps1', 'scripts/root-commands.ps1',
    'start-servers.bat', 'setup-service.bat', 'package.json', 'package-lock.json', '.env.example',
    'LICENSE'
];
// release.yml's own checks on the zip, and what the installer and updater need in it.
const REQUIRED = ['LICENSE', 'THIRD-PARTY-NOTICES.txt', 'frontend/dist/THIRD-PARTY-NOTICES.txt', 'frontend/dist/index.html', 'frontend/dist/vendor/soundtouchjs/soundtouch.js',
    'frontend/dist/vendor/soundtouchjs/LICENSE', 'frontend/dist/assets/atkinson-hyperlegible-LICENSE.txt', 'clarity-server/kokoro-addon.json', 'clarity-server/package.json', 'install.ps1', 'scripts/update-swap.ps1', 'scripts/setup-service.ps1', 'scripts/server-ports.ps1', 'scripts/start-background.ps1', 'scripts/root-commands.ps1',
    'clarity-server/node_modules/dotenv/package.json', 'clarity-server/node_modules/express/package.json'];
// Needed to build, not shipped: the licence notices' generator and its texts.
const BUILD_ONLY = ['scripts/third-party-notices.mjs', 'scripts/licences/'];
const VERSIONED = ['package.json', 'frontend/package.json', 'clarity-server/package.json'];   // scripts/bump-version.cjs PACKAGE_FILES

/** The next dev version: the patch after `current`, as -dev.N, N one past the highest in `existing` file names. */
export function nextDevVersion(current, existing) {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current);
    if (!m) throw new Error(`Not a version: ${current}`);
    const base = `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
    const pattern = new RegExp(`^clarity-server-${base.replace(/\./g, '\\.')}-dev\\.(\\d+)\\.zip$`);
    const n = Math.max(0, ...existing.map(f => (pattern.exec(f) || [])[1]).filter(Boolean).map(Number));
    return `${base}-dev.${n + 1}`;
}

function arg(name) {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : undefined;
}

function run(cmd, args, opts = {}) {
    return execFileSync(cmd, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...opts });
}

function build() {
    const out = path.resolve(arg('out') || path.join(REPO, '..', 'clarity-dev-packages'));
    fs.mkdirSync(out, { recursive: true });
    const current = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
    const version = arg('version') || nextDevVersion(current, fs.readdirSync(out));
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error(`--version must look like 0.8.22-dev.1, not ${version}`);
    const zip = path.join(out, `clarity-server-${version}.zip`);
    if (fs.existsSync(zip)) throw new Error(`${zip} already exists: give another --version`);

    // The tracked files, from the working tree, without node_modules or a built app
    // (the server's production packages are installed into the copy, below).
    const buildOnly = run('git', ['-C', REPO, 'ls-files', '-z', '--', ...BUILD_ONLY]).split('\0').filter(Boolean);
    const listed = run('git', ['-C', REPO, 'ls-files', '-z', '--', ...PACKAGE_PATHS]).split('\0').filter(Boolean)
        .filter(f => !f.includes('/node_modules/') && !f.startsWith('frontend/dist/') && !f.startsWith('frontend/dist-server/'));
    for (const p of PACKAGE_PATHS) if (!p.endsWith('/') && !listed.includes(p)) throw new Error(`Not in the checkout: ${p}`);

    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-dev-package-'));
    const modules = path.join(stage, 'frontend', 'node_modules');
    // The server's packages, for the licence notices the app's build writes.
    const serverModules = path.join(stage, 'clarity-server', 'node_modules');
    try {
        for (const f of [...listed, ...buildOnly]) {
            const from = path.join(REPO, f);
            if (!fs.statSync(from, { throwIfNoEntry: false })?.isFile()) continue;   // listed but deleted in the working tree
            fs.mkdirSync(path.dirname(path.join(stage, f)), { recursive: true });
            fs.copyFileSync(from, path.join(stage, f));
        }
        // The version, set as scripts/bump-version.cjs sets it - in the copy.
        for (const f of VERSIONED) {
            const file = path.join(stage, f);
            const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
            pkg.version = version;
            fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
        }
        // The app for the server, as release.yml builds it.
        fs.symlinkSync(path.join(REPO, 'frontend', 'node_modules'), modules, 'junction');
        fs.symlinkSync(path.join(REPO, 'clarity-server', 'node_modules'), serverModules, 'junction');
        const env = { ...process.env, VERSION: version };
        const fe = path.join(stage, 'frontend');
        // The Kokoro voice add-on first: its hash goes into the package.
        const addonDir = path.join(out, `kokoro-${version}`);
        fs.mkdirSync(addonDir, { recursive: true });
        run(process.execPath, ['scripts/build-kokoro-addon.mjs', '--out', addonDir], { cwd: fe, env });
        run(process.execPath, ['scripts/prepare-build.cjs'], { cwd: fe, env });
        run(process.execPath, [path.join('node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: fe, env });
        unlink(modules);
        unlink(serverModules);
        // The server's own packages ship in the package, as release.yml ships them:
        // production only, so an install or update runs no npm.
        run(process.execPath, [path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: path.join(stage, 'clarity-server') });
        fs.rmSync(path.join(serverModules, '.bin'), { recursive: true, force: true });
        fs.rmSync(path.join(fe, 'dist-kokoro'), { recursive: true, force: true });
        fs.copyFileSync(path.join(fe, 'dist', 'THIRD-PARTY-NOTICES.txt'), path.join(stage, 'THIRD-PARTY-NOTICES.txt'));
        for (const f of buildOnly) fs.rmSync(path.join(stage, f), { force: true });
        fs.rmSync(path.join(stage, 'scripts', 'licences'), { recursive: true, force: true });

        for (const f of REQUIRED) if (!fs.existsSync(path.join(stage, f))) throw new Error(`The package would have no ${f}`);
        run(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-c', '-f', zip, '-C', stage, ...fs.readdirSync(stage)]);
        const sha = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
        fs.writeFileSync(`${zip}.sha256`, `${sha}  ${path.basename(zip)}\n`);
        const installer = path.join(out, `install-${version}.ps1`);
        fs.copyFileSync(path.join(stage, 'install.ps1'), installer);
        return { version, zip, sha, installer, addonDir, mb: (fs.statSync(zip).size / 1048576).toFixed(1) };
    } finally {
        // NEVER DELETE THROUGH THE LINK: the scratch folder goes only once it is gone.
        unlink(modules);
        unlink(serverModules);
        fs.rmSync(stage, { recursive: true, force: true });
    }
}

/** Removes the junction itself - never what it names - and proves it is gone. */
function unlink(link) {
    if (!fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) return;   // gone, or a real folder (never a link's target)
    run('cmd.exe', ['/d', '/c', 'rmdir', link]);
    if (fs.lstatSync(link, { throwIfNoEntry: false })) throw new Error(`Could not remove the link ${link}, so its folder is left as it is`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const r = build();
        console.log(`Built ${r.zip} (${r.mb} MB), version ${r.version}`);
        console.log(`  sha256 ${r.sha}`);
        console.log(`  installer ${r.installer}`);
        console.log(`  Kokoro voice add-on ${path.join(r.addonDir, 'kokoro-voice.zip')} (an install fetches it with CLARITY_ADDON_BASE=${r.addonDir} in its .env)`);
        console.log('Install it, or update an install to it, with:');
        console.log(`  powershell -ExecutionPolicy Bypass -File "${r.installer}" -InstallPath <install> -PackagePath "${r.zip}" -PackageSha256 ${r.sha} ...`);
    } catch (e) {
        console.error(`[ERROR] ${e.message}`);
        process.exit(1);
    }
}
