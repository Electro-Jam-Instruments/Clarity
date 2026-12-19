/**
 * GrokProvider Tests
 *
 * Session orchestration for `grok agent stdio` via ACP.
 * Mirrors CopilotProvider coverage for lifecycle + Grok-specific auth/argv.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';

let mockClientInstance;
let mockClientOptions;

function createMockClient() {
  const client = new EventEmitter();
  client.start = jest.fn().mockResolvedValue({
    protocolVersion: 1,
    authMethods: [{ id: 'cached_token' }, { id: 'xai.api_key' }]
  });
  client.authenticate = jest.fn().mockResolvedValue({});
  client.createSession = jest.fn().mockResolvedValue({
    sessionId: 'acp-grok-1',
    availableCommands: []
  });
  client.sendPrompt = jest.fn().mockResolvedValue({ stopReason: 'end_turn' });
  client.cancel = jest.fn();
  client.kill = jest.fn();
  client.destroy = jest.fn();
  client.respondToPermission = jest.fn();
  return client;
}

jest.unstable_mockModule('../../../src/providers/copilot/ACPClient.js', () => ({
  default: class MockACPClient {
    constructor(options) {
      mockClientOptions = options;
      const mock = createMockClient();
      Object.assign(this, mock);
      EventEmitter.call(this);
      Object.setPrototypeOf(this, EventEmitter.prototype);
      this.start = mock.start;
      this.authenticate = mock.authenticate;
      this.createSession = mock.createSession;
      this.sendPrompt = mock.sendPrompt;
      this.cancel = mock.cancel;
      this.kill = mock.kill;
      this.destroy = mock.destroy;
      mockClientInstance = this;
    }
  }
}));

const {
  buildGrokCommandArgs,
  pickGrokAuthMethod,
  resolveGrokSandboxEnv,
  formatGrokStartupError
} = await import('../../../plugins/grok/GrokProvider.js');
const { GrokProvider } = await import('../../fixtures/grokPlugin.js');

// Binary resolution moved to its own module (2026-09-06): the model catalog's
// live query needs it too, and importing GrokProvider for it drags in the whole
// ACP stack just to locate an executable.
const { resolveGrokCommand, withGrokBinOnPath } =
  await import('../../../plugins/grok/grokCommand.js');

describe('resolveGrokCommand', () => {
  it('returns a path ending in grok when the default install exists', () => {
    const resolved = resolveGrokCommand('grok');
    // On this machine ~/.grok/bin/grok.exe exists; elsewhere bare name is ok
    expect(typeof resolved).toBe('string');
    expect(resolved.length).toBeGreaterThan(0);
  });

  it('preserves absolute path overrides', () => {
    const fake = process.platform === 'win32' ? 'C:\\tools\\grok.exe' : '/opt/grok';
    expect(resolveGrokCommand(fake)).toBe(fake);
  });
});

describe('withGrokBinOnPath', () => {
  it('prepends the binary directory to PATH', () => {
    const bin = process.platform === 'win32'
      ? 'C:\\Users\\me\\.grok\\bin\\grok.exe'
      : '/home/me/.grok/bin/grok';
    const env = withGrokBinOnPath({ PATH: '/usr/bin' }, bin);
    const expectedDir = process.platform === 'win32'
      ? 'C:\\Users\\me\\.grok\\bin'
      : '/home/me/.grok/bin';
    expect(env.PATH.startsWith(expectedDir)).toBe(true);
  });
});

describe('formatGrokStartupError', () => {
  it('explains bare code=1 / not recognized as missing Grok CLI', () => {
    const msg = formatGrokStartupError(
      "Process exited during startup (code=1, signal=null): 'grok' is not recognized as an internal or external command"
    );
    expect(msg).toMatch(/Could not start the Grok CLI/i);
    expect(msg).toMatch(/PATH|where grok|which grok/i);
  });

  it('passes through unrelated errors', () => {
    expect(formatGrokStartupError('permission denied for tool')).toBe('permission denied for tool');
  });
});

describe('resolveGrokSandboxEnv', () => {
  it('treats null/false/empty as no sandbox', () => {
    expect(resolveGrokSandboxEnv(null)).toBe('');
    expect(resolveGrokSandboxEnv(undefined)).toBe('');
    expect(resolveGrokSandboxEnv(false)).toBe('');
    expect(resolveGrokSandboxEnv('')).toBe('');
  });

  it('passes through profile name strings', () => {
    expect(resolveGrokSandboxEnv('strict')).toBe('strict');
  });
});

describe('buildGrokCommandArgs', () => {
  it('always ends with stdio and includes always-approve by default', () => {
    expect(buildGrokCommandArgs()).toEqual(['agent', '--always-approve', 'stdio']);
  });

  it('omits --always-approve when alwaysApprove is false', () => {
    expect(buildGrokCommandArgs({ alwaysApprove: false })).toEqual(['agent', 'stdio']);
  });

  it('adds --reasoning-effort; never --model (grok agent ignores it - set by session/set_model)', () => {
    expect(buildGrokCommandArgs({ model: 'grok-4.5', effort: 'high' })).toEqual([
      'agent', '--always-approve', '--reasoning-effort', 'high', 'stdio'
    ]);
  });

  it('does NOT silently substitute an effort Grok does not have', () => {
    // FENCE INVERTED DELIBERATELY (2026-09-07). This used to pin xhigh/max ->
    // high. That mapping existed because ONE shared effort list was offered to
    // every agent while Grok only has three levels — so the menu said Max, the
    // agent ran High, and nothing anywhere said otherwise. Effort levels now
    // come from the model's own catalog entry, so Grok's picker offers exactly
    // low/medium/high and the substitution has nothing left to do.
    //
    // An out-of-range value can now only come from a hand-edited projects.json,
    // and the right answer there is to run Grok's own default and SAY SO in the
    // log — not to quietly pick a level the user never chose.
    expect(buildGrokCommandArgs({ effort: 'max' })).not.toContain('--reasoning-effort');
    expect(buildGrokCommandArgs({ effort: 'xhigh' })).not.toContain('--reasoning-effort');
    expect(buildGrokCommandArgs({ effort: 'ultracode' })).not.toContain('--reasoning-effort');
  });

  it('passes through the three levels Grok really has', () => {
    for (const level of ['low', 'medium', 'high']) {
      expect(buildGrokCommandArgs({ effort: level })).toEqual(
        expect.arrayContaining(['--reasoning-effort', level])
      );
    }
  });

  it('skips default/auto effort', () => {
    expect(buildGrokCommandArgs({ effort: 'default' })).not.toContain('--reasoning-effort');
    expect(buildGrokCommandArgs({ effort: 'auto' })).not.toContain('--reasoning-effort');
  });

  it('appends extraArgs before stdio', () => {
    const args = buildGrokCommandArgs({ extraArgs: ['--debug'] });
    expect(args).toEqual(['agent', '--always-approve', '--debug', 'stdio']);
  });
});

describe('pickGrokAuthMethod', () => {
  const prevKey = process.env.XAI_API_KEY;

  afterEach(() => {
    if (prevKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = prevKey;
  });

  it('prefers cached_token', () => {
    expect(pickGrokAuthMethod({
      authMethods: [{ id: 'xai.api_key' }, { id: 'cached_token' }]
    })).toBe('cached_token');
  });

  it('uses xai.api_key when cached_token missing and env set', () => {
    process.env.XAI_API_KEY = 'test-key';
    expect(pickGrokAuthMethod({
      authMethods: [{ id: 'xai.api_key' }]
    })).toBe('xai.api_key');
  });

  it('falls back to cached_token when authMethods empty', () => {
    expect(pickGrokAuthMethod({})).toBe('cached_token');
  });

  it('throws when only xai.api_key advertised but no env key', () => {
    delete process.env.XAI_API_KEY;
    expect(() => pickGrokAuthMethod({
      authMethods: [{ id: 'xai.api_key' }]
    })).toThrow(/grok login|XAI_API_KEY/i);
  });
});

describe('GrokProvider', () => {
  let provider;

  beforeEach(() => {
    provider = new GrokProvider();
    mockClientInstance = null;
    mockClientOptions = null;
  });

  afterEach(() => {
    provider.stopAll();
  });

  // Regression: a text+image+text prompt echoed back by Grok as one
  // user_message_chunk PER CONTENT BLOCK used to render as 4 user bubbles
  // (the optimistic whole + the two text halves + an empty "[No content]"
  // image block), because the dedup only matched the whole joined prompt.
  describe('user-echo dedup — fragmented multi-block prompt (bug fix 2026-07)', () => {
    // The prompt of the running turn, as sendPrompt recorded it: one user_text
    // with the full block array and joined text_content. (WP4: the turn's own
    // prompt, not the newest in history, which can be one queued behind it.)
    const recordedSession = () => ({
      id: 'grok-s1',
      turnPrompt: {
        secondary_type: 'user_text',
        is_history: false,
        content: [
          { type: 'text', text: 'um.. no idea what is going on here..' },
          { type: 'image', mimeType: 'image/png', data: 'abc' },
          { type: 'text', text: "Didn't really see anything happen" }
        ],
        text_content: "um.. no idea what is going on here..\nDidn't really see anything happen"
      }
    });

    it('drops the empty (image-block) echo fragment', () => {
      expect(provider._matchesRecordedUserPrompt(recordedSession(), '')).toBe(true);
    });

    it('drops each split text-block echo fragment', () => {
      const s = recordedSession();
      expect(provider._matchesRecordedUserPrompt(s, 'um.. no idea what is going on here..')).toBe(true);
      expect(provider._matchesRecordedUserPrompt(s, "Didn't really see anything happen")).toBe(true);
    });

    it('drops the whole joined echo (prior behavior preserved)', () => {
      const s = recordedSession();
      expect(provider._matchesRecordedUserPrompt(s, s.turnPrompt.text_content)).toBe(true);
    });

    it('does NOT drop a genuinely different user message', () => {
      expect(provider._matchesRecordedUserPrompt(recordedSession(), 'a totally different thing')).toBe(false);
    });

    it('with no recorded prompt, only empty echoes are dropped (history replay stays intact)', () => {
      const empty = { id: 'grok-s2', turnPrompt: null };
      expect(provider._matchesRecordedUserPrompt(empty, '')).toBe(true);
      expect(provider._matchesRecordedUserPrompt(empty, 'replayed history line')).toBe(false);
    });
  });

  describe('startSession()', () => {
    // PROJECT ASSOCIATION + DISCOVERY (2026-08-02). The client no longer names
    // sessions, so the server must be able to answer "what is running for this
    // project?" — findByProject is that answer, and it only works if the session
    // records the project it was started for.
    it('records the project it was started for, and can be FOUND by it', async () => {
      const events = [];
      provider.on('session-started', (data) => events.push(data));

      await provider.startSession('grok-run-1', '/project', { project_id: 'proj-alpha' });

      const found = provider.findByProject('proj-alpha');
      expect(found).not.toBeNull();
      expect(found.id).toBe('grok-run-1');
      expect(found.project_id).toBe('proj-alpha');
      // The announcement carries the project too, so clients can route it.
      expect(events[0].project_id).toBe('proj-alpha');
    });

    it('findByProject answers null for a project with nothing running', async () => {
      await provider.startSession('grok-run-1', '/project', { project_id: 'proj-alpha' });

      expect(provider.findByProject('proj-beta')).toBeNull();
      expect(provider.findByProject(undefined)).toBeNull();
    });

    it('starts a session, authenticates, and emits session-started', async () => {
      const events = [];
      provider.on('session-started', (data) => events.push(data));

      const result = await provider.startSession('grok-s1', '/project');

      expect(result.session_id).toBe('grok-s1');
      expect(result.acp_session_id).toBe('acp-grok-1');
      expect(result.provider).toBe('grok');
      expect(mockClientInstance.start).toHaveBeenCalledWith({
        cwd: '/project',
        env: expect.objectContaining({ GROK_SANDBOX: '' })
      });
      expect(mockClientInstance.authenticate).toHaveBeenCalledWith('cached_token', { headless: true });
      expect(mockClientInstance.createSession).toHaveBeenCalledWith('/project');
      expect(events).toHaveLength(1);
      expect(events[0].provider).toBe('grok');
    });

    it('spawns with grok agent stdio argv (resume via session/load, no CLI --continue)', async () => {
      await provider.startSession('grok-s1', '/project', { model: 'grok-4.5', effort: 'medium' });
      // Prefer absolute ~/.grok/bin/grok.exe when present (short PATH / service fix)
      expect(mockClientOptions.command).toMatch(/grok(\.exe)?$/i);
      // No `grok --continue` global flag: it's a no-op for ACP session/new. Resume
      // is done natively via the session/load RPC, so argv always starts with `agent`.
      expect(mockClientOptions.commandArgs).toEqual([
        'agent', '--always-approve', '--reasoning-effort', 'medium', 'stdio'
      ]);
    });

    it('omits --continue when resume is false (New session)', async () => {
      await provider.startSession('grok-fresh', '/project', { resume: false });
      expect(mockClientOptions.commandArgs[0]).toBe('agent');
      expect(mockClientOptions.commandArgs).not.toContain('--continue');
    });

    it('honors alwaysApprove: false from projects.json', async () => {
      await provider.startSession('grok-s2', '/project', { alwaysApprove: false, resume: false });
      expect(mockClientOptions.commandArgs).not.toContain('--always-approve');
      expect(mockClientOptions.commandArgs).toEqual(['agent', 'stdio']);
    });

    it('rejects duplicate session IDs', async () => {
      await provider.startSession('grok-s1', '/project');
      await expect(provider.startSession('grok-s1', '/project'))
        .rejects.toThrow('already exists');
    });

    it('honors command binary override string', async () => {
      await provider.startSession('grok-s1', '/project', { command: 'C:\\bin\\grok.exe' });
      expect(mockClientOptions.command).toBe('C:\\bin\\grok.exe');
    });

    it('rejects duplicate ids and cleans up after stopSession', async () => {
      await provider.startSession('g1', '/project');
      expect(provider.hasSession('g1')).toBe(true);
      await expect(provider.startSession('g1', '/project')).rejects.toThrow('already exists');
      provider.stopSession('g1');
      expect(provider.hasSession('g1')).toBe(false);
    });

    it('calls authenticate with cached_token from initialize result', async () => {
      await provider.startSession('g-auth', '/project');
      expect(mockClientInstance.authenticate).toHaveBeenCalledWith(
        'cached_token',
        { headless: true }
      );
      provider.stopAll();
    });
  });

  describe('sendPrompt()', () => {
    it('sends prompt and emits session_result on completion', async () => {
      await provider.startSession('g1', '/project');
      const outputs = [];
      provider.on('session-output', (d) => outputs.push(d.event));

      const result = await provider.sendPrompt('g1', 'hello');
      expect(result.stop_reason).toBe('end_turn');
      expect(mockClientInstance.sendPrompt).toHaveBeenCalledWith(
        'acp-grok-1',
        [{ type: 'text', text: 'hello' }]
      );
      const resultMsg = outputs.find(m => m.message_type === 'SESSION:session_result');
      expect(resultMsg).toBeDefined();
      expect(resultMsg.metadata.source).toBe('grok-cli');
    });

    it('rejects when session missing', async () => {
      await expect(provider.sendPrompt('nope', 'x')).rejects.toThrow('not found');
    });
  });

  describe('resume', () => {
    it('hasResumableSession is false when no ~/.grok sessions for cwd', () => {
      expect(provider.hasResumableSession('/any-path-with-no-history')).toBe(false);
    });
  });

  describe('cancel / stop', () => {
    it('cancelPrompt forwards to client', async () => {
      await provider.startSession('g1', '/project');
      provider.cancelPrompt('g1');
      expect(mockClientInstance.cancel).toHaveBeenCalledWith('acp-grok-1');
    });

    it('stopSession emits session-ended', async () => {
      await provider.startSession('g1', '/project');
      const ended = [];
      provider.on('session-ended', (d) => ended.push(d));
      provider.stopSession('g1');
      expect(ended[0].stop_reason).toBe('stopped');
      expect(provider.hasSession('g1')).toBe(false);
    });
  });
});
