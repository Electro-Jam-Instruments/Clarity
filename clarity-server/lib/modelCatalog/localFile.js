/**
 * Layer 2 — per-server models.json, beside projects.json at PROJECTS_ROOT.
 *
 * THE ANSWER TO "I have way more at work" (Brett, 2026-08-21): the work box
 * lists what its plan actually exposes, in its own file. No rebuild, no release,
 * no version bump, and it survives app updates.
 *
 * THE WHOLE FORMAT:
 *
 *     {
 *       "_doc": "Work box. Copilot Pro+ list, updated 2026-09.",
 *       "agents": {
 *         "copilot": { "models": ["gpt-5.6-sol", "gpt-5.5", "claude-opus-5"] },
 *         "claude":  { "defaultModel": "sonnet" }
 *       }
 *     }
 *
 * Four rules, and exactly ONE way to say each thing:
 *
 *   1. An agent you do not mention is untouched.
 *   2. `models` is a list of plain id STRINGS: that agent's list WHEN THE AGENT
 *      ITSELF OFFERS NONE here. What the agent answers always wins (2026-12-01:
 *      an old list put an older Opus where Claude Code's own list belonged). An
 *      id the agent described keeps the agent's name for it; any other shows as
 *      itself, made readable.
 *   3. `defaultModel` is optional — absent means the first in the list.
 *   4. `_`-prefixed keys are notes and ignored; any other unknown key warns.
 *
 * Deliberately absent, each for a reason:
 *
 *   - No `version`. Nothing read it, so it was decoration.
 *   - No object form for a model. It would only buy a prettier label for a model
 *     the build has never heard of, at the cost of a second way to write a list.
 *   - No `add` (the agent's list PLUS these). It reads as convenient and is
 *     not: the effective list would silently shift every time the agent
 *     changed, so the file would stop meaning what it said. Replace-only means
 *     the file is the answer.
 *   - No `enabled`. That is Phase 6, and a key that sits there doing nothing is
 *     worse than a key that does not exist yet.
 */

import fs from 'fs';
import path from 'path';
import { SESSION_TYPES } from '../../../shared/config/sessionTypes.js';
import { readableModelName } from '../../../shared/config/modelContext.js';
import { projectsRoot } from '../config.js';
import { modelsTextToRead } from '../configNames.js';

/**
 * Strip a UTF-8 BOM. Same reason as projects.js: editors and PowerShell
 * routinely write JSON with one, and JSON.parse then fails on a file that looks
 * perfectly fine in an editor. This file is meant to be HAND EDITED, so it will
 * meet a BOM more often than projects.json does, not less.
 */
function stripBom(text) {
    return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
}

/**
 * Turn one id into a model entry.
 *
 * A MODEL IS JUST AN ID — no objects, no display fields, nothing to get wrong.
 * That is the format precisely because this file is edited by hand, by ear.
 * Its name is the id made readable ("grok-4.7" -> "Grok 4.7"); where the agent
 * itself described that id, the catalog puts the agent's own name over it
 * (index.js describedModel). Never blank, which is what actually matters —
 * short_name is what the toolbar's aria-label reads out.
 *
 * @returns {object|null} the model entry, or null if the id is unusable.
 */
export function toModel(entry) {
    if (typeof entry !== 'string') return null;
    const id = entry.trim();
    if (!id) return null;
    const name = readableModelName(id);
    return { id, name, short_name: name };
}

/**
 * A note, not a setting. `_doc` and friends are ignored everywhere, matching the
 * `_doc` block projects.json already uses — same folder, same convention.
 */
function isNote(key) {
    return key.startsWith('_');
}

/**
 * Warn about keys that are neither known nor marked as a note.
 *
 * The point is TYPOS. Writing "modles" instead of "models" would otherwise do
 * nothing at all, with no error and no clue — the picker would carry on showing
 * the agent's own list and look like the feature is broken. Underscore says "I meant
 * to write this"; anything else unrecognised says "you probably didn't".
 */
function warnAboutUnknownKeys(where, obj, known) {
    for (const key of Object.keys(obj)) {
        if (isNote(key) || known.includes(key)) continue;
        console.warn(`[MODELS] ${where}: ignoring unknown key "${key}" (expected: ${known.join(', ')}). Prefix a key with _ to keep it as a note.`);
    }
}

/**
 * Read <PROJECTS_ROOT>/models.json, if there is one.
 *
 * NEVER THROWS and never fatal. This differs on purpose from projects.js, which
 * exits the process when PROJECTS_ROOT is missing: there, a server with no projects
 * has nothing to serve. Here what the agents themselves answer is a perfectly good
 * catalog, so every failure — no PROJECTS_ROOT, no file, bad JSON, wrong shape —
 * degrades to that with a warning and nothing more.
 *
 * @returns {object} agent key -> { models?: string[], default_model? }; empty
 *                   when there is no usable file.
 */
export function readLocalOverrides() {
    const rootFolder = projectsRoot();
    if (!rootFolder) return {};

    const configPath = path.join(rootFolder, 'models.json');
    if (!fs.existsSync(configPath)) return {};

    let config;
    try {
        config = JSON.parse(modelsTextToRead(stripBom(fs.readFileSync(configPath, 'utf-8'))));
    } catch (error) {
        console.warn(`[MODELS] Ignoring models.json — ${error.message}`);
        console.warn('[MODELS] Using what the agents themselves offer. Fix the file and POST /api/reload-models.');
        return {};
    }

    if (!config || typeof config.agents !== 'object' || config.agents === null) {
        console.warn(`[MODELS] Ignoring models.json at ${configPath} — no "agents" object.`);
        return {};
    }

    warnAboutUnknownKeys('models.json', config, ['agents']);

    const overrides = {};
    for (const [sessionType, entry] of Object.entries(config.agents)) {
        if (isNote(sessionType)) continue;

        // An unknown agent is a typo or a hope. Either way it can never be asked
        // for — a session type needs a PROVIDER, which is code — so say so
        // rather than accepting it silently and leaving someone wondering why
        // their edit did nothing.
        if (!SESSION_TYPES.includes(sessionType)) {
            console.warn(`[MODELS] models.json: ignoring unknown agent "${sessionType}" (known: ${SESSION_TYPES.join(', ')})`);
            continue;
        }
        if (!entry || typeof entry !== 'object') continue;

        warnAboutUnknownKeys(`models.json agent "${sessionType}"`, entry, ['models', 'defaultModel']);

        const override = {};

        if (Array.isArray(entry.models)) {
            const models = entry.models.map(toModel).filter(Boolean).map(m => m.id);
            const dropped = entry.models.length - models.length;
            if (dropped > 0) {
                console.warn(`[MODELS] models.json: skipped ${dropped} unusable "${sessionType}" entr${dropped === 1 ? 'y' : 'ies'} — a model is a plain id string.`);
            }
            // An empty list after filtering is treated as "said nothing", not as
            // "offer nothing": the agent's own list then stands.
            if (models.length > 0) override.models = models;
        }

        if (typeof entry.defaultModel === 'string' && entry.defaultModel.trim()) {
            override.default_model = entry.defaultModel.trim();
        }

        if (Object.keys(override).length > 0) overrides[sessionType] = override;
    }

    console.log(`[MODELS] Loaded models.json from ${configPath} (overrides: ${Object.keys(overrides).join(', ') || 'none usable'})`);
    return overrides;
}
