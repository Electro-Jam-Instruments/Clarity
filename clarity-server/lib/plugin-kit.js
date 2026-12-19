/**
 * THE PLUGIN KIT: what a session-type plugin tests itself with, against the
 * same session core Clarity runs it in. The one entry a plugin's tests import
 * from a Clarity checkout (docs/plugins.md "Testing a plugin").
 *
 *   import { providerForManifest, fakeAcpBackend, runPluginConformance } from '<clarity-server>/lib/plugin-kit.js';
 *
 * - providerForManifest(manifest, ctx?): the provider Clarity would make
 *   (checked as a load checks it); ctx overrides parts of the plugin context.
 * - loadPlugins / createPluginProviders / pluginSettingsProblem /
 *   pluginProjectSettings / pluginCapabilities: the loader itself, to test a
 *   plugin loaded from its folder exactly as a server loads it.
 * - fakeAcpBackend(): a scripted ACP agent; `backend.ACPClient` is handed to a
 *   connector that builds on ctx.ACPClient.
 * - runPluginConformance(harness, { describe, test, expect }): the shared
 *   suite. harness.create() returns { provider, backend }; the backend is the
 *   plugin's fake of its agent and follows the BACKEND CONTRACT below.
 *
 * BACKEND CONTRACT (what the suite drives):
 *   prompts            texts the agent was sent, in order
 *   every prompt X is answered with text containing "echo: X", then the turn ends
 *   hangNext()         the next prompt runs until it is cancelled
 *   failNextPrompt(m)  the next prompt fails with message m
 *   failNextStart(m)   the next session start fails with message m
 *   holdStart()        the next start waits; returns release(). startReached
 *                      is true once the start is waiting
 *   addPriorSession(workingDir) → id   (resume) a session to resume; loaded
 *                      lists the ids loaded
 *   askNext()          (questions) the next prompt asks a question and waits;
 *                      answers lists the answers given
 *   crash()            optional: the agent fails while the session is open
 */

import { EventEmitter } from 'events';
import {
  providerForManifest, pluginContext, PLUGIN_API_VERSION, PLUGIN_FEATURES,
  loadPlugins, createPluginProviders, pluginSettingsProblem, pluginProjectSettings, pluginCapabilities,
} from './plugins.js';
import { CAPABILITY_DEFAULTS, normalizeCapabilities } from '../../shared/config/capabilities.js';

export {
  providerForManifest, pluginContext, PLUGIN_API_VERSION, PLUGIN_FEATURES, CAPABILITY_DEFAULTS, normalizeCapabilities,
  loadPlugins, createPluginProviders, pluginSettingsProblem, pluginProjectSettings, pluginCapabilities,
};

const textOf = (content) => (Array.isArray(content) ? content : [])
  .filter(b => b?.type === 'text' && typeof b.text === 'string')
  .map(b => b.text)
  .join('\n');

const chunk = (sessionId, text, kind = 'agent_message_chunk') =>
  ({ sessionId, update: { sessionUpdate: kind, content: { type: 'text', text } } });

/**
 * A scripted ACP agent. `backend.ACPClient` is a class shaped like
 * ctx.ACPClient; every client it makes talks to this backend.
 */
