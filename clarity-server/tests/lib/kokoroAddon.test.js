// clarity-server/tests/lib/kokoroAddon.test.js
//
// THE KOKORO VOICE ADD-ON (lib/kokoroAddon.js, lib/routes/kokoroVoice.js).
// What this protects:
//   - the server fetches the add-on from its channel (here a fake one on this
//     computer - no network), checks it against the hash its own package carries,
//     unpacks it into the install, and serves it to any page;
//   - a download that is not the one built with this version is refused, and
//     the install is left exactly as it was;
//   - a build with no add-on record offers nothing;
//   - it is fetched at start only when addons/kokoro.wanted asks for it (the
//     installer's -WithKokoro, or the updater for an install that had Kokoro -
//     scripts/update-swap.ps1 -SelfTest covers that decision), the build has
//     one, and it is not already there.

import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { writeZip, readZip, isSafeEntryName } from '../../lib/zip.js';
import {
    addonPaths, installAddon, isInstalled, kokoroStatus, startInstall,
    wantedAtStart, setKokoroBroadcaster, addonSource, __resetKokoroForTests
} from '../../lib/kokoroAddon.js';
import kokoroVoiceRouter, { createKokoroAddonStatic } from '../../lib/routes/kokoroVoice.js';
import { getCurrentVersion } from '../../lib/update-checker.js';

const VERSION = getCurrentVersion();
const listen = (app) => new Promise((r) => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); });
const urlOf = (s) => `http://127.0.0.1:${s.address().port}`;

function addonZip(version = VERSION, worker = 'self.postMessage({ type: "WORKER_READY" })') {
    return writeZip([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify({ name: 'kokoro-voice', version })) },
        { name: 'kokoro.worker.js', data: Buffer.from(worker) },
        { name: 'licences/GPL-3.0.txt', data: Buffer.from('GNU GENERAL PUBLIC LICENSE') }
    ]);
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** A scratch install: clarity-server/package.json and, given a zip, its kokoro-addon.json. */
function makeInstall(dir, { version = VERSION, zip = null } = {}) {
    fs.mkdirSync(path.join(dir, 'clarity-server'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'clarity-server', 'package.json'), JSON.stringify({ version }));
    if (zip) fs.writeFileSync(path.join(dir, 'clarity-server', 'kokoro-addon.json'), JSON.stringify({ version, sha256: sha(zip), bytes: zip.length }));
    return dir;
}

let scratch, channel, served;
beforeEach(async () => {
    __resetKokoroForTests();
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kokoro-addon-'));
    served = addonZip();
    // THE FAKE CHANNEL: kokoro-voice.zip on a port of this computer.
    const app = express();
    app.get('/channel/kokoro-voice.zip', (req, res) => res.type('application/zip').send(served));
    channel = await listen(app);
});
afterEach(() => {
    channel.close();
    fs.rmSync(scratch, { recursive: true, force: true });
    delete process.env.CLARITY_ADDON_BASE;
    delete process.env.CLARITY_CODE_DIR;
});

describe('the zip reader and writer', () => {
    test('what is written is read back, byte for byte', () => {
        const files = [{ name: 'a.txt', data: Buffer.from('hello') }, { name: 'd/b.bin', data: crypto.randomBytes(5000) }];
        expect(readZip(writeZip(files)).map(f => [f.name, f.data.toString('hex')])).toEqual(files.map(f => [f.name, f.data.toString('hex')]));
    });
    test('a name that would land outside the folder is refused', () => {
        for (const bad of ['../x', 'a/../../x', '/etc/x', 'C:/x', 'a\\b', '']) expect(isSafeEntryName(bad)).toBe(false);
        const zip = writeZip([{ name: 'ok.txt', data: Buffer.from('x') }]);
        const evil = Buffer.from(zip.toString('latin1').split('ok.txt').join('../x.t'), 'latin1');
        expect(() => readZip(evil)).toThrow(/outside its folder/);
    });
    test('a damaged entry is refused', () => {
        const zip = writeZip([{ name: 'a.txt', data: Buffer.from('hello hello hello hello') }]);
        zip[36] ^= 0xFF;   // inside the first entry's packed bytes
        expect(() => readZip(zip)).toThrow();
    });
});

