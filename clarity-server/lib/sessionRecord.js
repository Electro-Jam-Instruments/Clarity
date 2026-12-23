// clarity-server/lib/sessionRecord.js
//
// WHAT WAS RUNNING, so it can run again after a restart.
//
// One small file per server port in the account's private folder
// (%USERPROFILE%\.clarity-server\running-sessions-<port>.json), outside the
// install so an update's version switch cannot lose it. It holds one entry per
// PROJECT with a running session: which agent and which folder. Not the model
// or effort: a restored session starts on the project's saved ones
// (projects.json), as any start does (2026-10-29).
// No conversation id - the normal resume start reopens the project's latest
// conversation by itself. Every agent's session is recorded under the key its
// client sent, "<server_id>:<project_id>".
//
// Written as sessions start and end, not only at shutdown, so a crash leaves it
// right. During a shutdown it is FROZEN: the sessions being stopped must not
// erase the very record of what was running. On the next start the server reads
// the record and resumes each entry - and the entries STAY in it until their
// session is back or could not come back (2026-11-30: the record was emptied at
// startup and the resume waited seconds for the agents' model lists; a restart
// in that gap froze the empty record, and both sessions were lost for good).
// When a session ends while the server is running (a person stopped it, it
// finished, or it stopped when quiet) its entry stays, marked ended, so a
// message to it starts the project again with its conversation (#108). An
// entry leaves the record when its project is removed or deleted; an archived
// project keeps it, so it can come back.
//
// What a resumed session shows comes from the agent's own conversation
// (session/load; Claude Code's transcript), not from a copy kept here.

import fs from 'fs';
import path from 'path';

let filePath = null;
let frozen = false;
const entries = new Map();   // project_id -> { project_id, agent, workingDir, sessionId }
const working = new Set();   // session ids mid-turn now (memory only: a restart ends every turn)
const waking = new Set();    // project keys read at startup, not back yet (memory only)

