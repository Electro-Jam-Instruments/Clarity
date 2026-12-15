// clarity-server/tests/lib/siblingGuard.test.js
//
// Before a start, this server asks the other Clarity servers on its machine
// whether the folder is running there - and refuses if it is, or if one cannot
// say. Fake siblings: no network.

import { describe, it, expect } from '@jest/globals';
import { assertNotRunningOnSibling, siblingInstances, normalizeWorkingDir } from '../../lib/siblingGuard.js';

const DIR = 'C:\\Projects\\crash-lab';
const self = { name: null, port: 3002, https_port: 3402, role: 'dev', self: true };
const prod = { name: 'main', port: 3001, https_port: 3401, self: false };

const answer = (status, body) => Promise.resolve({ status, json: () => Promise.resolve(body) });
const projects = (list, server_name = 'workstation') => answer(200, { success: true, server_name, projects: list });

const CLARITY_HEALTH = { status: 'ok', service: 'clarity-server', version: '0.8.21-beta' };
/** The one sentence (shared/config/folderInUse.js), naming the project, the server's role and its port. */
const RUN = (project = 'crash-lab', role = 'production', port = 3001) =>
    `${project} is already running on Clarity ${role}, port ${port}. Stop it there first, or use it there.`;

/**
 * A fetch that answers each port's /api/projects as told, recording what was
 * asked. A port with a reply is a Clarity server on /health unless `health`
 * says otherwise for it.
 */
function fakeFetch(byPort, health = {}) {
    const calls = [];
    const fn = (url, opts) => {
        const { port: p, pathname } = new URL(url);
        const port = Number(p);
        calls.push({ url, path: pathname, auth: opts?.headers?.Authorization || null });
        const reply = byPort[port];
        if (!reply) return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
        if (pathname === '/health') return health[port] ? health[port]() : answer(200, CLARITY_HEALTH);
        return reply();
    };
    fn.calls = calls;
    return fn;
}

const guard = (fetchFn, o = {}) => assertNotRunningOnSibling(DIR, { instances: [self, prod], fetchFn, platform: 'win32', timeoutMs: 50, ...o });

