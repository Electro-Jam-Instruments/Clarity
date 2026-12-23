/**
 * A START SAYS WHETHER THE CONVERSATION CAME BACK (#107).
 *
 * An agent that quietly lost its memory answers as if nothing happened. So a
 * start says 'resumed' when the agent reloaded its conversation, 'fresh' when
 * a new one began, and names the agent's own conversation id either way.
 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';

let listed = [];

jest.unstable_mockModule('../../src/providers/copilot/ACPClient.js', () => ({
  default: class MockACPClient extends EventEmitter {
    constructor() {
      super();
      this.state = 'ready';
      this.start = jest.fn().mockResolvedValue({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
      this.createSession = jest.fn().mockResolvedValue({ sessionId: 'conv-new', availableCommands: [] });
      this.listSessions = jest.fn(async () => ({ sessions: listed }));
      this.loadSession = jest.fn().mockResolvedValue({});
      this.sendPrompt = jest.fn();
      this.setModel = jest.fn().mockResolvedValue({});
      this.setConfigOption = jest.fn().mockResolvedValue({});
      this.cancel = jest.fn();
      this.kill = jest.fn();
      this.destroy = jest.fn();
      this.respondToPermission = jest.fn();
    }
  }
}));

const { CopilotProvider } = await import('../fixtures/copilotPlugin.js');

describe('memory status on start', () => {
  let provider, dir;
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-'));
    provider = new CopilotProvider({ idleTimeout: 600000 });
  });
  afterEach(async () => {
    await provider.stopAll?.();
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test('a conversation to reload: resumed, with its id, in the answer and the started event', async () => {
    listed = [{ sessionId: 'conv-old', cwd: fs.realpathSync.native(dir), updatedAt: new Date().toISOString() }];
    const started = new Promise(resolve => provider.once('session-started', resolve));
    const r = await provider.startSession('s1', dir, { resume: true });
    expect([r.memory, r.acp_session_id]).toEqual(['resumed', 'conv-old']);
    const e = await started;
    expect([e.memory, e.acp_session_id]).toEqual(['resumed', 'conv-old']);
  });

  test('nothing to reload (the conversation was deleted): fresh, with the new id', async () => {
    listed = [];
    const r = await provider.startSession('s1', dir, { resume: true });
    expect([r.memory, r.acp_session_id]).toEqual(['fresh', 'conv-new']);
  });

  test('a start without resume: fresh', async () => {
    listed = [{ sessionId: 'conv-old', cwd: fs.realpathSync.native(dir) }];
    const r = await provider.startSession('s1', dir, { resume: false });
    expect(r.memory).toBe('fresh');
  });
});
