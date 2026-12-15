// clarity-server/tests/routes/selfProbe.routes.test.js
//
// AN ADDRESS SOMEONE ELSE LISTED FOR THIS SERVER IS PUBLISHED AS ITS OWN ONLY
// WHEN THE ANSWER THERE PROVES IT IS THIS VERY PROCESS (review 2 H2).
//
// A server's own statement of its addresses is what every other server and
// every page believes: a page sends that server's device key to each of them.
// The server asks /health at the address with a fresh challenge, and only the
// real handler in this process can answer it. Someone else at that address who
// says `self_probe: true`, or sends the challenge back, is not this server.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import healthRouter from '../../lib/routes/health.js';
import { initFleet, listFleet, mergeFleet, requestSync } from '../../lib/fleet.js';
import { unlocked } from '../fixtures/accessState.js';
import { callApp, fetchInto } from '../fixtures/callApp.js';

const HEADER = 'x-clarity-self-probe';
const OWN = 'http://home-server:3001';
const LISTED = 'http://192.168.1.20:3001';   // someone else listed it for this server

// Someone else answering /health at an address, as Clarity, with a self_probe of its choosing.
function impostor(selfProbeFor) {
    const a = express();
    a.get('/health', (req, res) => res.json({ status: 'ok', service: 'clarity-server', locked: true, server_name: 'home-server', self_probe: selfProbeFor(req) }));
    return a;
}
// This very process: the real /health handler.
function thisServer() {
    const a = express();
    a.use(healthRouter);
    return a;
}

let dir, asked;

async function statedWith(appAtListed) {
    const into = fetchInto((url) => (new URL(url).origin === LISTED ? appAtListed : null));
    const fetchFn = (url, init = {}) => { asked.push({ url, challenge: init.headers?.[HEADER] }); return into(url, init); };
    initFleet({ selfId: 'home-server', selfName: 'home-server', selfAddresses: [OWN], filePath: path.join(dir, 'fleet.json'), inSet: () => true, fetchFn });
    mergeFleet([{ server_id: 'home-server', addresses: [LISTED] }]);
    await requestSync('t');
    return listFleet().find(e => e.self).addresses;
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-probe-'));
    asked = [];
    unlocked();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('the self-probe', () => {
    it('this very process answering at the address: the address is published as its own', async () => {
        expect(await statedWith(thisServer())).toEqual([OWN, LISTED]);
    });

    it('someone else who answers self_probe: true is not this server', async () => {
        expect(await statedWith(impostor(() => true))).toEqual([OWN]);
    });

    it('someone else who sends the challenge back is not this server', async () => {
        expect(await statedWith(impostor((req) => req.headers[HEADER]))).toEqual([OWN]);
    });

    it('someone else who replays an answer this server gave to an earlier challenge is not this server', async () => {
        const earlier = (await callApp(thisServer(), 'GET', '/health', { headers: { [HEADER]: 'an-earlier-challenge' } })).body.self_probe;
        expect(typeof earlier).toBe('string');
        expect(await statedWith(impostor(() => earlier))).toEqual([OWN]);
    });

    it('each probe carries a new challenge, and the answer never contains it', async () => {
        await statedWith(thisServer());
        mergeFleet([{ server_id: 'home-server', addresses: ['http://192.168.1.21:3001'] }]);
        await requestSync('t');
        const challenges = asked.filter(a => a.url.endsWith('/health')).map(a => a.challenge);
        expect(challenges.length).toBeGreaterThanOrEqual(2);
        expect(new Set(challenges).size).toBe(challenges.length);
        const answer = (await callApp(thisServer(), 'GET', '/health', { headers: { [HEADER]: challenges[0] } })).body.self_probe;
        expect(answer).not.toContain(challenges[0]);
        expect((await callApp(thisServer(), 'GET', '/health')).body).not.toHaveProperty('self_probe');
    });
});
