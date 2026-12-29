/**
 * SESSION-TYPE PLUGINS: agents Clarity runs through one contract.
 *
 * A plugin is a folder (or a single .js/.mjs file) whose main module's default
 * export is a manifest:
 *
 *   export default {
 *     apiVersion: 2,                  // the MAJOR plugin API version this was written for
 *     features: ['dispose'],          // optional: host features it needs (PLUGIN_FEATURES)
 *     id: 'example',                  // the session_type projects.json names it by
 *     displayName: 'Example Agent',   // what the interface calls it - and says aloud
 *     transport: 'acp',               // only 'acp' (the /unified path) is open to plugins
 *     createConnector(ctx) { ... },   // → a connector: createClient(options, session) and hooks
 *     capabilities: { cancel: false },// optional: what its sessions can do (CAPABILITY_DEFAULTS)
 *     projectSettings: { ... },       // optional: schema of its projects.json plugins.<id> settings
 *     queryModels(ctx) { ... },       // optional → { models, default_model, efforts, meta }
 *     detect(ctx, { reachable }) {...}// optional → { state: ctx.agentProbe.READY|..., detail }
 *     programs(ctx) { ... },          // optional → [{ name, label, path, found_by, version? }]
 *     usage(ctx, { cwd, from, to }) { ... }, // optional → the tokens used, one entry per reply (lib/tokenUsage.js)
 *     launchOptions: ['context'],     // optional: which of LAUNCH_OPTIONS its sessions are given
 *     dispose(ctx) { ... },           // optional: release what the plugin holds, when it is unloaded
 *   };
 *
 * VERSIONS. apiVersion is the major version: a plugin loads on any Clarity with
 * the same major. Additions within a major are named in PLUGIN_FEATURES (also
 * ctx.features); a plugin that needs one lists it in `features`, and is refused
 * only by a Clarity without it.
 *
 * createConnector(ctx) must be synchronous and do no I/O: it runs while the
 * server starts. Clarity's session core (AcpProviderBase) is built around the
 * connector and owns the whole session; the connector starts processes and
 * connections in createClient / client.start. The full contract, with every
 * hook and event, is docs/plugins.md.
 *
 * LIFECYCLE. A provider is retired when its plugin is unloaded (no longer
 * installed when plugins load again) or its server stops: stopAll(), then the
 * connector's dispose(), if it has one. The manifest's dispose(ctx) runs
 * after that, on unload only. Node caches imported modules, so changed plugin
 * code takes effect only when the server PROCESS restarts.
 *
 * TWO KINDS, ONE CONTRACT.
 *   Shipped: clarity-server/plugins/<id>, listed in shared/config/builtinPlugins.js.
 *     Their types are known from the start; they load first, and one that fails
 *     stops the server - it is part of Clarity, and a Clarity that silently lost
 *     an agent would offer it and then fail every session.
 *   Installed: the paths in CLARITY_PLUGINS (separated like PATH), then the
 *     "plugins" list in plugins.json in the server's own config folder (beside
 *     its .env; config.js serverConfigDir). Never read from the projects root:
 *     agents work there, often with permissions skipped, and must not be able to
 *     add code to the server. Every path must be absolute, and one inside the
 *     projects root is refused unless the operator sets
 *     CLARITY_ALLOW_PLUGINS_IN_PROJECTS_ROOT=1. One that fails is reported and
 *     left out; it never stops the server, and never takes a shipped agent's id.
 *
 * TRUST: a plugin runs inside the server, with all its rights. `ctx` is a
 * contract, not a sandbox. Install only code you would run yourself.
 *
 * WHAT A PLUGIN GETS (ctx): the ACP client and the few helpers a connector
 * needs, so a plugin never imports Clarity's files by path. Its project
 * settings (projects.json `plugins.<id>`) are checked against its
 * projectSettings schema when projects load (a project with invalid ones gets
 * a launch_error) and given, with defaults filled in, as `options.plugin`.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import AcpProviderBase, { applyModel, contextSizeFrom, resolveCommand, normalizeCapabilities, CAPABILITY_DEFAULTS } from '../src/providers/AcpProviderBase.js';
import ACPClient from '../src/providers/copilot/ACPClient.js';
import { runCli } from './platform.js';
import { projectsRoot, serverConfigDir } from './config.js';
import { LIVE_QUERIES, queryAcpConfigModels } from './modelCatalog/liveQuery.js';
import { describeModel } from './modelCatalog/index.js';
import { spawnAgent, killTree } from './agentSpawn.js';
import { getConversationId, setConversationId, clearConversationId } from '../src/conversationStore.js';
import { onPath, commandInstalled } from './agents/commandInstalled.js';
import * as agentProbe from './agents/probe.js';
import { registerSessionType, unregisterSessionType, pluginSessionTypes, builtinDisplayNameLike } from '../../shared/config/sessionTypes.js';
import { BUILTIN_PLUGINS } from '../../shared/config/builtinPlugins.js';

/** The major plugin API version. */
export const PLUGIN_API_VERSION = 2;
/** What this Clarity offers within that major; only ever added to. */
export const PLUGIN_FEATURES = Object.freeze(['queryModels', 'detect', 'programs', 'launchOptions', 'pluginSettings', 'dispose', 'projectSettings', 'capabilities', 'questions', 'spawnAgent', 'clientMessages', 'ownConversation', 'usage']);
/** The operator's opt-in for plugin paths inside the projects root. */
export const ALLOW_IN_PROJECTS_ROOT = 'CLARITY_ALLOW_PLUGINS_IN_PROJECTS_ROOT';

const BUILTIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'plugins');
const HOOK_TIMEOUT_MS = 30_000;
// Asking an agent for its models opens a session on it: allowed longer.
const QUERY_TIMEOUT_MS = 60_000;
const IMPORT_TIMEOUT_MS = 10_000;
// Project launch settings only some agents understand. A plugin names the ones
// it takes; the others are not sent, so no agent is handed another's flags.
export const LAUNCH_OPTIONS = ['context', 'agent', 'alwaysApprove', 'sandbox'];

const loaded = new Map();   // id -> { manifest, from, provider, builtin, handedOut }

/** What every plugin is given. */
export function pluginContext(id) {
    return {
        apiVersion: PLUGIN_API_VERSION,
        features: PLUGIN_FEATURES,
        ACPClient,
        applyModel,
        contextSizeFrom,
        resolveCommand,
        runCli,
        onPath,
        commandInstalled,
        queryAcpConfigModels,
        spawnAgent,
        killTree,
        describeModel,
        ownConversation: { get: getConversationId, set: setConversationId, clear: clearConversationId },
        agentProbe: { ...agentProbe },
        log: (...args) => console.log(`[PLUGIN ${id}]`, ...args),
    };
}

/**
 * A path as the file system has it (junctions, links and Windows short names
 * followed), for comparing. A path that does not exist yet - a plugin folder an
 * agent could still make - is its nearest existing folder made real, plus the
 * rest, so it compares the same way as one that does.
 */
