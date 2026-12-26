// #139: a conversation's pictures are kept once, and read at the address their message gives.
import { test, expect, beforeAll, afterAll, describe } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import picturesRouter from '../../lib/routes/pictures.js';
import { forgetPictures, initPictures, keepPictureWords, picturesNamed, readPicture, recordPictures, takePictures } from '../../lib/pictures.js';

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

    // Issue 152: a program that sends a picture says what is in it.
    test('keeps the alt text it was sent with, over words an agent wrote for the same picture', () => {
        const kept = { ...where, project_id: 'home-server:photo-sorter' };
        const [{ id }] = takePictures([image()], kept).images;
        keepPictureWords(kept.project_id, id, 'Written by an agent.');
        const alts = [image({ alt: '  A cake,\n three layers. ' }), image({ alt: '   ' }), image({ alt: 7 }), image({ alt: 'x'.repeat(2000) })];
        expect(takePictures(alts, kept).images.map(i => i.alt)).toEqual(['A cake, three layers.', 'Written by an agent.', 'Written by an agent.', 'x'.repeat(1000)]);
    });

    test('has the same id again, and only the name it was sent with', () => {
        const [first] = takePictures([image({ name: 'cake.png' })], where).images;
        const [again] = takePictures([{ type: 'image', mimeType: 'image/png', data: PNG.toString('base64') }], where).images;
        expect(again).toEqual({ ...first, name: null });
    });

    test('what is not a picture is not kept, whatever it says it is, and the others keep their place', () => {
        const page = image({ source: { type: 'base64', media_type: 'image/png', data: Buffer.from('<html>').toString('base64') } });
        const { images } = takePictures([page, image()], where);
        expect(images.map(i => !!i.url)).toEqual([false, true]);
    });

    test('is read only in its own project, by its whole id', async () => {
        const [{ id }] = takePictures([image()], where).images;
        for (const url of [`/api/projects/budget-tracker/images/${id}`, '/api/projects/recipe-book/images/..%2F..%2Fx',
            '/api/projects/recipe-book/images/conversations', `/api/projects/..%2Frecipe-book/images/${id}`]) {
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

describe('a project deleted with its folder', () => {
    const send = (bytes, over) => {
        const at = { project_id: 'home-server:garden-app', conversation_id: 'c1', folder: work, ...over };
        const taken = takePictures([image({ source: { data: bytes.toString('base64') } })], at);
        recordPictures({ id: `u${bytes.length}${at.conversation_id}`, secondary_type: 'user_text', text_content: '', ...taken }, [], at);
        return taken.images[0].id;
    };
    const kept = (id, project = 'garden-app') => !!readPicture(project, id);

    test('takes its conversations\' pictures, and none of another folder\'s or project\'s', () => {
        const more = (n) => Buffer.concat([PNG, Buffer.alloc(n)]);
        const mine = send(more(1)), mineToo = send(more(2), { conversation_id: 'c2' }), shared = send(more(3));
        send(more(3), { conversation_id: 'c3', folder: outside });                       // the same id on another server of this account
        const theirs = send(more(4), { conversation_id: 'c3', folder: outside });
        const other = send(more(1), { project_id: 'home-server:recipe-book' });
        forgetPictures('garden-app', work);
        expect([mine, mineToo, shared, theirs].map(id => kept(id))).toEqual([false, false, true, true]);
        expect(kept(other, 'recipe-book')).toBe(true);
        forgetPictures('garden-app', outside);
        expect(kept(shared) || kept(theirs)).toBe(false);
        expect(fs.existsSync(path.join(dir, 'garden-app'))).toBe(false);
    });

    test('a project with no pictures is no trouble', () => expect(() => forgetPictures('budget-tracker', work)).not.toThrow());
});
