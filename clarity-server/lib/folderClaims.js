// clarity-server/lib/folderClaims.js
//
// ONE LIVE AGENT SESSION PER PROJECT FOLDER PER MACHINE (Brett, 2026-12-01).
// The test and dev servers share production's project list, so every server on
// the machine can start an agent in the same folder. Two agents in one folder
// edit the same files and talk over each other's conversation.
//
// So before ANY session starts - any agent, fresh, resume, the restore after a
// restart, a session-control restart - this server CLAIMS the folder, and does
// not start when another server holds it. A claim is one file:
//   <PROJECTS_ROOT>\.clarity\sessions\<sha256 of the folder>.json
// holding who runs it there (port, role, name, process, project). Created
// whole and exclusively (lib/machineLock.js), so two servers cannot both win.
// Beside projects.json, not in the project folder: a lock file there would
// show in the project's own git status.
//
// RELEASED when the session truly ends - a stop, a finish, the agent exiting,
// the server shutting down - from the one place each session manager ends its
// sessions. A server that crashed released nothing: its claims name a process
// that is gone, and the next server to want the folder clears them. Never by age.
//
// THIS SERVER holding the folder is not a refusal here: the same server already
// joins a page to its running session (the twin guards), and a Restart starts
// the new session before the old one is gone. The claim is per folder; it
// holds a set of this server's sessions, and goes when the last one ends.
//
// SEEN BEFORE ANYONE TRIES (rc20): every server watches the claims folder
// (fs.watch - an event, never a poll) and tells its pages when another server
// takes or frees a folder, so the rail shows "In use on production, port 3001"
// and the page says "<Project> is free now. You can start it here." when it
// ends. A claim whose process is gone (a crash) is not in use: it is not
// shown, and the next server to want the folder clears it.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createExclusive, readHolder, pidAlive, removeStale, removeOwn, sharedStateDir } from './machineLock.js';
import { normalizeWorkingDir } from './siblingGuard.js';
import { alreadyRunningMessage, inUseElsewhereError } from '../../shared/config/folderInUse.js';

let config = null;           // { dir, port, role, server_name, nameOf } - null: claims are off
const held = new Map();      // claim file -> { nonce, sessions: Set }
const fileOf = new Map();    // session id -> claim file

export { alreadyRunningMessage };

/**
 * Point the claims at <root>\.clarity\sessions (root null: claims are off - a
 * test or temporary run, which shares nothing).
 * @param {{ root: string|null, port: number, role: string, server_name?: string, nameOf?: Function }} o
 *   nameOf({ project_id, workingDir }) - the project's name, for the claim
 */
export function initFolderClaims({ root, port, role, server_name = null, nameOf = ({ project_id }) => project_id }) {
    releaseAllFolders();
    config = root ? { dir: path.join(sharedStateDir(root), 'sessions'), port, role, server_name, nameOf } : null;
}

const claimFile = (workingDir) =>
    path.join(config.dir, `${crypto.createHash('sha256').update(normalizeWorkingDir(workingDir)).digest('hex')}.json`);

/**
 * Claims workingDir for session_id before the session starts. Throws, with the
 * sentence a page shows, when another live Clarity server holds it.
 */
