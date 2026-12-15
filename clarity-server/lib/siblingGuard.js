// clarity-server/lib/siblingGuard.js
//
// THE TRANSITION RULE (delete this file's guard once every server claims folders).
// A server that says folder_claims on /health claims each folder it runs,
// machine-wide (lib/folderClaims.js), and every server checks those claims
// before it starts. Decided by that capability, never by version: 0.8.21 and
// the 0.8.22 release candidates claim nothing, so they are still asked, as below.
//
// ONE CONVERSATION, ONE SERVER (Brett, 2026-11-17). A dev server runs next to
// the prod one on the same machine, on other ports but over the SAME project
// folders. Each server knows only its own processes, so a session running on
// prod looks idle on dev - and a Resume there put a second agent on the same
// conversation and folder.
//
// So before a NON-PROD server starts or resumes ANY agent session it asks every
// other Clarity server on this machine whether that folder is running there,
// and refuses the start if it is. PRODUCTION NEVER ASKS (code review,
// 2026-11-18): a hung dev or test instance named in a service definition made
// prod refuse every start, even the restore after a restart. Prod is the one
// the others defer to, so it is never blocked. Asked again on every start: no cache that
// could go stale, no timer. It only ever refuses here - it never stops,
// signals or touches the other server's session.
//
// WHO IS ASKED: this machine's instances (lib/instances.js), less this server,
// and the machine's front door on 3001 if that list does not name it. A server
// started from a repo or a rehearsal folder has no service definitions to read,
// so its list is only itself - but prod is the server it most needs to ask.
//
// ASKED WITH NO KEY: each port is first asked GET /health. Only one that says
// service: 'clarity-server' is then asked GET /api/projects (0.8.21 and later
// both report projects[].running and working_dir) - never whatever else
// happens to listen on 3001. A locked sibling refuses it: there is no key
// between servers, so the start is refused with that reason.
// Nothing listening, or something that is not Clarity, is an
// answer too: no Clarity server there, nothing running. Anything else - a
// refusal, no answer, an error, a reply without projects - is NOT, and the
// start is refused with the reason rather than guessed at.
//
// ASK_TIMEOUT_MS bounds ONE local request on a dev server, so a hung sibling
// gives a refusal with a reason instead of a start that never answers. It is
// not a retry or a state timer; nothing waits on it but that one request.

import path from 'path';
import { listInstances } from './instances.js';
import { WIRE_VERSION } from '../../shared/config/wireVersion.js';
import { inUseElsewhereError } from '../../shared/config/folderInUse.js';

const ASK_TIMEOUT_MS = 4000;
const FRONT_DOOR_PORT = 3001;

