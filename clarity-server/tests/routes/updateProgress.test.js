// clarity-server/tests/routes/updateProgress.test.js
//
// UPDATE PROGRESS REACHES EVERY CLIENT. A rail that showed nothing
// for the 90 seconds of an update, then a server silently gone, is what this
// replaces:
//   - each phase the updater reports is broadcast to every client;
//   - /health reports the update in progress, for a client that joins late;
//   - a failed update clears the state (the server is still running);
//   - only the updater ON THIS MACHINE may report progress.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import express from 'express';
import http from 'http';
import updateRouter, { setUpdateBroadcaster, currentUpdateState, setUpdatePhase, __resetUpdateStateForTests } from '../../lib/routes/update.js';
import healthRouter from '../../lib/routes/health.js';

let server, base, sent;

beforeEach(async () => {
    __resetUpdateStateForTests();
    sent = [];
    setUpdateBroadcaster((event, payload) => sent.push({ event, payload }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const app = express();
    app.use(express.json());
    app.use(updateRouter);
    app.use(healthRouter);
    server = http.createServer(app);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
});

afterEach(async () => {
    await new Promise(r => server.close(r));
    setUpdateBroadcaster(null);
    __resetUpdateStateForTests();
    jest.restoreAllMocks();
});

const report = (body, headers = {}) => fetch(`${base}/api/update/progress`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
});

it('broadcasts each phase the updater reports, and /health shows it', async () => {
    expect((await report({ phase: 'downloading', to: '0.7.32-beta', message: 'Building 0.7.32-beta' })).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ event: 'server-update-state', payload: { phase: 'downloading', to: '0.7.32-beta', message: 'Building 0.7.32-beta' } });

    await report({ phase: 'switching', to: '0.7.32-beta' });
    expect(sent[1].payload).toMatchObject({ phase: 'switching', to: '0.7.32-beta' });
    expect(sent[1].payload.started_at).toBe(sent[0].payload.started_at);   // one update, one start

    const health = await (await fetch(`${base}/health`)).json();
    expect(health.update).toMatchObject({ phase: 'switching', to: '0.7.32-beta' });
});

it('a failed update is broadcast, then cleared - the server keeps running', async () => {
    await report({ phase: 'downloading', to: '0.7.32-beta' });
    await report({ phase: 'failed', message: 'npm install failed in frontend' });
    expect(sent.at(-1).payload).toMatchObject({ phase: 'failed', message: 'npm install failed in frontend' });
    expect(currentUpdateState()).toBeNull();
    expect((await (await fetch(`${base}/health`)).json()).update).toBeNull();
});

it('refuses a phase it does not know', async () => {
    const r = await report({ phase: 'exploding' });
    expect(r.status).toBe(400);
    expect(sent).toEqual([]);
});

it('only the updater ON THIS MACHINE may report progress', async () => {
    expect((await report({ phase: 'downloading' }, { 'X-Forwarded-For': '198.51.100.7' })).status).toBe(403);
    expect((await report({ phase: 'downloading' }, { Origin: 'http://localhost:5173' })).status).toBe(403);
    expect(sent).toEqual([]);
});

it('a broadcast that throws never breaks the update', () => {
    setUpdateBroadcaster(() => { throw new Error('socket gone'); });
    expect(() => setUpdatePhase('downloading')).not.toThrow();
});

// LOCKED SERVER, NO LOCAL TRUST (docs/features/018, 2026-10-23). The updater
// reports without a key; the key check must leave this one route to its own
// local-script gate, or a locked server's Updating indicator goes dark.
it('on a locked server the local updater still reports progress without a key; nothing else gets in', async () => {
    const { unlocked, locked } = await import('../fixtures/accessState.js');
        const { createAuthMiddleware } = await import('../../lib/auth.js');
    locked({ access: { keys: [] } });
    const app = express();
    app.use(express.json());
    app.use(createAuthMiddleware());
    app.use(updateRouter);
    const strict = http.createServer(app);
    await new Promise(r => strict.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${strict.address().port}`;
    const post = (headers = {}) => fetch(`${url}/api/update/progress`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ phase: 'downloading' })
    });
    try {
        expect((await post()).status).toBe(200);                                         // the updater, on this machine
        expect((await post({ 'X-Forwarded-For': '198.51.100.7' })).status).toBe(403);  // through a proxy: refused by the route
        expect((await fetch(`${url}/api/updates`)).status).toBe(401);                    // every other route still needs the key
    } finally {
        await new Promise(r => strict.close(r));
        unlocked();
    }
});
