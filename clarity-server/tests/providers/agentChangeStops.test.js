/**
 * Changing a project's agent ends the old agent's session (#102).
 *
 * The server's stopper (lib/server.js, setProjectSessionStopper) asks every
 * provider to stop the sessions in the project's folder. Before the agents
 * were plugins, Claude Code's sessions lived outside that list, so a change
 * from Claude Code left its session running. Now every built-in agent,
 * Claude Code included, is a plugin provider: each one must stop its own.
 */
import { jest } from '@jest/globals';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { providerForManifest } from '../../lib/plugins.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUILT_IN = ['claude', 'codex', 'copilot', 'grok'];

describe.each(BUILT_IN)('%s', (id) => {
    test('its session in the project folder is stopped, others are left', async () => {
        const { default: manifest } = await import(pathToFileURL(path.join(here, '..', '..', 'plugins', id, 'index.js')).href);
        const provider = providerForManifest(manifest);
        provider.sessions.set('mine', { working_dir: 'C:\\work\\recipe-book' });
        provider.sessions.set('other', { working_dir: 'C:\\work\\other-project' });
        const stop = jest.spyOn(provider, 'stopSession').mockImplementation((sid) => { provider.sessions.delete(sid); });

        // Written differently from the session's own: slashes, case, a trailing one.
        expect(provider.stopSessionsForWorkingDir('c:/work/Recipe-Book/')).toBe(1);
        expect(stop.mock.calls.map(c => c[0])).toEqual(['mine']);
        expect([...provider.sessions.keys()]).toEqual(['other']);
    });
});

// Archive (#110) stops by project: a second project in the same folder keeps running.
describe.each(BUILT_IN)('%s, by project', (id) => {
    test('only the project\'s own session stops, whatever server key it was started under', async () => {
        const { default: manifest } = await import(pathToFileURL(path.join(here, '..', '..', 'plugins', id, 'index.js')).href);
        const provider = providerForManifest(manifest);
        provider.sessions.set('mine', { project_id: 'home-server:photo-sorter', working_dir: 'C:\\work\\shared' });
        provider.sessions.set('neighbour', { project_id: 'home-server:recipe-book', working_dir: 'C:\\work\\shared' });
        jest.spyOn(provider, 'stopSession').mockImplementation((sid) => { provider.sessions.delete(sid); });
        expect(provider.stopSessionsForProject('photo-sorter')).toBe(1);
        expect([...provider.sessions.keys()]).toEqual(['neighbour']);
    });
});