/** A folder, written one way: resolved, one kind of slash, no trailing one, case-folded on Windows. */
export function normalizeWorkingDir(dir, platform = process.platform) {
    if (!dir) return null;
    const p = platform === 'win32' ? path.win32 : path.posix;
    const resolved = p.resolve(String(dir)).replace(/[\\/]+$/, '') || p.sep;
    return platform === 'win32' ? resolved.replace(/\//g, '\\').toLowerCase() : resolved;
}

/** The other servers on this machine to ask. */
export function siblingInstances(instances = listInstances()) {
    const self = instances.find(i => i.self);
    if (!self) return [];
    const others = instances.filter(i => !i.self);
    if (self.port !== FRONT_DOOR_PORT && !others.some(i => i.port === FRONT_DOOR_PORT)) {
        others.push({ name: 'main', port: FRONT_DOOR_PORT, label: null });
    }
    return others;
}

/** What one sibling says: { projects, role, port } or { error }. */
async function askSibling(instance, { fetchFn, timeoutMs }) {
    const where = `localhost:${instance.port}`;
    const url = `http://127.0.0.1:${instance.port}/api/projects`;
    const health = await healthAt(instance.port, { fetchFn, timeoutMs });
    if (health.state === 'none' || health.state === 'other') return { projects: [], server: where };
    if (health.state === 'clarity' && health.health.folder_claims === true) return { projects: [], server: where };   // it claims its folders
    if (health.state === 'unknown') return { error: `${where} did not answer (${health.error})` };
    try {
        const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
        let data = null;
        try { data = await res.json(); } catch { /* not JSON: said below */ }
        if (res.status === 401 || res.status === 403) {
            return { error: `${where} refused a request without a key (${res.status})` };
        }
        if (res.status !== 200 || !Array.isArray(data?.projects)) {
            return { error: `${where} did not list its projects (HTTP ${res.status})` };
        }
        // Who it is, as the refusal says it: its role from /health (a server that never said is production).
        return { projects: data.projects, role: health.health.role || instance.role || 'prod', port: instance.port };
    } catch (e) {
        return { error: `${where} did not answer (${e?.name === 'TimeoutError' ? `no reply in ${timeoutMs / 1000}s` : e?.message || 'unknown error'})` };
    }
}

/**
 * Throws if this folder's session is running on another server on this
 * machine, or if any of them cannot say. The message is what the user hears.
 * @param {string} workingDir
 * @param {object} [o]  injectable for tests
 */
export async function assertNotRunningOnSibling(workingDir, {
    instances = listInstances(), fetchFn = (...a) => fetch(...a),
    platform = process.platform, timeoutMs = ASK_TIMEOUT_MS
} = {}) {
    if (instances.find(i => i.self)?.role === 'prod') return;   // production never asks
    const siblings = siblingInstances(instances);
    if (!siblings.length) return;
    const target = normalizeWorkingDir(workingDir, platform);
    const answers = await Promise.all(siblings.map(i => askSibling(i, { fetchFn, timeoutMs })));
    for (const a of answers) {
        const running = a.projects?.find(p => p.running && normalizeWorkingDir(p.working_dir, platform) === target);
        if (running) {
            const project = running.name || running.project_id || path.win32.basename(String(running.working_dir));
            console.log(`[CLAIMS] ${project} is in use on Clarity ${a.role} on port ${a.port}: it runs ${target} (asked - it claims no folders)`);
            throw inUseElsewhereError({ project, role: a.role, port: a.port, server_name: null });
        }
    }
    const unknown = answers.filter(a => a.error).map(a => a.error);
    if (unknown.length) {
        throw new Error(`Not started: could not check whether it is running on another Clarity server on this machine - ${unknown.join('; ')}`);
    }
}

/**
 * What answers GET /health on a port, asked WITHOUT a key (it answers anyone):
 * { state: 'none' } nothing listening, { state: 'clarity', health } a Clarity
 * server, { state: 'other' } something else, { state: 'unknown', error }.
 */
export async function healthAt(port, { fetchFn = (...a) => fetch(...a), timeoutMs = ASK_TIMEOUT_MS } = {}) {
    try {
        const res = await fetchFn(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) });
        let data = null;
        try { data = await res.json(); } catch { /* not JSON: not Clarity */ }
        return data?.service === 'clarity-server' ? { state: 'clarity', health: data } : { state: 'other' };
    } catch (e) {
        const code = e?.cause?.code || e?.code;
        if (code === 'ECONNREFUSED') return { state: 'none' };
        return { state: 'unknown', error: e?.name === 'TimeoutError' ? `no reply in ${timeoutMs / 1000}s` : e?.message || 'unknown error' };
    }
}

/**
 * Why a Clarity server of an OLDER wire is (or may be) running on this machine,
 * or null when none is. Old servers report no wire_version. One that cannot be
 * asked might be old, so it counts: the cost is only that the shared files keep
 * their old names one run longer (lib/configNames.js).
 */
export async function olderSiblingRunning(siblings, o = {}) {
    const answers = await Promise.all(siblings.map(async i => ({ i, a: await healthAt(i.port, o) })));
    for (const { i, a } of answers) {
        if (a.state === 'unknown') return `could not ask localhost:${i.port} (${a.error})`;
        if (a.state === 'clarity' && !(a.health.wire_version >= WIRE_VERSION)) {
            return `an older Clarity server (${a.health.version || 'unknown version'}) is running on localhost:${i.port}`;
        }
    }
    return null;
}