describe('fetching, checking and unpacking', () => {
    test('the add-on from the channel is checked, unpacked into the install, and the request for it cleared', async () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        fs.mkdirSync(path.join(root, 'addons'), { recursive: true });
        fs.writeFileSync(addonPaths(root).wanted, '');
        const phases = [];
        await installAddon({ root, version: VERSION, source: `${urlOf(channel)}/channel/kokoro-voice.zip`, onProgress: (p, pct) => phases.push(p) });
        expect(isInstalled(root, VERSION)).toBe(true);
        expect(fs.readFileSync(path.join(addonPaths(root).dir, 'licences', 'GPL-3.0.txt'), 'utf8')).toMatch(/GNU GENERAL/);
        expect(fs.existsSync(addonPaths(root).wanted)).toBe(false);
        expect(phases[0]).toBe('downloading');
        expect(phases.at(-1)).toBe('installing');
    });

    // a connection that drops part-way is carried on from where it stopped
    // (HTTP Range), not given up on; an answer that it is not there is final.
    test('a download whose connection drops part-way carries on from where it stopped, and installs', async () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        const asked = [];
        const flaky = await listen((req, res) => {
            asked.push(req.headers.range || 'whole');
            if (req.url === '/gone/kokoro-voice.zip') { res.writeHead(404); res.end(); return; }
            const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range || '')?.[1] || 0);
            if (asked.length === 1) {
                // Promises the whole zip, sends half, and the connection drops.
                res.writeHead(200, { 'Content-Length': served.length });
                res.write(served.subarray(0, Math.floor(served.length / 2)), () => res.socket.destroy());
                return;
            }
            res.writeHead(from ? 206 : 200, { 'Content-Length': served.length - from, ...(from ? { 'Content-Range': `bytes ${from}-${served.length - 1}/${served.length}` } : {}) });
            res.end(served.subarray(from));
        });
        try {
            await installAddon({ root, version: VERSION, source: `${urlOf(flaky)}/channel/kokoro-voice.zip` });
            expect(asked).toEqual(['whole', `bytes=${Math.floor(served.length / 2)}-`]);
            expect(isInstalled(root, VERSION)).toBe(true);
            asked.length = 0;
            await expect(installAddon({ root, version: VERSION, source: `${urlOf(flaky)}/gone/kokoro-voice.zip` })).rejects.toThrow(/HTTP 404/);
            expect(asked).toHaveLength(1);
        } finally {
            await new Promise(r => flaky.close(r));
        }
    });

    test('a zip that is not the one built with this version is refused, and nothing changes', async () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        served = addonZip(VERSION, 'self.postMessage("swapped")');   // the website's copy was replaced
        await expect(installAddon({ root, version: VERSION, source: `${urlOf(channel)}/channel/kokoro-voice.zip` }))
            .rejects.toThrow(/not the Kokoro voice built with this version/);
        expect(fs.existsSync(path.join(root, 'addons'))).toBe(false);
    });

    test('an add-on for another version is refused even with the right hash recorded', async () => {
        const other = addonZip('0.0.1');
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: other });
        fs.writeFileSync(path.join(root, 'clarity-server', 'kokoro-addon.json'), JSON.stringify({ version: VERSION, sha256: sha(other), bytes: other.length }));
        served = other;
        await expect(installAddon({ root, version: VERSION, source: `${urlOf(channel)}/channel/kokoro-voice.zip` })).rejects.toThrow(/does not hold the Kokoro voice for this version/);
        expect(isInstalled(root, VERSION)).toBe(false);
    });

    test('a build with no add-on record has nothing to download', async () => {
        const root = makeInstall(path.join(scratch, 'Clarity'));
        await expect(installAddon({ root, version: VERSION, source: 'unused' })).rejects.toThrow(/no Kokoro voice/);
        expect(kokoroStatus(root, VERSION).state).toBe('unavailable');
    });

    test('the source is the channel the install came from, or CLARITY_ADDON_BASE', () => {
        expect(addonSource('1.2.3-beta')).toMatch(/\/ClarityServer\/beta\/kokoro-voice\.zip$/);
        expect(addonSource('1.2.3')).toMatch(/\/ClarityServer\/stable\/kokoro-voice\.zip$/);
        process.env.CLARITY_ADDON_BASE = 'http://127.0.0.1:9/x/';
        expect(addonSource('1.2.3')).toBe('http://127.0.0.1:9/x/kokoro-voice.zip');
    });
});

