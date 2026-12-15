/**
 * Layer 3 — ASK THE AGENT (docs/TODOs/017 Phase 5).
 *
 * The most specific source there is: it is the agent itself, on this box, for
 * this account. Correct with no file at all, correct per-subscription, and it
 * cannot go stale. Where an agent can be asked, nothing else should be needed.
 *
 * WHO CAN BE ASKED — measured, not assumed:
 *   - Grok:        `grok models` prints the list. YES.
 *   - Copilot:     YES *if the plan exposes it*. ACP reserves a `model`
 *                  CATEGORY among session config options, so "can Copilot be
 *                  asked" is exactly "does session/new return a configOption
 *                  with category 'model'". On a Free plan it does not (CLI
 *                  1.0.83 returns only mode + allow_all), so there is no list
 *                  and Copilot runs its own default. On a plan that DOES expose it,
 *                  the picker becomes correct on its own — no probe, no
 *                  configuration, no release. Home and work, one build.
 *   - Claude Code: YES, over its own control channel (2026-11-21). Started as
 *                  for a session, sent one `initialize` control request and no
 *                  prompt - so no tokens - it answers with `models`: what THIS
 *                  install offers THIS account. See queryClaudeModels.
 *
 * NOTHING IS BUILT IN (Brett, 2026-11-21: "assume all models will change over
 * time, and that you don't know when someone will install, or which agent they
 * want"). An agent that cannot be asked offers no models, and every query says
 * WHY in `reason`, which /api/models passes on.
 *
 * EVERY QUERY ANSWERS ONE SHAPE:
 *   { models: string[], default_model, efforts?, meta? }   it answered
 *   { models: [], reason }                                 it did not, and why
 *
 * NOTE the spec moved (confirmed 2026-09-06): the experimental model-selection
 * API — a `models` field on session/new, ModelInfo, UnstableSetSessionModel* —
 * was REMOVED. Model selection is a session config option now, and switching is
 * `session/set_config_option {sessionId, configId, value}`. No `availableModels`
 * field on session/new ever listed the models.
 */

import fs from 'fs';
import readline from 'readline';
import os from 'os';
import path from 'path';
import { resolveGrokCommand, withGrokBinOnPath, GROK_EFFORT_LEVELS } from '../../src/providers/grok/grokCommand.js';
import ACPClient from '../../src/providers/copilot/ACPClient.js';
import { commandInstalled } from '../agents/commandInstalled.js';
import { spawnCli, runCli, killTree } from '../platform.js';
import { findClaudeCli } from '../../src/DirectCliSessionManager.js';
import { CONTEXT_200K_SUFFIX, plainModelName, sizedModelName, splitContextSuffix } from '../../../shared/config/modelContext.js';

/** "This agent offers nothing here, and this is why." */
const unavailable = (reason) => ({ models: [], reason });

// A bound on a CHILD PROCESS, not a lifecycle watchdog. `grok models` is a
// short-lived command that either prints a list or fails; if the binary wedges
// (no network, a hung auth refresh) the catalog refresh must not wedge with it.
// This is the subprocess equivalent of a connect timeout, not a "wait and hope
// the state fixed itself" timer.
const QUERY_TIMEOUT_MS = 10_000;

/**
 * Parse `grok models` output.
 *
 * Verbatim, from a live run against @xai-official/grok v1.0.5 (2026-08-11):
 *
 *     Default model: grok-4.6
 *     Available models:
 *       * grok-4.6 (default)
 *       - grok-4.5
 *
 * `*` marks the default and `-` the rest; the trailing "(default)" is noise.
 * Anything that does not look like a list item is ignored, so a login banner or
 * an update notice printed above the list does not corrupt the result.
 *
 * Exported for tests: this is a text format owned by somebody else, so it is the
 * part most likely to break silently when the CLI changes.
 *
 * @returns {{models: string[], defaultModel: string|null}}
 */
