/**
 * SESSIONS COME BACK AFTER A RESTART. What this protects:
 *   - the record holds one entry per project (newest wins), written to disk at
 *     every start and end, so a crash leaves it right;
 *   - an older session ending never erases the project's newer one;
 *   - stopping the server FREEZES the record: the sessions it stops stay in it;
 *   - the next start reads the previous run's sessions, which STAY recorded until
 *     each is back (or cannot come back) - a restart before then keeps them;
 *   - each is resumed through the normal Resume start (Claude: mode 'resume', no
 *     prompt; ACP: resume:true), a session a client already resumed is left
 *     alone, and every client is told once - failures named, not retried.
 */
import { jest } from '@jest/globals';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    initSessionRecord, takeRecordedSessions, recordSessionStarted, recordSessionEnded, recordSessionHistory,
    freezeSessionRecord, resumeRecordedSessions, __sessionRecordForTests
} from '../../lib/sessionRecord.js';
import { resumeClaudeSession } from '../../lib/socket/handlers.js';
import { setLaunchModelResolver } from '../../lib/socket/launchModel.js';
import { resumeAcpSession } from '../../lib/socket/unified-handlers.js';
import { projectStore } from '../../lib/routes/projects.js';
import { serverIdentity } from '../../lib/serverIdentity.js';
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js';
import { HISTORY_LIMIT } from '../../lib/historyCap.js';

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
    it('is written at every start and end, one entry per project, newest wins', () => {
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', working_dir: 'C:/p/song-sketch', session_id: 'c1' });
        recordSessionStarted({ project_id: 'server-a:site', agent: 'codex', working_dir: 'C:/p/site', session_id: 'x1' });
        expect(onDisk().map(e => e.project_id)).toEqual(['song-sketch', 'server-a:site']);
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', working_dir: 'C:/p/song-sketch', session_id: 'c2' });
        expect(onDisk().filter(e => e.project_id === 'song-sketch').map(e => e.sessionId)).toEqual(['c2']);
        recordSessionEnded({ session_id: 'x1', project_id: 'server-a:site' });
        expect(onDisk().map(e => e.project_id)).toEqual(['song-sketch']);
    });

    it('an older session ending does not erase the project\'s newer one', () => {
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'old' });
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'new' });
        recordSessionEnded({ session_id: 'old', project_id: 'song-sketch' });
        expect(onDisk().map(e => e.sessionId)).toEqual(['new']);
    });

    it('ignores a start with no project (a superseded crash re-announcing a live session)', () => {
        recordSessionStarted({ session_id: 'live', agent: 'claude', working_dir: 'C:/p' });
        expect(__sessionRecordForTests().entries).toEqual([]);
    });

    it('stopping the server freezes it: the sessions being stopped stay recorded', () => {
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' });
        freezeSessionRecord();
        recordSessionEnded({ session_id: 'c1', project_id: 'song-sketch' });
        expect(onDisk().map(e => e.project_id)).toEqual(['song-sketch']);
    });

    it('the next start reads the previous run\'s sessions, and they stay recorded until they are back', () => {
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' });
        freezeSessionRecord();
        initSessionRecord({ file });   // the next process
        expect(takeRecordedSessions().map(e => e.project_id)).toEqual(['song-sketch']);
        expect(onDisk().map(e => e.project_id)).toEqual(['song-sketch']);
        // Its resumed session takes its place.
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c2' });
        expect(onDisk().map(e => e.sessionId)).toEqual(['c2']);
    });

    it('keeps nothing without a file (tests, temporary runs) and survives a bad file', () => {
        initSessionRecord({ file: null });
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' });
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

describe('Claude: the normal Resume start', () => {
    const projects = { 'song-sketch': { name: 'SongSketch', working_dir: 'C:/p/song-sketch', model: 'sonnet', effort: 'low', continue: true } };
    const sm = () => {
        const m = new EventEmitter();
        m.sessions = {};
        m.getActiveSessions = jest.fn(() => Object.values(m.sessions));
        m.startSession = jest.fn(async () => ({ session_id: 'c-new' }));
        return m;
    };

    // The project's SAVED model and effort (2026-10-29), as any start uses.
    it('starts in resume mode with no prompt and the project\'s launch settings', async () => {
        const m = sm();
        expect(await resumeClaudeSession(m, (id) => projects[id], { project_id: 'song-sketch' }))
            .toEqual({ session_id: 'c-new' });
        expect(m.startSession).toHaveBeenCalledWith('C:/p/song-sketch', '', 'resume', 'song-sketch', 'sonnet', false, 'low',
            { skipPermissions: true, allowContinue: true, cliArgs: [] });
    });

    it('leaves a session a client already resumed alone', async () => {
        const m = sm();
        m.sessions.c1 = { id: 'c1', project_id: 'song-sketch', status: 'running' };
        expect(await resumeClaudeSession(m, (id) => projects[id], { project_id: 'song-sketch' }))
            .toEqual({ session_id: 'c1', already_running: true });
        expect(m.startSession).not.toHaveBeenCalled();
    });

    it('refuses a project that no longer exists', async () => {
        await expect(resumeClaudeSession(sm(), () => undefined, { project_id: 'gone' })).rejects.toThrow('Unknown project: gone');
    });
});

describe('ACP: the normal Resume start', () => {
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
    const projects = {
        'clarity-main': { name: 'Clarity Main', working_dir: os.tmpdir(), continue: true },
        'photo-sorter': { name: 'photo-sorter', working_dir: os.tmpdir(), continue: true }
    };
    const getProjectConfig = (id) => projects[id];

    // A CLI that exits with code 1 however it is stopped - as both did on WORKSTATION.
    function fakeCli() {
        const proc = new EventEmitter();
        proc.pid = undefined;   // never a real pid
        proc.exitCode = null;
        proc.signalCode = null;
        proc.stdout = new PassThrough();
        proc.stderr = new PassThrough();
        const exit = (code, signal = null) => {
            if (proc.exitCode !== null || proc.signalCode !== null) return;
            proc.exitCode = code; proc.signalCode = signal;
            proc.emit('exit', code, signal);
        };
        proc.stdin = {
            write: (d) => { try { JSON.parse(String(d)); } catch { setImmediate(() => exit(1)); } return true; },
            end: () => setImmediate(() => exit(1)),
            on: () => {}
        };
        proc.kill = () => { setImmediate(() => exit(null, 'SIGTERM')); return true; };
        return proc;
    }

    function serverRun() {
        initSessionRecord({ file, history: path.join(dir, 'running-history-3002') });
        const manager = new DirectCliSessionManager({
            drainMs: 20, exitWaitMs: 50, sigtermWaitMs: 50, killWaitMs: 50, restartWaitMs: 50,
            spawnFn: () => fakeCli()
        });
        manager.on('session-started', (d) => recordSessionStarted({ ...d, agent: 'claude' }));
        manager.on('session-ended', recordSessionEnded);
        const recorded = takeRecordedSessions();
        return {
            manager,
            recorded,
            restore: () => resumeRecordedSessions(recorded, {
                resume: (e) => resumeClaudeSession(manager, getProjectConfig, e),
                nameOf: (e) => e.project_id,
                broadcast: () => {}
            }),
            shutdown: async () => {
                freezeSessionRecord();
                await Promise.allSettled(Object.keys(manager.sessions).map(id => manager.stopSession(id)));
            }
        };
    }
    const recordedIds = () => onDisk().map(e => e.project_id).sort();
    const BOTH = ['clarity-main', 'photo-sorter'];

    it('a shutdown after a restore, and one before the next restore ran, still bring both back', async () => {
        // Before 07:00: two sessions running.
        const run0 = serverRun();
        await run0.manager.startSession(os.tmpdir(), '', 'resume', 'clarity-main');
        await run0.manager.startSession(os.tmpdir(), '', 'resume', 'photo-sorter');
        await run0.shutdown();                                              // 07:00:19
        expect(recordedIds()).toEqual(BOTH);

        const run1 = serverRun();                                           // 07:01:37
        expect((await run1.restore()).restored.map(r => r.project_id)).toEqual(BOTH);
        await run1.shutdown();                                              // 07:01:52, CLIs exit code=1
        expect(recordedIds()).toEqual(BOTH);

        const run2 = serverRun();                                           // 07:02:37
        await run2.shutdown();                                              // 07:02:41, restore not yet run
        expect(recordedIds()).toEqual(BOTH);

        const run3 = serverRun();                                           // 07:03:18
        expect(run3.recorded.map(e => e.project_id).sort()).toEqual(BOTH);
        expect((await run3.restore()).restored.map(r => r.project_id)).toEqual(BOTH);
        expect(Object.values(run3.manager.sessions).map(s => s.project_id).sort()).toEqual(BOTH);
        await run3.shutdown();
    });

    it('a person stopping a session - a restored one too - still takes it off the list', async () => {
        const run0 = serverRun();
        const { session_id: c1 } = await run0.manager.startSession(os.tmpdir(), '', 'resume', 'clarity-main');
        await run0.manager.startSession(os.tmpdir(), '', 'resume', 'photo-sorter');
        await run0.manager.stopSession(c1);                                 // a person's Stop (its CLI exits code=1)
        expect(recordedIds()).toEqual(['photo-sorter']);
        await run0.shutdown();

        const run1 = serverRun();
        const { restored } = await run1.restore();
        expect(restored.map(r => r.project_id)).toEqual(['photo-sorter']);
        await run1.manager.stopSession(restored[0].session_id);             // a person stops the restored one
        expect(recordedIds()).toEqual([]);
        await run1.shutdown();
        expect(serverRun().recorded).toEqual([]);
    });
});

describe('what a Claude session was showing comes back with it (2026-10-24)', () => {
    const historyDir = () => path.join(dir, 'running-history-3002')
    const events = [{ type: 'user', text: 'Remember PELICAN' }, { type: 'assistant', message: { content: 'OK' } }, { type: 'result' }]

    it('is saved per project and returned with the record after a restart; a left-over one is cleared', () => {
        initSessionRecord({ file, history: historyDir() })
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' })
        recordSessionHistory('song-sketch', events)
        recordSessionHistory('not-running', events)   // e.g. left by a crash
        freezeSessionRecord()
        initSessionRecord({ file, history: historyDir() })   // the next process
        const [entry] = takeRecordedSessions()
        expect(entry.history).toEqual(events)
        expect(fs.readdirSync(historyDir())).toEqual(['song-sketch.json'])
    })

    // Brett, 2026-11-12: a session came back after a restart with an empty list. The
    // history was read and its folder deleted at startup, and the resumed session kept it in
    // memory only until a turn ended - so a second restart before that lost it.
    it('a SECOND restart, before the resumed session has finished a turn, still has the history', async () => {
        initSessionRecord({ file, history: historyDir() })
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' })
        recordSessionHistory('song-sketch', events)
        freezeSessionRecord()

        // Restart 1: the session is resumed (it records itself as started again); no turn ends.
        initSessionRecord({ file, history: historyDir() })
        const first = takeRecordedSessions()
        expect(first[0].history).toEqual(events)
        await resumeRecordedSessions(first, {
            resume: async (e) => { recordSessionStarted({ project_id: e.project_id, agent: e.agent, session_id: 'c2' }); return { session_id: 'c2' } },
            nameOf: (e) => e.project_id,
            broadcast: () => {}
        })
        freezeSessionRecord()

        // Restart 2, straight after: the history must still be there.
        initSessionRecord({ file, history: historyDir() })
        const second = takeRecordedSessions()
        expect(second).toHaveLength(1)
        expect(second[0].history).toEqual(events)
    })

    it('a session that could not be resumed leaves no history behind', async () => {
        initSessionRecord({ file, history: historyDir() })
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' })
        recordSessionHistory('song-sketch', events)
        freezeSessionRecord()
        initSessionRecord({ file, history: historyDir() })
        const first = takeRecordedSessions()
        await resumeRecordedSessions(first, { resume: async () => { throw new Error('no such conversation') }, nameOf: (e) => e.project_id, broadcast: () => {} })
        expect(fs.existsSync(path.join(historyDir(), 'song-sketch.json'))).toBe(false)
        expect(onDisk()).toEqual([])   // named in the message, not retried
    })

    it('a restart keeps as much as the session kept - not just the last 100', () => {
        initSessionRecord({ file, history: historyDir() })
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' })
        const many = Array.from({ length: 1500 }, (_, i) => ({ type: 'assistant', i }))
        recordSessionHistory('song-sketch', many)
        const saved = JSON.parse(fs.readFileSync(path.join(historyDir(), 'song-sketch.json'), 'utf8'))
        expect(saved).toHaveLength(1500)
        expect(saved[0].i).toBe(0)
    })

    it('goes when the session is stopped, and a long text is cut in the saved copy only', () => {
        initSessionRecord({ file, history: historyDir() })
        recordSessionStarted({ project_id: 'song-sketch', agent: 'claude', session_id: 'c1' })
        recordSessionHistory('song-sketch', [{ type: 'tool_result', content: 'x'.repeat(50000) }])
        const saved = JSON.parse(fs.readFileSync(path.join(historyDir(), 'song-sketch.json'), 'utf8'))
        expect(saved[0].content.length).toBeLessThan(20100)
        recordSessionEnded({ session_id: 'c1', project_id: 'song-sketch' })
        expect(fs.existsSync(path.join(historyDir(), 'song-sketch.json'))).toBe(false)
    })

    it('is put back into the resumed session, so a rejoining client is sent it', async () => {
        const m = new EventEmitter()
        m.sessions = {}
        m.getActiveSessions = jest.fn(() => [])
        m.startSession = jest.fn(async () => ({ session_id: 'c-new' }))
        m.seedHistory = jest.fn()
        await resumeClaudeSession(m, () => ({ working_dir: 'C:/p/song-sketch' }), { project_id: 'song-sketch', history: events })
        expect(m.seedHistory).toHaveBeenCalledWith('c-new', events)
    })

    it('the session puts it at the front of its buffer, within the buffer size', () => {
        const mgr = new DirectCliSessionManager()
        mgr.sessions.s1 = { id: 's1', buffer: [{ type: 'system', subtype: 'init' }] }
        mgr.seedHistory('s1', events)
        expect(mgr.getSessionHistory('s1').map(e => e.type)).toEqual(['user', 'assistant', 'result', 'system'])
        // Within the one history limit (lib/historyCap.js).
        mgr.seedHistory('s1', Array.from({ length: HISTORY_LIMIT + 50 }, (_, i) => ({ type: 'x', i })))
        expect(mgr.getSessionHistory('s1')).toHaveLength(HISTORY_LIMIT)
    })
})