describe('the sibling-run guard', () => {
    it('refuses a folder running on a sibling, naming where it runs', async () => {
        const f = fakeFetch({ 3001: () => projects([{ project_id: 'crash-lab', working_dir: DIR, running: true }]) });
        await expect(guard(f)).rejects.toThrow(RUN());
    });

    it('allows a folder the sibling has but is not running', async () => {
        const f = fakeFetch({ 3001: () => projects([{ project_id: 'crash-lab', working_dir: DIR, running: false },
            { project_id: 'other', working_dir: 'C:\\Projects\\other', running: true }]) });
        await expect(guard(f)).resolves.toBeUndefined();
    });

    it('refuses with a reason when a sibling does not answer', async () => {
        const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        await expect(guard(hang)).rejects.toThrow(/could not check.*localhost:3001 did not answer \(no reply in 0.05s\)/);
    });

    it('refuses with a reason when a locked sibling refuses a request without a key', async () => {
        const f = fakeFetch({ 3001: () => answer(401, { error: 'Unauthorized: missing or invalid key' }) });
        await expect(guard(f)).rejects.toThrow(/localhost:3001 refused a request without a key \(401\)/);
        expect(f.calls.map(c => [c.path, c.auth])).toEqual([['/health', null], ['/api/projects', null]]);
    });

    it('matches the folder across a difference of case and slashes on Windows', async () => {
        const f = fakeFetch({ 3001: () => projects([{ working_dir: 'c:/PROJECTS/Crash-Lab/', running: true }]) });
        await expect(guard(f)).rejects.toThrow(RUN('Crash-Lab'));   // a project with no name or id: its folder's
        expect(normalizeWorkingDir('C:\\A\\b', 'linux')).not.toBe(normalizeWorkingDir('C:\\a\\B', 'linux'));
    });

    it('takes nothing listening as nothing running there', async () => {
        await expect(guard(fakeFetch({}))).resolves.toBeUndefined();
    });

    it('asks every sibling but never itself, and the front door when the list leaves it out', async () => {
        const test = { name: 'test', port: 3005, https_port: 3405, role: 'test', self: false };
        const f = fakeFetch({ 3001: () => projects([]), 3005: () => projects([{ working_dir: DIR, running: true }], 'workstation-3005') });
        await expect(guard(f, { instances: [self, test] })).rejects.toThrow(RUN('crash-lab', 'test', 3005));
        expect([...new Set(f.calls.map(c => new URL(c.url).port))].sort()).toEqual(['3001', '3005']);
        expect(siblingInstances([{ ...prod, self: true }])).toEqual([]);
    });

    it('asks again on every start', async () => {
        let running = false;
        const f = fakeFetch({ 3001: () => projects([{ working_dir: DIR, running }]) });
        await expect(guard(f)).resolves.toBeUndefined();
        running = true;
        await expect(guard(f)).rejects.toThrow(RUN());
        expect(f.calls.filter(c => c.path === '/api/projects')).toHaveLength(2);
    });

    it('production never asks, so a hung sibling can never block it', async () => {
        const hang = jestFn();
        await expect(guard(hang, { instances: [{ ...prod, role: 'prod', self: true }, { ...self, self: false }] })).resolves.toBeUndefined();
        expect(hang.calls).toHaveLength(0);
    });

    it('something that is not Clarity on 3001 is no sibling: allowed, and it is never sent the key', async () => {
        const f = fakeFetch({ 3001: () => projects([{ working_dir: DIR, running: true }]) },
            { 3001: () => answer(200, { hello: 'some other app' }) });
        await expect(guard(f)).resolves.toBeUndefined();
        expect(f.calls.map(c => [c.path, c.auth])).toEqual([['/health', null]]);
    });

    // there is no key between servers, so a sibling is never sent one, in a set or not.
    it('a Clarity sibling running the folder is refused after its /health says it is Clarity, and is sent no key', async () => {
        const f = fakeFetch({ 3001: () => projects([{ working_dir: DIR, running: true }]) });
        await expect(guard(f)).rejects.toThrow(RUN());
        expect(f.calls.map(c => [c.path, c.auth])).toEqual([['/health', null], ['/api/projects', null]]);
    });

    // The transition rule, by capability not version: a sibling that says
    // folder_claims claims its folders machine-wide (lib/folderClaims.js), so it
    // is not asked here; one that does not - whatever its version - is.
    it('a sibling on 0.8.22-rc9-alpha without folder_claims is asked, and refuses a folder it runs', async () => {
        const f = fakeFetch({ 3001: () => projects([{ working_dir: DIR, running: true }]) },
            { 3001: () => answer(200, { ...CLARITY_HEALTH, version: '0.8.22-rc9-alpha', wire_version: 2 }) });
        await expect(guard(f)).rejects.toThrow(RUN());
        expect(f.calls.map(c => c.path)).toEqual(['/health', '/api/projects']);
    });

    // Laptop, rc19: production (3001, rc9-alpha) and a test server (3009) share
    // one projects folder, and both are named laptop. "Running on laptop;
    // continue it there" said nothing; the one sentence names the Clarity by role
    // and port, and the refusal carries who, so the page keeps the text and says
    // it as a fact.
    it("the refusal names the project, the sibling's role and its port - not its machine name - and says who", async () => {
        const f = fakeFetch({ 3001: () => projects([{ project_id: 'root-session', name: 'Root Session', working_dir: DIR, running: true }], 'laptop') },
            { 3001: () => answer(200, { ...CLARITY_HEALTH, version: '0.8.22-rc9-alpha', wire_version: 2, role: 'prod', server_name: 'laptop' }) });
        const refused = await guard(f, { instances: [{ ...self, port: 3009, role: 'test' }, prod] }).catch(e => e);
        expect(refused.message).toBe('Root Session is already running on Clarity production, port 3001. Stop it there first, or use it there.');
        expect(refused.in_use_elsewhere).toEqual({ project: 'Root Session', role: 'prod', port: 3001, server_name: null });
    });

    it('a sibling that says folder_claims is not asked for its projects', async () => {
        const f = fakeFetch({ 3001: () => projects([{ working_dir: DIR, running: true }]) },
            { 3001: () => answer(200, { ...CLARITY_HEALTH, version: '0.8.22-rc19-alpha', wire_version: 2, folder_claims: true }) });
        await expect(guard(f)).resolves.toBeUndefined();
        expect(f.calls.map(c => c.path)).toEqual(['/health']);
    });
});

/** A fetch that must never be called. */
function jestFn() {
    const fn = (url) => { fn.calls.push(url); return Promise.reject(new Error('asked')); };
    fn.calls = [];
    return fn;
}
