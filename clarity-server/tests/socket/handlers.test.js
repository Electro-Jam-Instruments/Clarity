/**
 * Characterization tests for lib/socket/handlers.js (docs/research/005 H4, T1+T6)
 *
 * This is the Claude (default-namespace) socket bridge: sessionManager events →
 * project-room broadcasts, plus the client-facing start/stop/restart/join/input/
 * validate handlers and the join-project replay contract.
 *
 * These tests PIN existing behavior (event names, payload shapes, ordering,
 * error-ack envelopes) so future refactors (005 D3 sessionBridge, D12 single
 * replay) can be verified against them. They use the injected-io test seam —
 * production behavior is unchanged.
 *
 * Fakes over mocks: a fake sessionManager (real EventEmitter + recording fns),
 * fake io capturing room emits, fake sockets capturing emits/joins.
 */

import { jest } from '@jest/globals';
import { EventEmitter } from 'events';

// Mock child_process so 'open-folder' never launches a real file explorer.
jest.unstable_mockModule('child_process', () => {
    const execFile = jest.fn();
    const execSync = jest.fn();   // config.js (loaded through safeOn) imports it
    return { execFile, execSync, default: { execFile, execSync } };
});

const { execFile } = await import('child_process');
const { initializeSocketHandlers } = await import('../../lib/socket/handlers.js');
const { setLaunchModelResolver } = await import('../../lib/socket/launchModel.js');
const { historyPage } = await import('../../lib/historyCap.js');
const { readFileSync } = await import('fs');
// 400 entries of a real Codex history (SongSketch, 2026-11-18), words replaced.
const LONG = JSON.parse(readFileSync(new URL('../fixtures/codex-long-history.json', import.meta.url), 'utf8')).events;

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function createFakeIo() {
    const emitted = [];          // { room, event, data } for io.to(room).emit(...)
    const handlers = {};         // io.on(event) handlers ('connection')
    const engineHandlers = {};   // io.engine.on(event) handlers
    let socketSeq = 0;

    const io = {
        emitted,
        handlers,
        engineHandlers,
        engine: {
            on: (event, handler) => { engineHandlers[event] = handler; }
        },
        on: (event, handler) => { handlers[event] = handler; },
        to: (room) => ({
            emit: (event, data) => emitted.push({ room, event, data })
        }),
        /** Simulate a client connection; returns a fake socket wired to the handlers. */
        connect() {
            const socket = createFakeSocket(`sock-${++socketSeq}`);
            handlers.connection(socket);
            return socket;
        }
    };
    return io;
}

function createFakeSocket(id) {
    const emitted = [];   // { event, data } for socket.emit(...)
    const rooms = new Set();   // as socket.io keeps them
    const handlers = {};
    return {
        id,
        emitted,
        rooms,
        handlers,
        on: (event, handler) => { handlers[event] = handler; },
        emit: (event, data) => emitted.push({ event, data }),
        join: (room) => rooms.add(room),
        leave: (room) => rooms.delete(room),
        trigger: (event, ...args) => handlers[event](...args)
    };
}

