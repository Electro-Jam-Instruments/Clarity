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
// conversation by itself (Claude: the project's own; ACP: the folder's latest).
//
// Written as sessions start and end, not only at shutdown, so a crash leaves it
// right. During a shutdown it is FROZEN: the sessions being stopped must not
// erase the very record of what was running. On the next start the server reads
// the record and resumes each entry - and the entries STAY in it until their
// session is back or could not come back (2026-11-30: the record was emptied at
// startup and the resume waited seconds for the agents' model lists; a restart
// in that gap froze the empty record, and both sessions were lost for good).
// So an entry leaves the record only when its session ends while the server is
// running: a person stopped it, or it finished.
//
// WHAT A CLAUDE SESSION WAS SHOWING (2026-10-24): Claude does not replay a
// conversation it continues, and the server's copy of it lives in memory - so a
// restored session came back with its memory but showed nothing. Each Claude
// session's last events (what a joining client is sent) are saved at the end of
// every turn, one file per project beside the record, and put back into the
// resumed session as its history.

import fs from 'fs';
import path from 'path';
import { HISTORY_LIMIT } from './historyCap.js';

let filePath = null;
let historyDir = null;
let frozen = false;
// As much as a running session keeps (lib/historyCap.js): a restart
// must not cut the history short - it saved only the last 100 of up to 2000.
const MAX_SAVED_EVENTS = HISTORY_LIMIT;
const MAX_SAVED_TEXT = 20000;   // a long tool output is cut in the saved copy only
const entries = new Map();   // project_id -> { project_id, agent, workingDir, sessionId }
const working = new Set();   // session ids mid-turn now (memory only: a restart ends every turn)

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

const historyFile = (project_id) => path.join(historyDir, `${encodeURIComponent(project_id)}.json`);

/** Point the record at its file and history folder (null = keep nothing: tests, temporary runs). */
export function initSessionRecord({ file = null, history = null } = {}) {
    filePath = file;
    historyDir = history;
    frozen = false;
    entries.clear();
}

/**
 * The sessions recorded by the PREVIOUS run. They stay recorded (with their saved
 * history) until each is resumed - its new session then takes its place - or
 * could not be. Called once at startup, before any session starts.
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
    for (const e of previous) entries.set(e.project_id, { ...e });
    // Each one's saved history comes with it and stays on disk; any other is left
    // over from a session that is not coming back.
    if (historyDir && fs.existsSync(historyDir)) {
        for (const e of previous) {
            try {
                const events = JSON.parse(fs.readFileSync(historyFile(e.project_id), 'utf8'));
                if (Array.isArray(events) && events.length) e.history = events;
            } catch { /* none saved */ }
        }
        const kept = new Set(previous.map(e => path.basename(historyFile(e.project_id))));
        for (const f of fs.readdirSync(historyDir)) {
            if (!kept.has(f)) { try { fs.rmSync(path.join(historyDir, f), { force: true }); } catch { /* best effort */ } }
        }
    }
    persist();
    return previous;
}

/** A Claude turn ended: save what its session shows, for a resume after a restart. */
export function recordSessionHistory(project_id, events) {
    if (frozen || !historyDir || !project_id || !Array.isArray(events)) return;
    try {
        fs.mkdirSync(historyDir, { recursive: true });
        const text = JSON.stringify(events.slice(-MAX_SAVED_EVENTS),
            (k, v) => (typeof v === 'string' && v.length > MAX_SAVED_TEXT ? `${v.slice(0, MAX_SAVED_TEXT)} [...]` : v));
        const f = historyFile(project_id);
        const tmp = `${f}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, text, 'utf8');
        fs.renameSync(tmp, f);
    } catch (e) {
        console.warn(`[RESTORE] Could not save the history of ${project_id} (${e.message})`);
    }
}

/** A session started: remember its project (one per project - the newest wins). */
export function recordSessionStarted({ project_id, agent, working_dir: workingDir = null, session_id: sessionId = null }) {
    if (frozen || !project_id || !agent) return;
    entries.set(project_id, { project_id, agent, workingDir, sessionId });
    persist();
}

/** A turn started or ended ({ session_id, working }), from Claude and each ACP agent. */
export function recordSessionWorking({ session_id: sessionId, working: isWorking }) {
    if (!sessionId) return;
    if (isWorking) working.add(sessionId); else working.delete(sessionId);
}

/** A session ended: forget it - unless the project has moved on to a newer one. */
export function recordSessionEnded({ project_id = null, session_id: sessionId = null }) {
    if (sessionId) working.delete(sessionId);
    if (frozen) return;
    for (const [key, e] of entries) {
        if ((sessionId && e.sessionId === sessionId) || (!sessionId && key === project_id)) {
            entries.delete(key);
            persist();
            if (historyDir) { try { fs.rmSync(historyFile(key), { force: true }); } catch { /* best effort */ } }
            return;
        }
    }
}

/**
 * The projects with a session running now, by this server's own project_id
 * (2026-10-30). The ACP families are recorded under the client's
 * "serverId:projectId"; Claude under the plain id. GET /api/projects carries it
 * so a page can lay its rail out once - running sessions at the top - instead
 * of moving each up as it learns it is running.
 */
export function runningProjectIds() {
    return projectIdsOf([...entries.keys()]);
}

/** The projects whose running session is mid-turn now, named as runningProjectIds names them. */
export function workingProjectIds() {
    return projectIdsOf([...entries].filter(([, e]) => working.has(e.sessionId)).map(([key]) => key));
}

function projectIdsOf(keys) {
    const ids = new Set();
    for (const key of keys) {
        const i = key.indexOf(':');
        ids.add(i >= 0 ? key.slice(i + 1) : key);
    }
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
            recordSessionEnded({ project_id: e.project_id });   // not coming back: out of the record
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
