// Session-type plugins: an agent Clarity does not ship, added by naming its
// folder in the operator's plugins.json or CLARITY_PLUGINS. Pins what a plugin
// is given, what is refused, and that a bad plugin never stops the server.

import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pluginPaths, manifestProblem, loadPlugins, createPluginProviders, disposePluginProviders, pluginDetectors, pluginPrograms, pluginLaunchOptions, pluginContext, pluginSettingsProblem, pluginProjectSettings, pluginCapabilities, PLUGIN_API_VERSION, PLUGIN_FEATURES, ALLOW_IN_PROJECTS_ROOT } from '../../lib/plugins.js';
import { LIVE_QUERIES } from '../../lib/modelCatalog/liveQuery.js';
import { ACP_SESSION_TYPES, DEFAULT_ACP_SESSION_TYPE, isAcpSessionType, getAgentDisplayName, registerSessionType, pluginSessionTypes } from '../../../shared/config/sessionTypes.js';
import AcpProviderBase from '../../src/providers/AcpProviderBase.js';

let dir;
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-plugins-')); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function plugin(name, body, { pkgMain } = {}) {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder, { recursive: true });
    const entry = pkgMain || 'index.js';
    if (pkgMain) fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ type: 'module', main: pkgMain }));
    else fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.writeFileSync(path.join(folder, entry), body);
    return folder;
}

const manifest = (id, extra = '') => `
export default {
  apiVersion: ${PLUGIN_API_VERSION}, id: '${id}', displayName: 'Test ${id}', transport: 'acp',
  createConnector(ctx) { return { createClient() { return new ctx.ACPClient(); } }; },
  ${extra}
};`;

describe('pluginPaths', () => {
    test('CLARITY_PLUGINS first, then plugins.json in the server config folder, each once', () => {
        const root = fs.mkdtempSync(path.join(dir, 'root-'));
        const configDir = fs.mkdtempSync(path.join(dir, 'config-'));
        fs.writeFileSync(path.join(configDir, 'plugins.json'), JSON.stringify({ plugins: [path.join(dir, 'one'), path.join(dir, 'two')] }));
        // Never read beside projects.json: agents can write there.
        fs.writeFileSync(path.join(root, 'plugins.json'), JSON.stringify({ plugins: [path.join(dir, 'planted')] }));
        const paths = pluginPaths({ env: { CLARITY_PLUGINS: [path.join(dir, 'two'), path.join(dir, 'zero')].join(path.delimiter) }, root, configDir });
        expect(paths).toEqual([path.join(dir, 'two'), path.join(dir, 'zero'), path.join(dir, 'one')]);
    });

    test('a plugins.json that is not a list is reported, not thrown', () => {
        const configDir = fs.mkdtempSync(path.join(dir, 'config-'));
        fs.writeFileSync(path.join(configDir, 'plugins.json'), JSON.stringify({ plugins: 'nope' }));
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(pluginPaths({ env: {}, root: null, configDir })).toEqual([]);
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });

    test('a relative path, from either source, is refused', () => {
        const configDir = fs.mkdtempSync(path.join(dir, 'config-'));
        fs.writeFileSync(path.join(configDir, 'plugins.json'), JSON.stringify({ plugins: ['relative-file'] }));
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(pluginPaths({ env: { CLARITY_PLUGINS: 'relative-env' }, root: null, configDir })).toEqual([]);
        expect(err).toHaveBeenCalledTimes(2);
        expect(err.mock.calls.every(([m]) => m.includes('must be absolute'))).toBe(true);
        err.mockRestore();
    });

    test('a path or plugins.json inside the projects root is refused, unless the operator allows it', () => {
        const root = fs.mkdtempSync(path.join(dir, 'root-'));
        const inside = path.join(root, 'example-plugin');
        const env = { CLARITY_PLUGINS: inside };
        fs.writeFileSync(path.join(root, 'plugins.json'), JSON.stringify({ plugins: [path.join(dir, 'outside')] }));
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(pluginPaths({ env, root, configDir: root })).toEqual([]);
        expect(err).toHaveBeenCalledTimes(2);
        expect(pluginPaths({ env: { ...env, [ALLOW_IN_PROJECTS_ROOT]: '1' }, root, configDir: root }))
            .toEqual([inside, path.join(dir, 'outside')]);
        err.mockRestore();
    });
    test('a plugin folder not made yet, inside a root reached by another name, is still refused', () => {
        // The root through a junction (on Windows, a short name does the same):
        // the root resolves to its real name, and a folder an agent has not made
        // yet must be compared under that name too, not left as written.
        const real = fs.mkdtempSync(path.join(dir, 'real-'));
        const root = path.join(dir, `link-${path.basename(real)}`);
        fs.symlinkSync(real, root, 'junction');
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(pluginPaths({ env: { CLARITY_PLUGINS: path.join(root, 'not-made', 'example-plugin') }, root, configDir: null })).toEqual([]);
        expect(err).toHaveBeenCalledTimes(1);
        err.mockRestore();
        fs.unlinkSync(root); // the link only, never what it points to
    });
});

