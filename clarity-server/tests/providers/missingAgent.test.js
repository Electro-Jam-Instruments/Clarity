/**
 * #121: a project whose agent program is missing must not stop the server.
 * The start is refused with a reason that names the program; nothing is left
 * throwing. Real spawn, no mocks: the failure came from cross-spawn's ENOENT.
 */
import os from 'os';
import ACPClient from '../../src/providers/copilot/ACPClient.js';

describe('a missing agent program (#121)', () => {
  it.each([
    ['a path that does not exist', 'C:/no/such/agent.exe'],
    ['a bare name that is not installed', 'clarity-no-such-agent-121']
  ])('%s: the start is refused, and nothing throws', async (_label, command) => {
    const uncaught = [];
    const onUncaught = (e) => uncaught.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      const client = new ACPClient({ command, commandArgs: ['--acp'] });
      await expect(client.start({ cwd: os.tmpdir() })).rejects.toThrow(/not found|not recognized|exited during startup/i);
      await new Promise((r) => setImmediate(r));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });
});