export function claimFolder(workingDir, { session_id, project_id = null }) {
    if (!config || !workingDir || !session_id) return;
    const file = claimFile(workingDir);
    const mine = held.get(file);
    if (mine) { mine.sessions.add(session_id); fileOf.set(session_id, file); return; }
    const record = {
        folder: normalizeWorkingDir(workingDir),
        project: config.nameOf({ project_id, workingDir }) || project_id,
        port: config.port,
        role: config.role,
        server_name: config.server_name,
        pid: process.pid,
        nonce: crypto.randomUUID(),
        claimed_at: new Date().toISOString()
    };
    for (;;) {
        let created;
        try { created = createExclusive(file, record); } catch (e) {
            throw new Error(`Not started: could not claim ${record.project}'s folder for this server (${e.message})`);
        }
        if (created) break;
        const holder = readHolder(file);
        if (!holder) continue;                                           // released just now
        if (holder.pid === process.pid) { record.nonce = holder.nonce; break; }   // this process's own, from an earlier init
        if (!pidAlive(holder.pid)) {
            console.log(`[CLAIMS] ${holder.project || record.project} was held by a Clarity server that is gone (port ${holder.port}, process ${holder.pid}) - cleared`);
            removeStale(file, holder);
            continue;
        }
        console.log(`[CLAIMS] Not starting ${record.project}: Clarity ${holder.role} on port ${holder.port} (process ${holder.pid}) runs ${record.folder}`);
        throw inUseElsewhereError(whoHolds({ ...holder, project: holder.project || record.project }));
    }
    held.set(file, { nonce: record.nonce, sessions: new Set([session_id]) });
    fileOf.set(session_id, file);
}

/** session_id ended (or never started): the folder is free once none of this server's sessions run there. */
export function releaseFolder(session_id) {
    const file = fileOf.get(session_id);
    if (!file) return;
    fileOf.delete(session_id);
    const claim = held.get(file);
    claim.sessions.delete(session_id);
    if (claim.sessions.size) return;
    held.delete(file);
    try { removeOwn(file, claim.nonce); } catch (e) { console.warn(`[CLAIMS] Could not release ${file} (${e.message})`); }
}

/** Every claim this server holds goes (shutdown, process exit). */
export function releaseAllFolders() {
    for (const session_id of [...fileOf.keys()]) releaseFolder(session_id);
}

const whoHolds = (h) => ({ project: h.project, role: h.role, port: h.port, server_name: h.server_name || null });
const heldByAnother = (h) => !!h && h.pid !== process.pid && pidAlive(h.pid);

/** The live Clarity server, not this one, that runs workingDir: { project, role, port, server_name }, or null. */
export function heldElsewhere(workingDir) {
    if (!config || !workingDir) return null;
    const holder = readHolder(claimFile(workingDir));
    return heldByAnother(holder) ? whoHolds(holder) : null;
}

/** Every claim another live Clarity server holds: Map(normalised folder -> fn(holder)). */
function claimsElsewhere(fn) {
    const out = new Map();
    if (!config) return out;
    let names = [];
    try { names = fs.readdirSync(config.dir); } catch { return out; }
    for (const name of names) {
        if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
        const holder = readHolder(path.join(config.dir, name));
        if (holder?.folder && heldByAnother(holder)) out.set(holder.folder, fn(holder));
    }
    return out;
}

/** Every folder another live Clarity server runs: Map(normalised folder -> { project, role, port, server_name }). */
export const foldersElsewhere = () => claimsElsewhere(whoHolds);

/**
 * Calls onChange([{ folder, before, after }]) each time another server takes
 * (before null) or frees (after null) a folder. Watches the claims folder - an
 * event for each file made or removed there. Returns a function that stops it.
 * before/after carry the claim's id too: every server on the machine sees the
 * same claim go, so a page hearing two of them says it is free once.
 */
export function watchFoldersElsewhere(onChange) {
    if (!config) return () => {};
    fs.mkdirSync(config.dir, { recursive: true });
    const withClaim = (h) => ({ ...whoHolds(h), claim: h.nonce });
    let known = claimsElsewhere(withClaim);
    const look = () => {
        const now = claimsElsewhere(withClaim);
        const changes = [];
        for (const folder of new Set([...known.keys(), ...now.keys()])) {
            const before = known.get(folder) || null, after = now.get(folder) || null;
            if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ folder, before, after });
        }
        known = now;
        if (changes.length) onChange(changes);
    };
    const watcher = fs.watch(config.dir, look);
    watcher.on('error', (e) => console.warn(`[CLAIMS] Stopped watching ${config.dir} (${e.message}): pages learn of other servers' sessions when they start one`));
    return () => watcher.close();
}