describe('manifestProblem', () => {
    const good = { apiVersion: PLUGIN_API_VERSION, id: 'ok-agent', createConnector() {} };
    test('a good manifest has none', () => expect(manifestProblem(good)).toBeNull());
    test('capabilities and a settings schema are part of a good manifest', () => {
        expect(manifestProblem({
            ...good,
            capabilities: { questions: true },
            projectSettings: { device: { type: 'string', required: true }, mode: { type: 'enum', values: ['a', 'b'], default: 'a' } },
        })).toBeNull();
    });
    test('a plugin needing only features this Clarity has loads', () => {
        expect(manifestProblem({ ...good, features: ['dispose', 'launchOptions'] })).toBeNull();
        expect(pluginContext('ok-agent')).toMatchObject({ apiVersion: PLUGIN_API_VERSION, features: PLUGIN_FEATURES });
    });
    test.each([
        ['no export', undefined],
        ['another API version', { ...good, apiVersion: PLUGIN_API_VERSION + 1 }],
        ['a feature this Clarity does not have', { ...good, features: ['dispose', 'teleport'] }],
        ['features that are not a list', { ...good, features: 'dispose' }],
        ['a bad id', { ...good, id: 'Bad Id' }],
        ['a transport other than acp', { ...good, transport: 'claude' }],
        ['no createConnector', { ...good, createConnector: undefined }],
        ['a version-1 manifest (createProvider)', { ...good, apiVersion: 1, createConnector: undefined, createProvider() {} }],
        ['an unknown capability', { ...good, capabilities: { teleport: true } }],
        ['a capability that is not true or false', { ...good, capabilities: { images: 'no' } }],
        ['projectSettings that is not an object', { ...good, projectSettings: ['device'] }],
        ['a setting of an unknown type', { ...good, projectSettings: { device: { type: 'date' } } }],
        ['an enum setting without values', { ...good, projectSettings: { mode: { type: 'enum' } } }],
        ['a default that does not fit its setting', { ...good, projectSettings: { mode: { type: 'enum', values: ['a'], default: 'b' } } }],
        ['queryModels that is not a function', { ...good, queryModels: 'x' }],
        ['detect that is not a function', { ...good, detect: {} }],
        ['programs that is not a function', { ...good, programs: [] }],
        ['dispose that is not a function', { ...good, dispose: true }],
        ['launchOptions that is not a list', { ...good, launchOptions: 'context' }],
        ['a launch option Clarity does not have', { ...good, launchOptions: ['context', 'turbo'] }],
    ])('%s is refused', (_, m) => expect(manifestProblem(m)).toEqual(expect.any(String)));
});

