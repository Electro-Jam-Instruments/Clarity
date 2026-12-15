// clarity-server/tests/routes/logLevel.routes.test.js
//
// GET/POST /api/log-level — turning the server's logging up without restarting.
//
// WHAT THIS PROTECTS: the whole point is to raise verbosity DURING the session
// you are trying to observe. A restart ends that session, so "change it live"
// is the feature, not a convenience. If the endpoint silently failed, the next
// person would read an empty log and conclude the agent sent nothing — the
// exact mistake this was built to stop.
//
// Plain http harness + global fetch, matching models.routes.test.js.

import express from 'express';
import http from 'http';

import logLevelRouter from '../../lib/routes/logLevel.js';
import {
  LOG_LEVELS,
  getLogLevel,
  setLogLevel,
  logLevelAtLeast,
  __resetLogLevelForTests
} from '../../src/logLevel.js';

let server;
let baseUrl;
const ORIGINAL_LEVEL = process.env.LOG_LEVEL;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(logLevelRouter);
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  if (ORIGINAL_LEVEL === undefined) delete process.env.LOG_LEVEL;
  else process.env.LOG_LEVEL = ORIGINAL_LEVEL;
  __resetLogLevelForTests();
});

beforeEach(() => {
  delete process.env.LOG_LEVEL;
  __resetLogLevelForTests();
});

describe('GET /api/log-level', () => {
  it('reports the active level and what else is available', async () => {
    const res = await fetch(`${baseUrl}/api/log-level`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.level).toBe('info');
    expect(body.levels).toEqual(LOG_LEVELS);
    expect(body.default).toBe('info');
    // The cost of trace is stated by the endpoint itself, not just in a doc.
    expect(body.note).toMatch(/trace/i);
  });
});

describe('POST /api/log-level', () => {
  it('changes the level for real, not just in its own reply', async () => {
    const res = await fetch(`${baseUrl}/api/log-level`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'trace' })
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, level: 'trace', previous: 'info' });
    // The module every call site reads, not a copy held by the route.
    expect(getLogLevel()).toBe('trace');
    expect(logLevelAtLeast('debug')).toBe(true);
  });

  it('refuses an unknown level and leaves the current one alone', async () => {
    setLogLevel('debug');
    const res = await fetch(`${baseUrl}/api/log-level`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'extremely' })
    });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/extremely/);
    expect(body.levels).toEqual(LOG_LEVELS);
    expect(getLogLevel()).toBe('debug');
  });

  it('refuses a missing level rather than defaulting to something', async () => {
    const res = await fetch(`${baseUrl}/api/log-level`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(res.status).toBe(400);
    expect(getLogLevel()).toBe('info');
  });
});

describe('the level module itself', () => {
  it('is seeded from LOG_LEVEL', () => {
    process.env.LOG_LEVEL = 'debug';
    __resetLogLevelForTests();
    expect(getLogLevel()).toBe('debug');
  });

  it('falls back on a typo instead of refusing to start', () => {
    // A bad .env must never stop the server booting, and must never leave it
    // running at a level nobody chose without saying so.
    process.env.LOG_LEVEL = 'DEBGU';
    __resetLogLevelForTests();
    expect(getLogLevel()).toBe('info');
  });

  it('accepts any case and surrounding space', () => {
    expect(setLogLevel('  TRACE ')).toMatchObject({ ok: true, level: 'trace' });
    expect(getLogLevel()).toBe('trace');
  });

  it('each level includes the ones below it', () => {
    setLogLevel('debug');
    expect(logLevelAtLeast('error')).toBe(true);
    expect(logLevelAtLeast('info')).toBe(true);
    expect(logLevelAtLeast('debug')).toBe(true);
    expect(logLevelAtLeast('trace')).toBe(false);

    setLogLevel('error');
    expect(logLevelAtLeast('error')).toBe(true);
    expect(logLevelAtLeast('info')).toBe(false);
  });

  it('never claims a nonsense level is enabled', () => {
    setLogLevel('trace');
    expect(logLevelAtLeast('loud')).toBe(false);
  });
});