export function parseGrokModels(stdout) {
    const models = [];
    let defaultModel = null;

    for (const line of String(stdout || '').split(/\r?\n/)) {
        const trimmed = line.trim();

        const declaredDefault = trimmed.match(/^Default model:\s*(\S+)/i);
        if (declaredDefault) {
            defaultModel = declaredDefault[1];
            continue;
        }

        const item = trimmed.match(/^[*-]\s+(\S+)/);
        if (item && item[1] !== '(default)') models.push(item[1]);
    }

    // De-dup while keeping order: the CLI lists the default under both the
    // "Default model:" line and the bulleted list, and a picker must not show
    // the same model twice.
    const seen = new Set();
    const unique = models.filter(id => (seen.has(id) ? false : seen.add(id)));

    // Only trust a declared default that is actually in the list — the same
    // invariant the file layer enforces, for the same reason. NO GUESS when it
    // declares none (2026-12-01): a project with no model is then started with
    // none, and Grok runs its own.
    if (defaultModel && !unique.includes(defaultModel)) defaultModel = null;

    return { models: unique, default_model: defaultModel };
}

/**
 * Ask the Grok CLI what it offers.
 *
 * Uses the SAME binary resolution and PATH fixups as a real Grok session
 * (resolveGrokCommand / withGrokBinOnPath). If it used its own, this could
 * report "Grok unavailable" on a box where sessions start perfectly well —
 * a contradiction nobody would think to look for.
 *
 * @returns {Promise<object>} the one query shape (top of this file).
 */
export async function queryGrokModels({ command = resolveGrokCommand() } = {}) {
    if (!(await commandInstalled(command))) {
        console.log('[MODELS] Grok is not installed - not asked.');
        return unavailable('Grok is not installed');
    }

    const { error, stdout } = await runCli(command, ['models'], { env: withGrokBinOnPath(process.env, command), timeout: QUERY_TIMEOUT_MS });
    if (error) {
        const why = error.message.split('\n')[0];
        console.log(`[MODELS] Grok live query unavailable: ${why}`);
        return unavailable(`Grok did not list its models: ${why}`);
    }

    const parsed = parseGrokModels(stdout);
    if (parsed.models.length === 0) {
        // It ran and said nothing useful — a changed output format, or signed
        // out. Either way, do not adopt an empty list as an answer.
        console.warn('[MODELS] `grok models` ran but no models were parsed from its output.');
        return unavailable('Grok ran but listed no models (it may be signed out)');
    }

    console.log(`[MODELS] Grok answered live with ${parsed.models.length} model(s), default ${parsed.default_model}`);
    // `grok models` does not describe effort; the levels are the ones its own
    // --reasoning-effort flag takes (grokCommand.js), the same for every model.
    const efforts = Object.fromEntries(parsed.models.map(id => [id, GROK_EFFORT_LEVELS]));
    return { ...parsed, efforts };
}

// Claude Code starts a whole agent to answer, so it gets longer than a one-line
// command does. Still a bound on ONE request to a child process.
const CLAUDE_QUERY_TIMEOUT_MS = 30_000;

// The environment variable Claude Code reads as "no 1M window": its 200K choice.
const DISABLE_1M = 'CLAUDE_CODE_DISABLE_1M_CONTEXT';

/**
 * Claude Code's `initialize` answer, and the sizes it confirmed -> the query shape.
 *
 * Each entry is `{ value, resolvedModel, displayName, supportsEffort,
 * supportedEffortLevels, ... }` (Claude Code 2.1.329, 2026-11-21). `value` is
 * what `--model` takes, so it is the id: `default`, the short names (`opus`,
 * `fable`, ...) and full ids (`claude-opus-5`), exactly as Claude Code gives them.
 *
 *   - `default` is Claude Code's own default and is THE default here. It is said
 *     as "Default (Claude Code chooses)", NOT with the model Claude Code
 *     describes it as: what it picks moves (described as Opus 5.5, it
 *     answered with Sonnet 5.5 for weeks). The page names the model really
 *     answering, from the session's own events (modelContext.js modelWordsIn).
 *   - `model_name` is the name without its size ("Sonnet 5.5"), so the page can
 *     say "Default, now Sonnet 5.5, 1M context".
 *   - `resolved_model` is kept: it is how a project saved on `claude-opus-5-5`
 *     is matched to the `opus` entry that runs it (offeredModelIn).
 *   - Effort is per model, as given. `ultracode` is a Claude Code SETTING (xhigh
 *     plus dynamic workflows), so it is offered where the model lists xhigh.
 *   - CONTEXT SIZE, where Claude Code confirmed it (`sizes`, see
 *     askClaudeContextSizes): each entry is said with its size, "Opus 5.5, 1M
 *     context", and a model whose size is smaller with the 1M window turned off
 *     is offered a second time at that size, as `<id>[200k]` (modelContext.js).
 *     A model with one size is one entry. No sizes known, nothing is said of size.
 *
 * Exported for tests: somebody else's wire format.
 * @param {object} answer - the `initialize` response
 * @param {Object<string, {own: number, without1m: number}>} [sizes] - by id
 * @returns {object|null} null when the answer holds no models.
 */