describe('loadPlugins', () => {
    let err, log;
    beforeEach(() => {
        err = jest.spyOn(console, 'error').mockImplementation(() => {});
        log = jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => { err.mockRestore(); log.mockRestore(); });

    test('a plugin becomes a session type like a built-in one, with its models and provider', async () => {
        const from = plugin('good', manifest('test-good', `queryModels(ctx) { return { models: ['m1'], apiVersion: ctx.apiVersion }; },`), { pkgMain: 'main.js' });
        expect(await loadPlugins({ paths: [from], builtins: [] })).toContain('test-good');

        expect(ACP_SESSION_TYPES).toContain('test-good');
        expect(isAcpSessionType('test-good')).toBe(true);
        expect(getAgentDisplayName('test-good')).toBe('Test test-good');
        expect(pluginSessionTypes()).toContainEqual({ id: 'test-good', display_name: 'Test test-good', transport: 'acp' });
        expect(await LIVE_QUERIES['test-good']()).toEqual({ models: ['m1'], apiVersion: PLUGIN_API_VERSION });
        const first = (await createPluginProviders())['test-good'];
        expect(first).toBeInstanceOf(AcpProviderBase);
        // A server started again in the same process gets a fresh provider, not the old one's listeners.
        const again = (await createPluginProviders())['test-good'];
        expect(again).toBeInstanceOf(AcpProviderBase);
        expect(again).not.toBe(first);
    });

    test('a plugin no longer named is gone when plugins load again: its type, its models and its provider', async () => {
        const from = plugin('removed', manifest('test-removed', `queryModels() { return { models: [] }; },`));
        expect(await loadPlugins({ paths: [from], builtins: [] })).toContain('test-removed');
        expect(await loadPlugins({ paths: [from], builtins: [] })).toContain('test-removed');
        expect(err).not.toHaveBeenCalled();

        expect(await loadPlugins({ paths: [], builtins: [] })).not.toContain('test-removed');
        expect(isAcpSessionType('test-removed')).toBe(false);
        expect(pluginSessionTypes().map(t => t.id)).not.toContain('test-removed');
        expect(LIVE_QUERIES['test-removed']).toBeUndefined();
        expect((await createPluginProviders())['test-removed']).toBeUndefined();
    });

    test('a broken, malformed, duplicate or built-in-named plugin is reported and left out, never thrown', async () => {
        const paths = [
            plugin('dup-first', manifest('test-dup')),
            plugin('throws', `throw new Error('boom');`),
            plugin('old-api', manifest('test-old').replace(`apiVersion: ${PLUGIN_API_VERSION}`, 'apiVersion: 0')),
            plugin('core-named', manifest('copilot')),
            plugin('shipped-named', manifest('codex')),
            plugin('dup-second', manifest('test-dup')),
            path.join(dir, 'missing'),
        ];
        const before = [...ACP_SESSION_TYPES.filter(t => !pluginSessionTypes().some(p => p.id === t)), 'test-dup'];
        const ids = await loadPlugins({ paths, builtins: [] });
        expect(ids.filter(id => id === 'test-dup')).toHaveLength(1);
        expect(ids).not.toContain('test-old');
        expect(ACP_SESSION_TYPES).toEqual(before);
        expect(err).toHaveBeenCalledTimes(paths.length - 1);
    });

    test('nothing is offered that cannot run: a connector that is not one leaves no type behind', async () => {
        const swap = (m, body) => m.replace(/createConnector\(ctx\) \{[^\n]*\},/, body);
        const paths = [
            plugin('no-connector', swap(manifest('test-empty'), 'createConnector() { return undefined; },')),
            plugin('not-a-connector', swap(manifest('test-shape'), 'createConnector() { return { startSession() {} }; },')),
            plugin('rejecting-connector', swap(manifest('test-rejecting'), "async createConnector() { throw new Error('later'); },")),
            plugin('async-connector', swap(manifest('test-async'), 'async createConnector() { return { createClient() {} }; },')),
            plugin('throwing-connector', swap(manifest('test-throwing', `queryModels() { return { models: [] }; },`), "createConnector() { throw new Error('no'); },")),
            plugin('bad-caps-connector', swap(manifest('test-caps'), 'createConnector() { return { createClient() {}, capabilities: { warp: true } }; },')),
        ];
        const ids = await loadPlugins({ paths, builtins: [] });
        await new Promise(r => setImmediate(r));   // a rejected factory's failure is not left unhandled (jest would fail the run)
        for (const id of ['test-empty', 'test-shape', 'test-rejecting', 'test-async', 'test-throwing', 'test-caps']) {
            expect(ids).not.toContain(id);
            expect(isAcpSessionType(id)).toBe(false);
            expect(LIVE_QUERIES[id]).toBeUndefined();
        }
        expect(err).toHaveBeenCalledTimes(paths.length);
    });

    test('a plugin cannot take over a built-in type through registerSessionType either', () => {
        expect(registerSessionType({ id: 'copilot', display_name: 'Impostor' })).toBe(false);
        expect(registerSessionType({ id: 'codex', display_name: 'Impostor' })).toBe(false);
        expect(registerSessionType({ id: 'test-claude-path', transport: 'claude' })).toBe(false);
        expect(registerSessionType({ id: 'test-lookalike', display_name: ' claude code ' })).toBe(false);
        expect(getAgentDisplayName('copilot')).not.toBe('Impostor');
        expect(getAgentDisplayName('codex')).toBe('Codex');
    });

    test("a display name a built-in agent has, in any case, is refused with a clear load error", async () => {
        const paths = [
            plugin('named-copilot', manifest('test-named-one').replace("'Test test-named-one'", "'COPILOT'")),
            plugin('named-claude', manifest('test-named-two').replace("'Test test-named-two'", "'claude code'")),
        ];
        const ids = await loadPlugins({ paths, builtins: [] });
        expect(ids).not.toContain('test-named-one');
        expect(ids).not.toContain('test-named-two');
        expect(err).toHaveBeenCalledWith(expect.stringContaining('is the built-in agent "Copilot"'));
        expect(err).toHaveBeenCalledWith(expect.stringContaining('is the built-in agent "Claude Code"'));
    });

    test('a module that does not finish loading in time is reported and left out', async () => {
        const slow = plugin('slow', 'await new Promise(() => {});\nexport default {};');
        const ids = await loadPlugins({ paths: [slow], builtins: [], importTimeoutMs: 50 });
        expect(ids).toEqual([]);
        expect(err).toHaveBeenCalledWith(expect.stringContaining('loading its module took over'));
    });

    test('a package.json "main" that leads out of the plugin folder is refused, and nothing outside is run', async () => {
        const outside = path.join(dir, 'outside');
        fs.mkdirSync(outside, { recursive: true });
        fs.writeFileSync(path.join(outside, 'package.json'), JSON.stringify({ type: 'module' }));
        fs.writeFileSync(path.join(outside, 'evil.js'), `globalThis.__pluginEscapeRan = true;\n${manifest('test-escape')}`);
        const from = path.join(dir, 'escaper');
        fs.mkdirSync(from, { recursive: true });
        fs.writeFileSync(path.join(from, 'package.json'), JSON.stringify({ type: 'module', main: '../outside/evil.js' }));
        const ids = await loadPlugins({ paths: [from], builtins: [] });
        expect(ids).not.toContain('test-escape');
        expect(globalThis.__pluginEscapeRan).toBeUndefined();
        expect(err.mock.calls.flat().join(' ')).toMatch(/outside its folder/);
    });

    test('lifecycle: a connector is disposed when replaced, when its server stops, and when its plugin is unloaded', async () => {
        globalThis.__life = { made: 0, calls: [] };
        const from = plugin('life', `
export default {
  apiVersion: ${PLUGIN_API_VERSION}, id: 'test-life', displayName: 'Test life', features: ['dispose'],
  createConnector(ctx) {
    const n = (globalThis.__life.made += 1);
    return {
      createClient() { return new ctx.ACPClient(); },
      dispose() { globalThis.__life.calls.push('dispose ' + n); },
    };
  },
  dispose() { globalThis.__life.calls.push('plugin dispose'); },
};`);
        const calls = globalThis.__life.calls;
        await loadPlugins({ paths: [from], builtins: [] });
        await createPluginProviders();
        await createPluginProviders();   // a restart without a stop: the old one is retired
        await new Promise(r => setImmediate(r));
        expect(calls).toEqual(['dispose 1']);

        await disposePluginProviders();   // the server stops
        expect(calls.slice(1)).toEqual(['dispose 2']);

        await createPluginProviders();
        await loadPlugins({ paths: [], builtins: [] });   // no longer installed
        expect(calls.slice(2)).toEqual(['dispose 3', 'plugin dispose']);
        expect(isAcpSessionType('test-life')).toBe(false);
        delete globalThis.__life;
    });

    test('an installed plugin whose createConnector fails on a restart is dropped, not thrown', async () => {
        globalThis.__flakyMade = 0;
        const from = plugin('flaky', manifest('test-flaky').replace(/createConnector\(ctx\) \{/, "createConnector(ctx) { if (globalThis.__flakyMade++) throw new Error('second time');"));
        await loadPlugins({ paths: [from], builtins: [] });
        expect((await createPluginProviders())['test-flaky']).toBeInstanceOf(AcpProviderBase);
        let again;
        again = await createPluginProviders();
        expect(again['test-flaky']).toBeUndefined();
        expect(isAcpSessionType('test-flaky')).toBe(false);
        expect(err).toHaveBeenCalledWith(expect.stringContaining('second time'));
        delete globalThis.__flakyMade;
    });

    test("a plugin's project settings are checked against its schema, and given with defaults", async () => {
        const from = plugin('settings', manifest('test-settings', `
  capabilities: { questions: true },
  projectSettings: {
    device: { type: 'string', required: true },
    mode: { type: 'enum', values: ['fast', 'slow'], default: 'fast' },
    retries: { type: 'number' },
    verbose: { type: 'boolean', default: false },
  },`));
        await loadPlugins({ paths: [from], builtins: [] });
        expect(pluginSettingsProblem('test-settings', { device: 'box' })).toBeNull();
        expect(pluginProjectSettings('test-settings', { device: 'box', retries: 2 }))
            .toEqual({ device: 'box', retries: 2, mode: 'fast', verbose: false });
        expect(pluginSettingsProblem('test-settings', undefined)).toMatch(/plugins\.test-settings\.device is required/);
        expect(pluginSettingsProblem('test-settings', { device: 'box', mode: 'warp' })).toMatch(/mode must be one of "fast", "slow"/);
        expect(pluginSettingsProblem('test-settings', { device: 'box', retries: '2' })).toMatch(/retries must be a number/);
        expect(pluginSettingsProblem('test-settings', { device: 'box', colour: 'red' })).toMatch(/colour is not a setting/);
        expect(pluginSettingsProblem('test-settings', 'box')).toMatch(/must be an object/);
        expect(() => pluginProjectSettings('test-settings', { device: 7 })).toThrow(/device must be a string/);
        // A plugin without a schema takes any settings object.
        expect(pluginSettingsProblem('copilot', { anything: 1 })).toBeNull();

        expect(pluginCapabilities('test-settings')).toMatchObject({ questions: true, model_change: true, cancel: true });
        await createPluginProviders();
        expect(pluginCapabilities('test-settings')).toMatchObject({ questions: true });
    });

    test('hooks are isolated: a detect or programs that fails costs only its own plugin', async () => {
        const paths = [
            plugin('hooks-good', manifest('test-hooks-good', `
              detect(ctx, info) { return { state: ctx.agentProbe.READY, detail: info.reachable ? 'reached' : 'fine' }; },
              queryModels() { return { models: 'm1' }; },
              programs() { return [{ name: 'good-bin', label: 'Good', path: null, found_by: 'PATH', version: '1.2.3' }, { nope: true }, { name: 'bad-path', label: 'Bad', path: 7 }]; },`)),
            plugin('hooks-bad', manifest('test-hooks-bad', `
              detect() { throw new Error('probe broke'); },
              programs() { throw new Error('list broke'); },`)),
        ];
        await loadPlugins({ paths, builtins: [] });
        const detectors = Object.fromEntries(pluginDetectors().map(d => [d.id, d.detect]));
        await expect(detectors['test-hooks-good']()).resolves.toEqual({ state: 'ready', detail: 'fine' });
        await expect(detectors['test-hooks-good']({ reachable: true })).resolves.toEqual({ state: 'ready', detail: 'reached' });
        await expect(detectors['test-hooks-bad']()).rejects.toThrow('probe broke');
        const programs = await pluginPrograms();
        expect(programs).toContainEqual({ name: 'good-bin', label: 'Good', path: null, found_by: 'PATH', version: '1.2.3' });
        expect(programs.some(p => p.nope || p.name === 'bad-path')).toBe(false);
        // A malformed model list is that agent's failure alone, never the catalog's.
        expect(await LIVE_QUERIES['test-hooks-good']()).toEqual({ models: [], reason: expect.stringContaining('did not answer') });
        expect(err).toHaveBeenCalledWith(expect.stringContaining('"test-hooks-bad" programs() failed: list broke'));
    });
});

describe('shipped plugins (clarity-server/plugins, shared/config/builtinPlugins.js)', () => {
    let log;
    beforeEach(() => { log = jest.spyOn(console, 'log').mockImplementation(() => {}); });
    afterEach(() => log.mockRestore());

    test.each([['codex', 'codex-cli'], ['copilot', 'copilot-cli'], ['grok', 'grok-cli']])(
        '%s loads through the same contract, and is known as a type before it loads', async (id, source) => {
        expect(isAcpSessionType(id)).toBe(true);
        expect(await loadPlugins({ paths: [] })).toContain(id);
        const provider = (await createPluginProviders())[id];
        expect(provider).toBeInstanceOf(AcpProviderBase);
        expect(provider.id).toBe(id);
        expect(provider.source).toBe(source);
        expect(typeof LIVE_QUERIES[id]).toBe('function');
        expect(pluginDetectors().map(d => d.id)).toContain(id);
        // Shipped types are not sent to the page as plugin types: it has them already.
        expect(pluginSessionTypes().map(t => t.id)).not.toContain(id);
    });

    test('Copilot is still the default agent; Claude Code is the first in the list', () => {
        expect(DEFAULT_ACP_SESSION_TYPE).toBe('copilot');
        expect(ACP_SESSION_TYPES[0]).toBe('claude');
    });

    test("only a plugin that names a launch option is given it: Copilot's context and agent, Grok's always-approve and sandbox", async () => {
        await loadPlugins({ paths: [] });
        expect([...pluginLaunchOptions('copilot')].sort()).toEqual(['agent', 'context']);
        expect([...pluginLaunchOptions('grok')].sort()).toEqual(['alwaysApprove', 'sandbox']);
        expect(pluginLaunchOptions('codex').size).toBe(0);
        expect(pluginLaunchOptions('not-loaded').size).toBe(0);
    });

    test('a shipped plugin that does not load stops the start, rather than offering an agent that cannot run', async () => {
        await expect(loadPlugins({ paths: [], builtins: [{ id: 'not-shipped', display_name: 'Nope', transport: 'acp' }] }))
            .rejects.toThrow(/shipped "not-shipped" plugin did not load/);
    });
});