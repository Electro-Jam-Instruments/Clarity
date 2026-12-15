/**
 * ACP terminal handlers — so Grok run_terminal_command does not fail open
 */

import { jest } from '@jest/globals';
import {
  handleTerminalCreate,
  handleTerminalOutput,
  handleTerminalWaitForExit,
  handleTerminalRelease,
  tryHandleAcpTerminalRequest,
  releaseFinishedTerminalsForSession,
  _resetTerminalsForTests
} from '../../../src/providers/copilot/acpTerminalHandlers.js';

afterEach(() => {
  _resetTerminalsForTests();
});

describe('handleTerminalCreate / output / wait', () => {
  it('runs a simple command and captures output', async () => {
    const { terminalId } = handleTerminalCreate({
      command: process.platform === 'win32' ? 'cmd' : 'echo',
      args: process.platform === 'win32' ? ['/c', 'echo hello-acp'] : ['hello-acp'],
      outputByteLimit: 65536
    }, process.cwd());

    expect(terminalId).toMatch(/^term_/);

    const exit = await handleTerminalWaitForExit({ terminalId });
    expect(exit.exitCode).toBe(0);

    const out = handleTerminalOutput({ terminalId });
    expect(out.output).toMatch(/hello-acp/);
    expect(out.exitStatus?.exitCode).toBe(0);

    handleTerminalRelease({ terminalId });
  }, 15000);
});

describe('tryHandleAcpTerminalRequest', () => {
  it('handles terminal/create and responds', async () => {
    const client = {
      respondToRequest: jest.fn(),
      respondWithError: jest.fn()
    };
    const handled = tryHandleAcpTerminalRequest(
      {
        id: 9,
        method: 'terminal/create',
        params: {
          command: process.platform === 'win32' ? 'cmd' : 'echo',
          args: process.platform === 'win32' ? ['/c', 'echo ok'] : ['ok']
        }
      },
      client,
      process.cwd()
    );
    expect(handled).toBe(true);
    expect(client.respondToRequest).toHaveBeenCalled();
    const result = client.respondToRequest.mock.calls[0][1];
    expect(result.terminalId).toBeTruthy();
    await handleTerminalWaitForExit({ terminalId: result.terminalId });
    handleTerminalRelease({ terminalId: result.terminalId });
  }, 15000);

  it('returns false for non-terminal methods', () => {
    const client = { respondToRequest: jest.fn(), respondWithError: jest.fn() };
    expect(tryHandleAcpTerminalRequest(
      { id: 1, method: 'fs/read_text_file', params: {} },
      client
    )).toBe(false);
  });
});

describe('releaseFinishedTerminalsForSession (docs/research/020 L3)', () => {
  it('drops the output of a finished command at turn end, keeps a running one and other sessions terminals', async () => {
    const quick = handleTerminalCreate({
      command: process.platform === 'win32' ? 'cmd' : 'echo',
      args: process.platform === 'win32' ? ['/c', 'echo done'] : ['done']
    }, process.cwd(), 'sess-a');
    await handleTerminalWaitForExit({ terminalId: quick.terminalId });
    const slow = handleTerminalCreate({
      command: process.platform === 'win32' ? 'ping' : 'sleep',
      args: process.platform === 'win32' ? ['-n', '30', '127.0.0.1'] : ['30']
    }, process.cwd(), 'sess-a');
    const otherDone = handleTerminalCreate({
      command: process.platform === 'win32' ? 'cmd' : 'echo',
      args: process.platform === 'win32' ? ['/c', 'echo x'] : ['x']
    }, process.cwd(), 'sess-b');
    await handleTerminalWaitForExit({ terminalId: otherDone.terminalId });

    expect(releaseFinishedTerminalsForSession('sess-a')).toBe(1);
    expect(() => handleTerminalOutput({ terminalId: quick.terminalId })).toThrow();
    expect(handleTerminalOutput({ terminalId: slow.terminalId }).exitStatus).toBeFalsy();
    expect(handleTerminalOutput({ terminalId: otherDone.terminalId }).output).toMatch(/x/);
    handleTerminalRelease({ terminalId: slow.terminalId });
  }, 20000);
});
