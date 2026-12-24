// #139: a conversation's pictures are kept once, and read at the address their message gives.
import { test, expect, beforeAll, afterAll, describe } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import picturesRouter from '../../lib/routes/pictures.js';
import { initPictures, picturesNamed, takePictures } from '../../lib/pictures.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const where = { project_id: 'home-server:recipe-book', conversation_id: 'c1' };
const image = (over = {}) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') }, ...over });
let dir, work, outside, server, base;

beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-'));
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-project-'));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pictures-outside-'));
    initPictures({ dir });
    const app = express();
    app.use(picturesRouter);
    server = http.createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
    await new Promise(r => server.close(r));
    for (const d of [dir, work, outside]) fs.rmSync(d, { recursive: true, force: true });
});

describe('a picture a person sends', () => {
    test('is a mark in the message, with an address that gives back the same bytes', async () => {
        const { content, images } = takePictures([{ type: 'text', text: 'Look' }, image({ name: 'cake.png' })], where);
        expect(content).toEqual([{ type: 'text', text: 'Look' }, { type: 'text', text: '[Image]' }]);
        expect(images).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{64}$/), name: 'cake.png', mime: 'image/png', size: PNG.length, url: `/api/projects/recipe-book/images/${images[0].id}` }]);
        const res = await fetch(base + images[0].url);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('image/png');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    });

    test('keeps its id and name when it is seen again without one (a resume)', () => {
        const [again] = takePictures([{ type: 'image', mimeType: 'image/png', data: PNG.toString('base64') }], { ...where, conversation_id: 'c2' }).images;
        expect(again.name).toBe('cake.png');
        expect(JSON.parse(fs.readFileSync(path.join(dir, 'recipe-book', `${again.id}.json`), 'utf8')).conversations).toEqual(['c1', 'c2']);
    });

    test('what is not a picture is not kept, whatever it says it is, and the others keep their place', () => {
        const page = image({ source: { type: 'base64', media_type: 'image/png', data: Buffer.from('<html>').toString('base64') } });
        const { images } = takePictures([page, image()], where);
        expect(images.map(i => !!i.url)).toEqual([false, true]);
    });

    test('is read only in its own project, by its whole id', async () => {
        const [{ id }] = takePictures([image()], where).images;
        for (const url of [`/api/projects/budget-tracker/images/${id}`, '/api/projects/recipe-book/images/..%2F..%2Fx',
            `/api/projects/recipe-book/images/${id}.json`, `/api/projects/..%2Frecipe-book/images/${id}`]) {
            expect((await fetch(base + url)).status).toBe(404);
        }
    });
});

describe('a picture an agent names in the project folder', () => {
    const named = (text) => picturesNamed(text, work, where);
    beforeAll(() => {
        fs.mkdirSync(path.join(work, 'out'));
        fs.writeFileSync(path.join(work, 'chart.png'), PNG);
        fs.writeFileSync(path.join(work, 'out', 'my cake.png'), PNG);
        fs.writeFileSync(path.join(work, 'fake.png'), 'not a picture');
        fs.writeFileSync(path.join(outside, 'secret.png'), PNG);
    });

    test.each([
        ['Saved to chart.png.'],
        ['Saved to `out/my cake.png`'],
        ['[the cake](out/my%20cake.png)'],
        ['[the cake](<out/my cake.png>)'],
    ])('%s', (text) => expect(named(text)).toHaveLength(1));

    test('an absolute path inside the folder counts, and one file named twice is one picture', () => {
        expect(named(`${path.join(work, 'chart.png')} and chart.png`)).toHaveLength(1);
    });
    test('its alt text comes along when given', () => {
        expect(named('![Sales by month](chart.png)')[0]).toMatchObject({ name: 'chart.png', alt: 'Sales by month' });
        expect(named('chart.png')[0].alt).toBeUndefined();
    });
    test('nothing outside the folder, on the web, missing, or not a picture', () => {
        const up = path.relative(work, path.join(outside, 'secret.png'));
        for (const text of [up, `\`${up}\``, path.join(outside, 'secret.png'), 'https://example.com/chart.png', '![x](https://example.com/chart.png)', 'missing.png', 'fake.png', '']) {
            expect(named(text)).toEqual([]);
        }
    });
    test('not through a link to a folder outside', () => {
        fs.symlinkSync(outside, path.join(work, 'linked'), 'junction');
        expect(fs.existsSync(path.join(work, 'linked', 'secret.png'))).toBe(true);
        expect(named('linked/secret.png')).toEqual([]);
    });
});