function createFakeSessionManager() {
    const sm = new EventEmitter();
    sm.sessions = {}; // plain object keyed by sessionId, like DirectCliSessionManager
    sm.getSessionHistory = jest.fn(() => []);
    // A page is read from the same history, by the real page reader.
    sm.getHistoryPage = jest.fn((id, before, limit) => historyPage(sm.getSessionHistory(id), { before, limit }));
    sm.isWorking = jest.fn(() => false);
    sm.getBackgroundTasks = jest.fn((sessionId) => ({ session_id: sessionId, project_id: 'p', agents: 0, others: 0, tasks: [] }));
    sm.addClient = jest.fn();
    sm.removeClient = jest.fn();
    sm.addEventToBuffer = jest.fn();
    sm.sendInput = jest.fn();
    sm.hasSession = jest.fn((id) => Boolean(sm.sessions[id]));
    sm.getActiveSessions = jest.fn(() => Object.values(sm.sessions));
    sm.getSessionsByWorkingDir = jest.fn(() => []);
    sm.clearSessionHistory = jest.fn();
    sm.startSession = jest.fn(async () => ({ session_id: 'new-sess' }));
    sm.stopSession = jest.fn(async () => {});
    sm.restartSession = jest.fn(async () => {});
    return sm;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('socket/handlers (Claude default-namespace bridge)', () => {
    let io;
    let sm;
    let projects;

    // The agent here offers whatever model a project saved (server.js wires the
    // model catalog in; which models an agent offers is its own suite).
    beforeAll(() => setLaunchModelResolver((sessionType, saved) => saved));
    afterAll(() => setLaunchModelResolver(null));

    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});

        io = createFakeIo();
        sm = createFakeSessionManager();
        projects = {
            'p1': { name: 'Project One', working_dir: 'C:/work/one' }
        };
        const getProjectConfig = (id) => projects[id];
        initializeSocketHandlers(null, sm, getProjectConfig, io);
    });

    // =========================================================================
    // Initialization / seam
    // =========================================================================

    describe('initialization', () => {
        it('returns the injected io instance', () => {
            const io2 = createFakeIo();
            const out = initializeSocketHandlers(null, createFakeSessionManager(), () => undefined, io2);
            expect(out).toBe(io2);
        });

        it('enables TCP keepalive (60s) on raw engine sockets', () => {
            const setKeepAlive = jest.fn();
            io.engineHandlers.connection({ request: { socket: { setKeepAlive } } });
            expect(setKeepAlive).toHaveBeenCalledWith(true, 60000);
        });

        it('tolerates engine connections without a raw socket', () => {
            expect(() => io.engineHandlers.connection({ request: {} })).not.toThrow();
            expect(() => io.engineHandlers.connection({})).not.toThrow();
        });
    });

    // =========================================================================
    // sessionManager event → project-room broadcast bridge
    // =========================================================================

    describe('sessionManager event bridge', () => {
        beforeEach(() => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
        });

        // WITH THE MODEL AND EFFORT THE SESSION IS RUNNING (2026-10-30): a
        // client shows what a running session IS on, not what a new one would
        // get - the toolbar said Opus 5.5 1M while the session ran Opus 5.
        it('broadcasts session-started to the project room with project_id, model and effort added', () => {
            sm.sessions['s1'].model = 'a-model';
            sm.sessions['s1'].effort = 'high';
            sm.emit('session-started', { session_id: 's1', working_dir: 'C:/work/one' });
            expect(io.emitted).toEqual([{
                room: 'project-p1',
                event: 'session-started',
                data: { session_id: 's1', working_dir: 'C:/work/one', project_id: 'p1', model: 'a-model', effort: 'high' }
            }]);
        });

        it('says so plainly when a session is on no model of its own', () => {
            sm.emit('session-started', { session_id: 's1', working_dir: 'C:/work/one' });
            expect(io.emitted[0].data).toMatchObject({ model: null, effort: null });
        });

        it('drops session-started for an unknown session (no broadcast)', () => {
            sm.emit('session-started', { session_id: 'ghost' });
            expect(io.emitted).toEqual([]);
        });

        it('broadcasts session-restarted to the project room with project_id added', () => {
            sm.emit('session-restarted', { session_id: 's1', mode: 'resume' });
            expect(io.emitted).toEqual([{
                room: 'project-p1',
                event: 'session-restarted',
                data: { session_id: 's1', mode: 'resume', project_id: 'p1' }
            }]);
        });

        it('broadcasts session-output with the event enriched by project_id + sessionId', () => {
            const event = { type: 'assistant', content: 'hello' };
            sm.emit('session-output', { session_id: 's1', event });
            expect(io.emitted).toEqual([{
                room: 'project-p1',
                event: 'session-output',
                data: { type: 'assistant', content: 'hello', project_id: 'p1', session_id: 's1' }
            }]);
        });

        it('drops session-output for an unknown session', () => {
            sm.emit('session-output', { session_id: 'ghost', event: { type: 'assistant' } });
            expect(io.emitted).toEqual([]);
        });

        it('broadcasts session-error as { sessionId, error, type, project_id }', () => {
            // sessionId is included (2026-07-20, 017-M4) so the client epoch guard
            // can drop a stale error from a previous session generation.
            sm.emit('session-error', { session_id: 's1', error: 'boom', type: 'process' });
            expect(io.emitted).toEqual([{
                room: 'project-p1',
                event: 'session-error',
                data: { session_id: 's1', error: 'boom', type: 'process', project_id: 'p1' }
            }]);
        });

        it('drops session-error for an unknown session without throwing', () => {
            expect(() => sm.emit('session-error', { session_id: 'ghost', error: 'boom', type: 'process' })).not.toThrow();
            expect(io.emitted).toEqual([]);
        });

        it('broadcasts session-ended using project_id from the event payload (session may already be deleted)', () => {
            delete sm.sessions['s1']; // stopSession deletes before the event fires
            sm.emit('session-ended', { session_id: 's1', exit_code: 0, signal: null, project_id: 'p1' });
            expect(io.emitted).toEqual([{
                room: 'project-p1',
                event: 'session-ended',
                data: { session_id: 's1', exit_code: 0, signal: null, project_id: 'p1' }
            }]);
        });

        it('drops session-ended when the payload carries no project_id', () => {
            sm.emit('session-ended', { session_id: 's1', exit_code: 1, signal: 'SIGTERM' });
            expect(io.emitted).toEqual([]);
        });
    });

    // =========================================================================
    // Connection basics
    // =========================================================================

    describe('connection', () => {
        it('joins every new client to the global-broadcast room first', () => {
            const socket = io.connect();
            expect([...socket.rooms][0]).toBe('global-broadcast');
        });

        it('disconnect removes the client from every active session', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1' };
            sm.sessions['s2'] = { id: 's2', project_id: 'p1' };
            const socket = io.connect();

            socket.trigger('disconnect');

            expect(sm.removeClient).toHaveBeenCalledTimes(2);
            expect(sm.removeClient).toHaveBeenCalledWith('s1', socket.id);
            expect(sm.removeClient).toHaveBeenCalledWith('s2', socket.id);
        });
    });

    // =========================================================================
    // join-project — THE replay contract (005 T6 / D12)
    // =========================================================================

    describe('join-project replay contract', () => {
        it('with an active session and with_history replays: session-started → ONE session-history (is_history) → history-loaded → joined-project, in order', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            sm.getSessionHistory.mockReturnValue([
                { type: 'assistant', content: 'one' },
                { type: 'result', content: 'two' }
            ]);
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1', with_history: true });

            expect(socket.rooms).toContain('project-p1');
            expect(socket.emitted.map(e => e.event)).toEqual([
                'session-started',
                'session-tasks',
                'session-history',
                'history-loaded',
                'joined-project'
            ]);
            expect(socket.emitted[0].data).toEqual({
                session_id: 's1',
                working_dir: 'C:/work/one',
                project_id: 'p1',
                // What this session is RUNNING, for a client joining it now.
                model: null,
                effort: null
            });
            // The sub-agents still running - always sent, even when none, so a joining
            // client never keeps an old count (2026-11-11).
            expect(socket.emitted[1].data).toMatchObject({ session_id: 's1', agents: 0, tasks: [] });
            // The history in one message, every event flagged is_history:true
            expect(socket.emitted[2].data).toEqual({
                project_id: 'p1',
                events: [
                    { type: 'assistant', content: 'one', project_id: 'p1', is_history: true },
                    { type: 'result', content: 'two', project_id: 'p1', is_history: true }
                ],
                // where the page sits: it is the whole history
                start: 0, older: 0, older_counts: {}, total: 2
            });
            expect(socket.emitted[3].data).toEqual({
                project_id: 'p1', count: 2, project_name: 'Project One', working: false
            });
            expect(socket.emitted[4].data).toEqual({
                project_id: 'p1', room: 'project-p1'
            });
        });

        it('without with_history sends the session and its state but NO history; count is still its length', () => {
            // A page joins every project to follow its status; only the one on
            // screen asks for its history (slow links: every replay at every load).
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            sm.getSessionHistory.mockReturnValue([{ type: 'assistant', content: 'one' }, { type: 'result', content: 'two' }]);
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1' });

            expect(socket.emitted.map(e => e.event)).toEqual(['session-started', 'session-tasks', 'history-loaded', 'joined-project']);
            expect(socket.emitted[2].data).toEqual({ project_id: 'p1', count: 2, project_name: 'Project One', working: false });
        });

        it('with an active session but empty history skips the replay and reports count 0 (with project_name)', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            sm.getSessionHistory.mockReturnValue([]);
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1' });

            expect(socket.emitted.map(e => e.event)).toEqual([
                'session-started', 'session-tasks', 'history-loaded', 'joined-project'
            ]);
            expect(socket.emitted[2].data).toEqual({
                project_id: 'p1', count: 0, project_name: 'Project One', working: false
            });
        });

        it('does NOT announce a session on its way out (draining / stopping)', () => {
            // The client adopts session-started unconditionally (the
            // local-attachment gate is gone, 2026-08-02), so announcing a session
            // that has exited would paint a dead session as live.
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'completed', isConnectable: false };
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1' });

            expect(socket.emitted.map(e => e.event)).toEqual(['history-loaded', 'joined-project']);
            expect(socket.emitted[0].data).toEqual({ project_id: 'p1', count: 0, working: false });
        });

        it('DOES announce a crashed session (parked for same-id revival on next message)', () => {
            // A crashed session reports status 'completed' exactly like a draining
            // one, but it is parked ON PURPOSE: sendInput respawns it under the
            // same id with --continue. Hiding it would leave the project looking
            // idle, so the user never sends the message that revives it.
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'completed', isConnectable: true };
            sm.getSessionHistory.mockReturnValue([]);
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1' });

            expect(socket.emitted[0].event).toBe('session-started');
            expect(socket.emitted[0].data).toEqual({
                session_id: 's1', working_dir: 'C:/work/one', project_id: 'p1', model: null, effort: null
            });
        });

        it('prefers the LIVE session over an older parked crash in the same project (2026-09-21)', () => {
            // The crash registered first. Picking it on reconnect replayed an
            // hours-old crash as the current session, and the next message
            // relaunched it beside the live one (two claude processes).
            sm.sessions['crashed'] = { id: 'crashed', project_id: 'p1', working_dir: 'C:/work/one', status: 'completed', isConnectable: true, machine: { state: 'crashed' } };
            sm.sessions['live'] = { id: 'live', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true, machine: { state: 'running' } };
            sm.getSessionHistory.mockReturnValue([]);
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1' });

            expect(socket.emitted[0].event).toBe('session-started');
            expect(socket.emitted[0].data.session_id).toBe('live');
            expect(sm.getSessionHistory).toHaveBeenCalledWith('live');
        });

        it('says whether a turn is running - the server record, never guessed from the last message (2026-10-29)', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            sm.getSessionHistory.mockReturnValue([{ type: 'result' }, { type: 'system', subtype: 'session_title_changed' }]);
            sm.isWorking.mockReturnValue(true);
            const socket = io.connect();
            socket.trigger('join-project', { project_id: 'p1' });
            expect(socket.emitted.find(e => e.event === 'history-loaded').data.working).toBe(true);
            sm.isWorking.mockReturnValue(false);
            const other = io.connect();
            other.trigger('join-project', { project_id: 'p1' });
            expect(other.emitted.find(e => e.event === 'history-loaded').data.working).toBe(false);
        });

        it('relays each turn starting and ending to the project room', () => {
            const socket = io.connect();
            socket.trigger('join-project', { project_id: 'p1' });
            sm.emit('session-working', { session_id: 's1', project_id: 'p1', working: true, since: 'now' });
            expect(io.emitted.find(e => e.event === 'session-working')).toMatchObject({ room: 'project-p1', data: { project_id: 'p1', working: true } });
        });

        it('falls back to project_id as project_name when the config has no name', () => {
            projects['p1'] = { working_dir: 'C:/work/one' }; // no name
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1' });

            const loaded = socket.emitted.find(e => e.event === 'history-loaded');
            expect(loaded.data.project_name).toBe('p1');
        });

        it('leave-project removes the socket from the room (client disconnect; server keeps running)', () => {
            const socket = io.connect();
            socket.trigger('join-project', { project_id: 'p1' });
            expect(socket.rooms).toContain('project-p1');

            socket.emitted.length = 0; // ignore the join replay
            socket.trigger('leave-project', { project_id: 'p1' });

            expect(socket.rooms).not.toContain('project-p1');
            expect(socket.emitted).toEqual([]);
        });

        it('without an active session emits history-loaded {count:0} (NO project_name) then joined-project', () => {
            const socket = io.connect();

            socket.trigger('join-project', { project_id: 'p1' });

            expect(socket.rooms).toContain('project-p1');
            expect(socket.emitted.map(e => e.event)).toEqual(['history-loaded', 'joined-project']);
            // Exact shape pinned: the no-session branch omits project_name entirely.
            expect(socket.emitted[0].data).toEqual({ project_id: 'p1', count: 0, working: false });
            expect(socket.emitted[1].data).toEqual({ project_id: 'p1', room: 'project-p1' });
        });

        it("answers its ack once everything is sent (the page's load queue goes on)", () => {
            const socket = io.connect();
            const ack = jest.fn(() => { expect(socket.emitted.map(e => e.event)).toEqual(['history-loaded', 'joined-project']); });
            socket.trigger('join-project', { project_id: 'p1' }, ack);
            expect(ack).toHaveBeenCalledWith({ success: true, session_id: null });
        });

        it('its answer names the session it announced, so a rejoin addresses the one running now', () => {
            sm.sessions['s9'] = { id: 's9', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            const socket = io.connect();
            const ack = jest.fn();
            socket.trigger('join-project', { project_id: 'p1' }, ack);
            expect(ack).toHaveBeenCalledWith({ success: true, session_id: 's9' });
        });

        it('a join that throws answers its ack with a failure, so it never holds the queue', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            sm.getSessionHistory.mockImplementation(() => { throw new Error('history unreadable'); });
            const socket = io.connect();
            const ack = jest.fn();
            socket.trigger('join-project', { project_id: 'p1', with_history: true }, ack);
            expect(ack).toHaveBeenCalledTimes(1);
            expect(ack).toHaveBeenCalledWith({ success: false, error: 'history unreadable' });
            expect(socket.emitted.map(e => e.event)).not.toContain('history-loaded');
        });

        it('a null payload is swallowed by safeOn (no throw, nothing emitted)', () => {
            const socket = io.connect();
            expect(() => socket.trigger('join-project', null)).not.toThrow();
            expect(socket.emitted).toEqual([]);
        });
    });

    // =========================================================================
    // History pages: a long session opens with its NEWEST page; older
    // pages come by get-history, newest first.
    // =========================================================================

    describe('history pages', () => {
        const open = () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            sm.getSessionHistory.mockReturnValue(LONG);
            const socket = io.connect();
            socket.trigger('join-project', { project_id: 'p1', with_history: true }, jest.fn());
            return socket;
        };
        const ask = (socket, data) => { const ack = jest.fn(); socket.trigger('get-history', data, ack); return ack.mock.calls[0][0]; };

        it('a long session opens with its newest 50 and the total - not all 400', () => {
            const socket = open();
            const sent = socket.emitted.find(e => e.event === 'session-history').data;
            expect(sent.events).toHaveLength(50);
            expect(sent.events[49]).toEqual({ ...LONG[399], project_id: 'p1', is_history: true });
            expect(sent).toMatchObject({ project_id: 'p1', start: 350, older: 350, total: 400 });
            expect(socket.emitted.find(e => e.event === 'history-loaded').data.count).toBe(400);
            expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThan(100 * 1024);
        });

        it('get-history pages back from each start, every event tagged history, to an empty page', () => {
            const socket = open();
            let start = socket.emitted.find(e => e.event === 'session-history').data.start;
            const got = [];
            for (;;) {
                const page = ask(socket, { project_id: 'p1', before: start });
                expect(page.success).toBe(true);
                if (page.events.length === 0) { expect(page.older).toBe(0); break; }
                expect(page.events.every(e => e.is_history === true && e.project_id === 'p1')).toBe(true);
                got.unshift(...page.events);
                start = page.start;
            }
            expect(got).toEqual(LONG.slice(0, 350).map(e => ({ ...e, project_id: 'p1', is_history: true })));
            expect(ask(socket, { project_id: 'p1', before: 120, limit: 20 })).toMatchObject({ start: 100, older: 100, total: 400 });
        });

        it('refuses a page that has not joined the project, and gives nothing', () => {
            open();
            const stranger = io.connect();
            expect(ask(stranger, { project_id: 'p1', before: 350 })).toEqual({ success: false, error: 'not joined to this project' });
        });

        // EVERY PATH THAT HANDS OVER A HISTORY sends its newest page the same way.
        const newestPage = (answer) => {
            expect(answer.history).toHaveLength(50);
            expect(answer.history[49]).toEqual({ ...LONG[399], is_history: true });
            expect(answer).toMatchObject({ start: 350, older: 350, total: 400 });
            expect(Object.values(answer.older_counts).reduce((a, b) => a + b, 0)).toBe(350);
            expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(100 * 1024);
        };

        it('start-session that attaches to a running session: its newest page, not all 400', async () => {
            sm.sessions = { live: { id: 'live', project_id: 'p1', status: 'running', working_dir: 'C:/work/one' } };
            sm.getSessionHistory.mockReturnValue(LONG);
            const socket = io.connect();
            const ack = jest.fn();
            socket.trigger('start-session', { prompt: 'x', project_id: 'p1', mode: 'resume' }, ack);
            await flush();
            expect(ack.mock.calls[0][0]).toMatchObject({ success: true, attached: true });
            newestPage(ack.mock.calls[0][0]);
        });

        it('join-session (a reconnect): its newest page, not all 400', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', working_dir: 'C:/work/one', status: 'running', isConnectable: true };
            sm.getSessionHistory.mockReturnValue(LONG);
            const socket = io.connect();
            const ack = jest.fn();
            socket.trigger('join-session', { session_id: 's1' }, ack);
            expect(ack.mock.calls[0][0].success).toBe(true);
            newestPage(ack.mock.calls[0][0]);
        });

        it('nothing running: an empty page', () => {
            const socket = io.connect();
            socket.trigger('join-project', { project_id: 'p1' }, jest.fn());
            expect(ask(socket, { project_id: 'p1', before: 10 })).toEqual({ success: true, project_id: 'p1', events: [], start: 0, older: 0, older_counts: {}, total: 0 });
        });
    });

    // =========================================================================
    // start-session
    // =========================================================================

    describe('start-session', () => {
        it('acks {success:false, error:"Unknown project: ..."} for an unknown project without starting anything', async () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('start-session', { prompt: 'hi', project_id: 'nope' }, ack);
            await flush();

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'Unknown project: nope' });
            expect(sm.startSession).not.toHaveBeenCalled();
        });

        it('treats a project config without working_dir as unknown', async () => {
            projects['broken'] = { name: 'Broken' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('start-session', { prompt: 'hi', project_id: 'broken' }, ack);
            await flush();

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'Unknown project: broken' });
            expect(sm.startSession).not.toHaveBeenCalled();
        });

        it('an unknown project with no ack callback does not throw (safeOn + guard)', async () => {
            const socket = io.connect();
            expect(() => socket.trigger('start-session', { prompt: 'hi', project_id: 'nope' })).not.toThrow();
            await flush();
            expect(sm.startSession).not.toHaveBeenCalled();
        });

        it('starts with defaults: mode resume, project_id root-session, null model/effort, chrome false', async () => {
            projects['root-session'] = { name: 'Root', working_dir: 'C:/work/root' };
            sm.getSessionHistory.mockReturnValue([{ type: 'system' }]);
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('start-session', { prompt: 'hello' }, ack);
            await flush();

            expect(sm.startSession).toHaveBeenCalledWith(
                'C:/work/root', 'hello', 'resume', 'root-session', null, false, null,
                { skipPermissions: true, allowContinue: true, cliArgs: [] }
            );
            expect(socket.rooms).toContain('project-root-session');
            expect(sm.addClient).toHaveBeenCalledWith('new-sess', socket.id);
            // FENCE UPDATED DELIBERATELY (2026-07-15, 009 M7 / 011 inv5): the
            // start-session ack history is now isHistory-tagged like every other
            // replay source (single tagHistory home) — untagged ack history
            // re-entered the client announce path as realtime on start/resume
            // and was re-read to the screen reader.
            expect(ack).toHaveBeenCalledWith({
                success: true,
                session: { session_id: 'new-sess' },
                history: [{ type: 'system', is_history: true }],
                start: 0, older: 0, older_counts: {}, total: 1
            });
        });

        it('resolves model/effort/chrome from projects.json', async () => {
            projects['p2'] = { working_dir: 'C:/w2', model: 'cfg-model', effort: 'high', chrome: true };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('start-session', { prompt: 'x', project_id: 'p2', mode: 'new' }, ack);
            await flush();

            expect(sm.startSession).toHaveBeenCalledWith(
                'C:/w2', 'x', 'new', 'p2', 'cfg-model', true, 'high',
                { skipPermissions: true, allowContinue: true, cliArgs: [] }
            );
        });

        // THE SAVED ONES ONLY (2026-10-29): a model or effort a client sends is
        // ignored - a browser's own copy is what made two devices disagree.
        it('a model or effort a client sends is ignored: the saved ones stand', async () => {
            projects['p2'] = { working_dir: 'C:/w2', model: 'cfg-model', effort: 'high' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('start-session', {
                prompt: 'x', project_id: 'p2', model: 'client-model', effort: 'max'
            }, ack);
            await flush();

            expect(sm.startSession).toHaveBeenCalledWith(
                'C:/w2', 'x', 'resume', 'p2', 'cfg-model', false, 'high',
                { skipPermissions: true, allowContinue: true, cliArgs: [] }
            );
        });

        // LAUNCH RESTRICTIONS (2026-10-17): a project's restrictions must REACH
        // the manager. A dropped setting fails nothing — it launches the session
        // without its restriction.
        it("passes a project's launch restrictions through to startSession", async () => {
            projects['locked'] = {
                working_dir: 'C:/ts', skip_permissions: false, continue: false,
                cli_args: ['--permission-mode', 'dontAsk']
            };
            const socket = io.connect();
            socket.trigger('start-session', { prompt: 'x', project_id: 'locked' }, jest.fn());
            await flush();

            expect(sm.startSession.mock.calls[0][7]).toEqual({
                skipPermissions: false, allowContinue: false, cliArgs: ['--permission-mode', 'dontAsk']
            });
        });

        it('REFUSES to start a project whose restrictions are malformed', async () => {
            // Starting it anyway would mean starting it WITHOUT them.
            projects['broken'] = { working_dir: 'C:/ts', launch_error: '"skip_permissions" must be true or false' };
            const socket = io.connect();
            const ack = jest.fn();
            socket.trigger('start-session', { prompt: 'x', project_id: 'broken' }, ack);
            await flush();

            expect(sm.startSession).not.toHaveBeenCalled();
            expect(ack).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
            expect(String(ack.mock.calls[0][0].error)).toMatch(/will not start/);
        });

        it('REFUSES to start any agent but Claude Code here - an unloaded plugin type never falls back to it', async () => {
            projects['other-agent'] = { working_dir: 'C:/ts', session_type: 'example-plugin' };
            projects['acp-agent'] = { working_dir: 'C:/ts', session_type: 'copilot' };
            const socket = io.connect();
            for (const project_id of ['other-agent', 'acp-agent']) {
                const ack = jest.fn();
                socket.trigger('start-session', { prompt: 'x', project_id }, ack);
                await flush();
                expect(ack).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
                expect(String(ack.mock.calls[0][0].error)).toMatch(/not Claude Code/);
            }
            expect(sm.startSession).not.toHaveBeenCalled();
        });

        // NEW REPLACES (2026-10-22, docs/research/020 M3): a crashed session's
        // buffer stayed in memory for good, and a second CLI could be spawned.
        it('New stops every existing session for the project first - running or parked after a crash - and only that project', async () => {
            projects['p1'] = { working_dir: 'C:/w1' };
            sm.sessions = {
                live: { id: 'live', project_id: 'p1', status: 'running' },
                parked: { id: 'parked', project_id: 'p1', status: 'crashed' },
                leaving: { id: 'leaving', project_id: 'p1', status: 'stopping' },
                other: { id: 'other', project_id: 'p9', status: 'running' }
            };
            const socket = io.connect();
            socket.trigger('start-session', { prompt: 'x', project_id: 'p1', mode: 'fresh' }, jest.fn());
            await flush();
            expect(sm.stopSession.mock.calls.map(c => c[0]).sort()).toEqual(['live', 'parked']);
            expect(sm.startSession).toHaveBeenCalled();
            expect(sm.stopSession.mock.invocationCallOrder[1]).toBeLessThan(sm.startSession.mock.invocationCallOrder[0]);
        });

        it('Resume still attaches to a live session and stops nothing', async () => {
            projects['p1'] = { working_dir: 'C:/w1' };
            sm.sessions = { live: { id: 'live', project_id: 'p1', status: 'running', working_dir: 'C:/w1' } };
            const socket = io.connect();
            const ack = jest.fn();
            socket.trigger('start-session', { prompt: 'x', project_id: 'p1', mode: 'resume' }, ack);
            await flush();
            expect(sm.stopSession).not.toHaveBeenCalled();
            expect(sm.startSession).not.toHaveBeenCalled();
            expect(ack.mock.calls[0][0]).toMatchObject({ success: true, attached: true });
        });

        it('keeps the prompt it started with in the session\'s history - after the starting client\'s ack, which shows it already (2026-10-24)', async () => {
            projects['p1'] = { working_dir: 'C:/w1' };
            const socket = io.connect();
            const ack = jest.fn();
            socket.trigger('start-session', { prompt: 'Remember PELICAN', project_id: 'p1', mode: 'fresh' }, ack);
            await flush();
            expect(sm.addEventToBuffer).toHaveBeenCalledWith('new-sess', expect.objectContaining({
                type: 'user', content: 'Remember PELICAN', message: { role: 'user', content: 'Remember PELICAN' }, project_id: 'p1'
            }));
            expect(sm.getSessionHistory.mock.invocationCallOrder[0]).toBeLessThan(sm.addEventToBuffer.mock.invocationCallOrder[0]);
        });

        it('keeps nothing for a start with no prompt (a restore)', async () => {
            projects['p1'] = { working_dir: 'C:/w1' };
            io.connect().trigger('start-session', { prompt: '', project_id: 'p1', mode: 'fresh' }, jest.fn());
            await flush();
            expect(sm.startSession).toHaveBeenCalled();
            expect(sm.addEventToBuffer).not.toHaveBeenCalled();
        });

        it('acks {success:false, error} when startSession rejects', async () => {
            sm.startSession.mockRejectedValue(new Error('spawn failed'));
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('start-session', { prompt: 'x', project_id: 'p1' }, ack);
            await flush();

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'spawn failed' });
        });
    });

    // =========================================================================
    // stop-session / restart-session
    // =========================================================================

    describe('stop-session', () => {
        it('stops the session and acks {success:true}', async () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('stop-session', { session_id: 's1' }, ack);
            await flush();

            expect(sm.stopSession).toHaveBeenCalledWith('s1');
            expect(ack).toHaveBeenCalledWith({ success: true });
        });

        it('acks {success:false, error} when stopSession rejects', async () => {
            sm.stopSession.mockRejectedValue(new Error('no such session'));
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('stop-session', { session_id: 's1' }, ack);
            await flush();

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'no such session' });
        });
    });

    describe('restart-session', () => {
        // The project's SAVED model and effort (projects.json) are what a restart
        // runs on (2026-10-29) - the way a change of either reaches a session.
        it("restarts on the project's saved model and effort", async () => {
            projects['p2'] = { working_dir: 'C:/w2', model: 'cfg-model', effort: 'low' };
            sm.sessions['s1'] = { id: 's1', project_id: 'p2' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('restart-session', { session_id: 's1', prompt: 'again' }, ack);
            await flush();

            expect(sm.restartSession).toHaveBeenCalledWith('s1', 'again', 'resume', { model: 'cfg-model', effort: 'low' });
            expect(ack).toHaveBeenCalledWith({ success: true });
        });

        it('a model or effort a client sends is ignored: the saved ones stand', async () => {
            projects['p2'] = { working_dir: 'C:/w2', model: 'cfg-model' };
            sm.sessions['s1'] = { id: 's1', project_id: 'p2' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('restart-session', { session_id: 's1', prompt: 'again', mode: 'new', model: 'client-model', effort: 'max' }, ack);
            await flush();

            expect(sm.restartSession).toHaveBeenCalledWith('s1', 'again', 'new', { model: 'cfg-model', effort: null });
        });

        it('an unknown session restarts on what it already ran', async () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('restart-session', { session_id: 'ghost', prompt: 'p' }, ack);
            await flush();

            expect(sm.restartSession).toHaveBeenCalledWith('ghost', 'p', 'resume', null);
        });

        it('acks {success:false, error} when restartSession rejects', async () => {
            sm.restartSession.mockRejectedValue(new Error('restart failed'));
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('restart-session', { session_id: 's1', prompt: 'p' }, ack);
            await flush();

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'restart failed' });
        });
    });

    describe('join-session', () => {
        it('acks {success:false} for an unknown session', () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('join-session', { session_id: 'ghost' }, ack);

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'Session not found: ghost' });
        });

        it('joins the project room, registers the client, and returns isHistory-tagged history in the ack', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1' };
            const history = [{ type: 'assistant', content: 'old' }];
            sm.getSessionHistory.mockReturnValue(history);
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('join-session', { session_id: 's1' }, ack);

            expect(socket.rooms).toContain('project-p1');
            expect(sm.addClient).toHaveBeenCalledWith('s1', socket.id);
            // FENCE UPDATED DELIBERATELY (2026-07-15): this pin previously asserted
            // the D12 asymmetry (join-session ack history NOT isHistory-tagged).
            // Untagged replay re-entered the frontend announce path as realtime and
            // the screen reader re-read the whole buffer on rejoin — the ack history
            // is now tagged exactly like the join-project replay.
            expect(ack).toHaveBeenCalledWith({
                success: true,
                history: [{ type: 'assistant', content: 'old', is_history: true }],
                start: 0, older: 0, older_counts: {}, total: 1,
                working: false
            });
        });
    });

    // =========================================================================
    // send-input — user-turn buffering + broadcast + CLI forward
    // =========================================================================

    describe('send-input', () => {
        beforeEach(() => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1' };
        });

        it('acks {success:false} for an unknown session and forwards nothing', () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('send-input', { session_id: 'ghost', input: 'hi' }, ack);

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'Session not found: ghost' });
            expect(sm.addEventToBuffer).not.toHaveBeenCalled();
            expect(sm.sendInput).not.toHaveBeenCalled();
            expect(io.emitted).toEqual([]);
        });

        it('string input: buffers a user event, broadcasts it to the project room, forwards the raw string', () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('send-input', { session_id: 's1', input: 'hello there' }, ack);

            const expectedEvent = {
                type: 'user',
                content: 'hello there',
                message: { role: 'user', content: 'hello there' },
                has_images: false,
                image_count: 0,
                timestamp: expect.any(String),
                project_id: 'p1'
            };
            expect(sm.addEventToBuffer).toHaveBeenCalledWith('s1', expect.objectContaining(expectedEvent));

            // The broadcast reuses the SAME event object that was buffered.
            const bufferedEvent = sm.addEventToBuffer.mock.calls[0][1];
            expect(io.emitted).toEqual([{ room: 'project-p1', event: 'session-output', data: bufferedEvent }]);

            expect(sm.sendInput).toHaveBeenCalledWith('s1', 'hello there');
            expect(ack).toHaveBeenCalledWith({ success: true });
        });

        it("carries the sender's client_message_id back on the prompt it broadcasts", () => {
            const socket = io.connect();
            socket.trigger('send-input', { session_id: 's1', input: 'yes', client_message_id: 'c-1' }, jest.fn());

            expect(io.emitted[0].data.client_message_id).toBe('c-1');
            // The CLI is given the input only, never the id.
            expect(sm.sendInput).toHaveBeenCalledWith('s1', 'yes');
        });

        it('a prompt sent with no client_message_id carries none', () => {
            const socket = io.connect();
            socket.trigger('send-input', { session_id: 's1', input: 'yes' }, jest.fn());

            expect(io.emitted[0].data).not.toHaveProperty('client_message_id');
        });

        it('input handed from a crashed session to the live one is buffered in the live one too', () => {
            sm.sessions['live'] = { id: 'live', project_id: 'p1' };
            sm.sendInput.mockReturnValue('live');
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('send-input', { session_id: 's1', input: 'hello' }, ack);

            expect(sm.addEventToBuffer.mock.calls.map(c => c[0])).toEqual(['s1', 'live']);
            expect(ack).toHaveBeenCalledWith({ success: true, session_id: 'live' });
        });

        it('array input with images: display content uses [Image] placeholders, original array is forwarded', () => {
            const socket = io.connect();
            const ack = jest.fn();
            const input = [
                { type: 'text', text: 'look at this' },
                { type: 'image', source: { type: 'base64', data: 'AAAA' } },
                { type: 'mystery' } // unknown block types render as ''
            ];

            socket.trigger('send-input', { session_id: 's1', input }, ack);

            const bufferedEvent = sm.addEventToBuffer.mock.calls[0][1];
            expect(bufferedEvent.content).toBe('look at this [Image] ');
            expect(bufferedEvent.message.content).toBe('look at this [Image] ');
            expect(bufferedEvent.has_images).toBe(true);
            expect(bufferedEvent.image_count).toBe(1);

            // The CLI receives the ORIGINAL blocks, not the display string.
            expect(sm.sendInput).toHaveBeenCalledWith('s1', input);
            expect(sm.sendInput.mock.calls[0][1]).toBe(input);
            expect(ack).toHaveBeenCalledWith({ success: true });
        });

        it('acks {success:false, error} when sendInput throws', () => {
            sm.sendInput.mockImplementation(() => { throw new Error('stdin closed'); });
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('send-input', { session_id: 's1', input: 'hi' }, ack);

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'stdin closed' });
        });
    });

    // =========================================================================
    // clear-session-history / get-sessions-by-workdir / validate-session
    // =========================================================================

    describe('clear-session-history', () => {
        it('clears and acks {success:true}', () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('clear-session-history', { session_id: 's1' }, ack);

            expect(sm.clearSessionHistory).toHaveBeenCalledWith('s1');
            expect(ack).toHaveBeenCalledWith({ success: true });
        });

        it('acks {success:false, error} when the manager throws', () => {
            sm.clearSessionHistory.mockImplementation(() => { throw new Error('no session'); });
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('clear-session-history', { session_id: 's1' }, ack);

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'no session' });
        });
    });

    describe('get-sessions-by-workdir', () => {
        it('returns the matching sessions', () => {
            const sessions = [{ id: 's1', working_dir: 'C:/w' }];
            sm.getSessionsByWorkingDir.mockReturnValue(sessions);
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('get-sessions-by-workdir', { working_dir: 'C:/w' }, ack);

            expect(sm.getSessionsByWorkingDir).toHaveBeenCalledWith('C:/w');
            expect(ack).toHaveBeenCalledWith({ success: true, sessions });
        });

        it('acks {success:false, sessions:[]} when the manager throws', () => {
            sm.getSessionsByWorkingDir.mockImplementation(() => { throw new Error('boom'); });
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('get-sessions-by-workdir', { working_dir: 'C:/w' }, ack);

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'boom', sessions: [] });
        });
    });

    describe('validate-session', () => {
        it('validates an existing sessionId (running → isActive)', () => {
            // 015 B2 (corrected 2026-07-16): was status:'active' — an IMPOSSIBLE value.
            // Real live status is 'running' (or 'starting'); the old fixture + old
            // `=== 'active'` check hid that isActive was ALWAYS false in production.
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', status: 'running' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('validate-session', { project_id: 'p1', session_id: 's1' }, ack);

            expect(ack).toHaveBeenCalledWith({
                success: true, valid: true, session_id: 's1', is_active: true
            });
        });

        it('reports isActive:false for a non-active existing session', () => {
            // 'completed' is a real terminal status (starting/running/stopping/completed).
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', status: 'completed' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('validate-session', { project_id: 'p1', session_id: 's1' }, ack);

            expect(ack).toHaveBeenCalledWith({
                success: true, valid: true, session_id: 's1', is_active: false
            });
        });

        it('reports valid:false with sessionId:null for an unknown sessionId', () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('validate-session', { project_id: 'p1', session_id: 'ghost' }, ack);

            expect(ack).toHaveBeenCalledWith({
                success: true, valid: false, session_id: null, is_active: false
            });
        });

        it('with only a projectId, finds any session belonging to that project', () => {
            // 'running' is the real live status; the old fixture's impossible
            // status:'active' hid that this branch's isActive was always false
            // (same B2 defect as the sessionId branch, fixed 2026-07).
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', status: 'running' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('validate-session', { project_id: 'p1' }, ack);

            expect(ack).toHaveBeenCalledWith({
                success: true, valid: true, session_id: 's1', is_active: true
            });
        });

        it('with only a projectId, a completed session is valid but NOT active', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'p1', status: 'completed' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('validate-session', { project_id: 'p1' }, ack);

            expect(ack).toHaveBeenCalledWith({
                success: true, valid: true, session_id: 's1', is_active: false
            });
        });

        it('with only a projectId and no matching session, reports valid:false', () => {
            sm.sessions['s1'] = { id: 's1', project_id: 'other', status: 'running' };
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('validate-session', { project_id: 'p1' }, ack);

            expect(ack).toHaveBeenCalledWith({
                success: true, valid: false, session_id: null, is_active: false
            });
        });

        it('acks {success:false, valid:false, error} when the manager throws', () => {
            sm.getActiveSessions.mockImplementation(() => { throw new Error('exploded'); });
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('validate-session', { project_id: 'p1' }, ack);

            expect(ack).toHaveBeenCalledWith({
                success: false, valid: false, error: 'exploded'
            });
        });
    });

    // =========================================================================
    // open-folder (child_process mocked — no real explorer windows)
    // =========================================================================

    describe('open-folder', () => {
        it('acks {success:false, error:"Project not found"} for an unknown project without running anything', () => {
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('open-folder', { project_id: 'nope' }, ack);

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'Project not found' });
            expect(execFile).not.toHaveBeenCalled();
        });

        it('opens the project working_dir and acks {success:true, path}', () => {
            execFile.mockImplementation((file, args, opts, cb) => cb(null));
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('open-folder', { project_id: 'p1' }, ack);

            // The folder is one argument, never part of a shell command line.
            expect(execFile).toHaveBeenCalledWith(expect.any(String), ['C:/work/one'], expect.any(Object), expect.any(Function));
            expect(ack).toHaveBeenCalledWith({ success: true, path: 'C:/work/one' });
        });

        it('acks {success:false, error} when the platform command fails', () => {
            execFile.mockImplementation((file, args, opts, cb) => cb(Object.assign(new Error('explorer crashed'), { code: 2 })));
            const socket = io.connect();
            const ack = jest.fn();

            socket.trigger('open-folder', { project_id: 'p1' }, ack);

            expect(ack).toHaveBeenCalledWith({ success: false, error: 'explorer crashed' });
        });
    });

    // =========================================================================
    // safeOn shield across the whole namespace: bad payloads → error acks
    // =========================================================================

    describe('safeOn shield (bad payloads never throw)', () => {
        const ackEvents = [
            'open-folder',
            'start-session',
            'stop-session',
            'restart-session',
            'join-session',
            'send-input',
            'clear-session-history',
            'get-sessions-by-workdir',
            'validate-session'
        ];

        it.each(ackEvents)('%s with a null payload acks {success:false} instead of throwing', async (event) => {
            const socket = io.connect();
            const ack = jest.fn();

            expect(() => socket.trigger(event, null, ack)).not.toThrow();
            await flush();

            expect(ack).toHaveBeenCalledWith(
                expect.objectContaining({ success: false, error: expect.any(String) })
            );
        });
    });
});

