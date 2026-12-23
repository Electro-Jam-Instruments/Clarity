/**
 * SESSIONS COME BACK AFTER A RESTART. What this protects:
 *   - the record holds one entry per project (newest wins), written to disk at
 *     every start and end, so a crash leaves it right;
 *   - an older session ending never erases the project's newer one;
 *   - stopping the server FREEZES the record: the sessions it stops stay in it;
 *   - the next start reads the previous run's sessions, which STAY recorded until
 *     each is back (or cannot come back) - a restart before then keeps them;
 *   - each is resumed through the normal Resume start (resume:true, the same
 *     path for every agent), a session a client already resumed is left alone,
 *     and every client is told once - failures named, not retried.
 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    initSessionRecord, takeRecordedSessions, recordSessionStarted, recordSessionEnded,
    freezeSessionRecord, resumeRecordedSessions, runningSessions, stoppedSession, runningProjectIds, forgetProjectSessions, __sessionRecordForTests
} from '../../lib/sessionRecord.js';
import { setLaunchModelResolver } from '../../lib/socket/launchModel.js';
import { resumeAcpSession } from '../../lib/socket/unified-handlers.js';
import { projectStore } from '../../lib/routes/projects.js';
import { serverIdentity } from '../../lib/serverIdentity.js';

let dir, file;
const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8')).sessions;

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-record-'));
    file = path.join(dir, 'running-sessions-3002.json');
    initSessionRecord({ file });
    // The agent here offers whatever model a project saved (server.js wires the
    // model catalog in; which models an agent offers is its own suite).
    setLaunchModelResolver((sessionType, saved) => saved);
});
afterEach(() => {
    setLaunchModelResolver(null);
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('the record', () => {
    it('a stopped session is kept, marked ended: not running, found for a message to it, not resumed by a restart (#108)', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'codex', session_id: 'x1' });
        recordSessionEnded({ project_id: 'server-a:song-sketch', session_id: 'x1', stop_reason: 'idle' });
        expect([...runningProjectIds()]).toEqual([]);
        expect(stoppedSession('x1')).toMatchObject({ project_id: 'server-a:song-sketch', agent: 'codex' });
        initSessionRecord({ file });   // the next process
        expect(takeRecordedSessions()).toEqual([]);
        expect(stoppedSession('x1')).toMatchObject({ project_id: 'server-a:song-sketch' });
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'codex', session_id: 'x2' });   // started again
        expect(stoppedSession('x1')).toBe(null);
        expect([...runningProjectIds()]).toEqual(['song-sketch']);
    });

    it('names each running session, its conversation and whether its memory came back (#107)', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'codex', session_id: 'x1', acp_session_id: 'conv-1', memory: 'resumed' });
        recordSessionStarted({ project_id: 'server-a:photo-sorter', agent: 'copilot', session_id: 'g1', acp_session_id: 'conv-2', memory: 'fresh' });
        expect(Object.fromEntries(runningSessions())).toEqual({
            'song-sketch': { session_id: 'x1', conversation_id: 'conv-1', memory: 'resumed' },
            'photo-sorter': { session_id: 'g1', conversation_id: 'conv-2', memory: 'fresh' },
        });
        recordSessionEnded({ session_id: 'x1', project_id: 'server-a:song-sketch' });
        expect([...runningSessions().keys()]).toEqual(['photo-sorter']);
    });

    it('is written at every start and end, one entry per project, newest wins', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', working_dir: 'C:/p/song-sketch', session_id: 'c1' });
        recordSessionStarted({ project_id: 'server-a:site', agent: 'codex', working_dir: 'C:/p/site', session_id: 'x1' });
        expect(onDisk().map(e => e.project_id)).toEqual(['server-a:song-sketch', 'server-a:site']);
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', working_dir: 'C:/p/song-sketch', session_id: 'c2' });
        expect(onDisk().filter(e => e.project_id === 'server-a:song-sketch').map(e => e.sessionId)).toEqual(['c2']);
        recordSessionEnded({ session_id: 'x1', project_id: 'server-a:site' });
        expect(onDisk().filter(e => !e.ended).map(e => e.project_id)).toEqual(['server-a:song-sketch']);
    });

    it('an older session ending does not erase the project\'s newer one', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'old' });
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'new' });
        recordSessionEnded({ session_id: 'old', project_id: 'server-a:song-sketch' });
        expect(onDisk().map(e => e.sessionId)).toEqual(['new']);
    });

    it('ignores a start with no project (a superseded crash re-announcing a live session)', () => {
        recordSessionStarted({ session_id: 'live', agent: 'claude', working_dir: 'C:/p' });
        expect(__sessionRecordForTests().entries).toEqual([]);
    });

    it('stopping the server freezes it: the sessions being stopped stay recorded', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'c1' });
        freezeSessionRecord();
        recordSessionEnded({ session_id: 'c1', project_id: 'server-a:song-sketch' });
        expect(onDisk().map(e => e.project_id)).toEqual(['server-a:song-sketch']);
    });

    it('the next start reads the previous run\'s sessions, and they stay recorded until they are back', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'c1' });
        freezeSessionRecord();
        initSessionRecord({ file });   // the next process
        expect(takeRecordedSessions().map(e => e.project_id)).toEqual(['server-a:song-sketch']);
        expect(onDisk().map(e => e.project_id)).toEqual(['server-a:song-sketch']);
        // Its resumed session takes its place.
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'c2' });
        expect(onDisk().map(e => e.sessionId)).toEqual(['c2']);
    });

    // Review 2026-12-23: until a session from before the restart is back, its old
    // id names no session. The project list must not offer it as running, and a
    // message to it must start it (or wait for the start under way).
    it('a session from before a restart is not listed as running until it is back; a message to its old id finds it', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'c1' });
        freezeSessionRecord();
        initSessionRecord({ file });
        takeRecordedSessions();
        expect(runningSessions().has('song-sketch')).toBe(false);
        expect(stoppedSession('c1')).toMatchObject({ project_id: 'server-a:song-sketch' });
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'c2' });
        expect(runningSessions().get('song-sketch')).toMatchObject({ session_id: 'c2' });
        expect(stoppedSession('c1')).toBe(null);
    });

    it('a removed project\'s stopped session is forgotten; another project\'s is kept', () => {
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'c1' });
        recordSessionStarted({ project_id: 'server-a:garden-app', agent: 'copilot', session_id: 'g1' });
        recordSessionEnded({ session_id: 'c1' });
        recordSessionEnded({ session_id: 'g1' });
        forgetProjectSessions('song-sketch');
        expect(stoppedSession('c1')).toBe(null);
        expect(stoppedSession('g1')).toMatchObject({ project_id: 'server-a:garden-app' });
        expect(onDisk().map(e => e.project_id)).toEqual(['server-a:garden-app']);
    });

    it('keeps nothing without a file (tests, temporary runs) and survives a bad file', () => {
        initSessionRecord({ file: null });
        recordSessionStarted({ project_id: 'server-a:song-sketch', agent: 'claude', session_id: 'c1' });
        expect(takeRecordedSessions()).toEqual([]);
        fs.writeFileSync(file, '{ not json');
        initSessionRecord({ file });
        expect(takeRecordedSessions()).toEqual([]);
    });
});

describe('resuming what was running', () => {
    it('resumes each, then tells every client once - failures named', async () => {
        const broadcast = jest.fn();
        const resume = jest.fn(async (e) => {
            if (e.project_id === 'gone') throw new Error('Unknown project: gone');
            return { session_id: `${e.project_id}-new` };
        });
        const result = await resumeRecordedSessions(
            [{ project_id: 'song-sketch', agent: 'claude' }, { project_id: 'gone', agent: 'codex' }],
            { resume, nameOf: (e) => e.project_id.toUpperCase(), broadcast });
        expect(resume).toHaveBeenCalledTimes(2);
        expect(broadcast).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
            restored: [{ project_id: 'song-sketch', agent: 'claude', name: 'SONG-SKETCH', session_id: 'song-sketch-new' }],
            failed: [{ project_id: 'gone', agent: 'codex', name: 'GONE', error: 'Unknown project: gone' }]
        });
    });

    it('says nothing when nothing was running', async () => {
        const broadcast = jest.fn();
        expect(await resumeRecordedSessions([], { resume: jest.fn(), nameOf: String, broadcast })).toBeNull();
        expect(broadcast).not.toHaveBeenCalled();
    });
});

describe('the normal Resume start', () => {
    const provider = () => {
        const p = new EventEmitter();
        p.startSession = jest.fn(async () => ({ acp_session_id: 'acp-1' }));
        p.findByProject = jest.fn(() => null);
        return p;
    };

    // The app's key for the project, as the record keeps it: "<server_id>:<project_id>".
    const SITE = `${serverIdentity().server_id}:site`;
    beforeEach(() => { projectStore.site = { project_id: 'site', working_dir: 'C:/p/site', session_type: 'codex' }; });
    afterEach(() => { delete projectStore.site; });

    it("starts the project's agent in the project's folder with resume:true, under the same project key", async () => {
        const codex = provider();
        const r = await resumeAcpSession({ codex, copilot: provider() }, { project_id: SITE });
        expect(r.session_id).toMatch(/^codex-/);
        expect(codex.startSession).toHaveBeenCalledWith(r.session_id, 'C:/p/site', expect.objectContaining({ project_id: SITE, resume: true }));
    });

    it('refuses a project that no longer exists', async () => {
        await expect(resumeAcpSession({ codex: provider() }, { project_id: 'gone' })).rejects.toThrow('Unknown project: gone');
    });

    it('leaves a session a client already resumed alone', async () => {
        const codex = provider();
        codex.findByProject = jest.fn(() => ({ id: 'codex-live' }));
        expect(await resumeAcpSession({ codex }, { project_id: SITE }))
            .toEqual({ session_id: 'codex-live', already_running: true });
        expect(codex.startSession).not.toHaveBeenCalled();
    });
});

// WORKSTATION, 2026-11-30 (UTC), the update to 0.8.22-rc9-alpha:
//   07:00:19 shutdown, 2 Claude sessions stopped (their CLIs exit code=1) - kept;
//   07:01:37 start, both resumed; 07:01:52 shutdown, both stopped again (code=1);
//   07:02:37 start - the resume waits for the agents' first model lists -
//   07:02:41 shutdown before it ran; 07:03:18 start: nothing came back.
// The record had been emptied at 07:02:37 when it was read, so the 07:02:41
// shutdown froze an empty one. Each run here is one server process, wired as
// lib/server.js wires it: the session manager's start/end feed the record, and a
// shutdown freezes the record, then stops every session (stopServer's order).
describe('a restart during or just after a restore keeps the sessions (2026-11-30)', () => {
    const key = (id) => `${serverIdentity().server_id}:${id}`;
    const GARDEN = key('garden-app');
    const PHOTOS = key('photo-sorter');
    beforeEach(() => {
        projectStore['garden-app'] = { project_id: 'garden-app', name: 'Garden App', working_dir: path.join(dir, 'garden-app'), session_type: 'claude' };
        projectStore['photo-sorter'] = { project_id: 'photo-sorter', name: 'photo-sorter', working_dir: path.join(dir, 'photo-sorter'), session_type: 'claude' };
    });
    afterEach(() => { delete projectStore['garden-app']; delete projectStore['photo-sorter']; });

    // Claude Code's provider as the record sees it: a start says
    // 'session-started', a stop 'session-ended' (src/providers/AcpProviderBase.js).
    function fakeProvider() {
        const p = new EventEmitter();
        p.sessions = new Map();
        p.findByProject = (project_id) => [...p.sessions.values()].find(s => s.project_id === project_id) || null;
        p.startSession = jest.fn(async (id, working_dir, { project_id }) => {
            p.sessions.set(id, { id, project_id });
            p.emit('session-started', { session_id: id, project_id, working_dir });
            return { acp_session_id: `conv-${id}` };
        });
        p.stopSession = (id) => {
            const s = p.sessions.get(id);
            if (!s) return;
            p.sessions.delete(id);
            p.emit('session-ended', { session_id: id, project_id: s.project_id });
        };
        return p;
    }

    // One server process, wired as lib/server.js wires it: each provider's
    // start/end feed the record, and a shutdown freezes the record, then stops
    // every session (stopServer's order).
    function serverRun() {
        initSessionRecord({ file });
        const claude = fakeProvider();
        claude.on('session-started', (d) => recordSessionStarted({ ...d, agent: 'claude' }));
        claude.on('session-ended', recordSessionEnded);
        const providers = { claude };
        const recorded = takeRecordedSessions();
        return {
            claude,
            recorded,
            start: (project_id) => resumeAcpSession(providers, { project_id }),
            restore: () => resumeRecordedSessions(recorded, {
                resume: (e) => resumeAcpSession(providers, e),
                nameOf: (e) => e.project_id,
                broadcast: () => {}
            }),
            shutdown: () => {
                freezeSessionRecord();
                for (const id of [...claude.sessions.keys()]) claude.stopSession(id);
            }
        };
    }
    const recordedIds = () => onDisk().filter(e => !e.ended).map(e => e.project_id).sort();   // the ones a restart resumes
    const BOTH = [GARDEN, PHOTOS].sort();

    it('a shutdown after a restore, and one before the next restore ran, still bring both back', async () => {
        // Before 07:00: two sessions running.
        const run0 = serverRun();
        await run0.start(GARDEN);
        await run0.start(PHOTOS);
        run0.shutdown();                                                    // 07:00:19
        expect(recordedIds()).toEqual(BOTH);

        const run1 = serverRun();                                           // 07:01:37
        expect((await run1.restore()).restored.map(r => r.project_id).sort()).toEqual(BOTH);
        run1.shutdown();                                                    // 07:01:52
        expect(recordedIds()).toEqual(BOTH);

        const run2 = serverRun();                                           // 07:02:37
        run2.shutdown();                                                    // 07:02:41, restore not yet run
        expect(recordedIds()).toEqual(BOTH);

        const run3 = serverRun();                                           // 07:03:18
        expect(run3.recorded.map(e => e.project_id).sort()).toEqual(BOTH);
        expect((await run3.restore()).restored.map(r => r.project_id).sort()).toEqual(BOTH);
        expect([...run3.claude.sessions.values()].map(s => s.project_id).sort()).toEqual(BOTH);
        expect(run3.claude.startSession).toHaveBeenCalledWith(expect.any(String), path.join(dir, 'garden-app'), expect.objectContaining({ resume: true }));
        run3.shutdown();
    });

    it('a person stopping a session - a restored one too - still takes it off the list', async () => {
        const run0 = serverRun();
        const { session_id: c1 } = await run0.start(GARDEN);
        await run0.start(PHOTOS);
        run0.claude.stopSession(c1);                                        // a person's Stop
        expect(recordedIds()).toEqual([PHOTOS]);
        run0.shutdown();

        const run1 = serverRun();
        const { restored } = await run1.restore();
        expect(restored.map(r => r.project_id)).toEqual([PHOTOS]);
        run1.claude.stopSession(restored[0].session_id);                    // a person stops the restored one
        expect(recordedIds()).toEqual([]);
        run1.shutdown();
        expect(serverRun().recorded).toEqual([]);
    });
});