describe('the routes, and what every page is told', () => {
    let app, server;
    beforeEach(async () => {
        app = express();
        app.use(createKokoroAddonStatic());
        app.use(express.json());
        app.use(kokoroVoiceRouter);
        server = await listen(app);
    });
    afterEach(() => server.close());

    test('asked from the app: fetched, each step told to every page, then served to any page', async () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        process.env.CLARITY_CODE_DIR = root;
        process.env.CLARITY_ADDON_BASE = `${urlOf(channel)}/channel`;
        const told = [];
        setKokoroBroadcaster((event, s) => told.push([event, s.state]));

        let res = await fetch(`${urlOf(server)}/addons/kokoro/kokoro.worker.js`);
        expect(res.status).toBe(404);
        expect((await (await fetch(`${urlOf(server)}/api/kokoro-voice`)).json())).toMatchObject({ state: 'absent', bytes: served.length });

        res = await fetch(`${urlOf(server)}/api/kokoro-voice/install`, { method: 'POST' });
        expect(res.status).toBe(202);
        await startInstall();   // the one in flight
        expect(told[0]).toEqual(['kokoro-voice-state', 'downloading']);
        expect(told.map(t => t[1])).toContain('installing');
        expect(told.at(-1)).toEqual(['kokoro-voice-state', 'installed']);

        res = await fetch(`${urlOf(server)}/addons/kokoro/kokoro.worker.js`, { headers: { Origin: 'https://app.example.com' } });
        expect(res.status).toBe(200);
        expect(res.headers.get('access-control-allow-origin')).toBe('*');
        expect(await res.text()).toMatch(/WORKER_READY/);
    });

    test('a refused download is said, and the page can ask again', async () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        served = Buffer.from('not a zip');
        process.env.CLARITY_CODE_DIR = root;
        process.env.CLARITY_ADDON_BASE = `${urlOf(channel)}/channel`;
        await startInstall();
        const s = await (await fetch(`${urlOf(server)}/api/kokoro-voice`)).json();
        expect(s.state).toBe('failed');
        expect(s.message).toMatch(/not the Kokoro voice built with this version/);
    });

    test('a build without the add-on refuses to install', async () => {
        process.env.CLARITY_CODE_DIR = makeInstall(path.join(scratch, 'Clarity'));
        const res = await fetch(`${urlOf(server)}/api/kokoro-voice/install`, { method: 'POST' });
        expect(res.status).toBe(409);
        expect((await res.json()).state).toBe('unavailable');
    });
});

describe('fetched at start: only when addons/kokoro.wanted asks for it', () => {
    const ask = (root) => { fs.mkdirSync(path.join(root, 'addons'), { recursive: true }); fs.writeFileSync(addonPaths(root).wanted, ''); };

    test('asked for (by the installer or the updater): fetched', () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        ask(root);
        expect(wantedAtStart(root, VERSION)).toBe(true);
    });

    test('not asked for: not fetched', () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        expect(wantedAtStart(root, VERSION)).toBe(false);
    });

    test('asked for, but this build has no add-on: not fetched', () => {
        const root = makeInstall(path.join(scratch, 'Clarity'));
        ask(root);
        expect(wantedAtStart(root, VERSION)).toBe(false);
    });

    test('asked for, and already installed: not fetched again', async () => {
        const root = makeInstall(path.join(scratch, 'Clarity'), { zip: served });
        await installAddon({ root, version: VERSION, source: `${urlOf(channel)}/channel/kokoro-voice.zip` });
        ask(root);
        expect(wantedAtStart(root, VERSION)).toBe(false);
    });
});
