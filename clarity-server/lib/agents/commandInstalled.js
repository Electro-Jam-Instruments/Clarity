// clarity-server/lib/agents/commandInstalled.js
//
// IS THIS PROGRAM THERE TO LAUNCH? (2026-11-12, after a machine without the Gemini CLI
// logged a failed start on every restart and every catalog reload.) Answered the way a
// session's shell would find it: a path is a file that exists; a bare name is looked up on
// PATH as this server has it (where.exe / which). One lookup for everyone who needs to know:
// the agents list, and the model catalog, which must not start a program that is not there.

import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';

// The arguments are fixed names from this server's own code, never from a caller.
const lookup = (name) => new Promise((resolve) => {
    execFile(process.platform === 'win32' ? 'where.exe' : 'which', [name], { windowsHide: true, timeout: 60000 },
        (err, out) => resolve(err ? null : String(out || '')));
});

/** A program the way a session's shell finds it (PATH, as this server has it), or null. */
export async function onPath(name) {
    const lines = ((await lookup(name)) || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    // On Windows prefer the runnable shim (.cmd/.exe) over an extensionless one.
    return lines.find(l => /\.(cmd|exe|bat)$/i.test(l)) || lines[0] || null;
}

/** Can this command be launched here? A path: the file is there. A name: it is on PATH. */
export async function commandInstalled(command) {
    if (!command) return false;
    if (path.isAbsolute(command)) return fs.existsSync(command);
    return Boolean(await onPath(command));
}
