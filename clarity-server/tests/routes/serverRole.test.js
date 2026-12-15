// clarity-server/tests/routes/serverRole.test.js
//
// WHAT AN INSTALL SAYS IT IS, and the fact that silence means "prod".
//
// WHAT THIS PROTECTS: on 2026-10-18 a test killed the production server. The
// system had never been told which server mattered, so nothing could refuse.
// The role is that missing fact, and the default is the whole safety story:
// every install that predates this says nothing, and every one of them must be
// treated as production until it declares otherwise.

import express from 'express';
import http from 'http';

import healthRouter from '../../lib/routes/health.js';
import { createAuthMiddleware } from '../../lib/auth.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';
import { WIRE_VERSION } from '../../../shared/config/wireVersion.js';
import { peer, joinPeers } from '../fixtures/peers.js';
import { signRequest, openAnswer } from '../../lib/serverKeys.js';
import { ownIdentity } from '../../lib/authKeys.js';
import {
  normalizeRole,
  getServerRole,
  getServerLabel,
  isProduction,
  DEFAULT_SERVER_ROLE
} from '../../src/serverRole.js';

let server;
let baseUrl;
const ORIGINAL_ROLE = process.env.CLARITY_ROLE;
const ORIGINAL_LABEL = process.env.CLARITY_LABEL;

beforeAll(async () => {
  const app = express();
  app.use(healthRouter);
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  if (ORIGINAL_ROLE === undefined) delete process.env.CLARITY_ROLE;
  else process.env.CLARITY_ROLE = ORIGINAL_ROLE;
  if (ORIGINAL_LABEL === undefined) delete process.env.CLARITY_LABEL;
  else process.env.CLARITY_LABEL = ORIGINAL_LABEL;
});

beforeEach(() => {
  delete process.env.CLARITY_ROLE;
  delete process.env.CLARITY_LABEL;
});

describe('an install that says nothing is production', () => {
  it('defaults to prod, not to something permissive', () => {
    expect(DEFAULT_SERVER_ROLE).toBe('prod');
    expect(getServerRole()).toBe('prod');
    expect(isProduction()).toBe(true);
  });

  it('treats an unrecognised value as prod rather than guessing', () => {
    // A typo must never quietly strip prod's protections.
    expect(normalizeRole('prd')).toBe('prod');
    expect(normalizeRole('')).toBe('prod');
    expect(normalizeRole(undefined)).toBe('prod');
    expect(normalizeRole(null)).toBe('prod');
    expect(normalizeRole(42)).toBe('prod');
  });
});

describe('declared roles', () => {
  it('accepts the three roles in any case, with spaces', () => {
    expect(normalizeRole('dev')).toBe('dev');
    expect(normalizeRole('  TEST ')).toBe('test');
    expect(normalizeRole('Prod')).toBe('prod');
  });

  it('maps the spellings people actually type', () => {
    expect(normalizeRole('production')).toBe('prod');
    expect(normalizeRole('live')).toBe('prod');
    expect(normalizeRole('development')).toBe('dev');
    expect(normalizeRole('staging')).toBe('test');
  });

  it('reads the running role from CLARITY_ROLE', () => {
    process.env.CLARITY_ROLE = 'dev';
    expect(getServerRole()).toBe('dev');
    expect(isProduction()).toBe(false);
  });
});

describe('the label', () => {
  it('is null when unset, so callers do not print "undefined"', () => {
    expect(getServerLabel()).toBeNull();
    process.env.CLARITY_LABEL = '   ';
    expect(getServerLabel()).toBeNull();
  });

  it('is carried through and bounded', () => {
    process.env.CLARITY_LABEL = ' Server-A prod ';
    expect(getServerLabel()).toBe('Server-A prod');
    process.env.CLARITY_LABEL = 'x'.repeat(200);
    expect(getServerLabel().length).toBe(60);
  });
});

describe('/health on a server with no keys tells its own pages what it is', () => {
  it('reports the declared role and label', async () => {
    process.env.CLARITY_ROLE = 'test';
    process.env.CLARITY_LABEL = 'Server-A scratch';
    const res = await fetch(`${baseUrl}/health`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.role).toBe('test');
    expect(body.label).toBe('Server-A scratch');
    expect(body.status).toBe('ok');
  });

  it('reports prod when the install never said', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    const body = await res.json();
    expect(body.role).toBe('prod');
    expect(body.label).toBeNull();
  });
});