export function fakeAcpBackend() {
  let n = 0;
  const backend = {
    prompts: [],
    loaded: [],
    answers: [],
    clients: [],
    sessions: [],
    startReached: false,
    _hang: false,
    _failPrompt: null,
    _failStart: null,
    _hold: null,
    _ask: false,
    hangNext() { this._hang = true; },
    failNextPrompt(message) { this._failPrompt = message; },
    failNextStart(message) { this._failStart = message; },
    holdStart() {
      let release;
      this._hold = new Promise(r => { release = r; });
      return () => release();
    },
    addPriorSession(workingDir) {
      const sessionId = `prior-${++n}`;
      this.sessions.push({ sessionId, cwd: workingDir, updatedAt: new Date().toISOString() });
      return sessionId;
    },
    askNext() { this._ask = true; },
    crash() { this.clients.at(-1)?.emit('error', new Error('the agent crashed')); },
  };

  class FakeAcpClient extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options;
      this.state = 'idle';
      this.replaying = false;
      this.closed = false;
      this.turn = null;
      this.question = null;
      backend.clients.push(this);
    }

    async start() {
      backend.startReached = true;
      const hold = backend._hold;
      backend._hold = null;
      if (hold) await hold;
      if (this.closed) throw new Error('the agent was closed while starting');
      if (backend._failStart) {
        const m = backend._failStart;
        backend._failStart = null;
        this.state = 'error';
        throw new Error(m);
      }
      this.state = 'ready';
      return { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: true } }, authMethods: [] };
    }

    async authenticate() { return {}; }

    async createSession() {
      return {
        sessionId: `fake-${++n}`,
        models: { availableModels: [{ modelId: 'fake-model', name: 'Fake model' }], currentModelId: 'fake-model' },
      };
    }

    async loadSession(sessionId) {
      backend.loaded.push(sessionId);
      this.replaying = true;
      this.emit('session-update', chunk(sessionId, 'earlier reply'));
      this.replaying = false;
      return {};
    }

    async listSessions() { return { sessions: [...backend.sessions] }; }
    async setModel() { return {}; }
    async setConfigOption() { return {}; }

    async sendPrompt(sessionId, content) {
      if (this.closed) throw new Error('the agent is closed');
      const text = textOf(content);
      backend.prompts.push(text);
      if (backend._failPrompt) {
        const m = backend._failPrompt;
        backend._failPrompt = null;
        throw new Error(m);
      }
      if (backend._hang || backend._ask) {
        const asking = backend._ask;
        backend._hang = backend._ask = false;
        return new Promise((resolve) => {
          this.turn = { sessionId, resolve };
          if (asking) {
            this.question = { text: 'Which one?' };
            this.emit('session-update', chunk(sessionId, 'Question: Which one?'));
          }
        });
      }
      this.emit('session-update', chunk(sessionId, 'echo: '));
      this.emit('session-update', chunk(sessionId, text));
      return { stopReason: 'end_turn' };
    }

    // The question hook (capabilities.questions): the next message answers it.
    get pendingQuestion() { return this.question; }

    async answerQuestion(reply) {
      if (!this.question) return false;
      this.question = null;
      backend.answers.push(reply);
      const turn = this.turn;
      this.turn = null;
      this.emit('session-update', chunk(turn.sessionId, `echo: ${reply}`));
      turn.resolve({ stopReason: 'end_turn' });
      return true;
    }

    cancel() {
      const turn = this.turn;
      this.turn = null;
      this.question = null;
      turn?.resolve({ stopReason: 'cancelled' });
    }

    respondToPermission() {}
    respondToRequest() {}
    respondWithError() {}

    destroy() {
      if (this.closed) return;
      this.closed = true;
      this.state = 'closed';
      this.cancel();
      this.emit('close', 0, null);
    }
  }

  backend.ACPClient = FakeAcpClient;
  return backend;
}

/** Resolves once `cond()` is truthy; rejects after `ms`. */
export async function waitFor(cond, ms = 3000, what = 'the condition') {
  const until = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise(r => setTimeout(r, 5));
  }
}

/** Every event a provider emits, kept in order by name. */
export function recordEvents(provider) {
  const names = ['session-started', 'session-output', 'session-error', 'session-ended', 'session-working'];
  const seen = Object.fromEntries(names.map(n => [n, []]));
  for (const n of names) provider.on(n, (e) => seen[n].push(e));
  return seen;
}

const finalText = (seen) => seen['session-output']
  .map(e => e.event)
  .filter(m => m.secondary_type === 'assistant_text' && m.metadata?.is_final)
  .map(m => m.text_content || m.content || '')
  .join('');

/**
 * The shared suite.
 * @param {object} harness
 * @param {string} harness.name
 * @param {() => ({provider, backend})} harness.create - synchronous; fresh per test (and once to read capabilities)
 * @param {object} [harness.startOptions] - startSession options (e.g. plugin: {...})
 * @param {string} [harness.workingDir]
 * @param {boolean} [harness.quiet=true] - silence the session core's log while a test runs
 * @param {{describe, test, expect}} jestApi
 */
