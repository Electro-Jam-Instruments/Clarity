// clarity-server/lib/machineEnv.js
//
// THE MACHINE'S SETTINGS FILE (2026-11-21). A production and a dev Clarity run
// side by side on one computer, and both need the same environment: PATH
// additions, PATHEXT, CLAUDE_CMD_PATH, the PYTHON* and RECIPEBOOK_* settings, the
// profile folders. That environment lived only in the production service's
// definition, so a dev server started any other way had none of it, and its
// agents were "not installed".
//
// %ProgramData%\Clarity\machine.env holds it, once for the computer: outside
// every install, so no update replaces it. Each server reads it at start, before
// its own .env (lib/config.js imports this first):
//   - a name the server's environment already has is left as it is;
//   - PATH's entries here go first, then the server's own that are not among them;
//   - a server's own settings (CLARITY_*, SERVER_PORT, HTTPS_PORT, SERVER_NAME,
//     SERVER_ID, BIND_HOST, PROJECTS_ROOT, CORS_ORIGINS) are REFUSED, and the log
//     says so: two installs reading one file must never share an identity, a
//     port or an access state. They come from each install's own .env.
// install.ps1 makes the file when there is none (Initialize-MachineEnv).

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

/** A server's own settings. The same list as install.ps1's Test-ClaritySettingName. */
export const CLARITY_SETTING = /^(?:CLARITY_.*|SERVER_PORT|HTTPS_PORT|SERVER_NAME|SERVER_ID|BIND_HOST|PROJECTS_ROOT|CORS_ORIGINS)$/i;

/** Where the machine's settings file is: %ProgramData%\Clarity\machine.env, or null off Windows. */
export function machineEnvFile(env = process.env) {
    return env.ProgramData ? path.join(env.ProgramData, 'Clarity', 'machine.env') : null;
}

/**
 * Puts the machine file's environment into `env`, as above.
 * @returns {{ file: string|null, applied: string[], refused: string[] }}
 */
export function applyMachineEnv(file, env = process.env, log = console.log) {
    const result = { file, applied: [], refused: [] };
    if (!file || !fs.existsSync(file)) return result;
    let parsed;
    try { parsed = dotenv.parse(fs.readFileSync(file)); } catch (e) {
        log(`[CONFIG] Could not read the machine settings in ${file}: ${e.message}`);
        return result;
    }
    for (const [name, value] of Object.entries(parsed)) {
        if (CLARITY_SETTING.test(name)) { result.refused.push(name); continue; }
        // Windows' names ignore case (Path, PATH): the one the environment has is the one set.
        const have = Object.keys(env).find(k => k.toUpperCase() === name.toUpperCase());
        if (have === undefined) { env[name] = value; result.applied.push(name); continue; }
        if (name.toUpperCase() !== 'PATH') continue;
        const lead = value.split(';').filter(Boolean);
        const listed = new Set(lead.map(p => p.toLowerCase()));
        const merged = [...lead, ...String(env[have]).split(';').filter(p => p && !listed.has(p.toLowerCase()))].join(';');
        if (merged !== env[have]) { env[have] = merged; result.applied.push(name); }
    }
    if (result.refused.length) {
        log(`[CONFIG] Refused from the machine settings in ${file}: ${result.refused.join(', ')}. A server's own settings come from its own .env only.`);
    }
    log(`[CONFIG] Machine settings from ${file}: ${result.applied.join(', ') || 'nothing this server did not already have'}`);
    return result;
}

/** What the machine file gave this server when it started. */
export const machineEnv = applyMachineEnv(machineEnvFile());