export function parseClaudeModels(answer, sizes = {}) {
    const listed = (Array.isArray(answer?.models) ? answer.models : [])
        .filter(m => typeof m?.value === 'string' && m.value.trim());
    if (listed.length === 0) return null;

    const models = [];
    const efforts = {};
    const meta = {};
    const add = (id, entry, levels) => {
        if (models.includes(id)) return;
        models.push(id);
        meta[id] = entry;
        if (levels.length) efforts[id] = levels;
    };
    // What each listed id is at its own size, so a [200k] entry is not added
    // where the list already has the model at that size (`X` beside `X[1m]`).
    const ownSize = new Map(listed
        .filter(m => !splitContextSuffix(m.value.trim()).suffix)
        .map(m => [m.value.trim(), sizes[m.value.trim()]?.own]));

    for (const m of listed) {
        const id = m.value.trim();
        const resolved = typeof m.resolvedModel === 'string' && m.resolvedModel.trim() ? m.resolvedModel.trim() : id;
        let name = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
        // A NAME WITH NO VERSION: some Claude Code setups answer "Opus" for
        // claude-opus-5-5 where others answer "Opus 5.5". The version comes from the
        // model it resolves to, so every server says the same name.
        const version = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:$|[^\d])/.exec(resolved);
        if (version && !/\d/.test(name) && name.toLowerCase() === version[1]) {
            name = `${name} ${version[2]}${version[3] ? `.${version[3]}` : ''}`;
        }
        if (id === 'default') name = 'Default (Claude Code chooses)';
        const raw = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter(l => typeof l === 'string') : [];
        const levels = raw.includes('xhigh') ? [...raw, 'ultracode'] : raw;

        const size = sizes[id];
        const modelName = id === 'default' ? 'Default' : plainModelName(name);
        const entry = (n, window) => {
            const said = sizedModelName(n, window);
            return { name: said, short_name: said, model_name: modelName, resolved_model: resolved, ...(window ? { context_window: window } : {}) };
        };
        add(id, entry(name, size?.own), levels);

        // The second size: what it is with the 1M window off, when that differs.
        const base = splitContextSuffix(id).base;
        if (size?.without1m && size.own && size.without1m < size.own
            && !(base !== id && ownSize.get(base) === size.without1m)) {
            add(`${base}${CONTEXT_200K_SUFFIX}`, entry(name, size.without1m), levels);
        }
    }

    // Claude Code's own `default`, or none: never a guess at the first entry
    // (2026-12-01), which would start a project on a model nobody chose.
    return { models, default_model: models.includes('default') ? 'default' : null, efforts, meta };
}

/**
 * Ask the installed Claude Code what it offers, and at which context sizes.
 *
 * The SAME program and environment a session is started with (findClaudeCli,
 * so CLAUDE_CMD_PATH counts; CLAUDECODE dropped), and the same stream-json
 * channel. NO PROMPT, so no tokens - and no API call at all, measured
 * 2026-11-21 by pointing it at a local recorder:
 *
 *   initialize                                  the list
 *   then, for each listed id:
 *     apply_flag_settings {settings: {model}}   switches the model in place
 *     get_context_usage {detail: 'summary'}     -> maxTokens, worked out locally
 *   apply_flag_settings {settings: {env: {CLAUDE_CODE_DISABLE_1M_CONTEXT: '1'}}}
 *   and the same again: the size with the 1M window off.
 *
 * NOT `set_model`: it checks the model by sending the API a one-token message.
 * NOT get_context_usage's default 'full' detail: it calls count_tokens ~80 times.
 * NOT one process per model: one process answers every model in about 2 seconds.
 *
 * WHAT A SIZE MEANS: what Claude Code says it would run. A `[1m]` id is said as
 * 1M whatever the model, so sizes are only asked for the ids Claude Code itself
 * lists - a 1M choice on a 200K model is offered when Claude Code lists it.
 *
 * The request ends when it answers, fails or runs out of time - whichever comes
 * first - and the process tree is then ended (killTree: taskkill /T /F on
 * Windows). Resolving never waits on the process going. If the sizes cannot be
 * had (an older Claude Code, the time runs out), the list stands without them.
 *
 * @returns {Promise<object>} the one query shape (top of this file).
 */
