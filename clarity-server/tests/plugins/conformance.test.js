// The shipped plugins, and a minimal example connector, against the plugin
// kit's conformance suite (lib/plugin-kit.js) with a scripted ACP agent.

import { describe, test, expect, jest, beforeAll, afterAll } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { providerForManifest, fakeAcpBackend, runPluginConformance } from '../../lib/plugin-kit.js';
import copilot from '../../plugins/copilot/index.js';
import codex from '../../plugins/codex/index.js';
import grok from '../../plugins/grok/index.js';
import { conformanceApi as jestApi } from '../fixtures/conformanceApi.js';

const harnessFor = (manifest, extra = {}) => ({
  name: manifest.id,
  create() {
    const backend = fakeAcpBackend();
    const provider = providerForManifest(manifest, { ACPClient: backend.ACPClient });
    extra.adapt?.(backend);
    return { provider, backend };
  },
});

runPluginConformance(harnessFor(copilot), jestApi);
runPluginConformance(harnessFor(codex), jestApi);

// Grok finds the session to resume in ~/.grok/sessions, not by asking the agent.
describe('grok', () => {
  let home;
  beforeAll(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-home-'));
    jest.spyOn(os, 'homedir').mockReturnValue(home);
  });
  afterAll(() => {
    os.homedir.mockRestore();
    fs.rmSync(home, { recursive: true, force: true });
  });
  runPluginConformance(harnessFor(grok, {
    adapt(backend) {
      let n = 0;
      backend.addPriorSession = (workingDir) => {
        const uuid = `grok-prior-${++n}`;
        const dir = path.join(home, '.grok', 'sessions', encodeURIComponent(workingDir), uuid);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ cwd: workingDir }));
        return uuid;
      };
    },
  }), jestApi);
});

// The smallest connector there is, with the question hook turned on.
const example = {
  apiVersion: 2,
  id: 'example',
  displayName: 'Example Agent',
  transport: 'acp',
  capabilities: { questions: true },
  createConnector(ctx) {
    return { createClient: () => new ctx.ACPClient({}) };
  },
};
runPluginConformance(harnessFor(example), jestApi);

describe('plugin kit', () => {
  test('providerForManifest refuses what a load would refuse', () => {
    expect(() => providerForManifest({ ...example, createConnector: () => ({}) })).toThrow(/createClient/);
    expect(() => providerForManifest({ ...example, apiVersion: 1 })).toThrow(/plugin API/);
  });
});