// /health IN BOTH STATES. UNLOCKED: the full answer to anyone, key or not.
// LOCKED: an unpaired caller learns the server's name and the public fields
// only (D1); a key holder or a member, the full answer.
const FULL = ['status', 'service', 'server_id', 'server_name', 'boot_id', 'host', 'version', 'role', 'label', 'locked', 'instances', 'update', 'can_update_agents', 'timestamp'];

describe('/health: the full answer when unlocked; the name only when locked', () => {
  const KEY = 'h'.repeat(43);
  let keyedServer;
  let keyedUrl;

  beforeAll(async () => {
    const app = express();
    app.use(createAuthMiddleware());
    app.use(healthRouter);
    keyedServer = http.createServer(app);
    await new Promise(resolve => keyedServer.listen(0, '127.0.0.1', resolve));
    keyedUrl = `http://127.0.0.1:${keyedServer.address().port}`;
  });
  afterAll(async () => {
    unlocked();
    await new Promise(resolve => keyedServer.close(resolve));
  });

  it('unlocked: no key - every field, locked false, on both paths; no auth_mode or on_current_key', async () => {
    unlocked();
    for (const route of ['/health', '/api/health']) {
      const res = await fetch(`${keyedUrl}${route}`);
      expect(res.status).toBe(200);
      const body = await res.json();
      for (const k of FULL) expect(body).toHaveProperty(k);
      expect(body.locked).toBe(false);
      expect(body).not.toHaveProperty('auth_mode');
      expect(body).not.toHaveProperty('on_current_key');
    }
  });

  it('unlocked: any key gets the full answer; a website in the same browser is refused (H4)', async () => {
    unlocked();
    const site = await fetch(`${keyedUrl}/health`, { headers: { Origin: 'https://evil.example.com' } });
    expect(site.status).toBe(403);
    const wrong = await (await fetch(`${keyedUrl}/health`, { headers: { 'x-clarity-token': 'w'.repeat(43) } })).json();
    for (const k of FULL) expect(wrong).toHaveProperty(k);
  });

  it('locked: an unpaired caller gets only the D1 fields - status, service, version, wire_version, folder_claims, locked, server_name', async () => {
    locked({ access: { keys: [record(KEY)] } });
    for (const route of ['/health', '/api/health']) {
      const body = await (await fetch(`${keyedUrl}${route}`)).json();
      expect(Object.keys(body).sort()).toEqual(['folder_claims', 'locked', 'server_name', 'service', 'status', 'version', 'wire_version']);
      expect(body).toMatchObject({ status: 'ok', service: 'clarity-server', locked: true, wire_version: WIRE_VERSION, folder_claims: true });
    }
    const wrong = await (await fetch(`${keyedUrl}/health`, { headers: { 'x-clarity-token': 'w'.repeat(43) } })).json();
    expect(Object.keys(wrong)).toHaveLength(7);
  });

  it("locked: a paired caller, and a member's signed request, get the full answer - the member's signed", async () => {
    const laptop = peer('laptop');
    locked({ access: { keys: [record(KEY)] } });
    joinPeers(laptop);
    const paired = await (await fetch(`${keyedUrl}/health`, { headers: { Authorization: `Bearer ${KEY}` } })).json();
    const { headers, nonce } = signRequest({ identity: laptop.identity, from: 'laptop', to: 'office-server', method: 'GET', path: '/health', count: laptop.count() });
    const res = await fetch(`${keyedUrl}/health`, { headers });
    const signed = openAnswer({ envelope: await res.json(), public_key: ownIdentity().public_key, asker: 'laptop', answerer: 'office-server', nonce, status: res.status });
    for (const body of [paired, signed]) {
      expect(body).toMatchObject({ locked: true });
      for (const k of ['server_id', 'server_name', 'boot_id', 'host', 'role', 'instances', 'update', 'sessions']) expect(body).toHaveProperty(k);
      expect(body.auth_mode).toBeUndefined();
    }
  });

  it('with a valid key - what the rail and the fleet read today', async () => {
    locked({ access: { keys: [record(KEY)] } });
    process.env.CLARITY_ROLE = 'test';
    const body = await (await fetch(`${keyedUrl}/health`, { headers: { Authorization: `Bearer ${KEY}` } })).json();
    expect(body).toMatchObject({ status: 'ok', role: 'test', locked: true });
    for (const k of ['server_id', 'server_name', 'boot_id', 'resumes_sessions', 'host', 'label', 'instances', 'update', 'can_update_agents']) {
      expect(body).toHaveProperty(k);
    }
  });

});