export function runPluginConformance(harness, { describe, test, expect }) {
  const workingDir = harness.workingDir || process.cwd();
  const options = (extra = {}) => ({ project_id: 'conformance', ...harness.startOptions, ...extra });
  let ids = 0;

  // What the suite asks of this plugin: read once, from a provider never started.
  const probe = harness.create();
  if (typeof probe?.then === 'function') throw new Error('harness.create() must return { provider, backend } itself, not a promise');
  const caps = probe.provider.capabilities;
  Promise.resolve(probe.provider.dispose?.()).catch(() => {});

  const scenario = (title, body, when = () => true) => (when(caps, probe.backend) ? test : test.skip)(title, async () => {
    const quiet = harness.quiet !== false;
    const log = console.log;
    if (quiet) console.log = () => {};
    const { provider, backend } = harness.create();
    try {
      const seen = recordEvents(provider);
      await body({ provider, backend, seen, id: `conformance-${++ids}` });
    } finally {
      try { provider.stopAll(); } catch { /* already gone */ }
      await new Promise(r => setTimeout(r, 10));
      await provider.dispose?.();
      if (quiet) console.log = log;
    }
  });

  describe(`plugin conformance: ${harness.name}`, () => {
    scenario('starts a session and says so', async ({ provider, seen, id }) => {
      const result = await provider.startSession(id, workingDir, options());
      expect(result).toMatchObject({ session_id: id, provider: provider.id });
      expect(typeof result.acp_session_id).toBe('string');
      expect(seen['session-started']).toHaveLength(1);
      expect(seen['session-started'][0]).toMatchObject({ session_id: id, project_id: 'conformance', working_dir: workingDir, provider: provider.id });
      expect(Array.isArray(seen['session-started'][0].available_commands)).toBe(true);
    });

    scenario('streams a reply and ends the turn', async ({ provider, backend, seen, id }) => {
      await provider.startSession(id, workingDir, options());
      await expect(provider.sendPrompt(id, 'hello')).resolves.toMatchObject({ stop_reason: 'end_turn' });
      expect(backend.prompts).toEqual(['hello']);
      expect(finalText(seen)).toContain('echo: hello');
      const kinds = seen['session-output'].map(e => e.event.secondary_type);
      expect(kinds.filter(k => k === 'user_text')).toHaveLength(1);
      expect(kinds.at(-1)).toBe('session_result');
      expect(seen['session-working'].at(-1)).toMatchObject({ working: false });
    });

    scenario('cancel ends a running turn as cancelled', async ({ provider, backend, seen, id }) => {
      await provider.startSession(id, workingDir, options());
      backend.hangNext();
      const turn = provider.sendPrompt(id, 'wait');
      await waitFor(() => backend.prompts.includes('wait'), 3000, 'the prompt to reach the agent');
      provider.cancelPrompt(id);
      await expect(turn).resolves.toMatchObject({ stop_reason: 'cancelled' });
      const result = seen['session-output'].map(e => e.event).filter(m => m.secondary_type === 'session_result').at(-1);
      expect(result).toBeTruthy();
      await expect(provider.sendPrompt(id, 'after')).resolves.toMatchObject({ stop_reason: 'end_turn' });
    }, caps => caps.cancel);

    scenario('a stop while starting ends the start without an error', async ({ provider, backend, seen, id }) => {
      const release = backend.holdStart();
      const starting = provider.startSession(id, workingDir, options());
      starting.catch(() => {});
      await waitFor(() => backend.startReached, 3000, 'the start to reach the agent');
      provider.stopSession(id);
      release();
      await expect(starting).rejects.toThrow(/stopped while starting/);
      expect(seen['session-error']).toEqual([]);
      expect(seen['session-started']).toEqual([]);
      expect(provider.hasSession(id)).toBe(false);
    });

    scenario('resume loads the prior session', async ({ provider, backend, id }) => {
      const prior = await backend.addPriorSession(workingDir);
      const result = await provider.startSession(id, workingDir, options({ resume: true }));
      expect(backend.loaded).toContain(prior);
      expect(result.acp_session_id).toBe(prior);
    }, (caps, backend) => caps.resume && typeof backend.addPriorSession === 'function');

    scenario('a question is answered by the next message', async ({ provider, backend, seen, id }) => {
      await provider.startSession(id, workingDir, options());
      backend.askNext();
      const turn = provider.sendPrompt(id, 'ask me');
      const client = provider.sessions.get(id).client;
      await waitFor(() => client.pendingQuestion, 5000, 'the question');
      await expect(provider.sendPrompt(id, 'the answer')).resolves.toEqual({ stop_reason: 'answered' });
      await expect(turn).resolves.toMatchObject({ stop_reason: 'end_turn' });
      expect(backend.answers).toEqual(['the answer']);
      expect(backend.prompts).toEqual(['ask me']);
      const users = seen['session-output'].map(e => e.event).filter(m => m.secondary_type === 'user_text');
      expect(users.map(m => m.text_content)).toEqual(['ask me', 'the answer']);
    }, caps => caps.questions);

    scenario('a failed prompt is a session-error of type prompt, and the session lives on', async ({ provider, backend, seen, id }) => {
      await provider.startSession(id, workingDir, options());
      backend.failNextPrompt('the turn broke');
      await expect(provider.sendPrompt(id, 'first')).rejects.toThrow(/the turn broke/);
      expect(seen['session-error']).toEqual([expect.objectContaining({ session_id: id, type: 'prompt', error: expect.stringContaining('the turn broke') })]);
      expect(provider.hasSession(id)).toBe(true);
    });

    scenario('a failed start is a session-error of type startup', async ({ provider, backend, seen, id }) => {
      backend.failNextStart('cannot start the agent');
      await expect(provider.startSession(id, workingDir, options())).rejects.toThrow();
      expect(seen['session-error']).toEqual([expect.objectContaining({ session_id: id, type: 'startup', error: expect.stringContaining('cannot start the agent') })]);
      expect(seen['session-started']).toEqual([]);
      expect(provider.hasSession(id)).toBe(false);
    });

    scenario('an agent failure is a session-error of type process, then the session ends', async ({ provider, backend, seen, id }) => {
      await provider.startSession(id, workingDir, options());
      backend.crash();
      await waitFor(() => seen['session-ended'].length, 3000, 'session-ended');
      expect(seen['session-error']).toEqual([expect.objectContaining({ session_id: id, type: 'process' })]);
      expect(provider.hasSession(id)).toBe(false);
    }, (_caps, backend) => typeof backend.crash === 'function');

    scenario('stop ends the session once', async ({ provider, seen, id }) => {
      await provider.startSession(id, workingDir, options());
      provider.stopSession(id);
      await waitFor(() => seen['session-ended'].length, 3000, 'session-ended');
      await new Promise(r => setTimeout(r, 20));
      expect(seen['session-ended']).toHaveLength(1);
      expect(provider.hasSession(id)).toBe(false);
    });
  });
}
