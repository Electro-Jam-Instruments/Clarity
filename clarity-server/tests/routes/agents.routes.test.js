// clarity-server/tests/routes/agents.routes.test.js
//
// /api/agents — which agents this machine can actually run (017 Phase 6).
//
// WHAT THIS PROTECTS: this decides what the UI OFFERS. Every failure mode here
// is a lie told confidently — either hiding an agent that works, or offering one
// that will die several steps later. Both were hit for real while building it,
// and both are pinned below.

import { jest } from '@jest/globals';
import express from 'express';

import agentsRouter from '../../lib/routes/agents.js';
import { __setAgentsForTests } from '../../lib/agents/index.js';
import { MISSING, UNAUTHENTICATED, READY, isOfferable } from '../../lib/agents/detect.js';

let server;
let baseUrl;

const MAP = {
  claude:     { state: READY, detail: 'signed in (max)', account: 'user@example.com' },
  grok:    { state: READY, detail: 'signed in' },
  copilot: { state: READY, detail: 'signed in' },
  codex:   { state: UNAUTHENTICATED, detail: 'Run `codex login`, or copy ~/.codex/auth.json from a signed-in machine' }
};

async function api(method, route) {
  const res = await fetch(baseUrl + route, { method });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(agentsRouter);
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  // Install a known map — a real probe spawns four CLIs and its answer depends
  // entirely on what the machine running the suite happens to have installed.
  __setAgentsForTests(MAP);
});

afterEach(() => {
  __setAgentsForTests(null);
  jest.restoreAllMocks();
});

describe('GET /api/agents', () => {
  test('reports every agent with a state and a human remedy', async () => {
    const { status, body } = await api('GET', '/api/agents');

    expect(status).toBe(200);
    expect(Object.keys(body.agents).sort()).toEqual(['claude', 'codex', 'copilot', 'grok']);
    for (const entry of Object.values(body.agents)) {
      expect([READY, UNAUTHENTICATED, MISSING]).toContain(entry.state);
      // `detail` is what a user is told to DO. An empty one leaves someone with
      // a greyed-out agent and no way to find out why.
      expect(typeof entry.detail).toBe('string');
      expect(entry.detail.length).toBeGreaterThan(0);
    }
  });

  test('an unauthenticated agent names the fix, and does not say "not installed"', async () => {
    // Codex on this machine IS installed and current — it is just signed out.
    // Telling someone to install software they already have is worse than
    // useless, which is why there are three states rather than a boolean.
    const { body } = await api('GET', '/api/agents');

    expect(body.agents.codex.state).toBe(UNAUTHENTICATED);
    expect(body.agents.codex.detail).toMatch(/codex login/);
    expect(body.agents.codex.detail).not.toMatch(/not installed/i);
  });

  test('the remedy for Codex is OAuth, never an API key', async () => {
    // Brett, 2026-09-07: "I DO NOT want to use an API key, that costs more money
    // than getting OAuth working." The ACP bridge offers an api-key method and it
    // must not be suggested — an API key is billed per token, the subscription
    // is not. Pinned so a future "helpful" change cannot quietly reintroduce it.
    const { body } = await api('GET', '/api/agents');

    expect(body.agents.codex.detail).not.toMatch(/api[- ]?key/i);
    expect(body.agents.codex.detail).toMatch(/auth\.json|codex login/);
  });
});

describe('isOfferable', () => {
  test('an installed-but-signed-out agent is still worth offering', async () => {
    // Signing in is a five-second fix. Hiding the agent entirely means never
    // discovering it is there.
    expect(isOfferable(MAP.codex)).toBe(true);
  });

  test('a missing agent is not offered', () => {
    expect(isOfferable({ state: MISSING, detail: 'not installed' })).toBe(false);
  });

  test('nothing at all is not offered', () => {
    expect(isOfferable(undefined)).toBe(false);
    expect(isOfferable(null)).toBe(false);
  });
});

describe('POST /api/reload-agents', () => {
  test('re-probes and returns the fresh map', async () => {
    // Sign in to an agent, hit reload, it becomes offerable — without a restart,
    // which would drop every running session.
    //
    // This must stay HERMETIC. It flaked once because refreshAgents() awaited the
    // model catalog's live queries before consulting the (stubbed) detector, so a
    // unit test was really spawning `grok models` and a Copilot ACP handshake and
    // timing out under parallel load. lib/agents/index.js now skips that wait
    // whenever a test detector is installed.
    __setAgentsForTests({ ...MAP, codex: { state: READY, detail: 'signed in' } });

    const { status, body } = await api('POST', '/api/reload-agents');

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.agents.codex.state).toBe(READY);
  });
});