export async function queryClaudeModels({ command = findClaudeCli(), timeoutMs = CLAUDE_QUERY_TIMEOUT_MS } = {}) {
    if (!(await commandInstalled(command))) {
        console.log('[MODELS] Claude Code is not installed - not asked.');
        return unavailable('Claude Code is not installed');
    }

    const env = { ...process.env };
    delete env.CLAUDECODE;

    const result = await new Promise((resolve) => {
        let stderr = '';
        let proc;
        let timer;
        let listed = null;
        // THE ANSWER SETTLES THE REQUEST, not the process ending (review H3).
        // Ending it is cleanup: a Claude Code whose kill fails, or a descendant
        // still holding its output, must not keep the request open, because
        // every model list, agent list and session start waits on it.
        let settled = false;
        const finish = (outcome) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(outcome);
            killTree(proc, 'SIGKILL');
        };
        // The list without sizes, once there is one.
        const listOnly = () => parseClaudeModels(listed) || unavailable('Claude Code answered with no models');

        try {
            proc = spawnCli(command, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
                { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (error) {
            finish(unavailable(`Claude Code could not be started: ${error.message}`));
            return;
        }

        // One request, bounded: a Claude Code that never answers is ended here,
        // and the request ends with it whether or not the process goes.
        timer = setTimeout(() => finish(listed ? listOnly() : unavailable(`Claude Code did not answer in ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);

        proc.on('error', (error) => {
            finish(unavailable(error.code === 'ENOENT' ? 'Claude Code is not installed' : `Claude Code could not be started: ${error.message}`));
        });
        // Ended before answering.
        proc.on('close', (code) => {
            const said = stderr.trim().split(/\r?\n/)[0];
            if (said) console.log(`[MODELS] Claude Code said on ending (exit ${code}): ${said}`);
            finish(listed ? listOnly() : unavailable('Claude Code ended without listing its models'));
        });
        proc.stderr.on('data', (d) => { stderr += d; });
        proc.stdin.on('error', () => { /* it went away first; 'close' says so */ });

        // Control requests and their answers, matched by request id.
        const waiting = new Map();
        let sent = 0;
        const ask = (request) => new Promise((answered) => {
            const requestId = `clarity-models-${process.pid}-${Date.now()}-${++sent}`;
            waiting.set(requestId, answered);
            proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: requestId, request }) + '\n');
        });
        const lines = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
        lines.on('line', (line) => {
            let msg;
            try { msg = JSON.parse(line); } catch { return; }
            const answered = msg?.type === 'control_response' && waiting.get(msg.response?.request_id);
            if (!answered) return;
            waiting.delete(msg.response.request_id);
            answered(msg.response);
        });

        (async () => {
            const init = await ask({ subtype: 'initialize' });
            if (init.subtype === 'error') {
                finish(unavailable(`Claude Code refused to list its models: ${init.error || 'no reason given'}`));
                return;
            }
            listed = init.response;
            const ids = (Array.isArray(listed?.models) ? listed.models : [])
                .map(m => (typeof m?.value === 'string' ? m.value.trim() : '')).filter(Boolean);
            if (ids.length === 0) { finish(listOnly()); return; }
            const sizes = await askClaudeContextSizes(ask, ids);
            finish(parseClaudeModels(listed, sizes || {}));
        })().catch(() => finish(listed ? listOnly() : unavailable('Claude Code did not list its models')));
    });

    if (result.reason) console.log(`[MODELS] Claude Code live query unavailable: ${result.reason}`);
    else console.log(`[MODELS] Claude Code answered live with ${result.models.length} model choice(s), default ${result.default_model}`);
    return result;
}

/**
 * Each listed model's context size, at its own size and with the 1M window off,
 * asked over an open Claude Code control channel (see queryClaudeModels).
 * @returns {Promise<Object<string, {own: number, without1m: number}>|null>} null
 *          when this Claude Code cannot say: the list is then offered without sizes.
 */
async function askClaudeContextSizes(ask, ids) {
    const pass = async () => {
        const out = {};
        for (const id of ids) {
            const set = await ask({ subtype: 'apply_flag_settings', settings: { model: id } });
            const usage = await ask({ subtype: 'get_context_usage', detail: 'summary' });
            const size = usage.response?.maxTokens;
            if (set.subtype === 'error' || usage.subtype === 'error' || !Number.isFinite(size)) return null;
            out[id] = size;
        }
        return out;
    };
    const own = await pass();
    if (!own) return null;
    const off = await ask({ subtype: 'apply_flag_settings', settings: { env: { [DISABLE_1M]: '1' } } });
    const without1m = off.subtype === 'error' ? null : await pass();
    return Object.fromEntries(ids.map(id => [id, { own: own[id], without1m: without1m?.[id] ?? own[id] }]));
}

/**
 * Which reasoning-effort levels does each model support?
 *
 * REASONING EFFORT IS PER MODEL, NOT PER AGENT. Measured on a live Codex
 * (codex-acp 1.10.0, ChatGPT Prolite, 2026-09-07):
 *
 *   gpt-6-astra / sol / terra   low medium high xhigh max ultra   (6)
 *   gpt-5.6-luna                low medium high xhigh max         (5)
 *   gpt-5.5 / 5.4-mini / spark  low medium high xhigh             (4)
 *
 * So "ultra" is not a Codex level, it is an Astra/Sol/Terra level — offering it
 * on Luna would fail. The flat `configOptions` effort option cannot express
 * that: it lists every level any model supports, with no per-model breakdown.
 *
 * The matrix comes from the OTHER list on the same response,
 * `models.availableModels`, whose ids are `base[effort]` pairs. Grouping those
 * by base yields exactly which efforts each model offers. I first read that list
 * as a redundant restatement of the model list and wrote a comment saying so;
 * it is not redundant, it is the only place this information exists.
 *
 * Absent or unparseable, this returns an empty Map and the caller falls back to
 * the app's plain effort menu (shared/config/effort.js) rather than to no effort
 * control at all.
 *
 * @param {object} sessionResult - the session/new response
 * @returns {Map<string, string[]>} base model id -> effort levels, in the order
 *          the agent listed them
 */
function parseAcpModelEfforts(sessionResult) {
    const available = sessionResult?.models?.availableModels;
    const byModel = new Map();
    if (!Array.isArray(available)) return byModel;

    for (const entry of available) {
        const id = typeof entry?.modelId === 'string' ? entry.modelId.trim() : '';
        // `base[effort]` — anything without the suffix carries no effort
        // information and is skipped rather than guessed at.
        const match = /^(.+)\[([^\]]+)\]$/.exec(id);
        if (!match) continue;

        const [, base, effort] = match;
        if (!base || !effort) continue;

        const levels = byModel.get(base) || [];
        if (!levels.includes(effort)) levels.push(effort);
        byModel.set(base, levels);
    }

    return byModel;
}

/**
 * Pull a model list out of an ACP session/new response.
 *
 * The rule is the spec's, not ours: a session config option whose `category` is
 * "model" IS the model selector. `mode` and `permissions` categories are not,
 * and must not be mistaken for one — offering "Agent / Plan / Autopilot" as
 * models would be a confidently wrong picker.
 *
 * Each returned model carries its own `efforts` when the response describes them
 * (see parseAcpModelEfforts). Empty means "the agent did not say", NOT "this
 * model supports nothing" — the app then shows its plain effort menu.
 *
 * Exported for tests: this is somebody else's wire format, and the failure mode
 * if it changes is silent (an empty list looks exactly like "Free plan").
 *
 * @returns {{models: string[], defaultModel: string|null, efforts: Object}|null}
 *          null when this plan exposes no model selector, which is normal.
 *          `efforts` maps model id -> level list, and is `{}` when the agent
 *          described none.
 */
export function parseAcpModelOption(sessionResult) {
    const options = sessionResult?.configOptions;
    if (!Array.isArray(options)) return null;

    const modelOption = options.find(o => o?.category === 'model');
    if (!modelOption || !Array.isArray(modelOption.options)) return null;

    const models = modelOption.options
        .map(o => (typeof o?.value === 'string' ? o.value.trim() : ''))
        .filter(Boolean);
    if (models.length === 0) return null;

    const current = typeof modelOption.currentValue === 'string' ? modelOption.currentValue : null;
    // NOTE the option's `id` is deliberately NOT returned. It is what
    // session/set_config_option would need to SWITCH the model, and switching
    // still goes through session/set_model — which CLI 1.0.83 accepts (measured
    // 2026-09-06). Carrying an id nobody reads is exactly the vestigial data
    // this project keeps out; when a plan is confirmed to expose a model option,
    // wire switching and add it back in the same change.
    // Effort levels for the models we are actually offering. Kept as a plain
    // object rather than a Map so it survives the JSON trip to the client
    // unchanged, and keyed by model id so a model the matrix does not mention
    // simply has no entry — "the agent did not say", not "this model supports
    // nothing".
    const effortsByModel = parseAcpModelEfforts(sessionResult);
    const efforts = {};
    for (const id of models) {
        const levels = effortsByModel.get(id);
        if (levels?.length) efforts[id] = levels;
    }

    return {
        models,
        // Same invariant as everywhere else: the default has to be selectable.
        // None named, none guessed (2026-12-01): the agent then runs its own.
        default_model: current && models.includes(current) ? current : null,
        efforts
    };
}

/**
 * Ask Copilot what models THIS account can run, by opening a throwaway ACP
 * session and reading its config options.
 *
 * Costs one short-lived `copilot --acp` process per catalog refresh — the same
 * shape as Grok's `grok models`, deliberately, so both agents work the same way
 * and there is one mechanism to understand rather than two.
 *
 * Reuses ACPClient rather than re-implementing the handshake: a second JSON-RPC
 * implementation would be one more thing to keep in sync with the first. Its own
 * request timeout is five minutes, which is right for a live session and far too
 * long for a catalog read, so the whole thing is bounded here instead.
 *
 * @returns {Promise<object>} the one query shape (top of this file). A plan
 *          with no model selector is normal: no list, and the reason says so.
 */
async function queryAcpConfigModels({ type, label, command, commandArgs, sessionFolder = null }) {
    let client = null;
    let workingDir = null;
    let sessionId = null;
    reachable.delete(type);

    // A program that is not installed is not started: starting it only to log its
    // failure - on every restart and every reload - made a machine without an agent look
    // broken. The agents list already says "not installed"; this just stays quiet.
    if (!(await commandInstalled(command))) {
        console.log(`[MODELS] ${label} is not installed - not asked.`);
        return unavailable(`${label} is not installed`);
    }

    try {
        workingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-models-'));
        client = new ACPClient(command ? { command, commandArgs } : {});

        const result = await withTimeout(
            (async () => {
                await client.start({ cwd: workingDir });
                return client.createSession(workingDir);
            })(),
            QUERY_TIMEOUT_MS,
            `${label} ACP query`
        );
        sessionId = typeof result?.sessionId === 'string' ? result.sessionId : null;

        // Reached it and opened a session — that is the whole question agent
        // detection asks, and it is TRUE even when there is no model selector.
        reachable.add(type);

        const parsed = parseAcpModelOption(result);
        if (!parsed) {
            // Said out loud on purpose: this is the difference between "the
            // agent has one model" and "the agent never told us", and without
            // the log those look identical from a one-item picker.
            console.log(`[MODELS] ${label} exposes no model selector — it runs its own default.`);
            return unavailable(`${label} offers no choice of model on this account; it runs its own default`);
        }

        console.log(`[MODELS] ${label} answered live with ${parsed.models.length} model(s), default ${parsed.default_model}`);
        return parsed;
    } catch (error) {
        // Not signed in, wedged, no network: no list, and the reason said.
        const why = error.message.split('\n')[0];
        console.log(`[MODELS] ${label} live query unavailable: ${why}`);
        // Said as the page says it (review H2): signed out is a few seconds' fix.
        if (/authentication required|not authenticated|unauthori[sz]ed|not logged in|login required/i.test(why)) {
            return unavailable(`${label} is not signed in`);
        }
        return unavailable(`${label} did not answer: ${why}`);
    } finally {
        // CLEAN UP AFTER THE AGENT HAS GONE (review M9), not straight after asking
        // it to: until then it holds its working folder (and Copilot its session
        // lock files), so removing them raced the kill and lost - 5,900 empty
        // clarity-models-* folders and 406 Copilot session folders on one
        // machine. Nothing waits on this: the answer is already given.
        const proc = client?.process;
        const gone = proc && proc.exitCode === null
            ? new Promise((resolve) => proc.once('close', resolve))
            : Promise.resolve();
        try { client?.kill(); } catch { /* already gone */ }
        if (workingDir) {
            const folder = sessionId && sessionFolder ? sessionFolder(sessionId) : null;
            gone.then(() => removeQueryLeftovers(workingDir, folder)).catch(() => { /* never fails a query */ });
        }
    }
}

/**
 * Remove what one throwaway ACP query left: its working folder, and the agent's
 * own record of the session it opened there - only when that record names this
 * query's working folder, so nothing else is ever touched.
 */
async function removeQueryLeftovers(workingDir, sessionFolder) {
    const rm = (target) => fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
    await rm(workingDir);
    if (!sessionFolder) return;
    let record;
    try { record = await fs.promises.readFile(path.join(sessionFolder, 'workspace.yaml'), 'utf8'); } catch { return; }
    if (record.split(/\r?\n/).some(line => line.trim() === `cwd: ${workingDir}`)) await rm(sessionFolder);
}

/**
 * Where Copilot keeps the record of a session: `<COPILOT_HOME or ~/.copilot>/
 * session-state/<session id>/`, holding a workspace.yaml that names its folder
 * (measured, Copilot CLI 1.0.114, 2026-11-21).
 */
const copilotSessionFolder = (sessionId) => path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'session-state', sessionId);

export async function queryCopilotModels({ command = 'copilot', commandArgs } = {}) {
    return queryAcpConfigModels({ type: 'copilot', label: 'Copilot', command, commandArgs, sessionFolder: copilotSessionFolder });
}

/**
 * Ask CODEX what models it offers, over the same ACP config-option mechanism.
 *
 * Same bridge as a real session (`codex-acp`, no arguments — the codex binary
 * has no ACP mode), so if a session can run, this can ask.
 */
export async function queryCodexModels({ command = 'codex-acp', commandArgs = [] } = {}) {
    return queryAcpConfigModels({ type: 'codex', label: 'Codex', command, commandArgs });
}

/** Reject if a promise has not settled in time, so a wedged agent cannot wedge us. */
function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
            // Do not hold the event loop open on this alone.
            if (typeof timer.unref === 'function') timer.unref();
        })
    ]);
}

// Which agents did the last ACP query actually REACH (open a session on)?
//
// Kept separate from the returned model list because the two are independent and
// conflating them is a real bug I shipped for one run: queryCopilotModels returns
// null on a Free plan — no model selector exists — and reading that null as
// "unreachable" reported Copilot UNAUTHENTICATED on every Free account, on a
// machine where Copilot sessions run perfectly. Opening a session is the proof;
// what the session offers is a different question.
const reachable = new Set();

/** The session types whose last ACP live query completed a session/new. */
export function reachableAgents() {
    return [...reachable];
}

/**
 * Every agent that can be asked, keyed by session type. Adding one is adding an
 * entry here; nothing else in the catalog changes.
 */
export const LIVE_QUERIES = {
    claude: queryClaudeModels,
    grok: queryGrokModels,
    copilot: queryCopilotModels,
    codex: queryCodexModels
};
