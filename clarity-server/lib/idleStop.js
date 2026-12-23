/**
 * STOP WHEN IDLE (#108): a quiet session stops by itself. It is simply
 * stopped, as any other: a message sent to a stopped session starts it again
 * with its conversation (lib/socket/unified-handlers.js).
 *
 * One timer per session, started when its turn ends with no sub-agent running
 * (the provider's own 'session-working' and 'session-tasks' events), cleared
 * when a turn starts, a sub-agent starts or the session ends. No polling.
 *
 * When the timer fires, the session's background commands are read once
 * (lib/activity.js). A command still running holds the stop off for one more
 * period; nothing else is checked again.
 *
 * The time is the project's stop_after_idle_minutes, else the server's
 * CLARITY_STOP_AFTER_IDLE_MINUTES; neither set (or 0) means never.
 */

const timers = new Map();   // session id -> timeout
const quiet = new Map();    // session id -> { working, agents }

let opts = null;

/**
 * How long a project's session may be quiet before it stops, in ms, or null
 * for never. The session key is "serverId:projectId"; the project's own
 * stop_after_idle_minutes wins, else the server default. 0 means never.
 */
export function idleMsFor(projectStore, key, serverDefaultMinutes) {
    const p = projectStore[String(key).slice(String(key).indexOf(':') + 1)];
    const own = p?.stop_after_idle_minutes;
    const minutes = typeof own === 'number' && own >= 0 ? own : serverDefaultMinutes;
    return minutes > 0 ? minutes * 60000 : null;
}

/**
 * @param {object} o
 * @param {Object<string, object>} o.providers - session type -> provider
 * @param {(projectKey: string) => number|null} o.idleMs - ms of quiet before it stops, or null for never
 * @param {(projectKey: string) => Promise<boolean>} o.hasBackgroundCommand
 */
export function initIdleStop({ providers, idleMs, hasBackgroundCommand }) {
    clearIdleStop();
    opts = { idleMs, hasBackgroundCommand };
    for (const provider of Object.values(providers || {})) watch(provider);
}

/** Clear every timer (shutdown, tests). */
export function clearIdleStop() {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    quiet.clear();
}

function watch(provider) {
    provider.on('session-started', ({ session_id: id, project_id: project }) => {
        quiet.set(id, { working: false, agents: 0 });
        arm(provider, id, project);
    });
    provider.on('session-working', ({ session_id: id, project_id: project, working }) => {
        const q = quiet.get(id) || { working: false, agents: 0 };
        q.working = !!working;
        quiet.set(id, q);
        if (q.working) disarm(id); else arm(provider, id, project);
    });
    provider.on('session-tasks', ({ session_id: id, project_id: project, agents }) => {
        const q = quiet.get(id) || { working: false, agents: 0 };
        q.agents = agents || 0;
        quiet.set(id, q);
        if (q.agents) disarm(id); else arm(provider, id, project);
    });
    provider.on('session-ended', ({ session_id: id }) => {
        disarm(id);
        quiet.delete(id);
    });
}

function disarm(id) {
    clearTimeout(timers.get(id));
    timers.delete(id);
}

function arm(provider, id, project) {
    disarm(id);
    const q = quiet.get(id);
    if (!opts || !project || !q || q.working || q.agents) return;
    const ms = opts.idleMs(project);
    if (!ms) return;
    log('timer', { session_id: id, project_id: project, idle_ms: ms });
    const t = setTimeout(async () => {
        timers.delete(id);
        if (!provider.sessions?.has?.(id)) return;
        const busy = await opts.hasBackgroundCommand(project).catch(() => true);
        const now = quiet.get(id);
        if (!now || now.working || now.agents || timers.has(id)) return;   // woke meanwhile
        if (busy) { log('held: a command is still running', { session_id: id }); arm(provider, id, project); return; }
        log('stopping', { session_id: id, project_id: project });
        provider.stopSession(id, { reason: 'idle' });
    }, ms);
    t.unref?.();
    timers.set(id, t);
}

function log(what, data) {
    console.log(`[IDLE-STOP] ${what} ${JSON.stringify(data)}`);
}
