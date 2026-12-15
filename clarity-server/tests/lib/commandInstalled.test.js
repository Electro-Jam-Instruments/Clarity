/**
 * IS THIS PROGRAM THERE TO LAUNCH? (2026-11-12) The one lookup the agents list and the model
 * catalog share: a path is a file that exists; a name is looked up on PATH.
 */
import path from 'path';
import os from 'os';
import { commandInstalled } from '../../lib/agents/commandInstalled.js';

describe('the lookup', () => {
    it('a path is a file that exists', async () => {
        expect(await commandInstalled(process.execPath)).toBe(true);
        expect(await commandInstalled(path.join(os.tmpdir(), 'no-such-dir-clarity', 'agent.exe'))).toBe(false);
    });

    it('a name is looked up on PATH', async () => {
        expect(await commandInstalled('node')).toBe(true);
        expect(await commandInstalled('clarity-no-such-agent-xyz')).toBe(false);
    });

    it('nothing is not installed', async () => {
        expect(await commandInstalled(undefined)).toBe(false);
        expect(await commandInstalled('')).toBe(false);
    });
});
