// clarity-server/lib/configNames.js
//
// THE ONE-TIME RENAME OF OLD CONFIGURATION NAMES - the only place it lives.
//
// The server reads only the current names. An install configured before they
// changed is rewritten here, by the server itself, once, at startup and before
// it reads that file, with a backup beside each file that changes:
//   .env           ROOT_FOLDER=             -> PROJECTS_ROOT=  (only when PROJECTS_ROOT is absent)
//   projects.json  "copilot_args"           -> "agent_args"
//                  "session_type": "cli"    -> "session_type": "claude"
//   models.json    "cli": { ... }           -> "claude": { ... }  (the agent key under "agents")
// A second run finds nothing to rename and changes nothing.
//
// WHY THE SERVER AND NOT THE UPDATER (code review, 2026-11-18): an update runs
// the updater script of the INSTALLED version, and 0.8.21's script has no
// rename. So the version that needs the new names is the one that makes them.
//
// The JSON files are edited as TEXT, not parsed and written back, so the rest
// of the file - its formatting, its notes, its byte order mark - is kept. Each
// rename swaps one JSON string for another, so the file stays valid JSON.

import fs from 'fs';
import path from 'path';
import { withProjectsFileLock, writeFileAtomic } from './machineLock.js';

/** <file>.before-rename-yyyyMMdd-HHmmss, local time - the backup beside a renamed file. */
export function backupPathFor(file, now = new Date()) {
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
    return `${file}.before-rename-${stamp}`;
}

/** The .env text with the current names, or null when there is nothing to rename. */
export function currentEnvNames(text) {
    if (/^PROJECTS_ROOT=/mi.test(text)) return null;
    if (!/^ROOT_FOLDER=/mi.test(text)) return null;
    return text.replace(/^ROOT_FOLDER=/gmi, 'PROJECTS_ROOT=');
}

/** The projects.json text with the current names, or null. */
export function currentProjectNames(text) {
    const count = (text.match(/"copilot_args"(\s*:)/g) || []).length +
                  (text.match(/"session_type"\s*:\s*"cli"/g) || []).length;
    if (count === 0) return null;
    return text
        .replace(/"copilot_args"(\s*:)/g, '"agent_args"$1')
        .replace(/("session_type"\s*:\s*)"cli"/g, '$1"claude"');
}

/** The models.json text with the current names, or null. Only a KEY named "cli" (a colon follows it). */
export function currentModelNames(text) {
    if (!/"cli"(\s*:)/.test(text)) return null;
    return text.replace(/"cli"(\s*:)/g, '"claude"$1');
}

/** Renames one file in place with convert, keeping a backup beside it. The backup path, or null. */
function renameFile(file, convert, now) {
    if (!fs.existsSync(file)) return null;
    const bytes = fs.readFileSync(file);
    const bom = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
    const text = bytes.subarray(bom ? 3 : 0).toString('utf8');
    const renamed = convert(text);
    if (renamed === null) return null;
    const backup = backupPathFor(file, now);
    fs.copyFileSync(file, backup);
    writeFileAtomic(file, Buffer.concat([Buffer.from(bom ? [0xEF, 0xBB, 0xBF] : []), Buffer.from(renamed, 'utf8')]));
    console.log(`[CONFIG] Renamed old configuration names in ${file} (backup ${path.basename(backup)})`);
    return backup;
}

/**
 * The .env rename, run by config.js BEFORE dotenv reads the file. Per-install,
 * so always safe - except in a temporary run (the updater's staged check, which
 * passes its own scratch PROJECTS_ROOT and must leave nothing behind), which
 * renames nothing. Returns the backup path, or null when nothing changed.
 *
 * On the run that renames it, the file's root wins over a PROJECTS_ROOT the
 * launcher passed in: start-servers.bat read this same file, found no
 * PROJECTS_ROOT in it, and could only guess a root.
 */
export function renameEnvFile(envPath, { temporary = false, env = process.env, now = new Date() } = {}) {
    if (temporary) return null;
    const backup = renameFile(envPath, currentEnvNames, now);
    if (!backup) return null;
    const m = /^PROJECTS_ROOT=(.*)$/mi.exec(fs.readFileSync(envPath, 'utf8'));
    const root = m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
    if (root && env.PROJECTS_ROOT !== undefined && env.PROJECTS_ROOT !== root) {
        console.log(`[CONFIG] PROJECTS_ROOT is ${root} (from the renamed ROOT_FOLDER), not the launcher's guess ${env.PROJECTS_ROOT}`);
        env.PROJECTS_ROOT = root;
    }
    return backup;
}

// --- THE 0.8.21 TRANSITION RULE (delete this section once no 0.8.21 is left) ---
//
// projects.json and models.json are SHARED: a dev server on the same machine
// reads the same files as prod. 0.8.21 accepts only "cli", never "claude", so
// while an older Clarity server is running here they are NOT rewritten - this
// server reads the old names in memory, for this run only, and changes nothing
// on disk. The next start with no older server running renames them for good.
let readOldNamesInMemory = false;

/** projects.json text as this server reads it. */
export function projectsTextToRead(text) {
    return readOldNamesInMemory ? (currentProjectNames(text) ?? text) : text;
}

/** models.json text as this server reads it. */
export function modelsTextToRead(text) {
    return readOldNamesInMemory ? (currentModelNames(text) ?? text) : text;
}

/**
 * The shared files' rename, at startup before projects.json is read - inside
 * the machine-wide projects.json lock (lib/machineLock.js), like every change to it.
 * @param {string|undefined} root      PROJECTS_ROOT (projects.json and models.json live there)
 * @param {object} o
 * @param {string|null} o.olderSibling  why the files must not change (an older server is running), or null
 * @param {boolean} o.temporary         a temporary run (isTemporaryRun) writes nothing that outlives it
 * @returns {Promise<string[]>} the backups written
 */
export async function migrateSharedConfigNames(root, { olderSibling, temporary, now = new Date() }) {
    readOldNamesInMemory = false;
    if (!root) return [];
    const files = [[path.join(root, 'projects.json'), currentProjectNames], [path.join(root, 'models.json'), currentModelNames]];
    const reason = olderSibling || (temporary ? 'this is a temporary run' : null);
    if (reason) {
        const old = files.filter(([file, convert]) => {
            try { return convert(fs.readFileSync(file, 'utf8')) !== null; } catch { return false; }
        });
        if (old.length) {
            readOldNamesInMemory = true;
            console.log(`[CONFIG] Reading the old configuration names in ${old.map(([f]) => path.basename(f)).join(' and ')} for this run only, and not renaming them: ${reason}`);
        }
        return [];
    }
    return withProjectsFileLock(root, () => files.map(([file, convert]) => renameFile(file, convert, now)).filter(Boolean));
}
// --- end of the 0.8.21 transition rule ---
