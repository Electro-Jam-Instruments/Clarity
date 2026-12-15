// clarity-server/lib/machineLock.js
//
// WHAT EVERY CLARITY SERVER ON THIS MACHINE SHARES, KEPT SAFE (Brett, 2026-12-01).
// The test and dev servers (3009, 3008) read and write production's project list
// - <PROJECTS_ROOT>\projects.json - so they can run live projects for live
// testing. Two servers saving it at once must never lose a change, and two
// servers must never run an agent in the same folder (lib/folderClaims.js).
//
// WHERE: <PROJECTS_ROOT>\.clarity\, beside projects.json. Every server that
// shares the list can already write that folder - it writes projects.json -
// so every server can also clear what a crashed one left there.
// %ProgramData% would not do: a file one account makes there, another account
// may not delete, and production runs as a service account while a dev server
// may run as the person.
//
// HOW A FILE IS HELD: created whole or not at all. The record is written to a
// private temporary file and hard-linked into place; the link fails if the name
// is taken, so the create is exclusive and a reader never sees half a record.
// Each record names its holder's process. A record whose process is gone was
// left by a server that died (a crash, a kill) and is cleared - judged by the
// process, never by age.
//
// WAITING for the projects.json lock is an event, not a poll: the waiter
// watches the folder and tries again when the lock file goes. The lock is held
// only for one read-modify-write of the file.

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';

/** <PROJECTS_ROOT>\.clarity - the folder the servers sharing a project list share. */
export const sharedStateDir = (root) => path.join(root, '.clarity');

/** Is this process running? (EPERM: it is, under another account.) */
export function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

/** The record in a held file: an object, {} when unreadable, null when there is no file. */
export function readHolder(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return e.code === 'ENOENT' ? null : {}; }
}

/** Creates file holding record, only if no file has that name. True when this call created it. */
export function createExclusive(file, record) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
    try {
        fs.linkSync(tmp, file);
        return true;
    } catch (e) {
        if (e.code === 'EEXIST') return false;
        throw e;
    } finally {
        fs.rmSync(tmp, { force: true });
    }
}

/**
 * Clears a file left by a holder that is gone - only if it still holds that same
 * record (its nonce): it is moved aside first, so a server that took the name in
 * the meantime keeps it.
 */
export function removeStale(file, holder) {
    const aside = `${file}.${process.pid}.${randomUUID()}.stale`;
    try { fs.renameSync(file, aside); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    try {
        if (readHolder(aside)?.nonce !== holder?.nonce) {
            try { fs.linkSync(aside, file); } catch { /* the name is taken again: that holder keeps it */ }
        }
    } finally {
        fs.rmSync(aside, { force: true });
    }
}

/** Removes file if this process holds it under nonce. */
export function removeOwn(file, nonce) {
    if (readHolder(file)?.nonce === nonce) fs.rmSync(file, { force: true });
}

/** Resolves when file is gone (now or later). */
function whenGone(file) {
    return new Promise((resolve) => {
        const name = path.basename(file);
        let watcher = null;
        const done = () => { watcher?.close(); resolve(); };
        try {
            watcher = fs.watch(path.dirname(file), (event, changed) => { if (!changed || changed === name) done(); });
            watcher.on('error', done);
        } catch { return done(); }
        if (!fs.existsSync(file)) done();   // gone before the watch began
    });
}

/**
 * Runs fn holding the machine-wide lock on <root>\projects.json. Every server
 * that changes the file goes through here, and fn reads the file itself, inside
 * the lock, so it changes what is on disk now - never a copy another server
 * has since replaced.
 */
export async function withProjectsFileLock(root, fn) {
    const file = path.join(sharedStateDir(root), 'projects.json.lock');
    const record = { pid: process.pid, nonce: randomUUID() };
    for (;;) {
        if (createExclusive(file, record)) break;
        const holder = readHolder(file);
        if (!holder) continue;                                   // released just now
        if (!pidAlive(holder.pid)) { removeStale(file, holder); continue; }
        await whenGone(file);
    }
    try {
        return await fn();
    } finally {
        removeOwn(file, record.nonce);
    }
}

/** Writes file whole: a temporary file beside it, then renamed over it. */
export function writeFileAtomic(file, text) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
}
