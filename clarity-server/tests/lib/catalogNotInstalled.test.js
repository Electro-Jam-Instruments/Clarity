/**
 * A PROGRAM THAT IS NOT INSTALLED IS NOT STARTED (2026-11-12). A machine without the Gemini CLI
 * logged "Process exited during startup ... is not recognized" after every restart and every
 * catalog reload, because the model catalog started each agent to ask for its models whether
 * or not it was there. Now the catalog looks first, and says one plain line.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

const installed = jest.fn();
const constructed = jest.fn();

jest.unstable_mockModule('../../lib/agents/commandInstalled.js', () => ({ commandInstalled: installed, onPath: jest.fn() }));
jest.unstable_mockModule('../../src/providers/copilot/ACPClient.js', () => ({
    default: class { constructor(o) { constructed(o); } async start() { throw new Error('start was called'); } kill() {} }
}));

// Copilot and Codex are shipped plugins; their queries are the plugins' own.
const { queryCodexModels } = await import('../fixtures/codexPlugin.js');
const { queryCopilotModels } = await import('../fixtures/copilotPlugin.js');

beforeEach(() => {
    installed.mockReset();
    constructed.mockReset();
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('the model catalog does not start an agent that is not there', () => {
    it('Codex: not installed -> no process, no model list, one plain line', async () => {
        installed.mockResolvedValue(false);
        expect(await queryCodexModels()).toEqual({ models: [], reason: 'Codex is not installed' });
        expect(constructed).not.toHaveBeenCalled();
        expect(console.log).toHaveBeenCalledWith('[MODELS] Codex is not installed - not asked.');
    });

    it('Copilot: not installed -> the same', async () => {
        installed.mockResolvedValue(false);
        expect(await queryCopilotModels()).toEqual({ models: [], reason: 'Copilot is not installed' });
        expect(constructed).not.toHaveBeenCalled();
        expect(installed).toHaveBeenCalledWith('copilot');
    });

    it('installed -> it IS asked (a failure after that is the old, honest "unavailable")', async () => {
        installed.mockResolvedValue(true);
        const quiet = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-cmd-'));
        try {
            // the fake client refuses to start
            expect(await queryCodexModels()).toEqual({ models: [], reason: 'Codex did not answer: start was called' });
            expect(constructed).toHaveBeenCalledTimes(1);
            expect(installed).toHaveBeenCalledWith('codex-acp');
        } finally {
            fs.rmSync(quiet, { recursive: true, force: true });
        }
    });
});