function realOf(p) {
    let head = path.resolve(p);
    const rest = [];
    for (;;) {
        try {
            const r = path.join(fs.realpathSync.native(head), ...rest);
            return process.platform === 'win32' ? r.toLowerCase() : r;
        } catch {
            const up = path.dirname(head);
            if (up === head) break;
            rest.unshift(path.basename(head));
            head = up;
        }
    }
    const r = path.resolve(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
}

function isInside(p, root) {
    if (!root) return false;
    const rel = path.relative(realOf(root), realOf(p));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The plugin paths this install names, in load order, without duplicates:
 * CLARITY_PLUGINS, then plugins.json in the server's config folder. A path
 * that is not absolute, or is inside the projects root without the operator's
 * opt-in, is reported and left out.
 */
export function pluginPaths({ env = process.env, root = projectsRoot(), configDir = serverConfigDir() } = {}) {
    const allowInRoot = env[ALLOW_IN_PROJECTS_ROOT] === '1';
    const named = [];
    for (const p of String(env.CLARITY_PLUGINS || '').split(path.delimiter)) {
        if (p.trim()) named.push({ p: p.trim(), from: 'CLARITY_PLUGINS' });
    }
    const file = configDir ? path.join(configDir, 'plugins.json') : null;
    if (file && fs.existsSync(file)) {
        if (!allowInRoot && isInside(file, root)) {
            console.error(`[PLUGINS] ${file} not read: it is inside the projects root (${root}). Set ${ALLOW_IN_PROJECTS_ROOT}=1 to allow it.`);
        } else {
            try {
                const list = JSON.parse(fs.readFileSync(file, 'utf8')).plugins;
                if (!Array.isArray(list)) throw new Error('"plugins" must be a list of paths');
                for (const p of list) {
                    if (typeof p === 'string' && p.trim()) named.push({ p: p.trim(), from: file });
                }
            } catch (e) {
                console.error(`[PLUGINS] ${file} not read: ${e.message}`);
            }
        }
    }
    const seen = new Set();
    const paths = [];
    for (const { p, from } of named) {
        if (!path.isAbsolute(p)) {
            console.error(`[PLUGINS] Not loaded: ${p} (${from}): a plugin path must be absolute`);
            continue;
        }
        if (!allowInRoot && isInside(p, root)) {
            console.error(`[PLUGINS] Not loaded: ${p} (${from}): it is inside the projects root (${root}), where agents can change it. Set ${ALLOW_IN_PROJECTS_ROOT}=1 to allow it.`);
            continue;
        }
        const full = path.resolve(p);
        if (seen.has(full.toLowerCase())) continue;
        seen.add(full.toLowerCase());
        paths.push(full);
    }
    return paths;
}

/** The module to import for a plugin path: a file, or a folder's package.json "main", else its index.js. */
function entryOf(from) {
    if (fs.statSync(from).isFile()) return from;
    const pkg = path.join(from, 'package.json');
    if (fs.existsSync(pkg)) {
        const main = JSON.parse(fs.readFileSync(pkg, 'utf8')).main;
        if (typeof main === 'string' && main) {
            const entry = path.resolve(from, main);
            // The plugin's path was checked; its "main" must not lead out of it.
            if (!isInside(entry, from)) throw new Error(`its package.json "main" (${main}) is outside its folder`);
            return entry;
        }
    }
    return path.join(from, 'index.js');
}

/** Why a manifest cannot be used, or null. */
export function manifestProblem(m) {
    if (!m || typeof m !== 'object') return 'its main module has no default export';
    if (m.apiVersion !== PLUGIN_API_VERSION) return `it is written for plugin API ${JSON.stringify(m.apiVersion)}; this Clarity has ${PLUGIN_API_VERSION}`;
    if (m.features !== undefined) {
        if (!Array.isArray(m.features) || m.features.some(f => typeof f !== 'string')) return 'features must be a list of feature names';
        const missing = m.features.filter(f => !PLUGIN_FEATURES.includes(f));
        if (missing.length) return `it needs ${missing.map(f => `"${f}"`).join(', ')}, which this Clarity does not have`;
    }
    if (typeof m.id !== 'string' || !/^[a-z][a-z0-9-]{1,31}$/.test(m.id)) return `its id ${JSON.stringify(m.id)} is not 2-32 lower-case letters, digits or dashes`;
    if ((m.transport ?? 'acp') !== 'acp') return `transport "${m.transport}" is not open to plugins (only "acp")`;
    if (typeof m.createConnector !== 'function') return 'it has no createConnector(ctx)';
    for (const hook of ['queryModels', 'detect', 'programs', 'usage', 'dispose']) {
        if (m[hook] !== undefined && typeof m[hook] !== 'function') return `${hook} is not a function`;
    }
    if (m.launchOptions !== undefined && !(Array.isArray(m.launchOptions) && m.launchOptions.every(o => LAUNCH_OPTIONS.includes(o)))) {
        return `launchOptions must be a list of ${LAUNCH_OPTIONS.map(o => `"${o}"`).join(', ')}`;
    }
    return capabilitiesProblem(m.capabilities, 'capabilities') || schemaProblem(m.projectSettings);
}

/** Why a capabilities object is not one, or null. */
function capabilitiesProblem(caps, what) {
    if (caps === undefined) return null;
    if (!caps || typeof caps !== 'object' || Array.isArray(caps)) return `${what} must be an object`;
    for (const [k, v] of Object.entries(caps)) {
        if (!(k in CAPABILITY_DEFAULTS)) return `${what} has an unknown capability "${k}" (known: ${Object.keys(CAPABILITY_DEFAULTS).join(', ')})`;
        if (typeof v !== 'boolean') return `${what}.${k} must be true or false`;
    }
    return null;
}

/** The types a projectSettings entry may have. */
export const SETTING_TYPES = ['string', 'boolean', 'number', 'enum'];

/** Why a projectSettings schema is not one, or null. */
function schemaProblem(schema) {
    if (schema === undefined) return null;
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return 'projectSettings must be an object of setting name → { type, ... }';
    for (const [key, spec] of Object.entries(schema)) {
        const at = `projectSettings.${key}`;
        if (!spec || typeof spec !== 'object') return `${at} must be { type, ... }`;
        if (!SETTING_TYPES.includes(spec.type)) return `${at}.type must be one of ${SETTING_TYPES.join(', ')}`;
        if (spec.type === 'enum' && !(Array.isArray(spec.values) && spec.values.length && spec.values.every(v => typeof v === 'string'))) {
            return `${at}.values must be a list of strings`;
        }
        if (spec.default !== undefined && settingProblem(spec, spec.default)) return `${at}.default ${settingProblem(spec, spec.default)}`;
    }
    return null;
}

/** Why `value` does not fit a setting's spec, or null. */
function settingProblem(spec, value) {
    switch (spec.type) {
        case 'enum': return spec.values.includes(value) ? null : `must be one of ${spec.values.map(v => `"${v}"`).join(', ')}`;
        case 'number': return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
        default: return typeof value === spec.type ? null : `must be a ${spec.type}`;
    }
}

/**
 * Why a project's plugins.<id> settings do not fit the plugin's projectSettings
 * schema, or null. A plugin without a schema takes any settings object.
 */
export function pluginSettingsProblem(id, settings) {
    const schema = loaded.get(id)?.manifest.projectSettings;
    if (settings !== undefined && (settings === null || typeof settings !== 'object' || Array.isArray(settings))) {
        return `plugins.${id} must be an object`;
    }
    if (!schema) return null;
    const given = settings || {};
    for (const [key, value] of Object.entries(given)) {
        if (!schema[key]) return `plugins.${id}.${key} is not a setting of this agent (it has: ${Object.keys(schema).join(', ') || 'none'})`;
        const bad = value === undefined ? null : settingProblem(schema[key], value);
        if (bad) return `plugins.${id}.${key} ${bad}`;
    }
    for (const [key, spec] of Object.entries(schema)) {
        if (spec.required && given[key] === undefined && spec.default === undefined) return `plugins.${id}.${key} is required`;
    }
    return null;
}

/**
 * A project's plugins.<id> settings as the plugin's sessions get them
 * (options.plugin): checked against its schema, with defaults filled in.
 * Throws why they do not fit.
 */
export function pluginProjectSettings(id, settings) {
    const bad = pluginSettingsProblem(id, settings);
    if (bad) throw new Error(bad);
    const schema = loaded.get(id)?.manifest.projectSettings;
    const out = { ...(settings || {}) };
    for (const [key, spec] of Object.entries(schema || {})) {
        if (out[key] === undefined && spec.default !== undefined) out[key] = spec.default;
    }
    return out;
}

/** What a loaded plugin's sessions can do (CAPABILITY_DEFAULTS for unknown ids). */
export function pluginCapabilities(id) {
    const entry = loaded.get(id);
    return entry?.provider?.capabilities || normalizeCapabilities(entry?.manifest.capabilities);
}

/**
 * Why a connector cannot serve sessions, or null. Clarity's session core owns
 * the session; the connector makes the client it talks to.
 */
function connectorProblem(c) {
    if (c && typeof c.then === 'function') {
        Promise.resolve(c).catch(() => {});   // refused below; its failure must not end the server
        return 'createConnector(ctx) returned a promise; it must return the connector itself';
    }
    if (!c || typeof c !== 'object') return 'createConnector(ctx) did not return a connector object';
    if (typeof c.createClient !== 'function') return 'its connector has no createClient(options, session)';
    return capabilitiesProblem(c.capabilities, 'its connector capabilities');
}

/** A provider (Clarity's session core) around a plugin's checked connector; throws why not. */
function makeProvider(id, manifest, ctx = pluginContext(id)) {
    const connector = manifest.createConnector(ctx);
    const bad = connectorProblem(connector);
    if (bad) throw new Error(bad);
    return new AcpProviderBase({ id, connector, capabilities: manifest.capabilities });
}

/**
 * The provider Clarity would make for a manifest, without loading it: checked
 * as a load checks it. `ctx` overrides parts of the plugin context (a test
 * hands in a fake ACPClient). Used by lib/plugin-kit.js.
 */
export function providerForManifest(manifest, ctx = {}) {
    const problem = manifestProblem(manifest);
    if (problem) throw new Error(problem);
    return makeProvider(manifest.id, manifest, { ...pluginContext(manifest.id), ...ctx });
}

/**
 * What a plugin's queryModels answered, checked: the catalog is built from every
 * agent's list together, so one malformed list must not break the others. null
 * is an answer (no model selector, as on Copilot's Free plan).
 */
function checkedModels(answer) {
    if (answer === null) return null;
    if (!answer || typeof answer !== 'object' || !Array.isArray(answer.models) || answer.models.some(m => typeof m !== 'string')) {
        throw new Error('queryModels() did not answer { models: [model id strings] }');
    }
    return answer;
}

/** `work` (a promise), or a rejection saying `what` took over `ms`. */
function bounded(work, ms, what) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} took over ${ms / 1000} s`)), ms);
        timer.unref?.();
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Load one plugin: check it, make its provider, and only then publish its type
 * and model query, so nothing is offered that cannot run. Throws why not.
 */
async function loadOne(from, { builtin = null, importTimeoutMs = IMPORT_TIMEOUT_MS } = {}) {
    const importing = import(pathToFileURL(entryOf(from)).href);
    importing.catch(() => {});   // one that fails after the time limit must not end the server
    const manifest = (await bounded(importing, importTimeoutMs, 'loading its module')).default;
    const problem = manifestProblem(manifest);
    if (problem) throw new Error(problem);
    if (builtin && (manifest.id !== builtin.id || manifest.displayName !== builtin.display_name)) {
        throw new Error(`it names itself "${manifest.id}" (${manifest.displayName}); shared/config/builtinPlugins.js lists "${builtin.id}" (${builtin.display_name})`);
    }
    if (loaded.has(manifest.id)) throw new Error(`"${manifest.id}" is already loaded from ${loaded.get(manifest.id).from}`);
    if (!builtin && BUILTIN_PLUGINS.some(b => b.id === manifest.id)) throw new Error(`"${manifest.id}" is a built-in agent`);
    const taken = builtin ? null : builtinDisplayNameLike(manifest.displayName);
    if (taken) throw new Error(`its display name "${manifest.displayName}" is the built-in agent "${taken}"`);

    const provider = makeProvider(manifest.id, manifest);

    if (!builtin && !registerSessionType({ id: manifest.id, display_name: manifest.displayName, transport: 'acp' })) {
        throw new Error(`"${manifest.id}" is a built-in agent`);
    }
    if (manifest.queryModels) {
        const name = manifest.displayName || manifest.id;
        LIVE_QUERIES[manifest.id] = async (opts) => {
            try {
                return checkedModels(await callHook(manifest.id, manifest, 'queryModels', [opts], QUERY_TIMEOUT_MS));
            } catch (e) {
                console.error(`[PLUGINS] "${manifest.id}" ${e.message}`);
                return { models: [], reason: `${name} did not answer: ${e.message}` };
            }
        };
    }
    loaded.set(manifest.id, { manifest, from, provider, builtin: !!builtin, handedOut: false });
    console.log(`[PLUGINS] Loaded "${manifest.id}" (${manifest.displayName || manifest.id}) from ${from}`);
}

/** Retire a provider: stopAll(), then dispose() (its connector's). Never throws. */
async function retireProvider(id, provider) {
    if (!provider) return;
    try { provider.stopAll?.(); } catch (e) { console.error(`[PLUGINS] "${id}" stopAll() failed: ${e.message}`); }
    if (typeof provider.dispose !== 'function') return;
    try {
        await bounded(Promise.resolve().then(() => provider.dispose()), HOOK_TIMEOUT_MS, 'dispose()');
    } catch (e) {
        console.error(`[PLUGINS] "${id}" provider dispose() failed: ${e.message}`);
    }
}

/** Unload an installed plugin: its type, models and provider go, and it is disposed. Never throws. */
async function unload(id, entry) {
    loaded.delete(id);
    delete LIVE_QUERIES[id];
    unregisterSessionType(id);
    await retireProvider(id, entry.provider);
    if (!entry.manifest.dispose) return;
    try {
        await callHook(id, entry.manifest, 'dispose');
    } catch (e) {
        console.error(`[PLUGINS] "${id}" dispose() failed: ${e.message}`);
    }
}

/**
 * Load the shipped plugins, then every plugin this install names. Call before
 * projects are read. A shipped plugin that fails throws (the server must not
 * start without it); an installed one is reported and left out. The installed
 * plugins are exactly the ones named now: those loaded before (a server started
 * again in the same process) are unloaded first, so one no longer named is gone.
 *
 * @returns {Promise<string[]>} the ids loaded
 */
export async function loadPlugins({ paths = pluginPaths(), builtins = BUILTIN_PLUGINS, importTimeoutMs = IMPORT_TIMEOUT_MS } = {}) {
    for (const [id, entry] of [...loaded]) {
        if (!entry.builtin) await unload(id, entry);
    }
    for (const b of builtins) {
        if (loaded.has(b.id)) continue;
        const from = path.join(BUILTIN_DIR, b.id);
        try {
            await loadOne(from, { builtin: b, importTimeoutMs });
        } catch (e) {
            throw new Error(`[PLUGINS] The shipped "${b.id}" plugin did not load (${from}): ${e.message}`);
        }
    }
    for (const from of paths) {
        try {
            await loadOne(from, { importTimeoutMs });
        } catch (e) {
            console.error(`[PLUGINS] Not loaded: ${from}: ${e.message}`);
        }
    }
    return [...loaded.keys()];
}

/**
 * A provider for every loaded plugin, keyed by session type. The first call
 * hands out the one made (and checked) when the plugin loaded; each later call
 * (a server started again in the same process) makes a fresh one and retires
 * the old, so the old server's listeners and sessions don't carry over. An
 * installed plugin that cannot make one now is reported and unloaded; a shipped
 * one throws.
 */
export async function createPluginProviders() {
    const providers = {};
    for (const [id, entry] of [...loaded]) {
        if (entry.handedOut || !entry.provider) {
            let fresh;
            try {
                fresh = makeProvider(id, entry.manifest);
            } catch (e) {
                if (entry.builtin) throw new Error(`[PLUGINS] "${id}": ${e.message}`);
                console.error(`[PLUGINS] Not loaded: "${id}" (${entry.from}): ${e.message}`);
                await unload(id, entry);
                continue;
            }
            await retireProvider(id, entry.provider);
            entry.provider = fresh;
        }
        entry.handedOut = true;
        providers[id] = entry.provider;
    }
    return providers;
}

/**
 * Retire every provider handed out (a server stopping): stopAll(), then its
 * dispose(). The next createPluginProviders() makes fresh ones.
 */
export async function disposePluginProviders() {
    await Promise.all([...loaded].map(async ([id, entry]) => {
        if (!entry.handedOut) return;
        const provider = entry.provider;
        entry.provider = null;
        entry.handedOut = false;
        await retireProvider(id, provider);
    }));
}

/** The optional launch settings (LAUNCH_OPTIONS) a plugin's sessions take. */
export function pluginLaunchOptions(id) {
    return new Set(loaded.get(id)?.manifest.launchOptions || []);
}

/** Call a plugin hook with (ctx, ...args), bounded in time; throws what went wrong. */
function callHook(id, manifest, hook, args = [], ms = HOOK_TIMEOUT_MS) {
    return bounded(Promise.resolve().then(() => manifest[hook](pluginContext(id), ...args)), ms, `${hook}()`);
}

/**
 * The plugins that can say whether their agent is installed and signed in.
 * `detect(info)` passes on what the catalog learned: `reachable` - its own
 * model query opened a session on this agent, so it runs and is signed in.
 */
export function pluginDetectors() {
    return [...loaded]
        .filter(([, { manifest }]) => manifest.detect)
        .map(([id, { manifest }]) => ({ id, detect: (info = { reachable: false }) => callHook(id, manifest, 'detect', [info]) }));
}

/**
 * What an agent used in a folder between two times: its plugin's usage()
 * entries (lib/tokenUsage.js), or null when the plugin does not say.
 */
export async function pluginUsage(id, { cwd, from, to }) {
    const manifest = loaded.get(id)?.manifest;
    if (!manifest?.usage) return null;
    const entries = await callHook(id, manifest, 'usage', [{ cwd, from, to }]);
    if (!Array.isArray(entries)) throw new Error(`"${id}" usage() did not return a list`);
    return entries;
}

/**
 * The programs plugin sessions run, for the in-use report. A hook that fails,
 * or answers with something that is not a program, is reported and skipped:
 * one plugin never empties the report. `version` omitted means "ask the
 * program" (core runs `--version`); `version: null` means "not known".
 */
export async function pluginPrograms() {
    const lists = await Promise.all([...loaded]
        .filter(([, { manifest }]) => manifest.programs)
        .map(async ([id, { manifest }]) => {
            try {
                const list = await callHook(id, manifest, 'programs');
                if (!Array.isArray(list)) throw new Error('programs() did not return a list');
                return list.filter(e => e && typeof e.name === 'string' && e.name && typeof e.label === 'string'
                    && (e.path === null || e.path === undefined || typeof e.path === 'string'));
            } catch (e) {
                console.error(`[PLUGINS] "${id}" programs() failed: ${e.message}`);
                return [];
            }
        }));
    return lists.flat();
}

/** The session types installed plugins add, for the page (GET /api/projects). */
export { pluginSessionTypes };