// ---------------------------------------------------------------------------
// interrupt-session — the toolbar Stop: end the current TURN, keep the session
// (2026-09-28). stop-session (ends the whole session) is a different event.
// ---------------------------------------------------------------------------
describe('interrupt-session', () => {
    let io, sm;
    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
        io = createFakeIo();
        sm = createFakeSessionManager();
        sm.interruptSession = jest.fn(() => ({ interrupted: true }));
        initializeSocketHandlers(null, sm, () => ({ name: 'P' }), io);
    });

    it('interrupts the session and acks what happened — without stopping it', () => {
        const socket = io.connect();
        const ack = jest.fn();
        socket.trigger('interrupt-session', { session_id: 's1' }, ack);
        expect(sm.interruptSession).toHaveBeenCalledWith('s1');
        expect(sm.stopSession).not.toHaveBeenCalled();
        expect(ack).toHaveBeenCalledWith({ success: true, interrupted: true });
    });

    it('nothing running is a successful ack that says so', () => {
        sm.interruptSession.mockReturnValue({ interrupted: false, reason: 'nothing running' });
        const socket = io.connect();
        const ack = jest.fn();
        socket.trigger('interrupt-session', { session_id: 's1' }, ack);
        expect(ack).toHaveBeenCalledWith({ success: true, interrupted: false, reason: 'nothing running' });
    });

    it('an unknown session acks the error instead of throwing', () => {
        sm.interruptSession.mockImplementation(() => { throw new Error('Session not found: ghost'); });
        const socket = io.connect();
        const ack = jest.fn();
        socket.trigger('interrupt-session', { session_id: 'ghost' }, ack);
        expect(ack).toHaveBeenCalledWith({ success: false, error: 'Session not found: ghost' });
    });
});