function persist() {
    if (!filePath) return;
    try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const tmp = `${filePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ sessions: [...entries.values()] }, null, 2), 'utf8');
        fs.renameSync(tmp, filePath);
    } catch (e) {
        console.warn(`[RESTORE] Could not save the running-sessions record (${e.message})`);
    }
}

/** Point the record at its file (null = keep nothing: tests, temporary runs). */
export function initSessionRecord({ file = null } = {}) {
    filePath = file;
    frozen = false;
    entries.clear();
    waking.clear();
}

/**
 * The sessions recorded by the PREVIOUS run. They stay recorded until each is
 * resumed - its new session then takes its place - or could not be. Called once
 * at startup, before any session starts.
 */
export function takeRecordedSessions() {
    let previous = [];
    if (filePath && fs.existsSync(filePath)) {
        try {
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            previous = (data.sessions || []).filter(e => e && e.project_id && e.agent);
        } catch (e) {
            console.warn(`[RESTORE] Could not read ${filePath} (${e.message}); nothing to restore`);
        }
    }
    entries.clear();
    waking.clear();
    for (const e of previous) {
        entries.set(e.project_id, { ...e });
        if (!e.ended) waking.add(e.project_id);   // its old session id names no session until it is back
    }
    persist();
    // A STOPPED session is kept (#108), not resumed: a message to it starts it again.
    return previous.filter(e => !e.ended);
}

/** A session started: remember its project (one per project - the newest wins). */
export function recordSessionStarted({ project_id, agent, working_dir: workingDir = null, session_id: sessionId = null, acp_session_id: conversationId = null, memory = null }) {
    if (frozen || !project_id || !agent) return;
    entries.set(project_id, { project_id, agent, workingDir, sessionId, conversationId, memory });
    waking.delete(project_id);
    persist();
}

/** A turn started or ended ({ session_id, working }), from each agent. */
export function recordSessionWorking({ session_id: sessionId, working: isWorking }) {
    if (!sessionId) return;
    if (isWorking) working.add(sessionId); else working.delete(sessionId);
}

/**
 * A session ended: kept, marked ended, so a message sent to it later starts
 * its project again with its conversation (#108) - unless the project has
 * moved on to a newer one.
 */
export function recordSessionEnded({ project_id = null, session_id: sessionId = null }) {
    if (sessionId) working.delete(sessionId);
    if (frozen) return;
    if (!sessionId && project_id) waking.delete(project_id);
    for (const [key, e] of entries) {
        if (e.ended) continue;
        if ((sessionId && e.sessionId === sessionId) || (!sessionId && key === project_id)) {
            entries.set(key, { ...e, ended: true });
            persist();
            return;
        }
    }
}

/**
 * The stopped session with this id, its project's newest, or null:
 * { project_id, agent, workingDir, sessionId }. A session from before a restart
 * that is not back yet counts as stopped: a message to it starts it (or waits
 * for the start already under way).
 */
export function stoppedSession(sessionId) {
    for (const [key, e] of entries) if ((e.ended || waking.has(key)) && e.sessionId === sessionId) return e;
    return null;
}

/** A project was removed or deleted: its stopped session is forgotten. Takes the plain project id. */
export function forgetProjectSessions(projectId) {
    let changed = false;
    for (const [key, e] of entries) {
        if (e.ended && key.slice(key.indexOf(':') + 1) === projectId) { entries.delete(key); changed = true; }
    }
    if (changed) persist();
}

/**
 * The projects with a session running now, by this server's own project_id
 * (2026-10-30), from the "serverId:projectId" keys. GET /api/projects carries it
 * so a page can lay its rail out once - running sessions at the top - instead
 * of moving each up as it learns it is running.
 */
export function runningProjectIds() {
    return projectIdsOf([...entries].filter(([, e]) => !e.ended).map(([key]) => key));
}

/** The projects whose running session is mid-turn now, named as runningProjectIds names them. */
export function workingProjectIds() {
    return projectIdsOf([...entries].filter(([, e]) => working.has(e.sessionId)).map(([key]) => key));
}

/**
 * Each running project's session, by this server's own project_id: its id, the
 * agent's own conversation id, and whether that conversation came back
 * ('resumed' or 'fresh', #107).
 */
export function runningSessions() {
    const out = new Map();
    for (const [key, e] of entries) {
        if (e.ended || waking.has(key)) continue;   // a session from before a restart is not running until it is back
        out.set(key.slice(key.indexOf(':') + 1), { session_id: e.sessionId || null, conversation_id: e.conversationId || null, memory: e.memory || null });
    }
    return out;
}

function projectIdsOf(keys) {
    const ids = new Set();
    for (const key of keys) ids.add(key.slice(key.indexOf(':') + 1));
    return ids;
}

/** Shutting down: stop recording, so stopping the sessions keeps them in the record. */
export function freezeSessionRecord() {
    frozen = true;
}

/**
 * Resume each recorded session the way a client's Resume would - one at a
 * time, since each start spawns an agent CLI - then tell every client once.
 * A session that cannot come back is named in the message, not retried.
 * @param {Array} entries - from takeRecordedSessions()
 * @param {{ resume: Function, nameOf: Function, broadcast: Function }} deps
 *   resume(entry) -> Promise<{ sessionId, alreadyRunning? }>
 */
export async function resumeRecordedSessions(entries, { resume, nameOf, broadcast }) {
    if (!entries.length) return null;
    console.log(`[RESTORE] Resuming ${entries.length} session(s) that were running before the restart`);
    const restored = [];
    const failed = [];
    for (const e of entries) {
        const name = nameOf(e);
        try {
            const r = await resume(e);
            restored.push({ project_id: e.project_id, agent: e.agent, name, session_id: r.session_id });
            console.log(`[RESTORE] ${name} (${e.agent}) resumed as ${r.session_id}${r.already_running ? ' - a client had already resumed it' : ''}`);
        } catch (err) {
            recordSessionEnded({ project_id: e.project_id });   // not back: marked ended, so a later message tries again
            failed.push({ project_id: e.project_id, agent: e.agent, name, error: err.message });
            console.warn(`[RESTORE] ${name} (${e.agent}) could not be resumed: ${err.message}`);
        }
    }
    const result = { restored, failed };
    broadcast(result);
    return result;
}

/** Tests only. */
export function __sessionRecordForTests() { return { filePath, frozen, entries: [...entries.values()] }; }
