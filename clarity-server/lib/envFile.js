// clarity-server/lib/envFile.js
//
// CHANGE ONE VARIABLE IN A .env FILE, and nothing else in it.
//
// Written for the access-key API (lib/authKeys.js), which has to persist a new
// key list on a running server. A .env holds everything else the machine needs
// too - the GitHub token, the projects root, comments explaining them - so this
// rewrites exactly one assignment, keeps every other line byte-for-byte, and
// keeps the file's own line endings.
//
// The new file is written beside the old one and renamed over it, so a crash
// mid-write leaves either the old file or the new one, never half of each.

import fs from 'fs';
import path from 'path';

const NAME_RE = /^[A-Z_][A-Z0-9_]*$/;

function assignmentRe(name) {
    return new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
}

/**
 * Set `name=value` in `file`, creating the file or the line if needed.
 * A second assignment of the same name is dropped: two would disagree about
 * which one wins, and the one left is the one this just wrote.
 */
export function setEnvVar(file, name, value) {
    if (!NAME_RE.test(name)) throw new Error(`Not a variable name: ${name}`);
    const text = String(value);
    if (/[\r\n]/.test(text)) throw new Error(`The value for ${name} cannot contain a line break`);

    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    const lines = before.length ? before.split(/\r?\n/) : [];
    if (before.endsWith('\n')) lines.pop();   // the empty string after the final newline

    const re = assignmentRe(name);
    const out = [];
    let written = false;
    for (const line of lines) {
        if (re.test(line)) {
            if (!written) { out.push(`${name}=${text}`); written = true; }
            continue;
        }
        out.push(line);
    }
    if (!written) out.push(`${name}=${text}`);

    writeLines(file, out, eol);
}

/**
 * Remove every assignment of `name` from `file`, keeping all other lines.
 * Returns true if anything was removed. A missing file is left alone.
 */
export function removeEnvVar(file, name) {
    if (!NAME_RE.test(name)) throw new Error(`Not a variable name: ${name}`);
    if (!fs.existsSync(file)) return false;
    const before = fs.readFileSync(file, 'utf8');
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    const lines = before.split(/\r?\n/);
    if (before.endsWith('\n')) lines.pop();
    const re = assignmentRe(name);
    const out = lines.filter(line => !re.test(line));
    if (out.length === lines.length) return false;
    writeLines(file, out, eol);
    return true;
}

function writeLines(file, lines, eol) {
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, lines.join(eol) + eol, 'utf8');
    fs.renameSync(tmp, file);
}
