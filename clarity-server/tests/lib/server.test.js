// clarity-server/tests/lib/server.test.js
//
// In-process lifecycle fence for lib/server.js (docs/research/015 T1/T2, H1/H2).
//
// Prior to this file server.js was 0 % covered: the ONLY test that named it
// (tests/cli/cli.test.js) spawns the CLI as a SUBPROCESS, so none of
// startServer/stopServer/stopAllChildSessions/installProcessGuards ran inside
// the jest VM. This file imports the module and drives the real lifecycle with
// the session manager + ACP providers mocked at the module boundary, so a
// regression that makes shutdown skip child cleanup — or that lets a post-listen
// error disarm shutdown (R-4) — now fails green.
//
// Port: 3999 (deliberately NOT a prod/dev port: 3001/3401/5001/5173 are prod and
// OFF LIMITS). No real child process is ever spawned. HTTPS is disabled so no
// certificate/keypair is touched.

import { jest } from '@jest/globals';

const TEST_PORT = '3999';

// --- shared spies (referenced by the mock factories below) ---
const stopSessionMock = jest.fn();
const copilotStopAll = jest.fn();
const grokStopAll = jest.fn();
const codexStopAll = jest.fn();
const loadProjectsMock = jest.fn();
const fetchGitMock = jest.fn();
const setGitCbMock = jest.fn();
const setSessionStopperMock = jest.fn();

// A fresh fake Socket.IO server per test (assigned in beforeEach). The mocked
// initializeSocketHandlers returns whatever `fakeIo` currently points at.
let fakeIo = null;
// The fake session manager instance server.js constructs (captured so tests can
// set its `sessions` map). Rebuilt per test.
let sessionManagerInstance = null;

function makeFakeIo() {
    return {
        use: jest.fn(),
        on: jest.fn(),
        of: jest.fn(() => ({ use: jest.fn(), on: jest.fn(), sockets: new Map() })),
        to: jest.fn(() => ({ emit: jest.fn() })),
        attach: jest.fn(),
        close: jest.fn(),
    };
}

// --- module boundary mocks (no real child process, no real socket server) ---
jest.unstable_mockModule('../../src/DirectCliSessionManager.js', () => ({
    default: jest.fn().mockImplementation(() => {
        sessionManagerInstance = {
            sessions: { s1: {}, s2: {} },
            stopSession: stopSessionMock,
            on: jest.fn(),
        };
        return sessionManagerInstance;
    }),
}));

// Copilot, Codex and Grok are shipped plugins (lib/plugins.js): their providers come from the loader.
jest.unstable_mockModule('../../lib/plugins.js', () => ({
    loadPlugins: jest.fn(async () => ['copilot', 'codex', 'grok']),
    createPluginProviders: jest.fn(() => ({
        copilot: { stopAll: copilotStopAll, on: jest.fn() },
        codex: { stopAll: codexStopAll, on: jest.fn() },
        grok: { stopAll: grokStopAll, on: jest.fn() },
    })),
    pluginDetectors: jest.fn(() => []),
    pluginContext: jest.fn(() => ({})),
    pluginPrograms: jest.fn(async () => []),
    disposePluginProviders: jest.fn(async () => {}),
}));

jest.unstable_mockModule('../../lib/socket/handlers.js', () => ({
    initializeSocketHandlers: jest.fn(() => fakeIo),
    resumeClaudeSession: jest.fn(),
}));

jest.unstable_mockModule('../../lib/socket/unified-handlers.js', () => ({
    attachUnifiedHandlers: jest.fn(),
    resumeAcpSession: jest.fn(),
}));

jest.unstable_mockModule('../../lib/routes/projects.js', () => ({
    default: (req, res, next) => next(),
    getProjectConfig: jest.fn(() => ({})),
    loadProjectsFromConfig: loadProjectsMock,
    projectStore: {},
    fetchGitInfoForAllProjects: fetchGitMock,
    setGitInfoCompleteCallback: setGitCbMock,
    // Registered by startServer so that changing a project's agent ends that
    // project's session server-side. Mocked here for the same reason as the
    // others: this suite must not touch real providers or real config.
    setProjectSessionStopper: setSessionStopperMock,
    sessionCounts: jest.fn(() => ({ total: 0, running: 0 })),
}));

// The model catalog's live layer asks the real agents (it spawns their CLIs),
// so it is a seam here: the test only needs to see that a start asks.
const whenLiveQueriesSettledMock = jest.fn(() => Promise.resolve());
// The model catalog's round-end listener, as the server registers it.
let catalogAskedListener = null;
const onCatalogAskedMock = jest.fn((listener) => { catalogAskedListener = listener; return () => { catalogAskedListener = null; }; });
const reportSavedModelsMock = jest.fn(() => []);

jest.unstable_mockModule('../../lib/modelCatalog/index.js', () => ({
    buildCatalog: jest.fn(() => ({ agents: {} })),
    describeModel: (id) => id,
    offeredModel: jest.fn(() => null),
    onCatalogAsked: onCatalogAskedMock,
    reportSavedModelsNotOffered: reportSavedModelsMock,
    refreshCatalogSources: jest.fn(() => Promise.resolve()),
    whenAgentAsked: jest.fn(() => Promise.resolve()),
    whenLiveQueriesSettled: whenLiveQueriesSettledMock,
}));

jest.unstable_mockModule('../../lib/routes/health.js', () => ({
    default: (req, res, next) => next(),
    noteResumesSessions: jest.fn(),
}));


const serverMod = await import('../../lib/server.js');
const { startServer, stopServer, installProcessGuards } = serverMod;

// Config that keeps the whole test hermetic and off every reserved port.
const baseConfig = () => ({
    serverPort: TEST_PORT,
    https: false,          // never look for certs / bind an HTTPS port
    bindHost: '127.0.0.1', // loopback only — no auth gate, no network exposure
    corsOrigins: ['http://localhost:5174'],
});

describe('lib/server.js in-process lifecycle', () => {
    const savedEnv = {};
    // The full env family that leaks from a Server-A shell and would otherwise
    // change bind/auth behavior mid-test.
    const ENV_KEYS = [
        'PROJECTS_ROOT', 'BIND_HOST', 'SERVER_PORT', 'HTTPS_PORT',
        'CLARITY_ACCESS', 'CLARITY_ALLOW_INSECURE_BIND',
    ];

    beforeEach(() => {
        jest.clearAllMocks();
        fakeIo = makeFakeIo();
        sessionManagerInstance = null;
        fetchGitMock.mockResolvedValue([]);
        // Snapshot + clear the env family so the loopback bind path is taken and
        // no watcher spins up (PROJECTS_ROOT unset → setupProjectsWatcher returns).
        for (const k of ENV_KEYS) {
            savedEnv[k] = process.env[k];
            delete process.env[k];
        }
    });

    afterEach(async () => {
        // Always tear the server down so a test that starts it can't leak a bound
        // socket into the next one.
        try { await stopServer(); } catch { /* already stopped */ }
        for (const k of ENV_KEYS) {
            if (savedEnv[k] === undefined) delete process.env[k];
            else process.env[k] = savedEnv[k];
        }
    });

    test('startServer binds + sets isRunning, stopServer stops all children + flips isRunning', async () => {
        await startServer(baseConfig());

        // Bound + running (isRunning is exported as a live binding).
        expect(serverMod.isRunning).toBe(true);
        expect(serverMod.server).not.toBeNull();
        expect(serverMod.server.listening).toBe(true);
        // loadProjectsFromConfig ran before any bind (fatal-config-before-bind).
        expect(loadProjectsMock).toHaveBeenCalled();

        // The model catalog's live layer runs at start, without waiting for a client.
        expect(whenLiveQueriesSettledMock).toHaveBeenCalled();

        await stopServer();

        // stopAllChildSessions fanned out: every CLI session stopped + EVERY ACP
        // provider's stopAll() invoked. Codex is asserted alongside the other two
        // because shutdown now iterates a provider map — the point of which is
        // that a newly registered agent cannot be forgotten here and leak its
        // spawned CLI as a zombie.
        expect(stopSessionMock).toHaveBeenCalledWith('s1');
        expect(stopSessionMock).toHaveBeenCalledWith('s2');
        expect(copilotStopAll).toHaveBeenCalledTimes(1);
        expect(grokStopAll).toHaveBeenCalledTimes(1);
        expect(codexStopAll).toHaveBeenCalledTimes(1);
        // Flipped back + references cleared.
        expect(serverMod.isRunning).toBe(false);
        expect(serverMod.server).toBeNull();
    });

    test('every round of asking the agents ends with the saved models checked and every page told (2026-12-01)', async () => {
        await startServer(baseConfig());
        expect(onCatalogAskedMock).toHaveBeenCalledTimes(1);
        const told = { emit: jest.fn() };
        fakeIo.to.mockReturnValue(told);

        catalogAskedListener();

        expect(reportSavedModelsMock).toHaveBeenCalledTimes(1);
        expect(fakeIo.to).toHaveBeenCalledWith('global-broadcast');
        expect(told.emit).toHaveBeenCalledWith('models-changed', { catalog: { agents: {} } });

        await stopServer();
        expect(catalogAskedListener).toBeNull();
    });

    test('stopServer after a POST-LISTEN error still runs child cleanup (R-4 regression)', async () => {
        await startServer(baseConfig());
        expect(serverMod.isRunning).toBe(true);

        const boundServer = serverMod.server;
        expect(boundServer.listening).toBe(true);

        // Simulate a transient runtime error AFTER the server is listening
        // (e.g. EMFILE on accept). Pre-fix this flipped isRunning=false via the
        // lifetime 'error' listener, which turned the subsequent stopServer into
        // a no-op and stranded every child. The scoped handler must swallow it
        // without disarming shutdown.
        expect(() => boundServer.emit('error', new Error('EMFILE: too many open files'))).not.toThrow();

        // The running flag survived the runtime error.
        expect(serverMod.isRunning).toBe(true);

        await stopServer();

        // The decisive assertion: cleanup STILL ran. If the post-listen error had
        // disarmed shutdown (the bug), stopServer would have early-returned and
        // none of these spies would have fired.
        expect(stopSessionMock).toHaveBeenCalledWith('s1');
        expect(stopSessionMock).toHaveBeenCalledWith('s2');
        expect(copilotStopAll).toHaveBeenCalledTimes(1);
        expect(grokStopAll).toHaveBeenCalledTimes(1);
        expect(serverMod.isRunning).toBe(false);
    });

    test('a failing stopSession does not abort shutdown (Promise.allSettled)', async () => {
        stopSessionMock.mockImplementation((id) =>
            id === 's1' ? Promise.reject(new Error('stuck child')) : Promise.resolve());

        await startServer(baseConfig());
        // Should resolve despite one child rejecting.
        await expect(stopServer()).resolves.toBeUndefined();

        // Both were attempted; the healthy provider stops still ran.
        expect(stopSessionMock).toHaveBeenCalledWith('s1');
        expect(stopSessionMock).toHaveBeenCalledWith('s2');
        expect(copilotStopAll).toHaveBeenCalledTimes(1);
        expect(grokStopAll).toHaveBeenCalledTimes(1);
        expect(serverMod.isRunning).toBe(false);
    });

    test('startServer is idempotent when already running', async () => {
        await startServer(baseConfig());
        const firstServer = serverMod.server;

        // Second call is a no-op (logs "already running") — same server, no rebind.
        await startServer(baseConfig());
        expect(serverMod.server).toBe(firstServer);
        expect(serverMod.isRunning).toBe(true);
    });

    test('REFUSES a network bind while unlocked (server.js defense-in-depth)', async () => {
        // An unlocked server beyond loopback without the insecure opt-in must
        // THROW before anything is created - server.js's own check, which holds
        // even if a caller skipped loadConfig. Nothing is ever bound, so nothing
        // is exposed on the network during the test.
        await expect(
            startServer({ ...baseConfig(), bindHost: '0.0.0.0' })
        ).rejects.toThrow(/Refusing to listen on 0\.0\.0\.0: this server is unlocked/);
        expect(serverMod.isRunning).toBe(false);
    });

    test('stopServer is a no-op when not running', async () => {
        // Not started in this test — stopServer must early-return without touching
        // the child spies.
        await expect(stopServer()).resolves.toBeUndefined();
        expect(stopSessionMock).not.toHaveBeenCalled();
        expect(copilotStopAll).not.toHaveBeenCalled();
    });

    describe('installProcessGuards', () => {
        const GUARD_EVENTS = ['SIGINT', 'SIGTERM', 'uncaughtException', 'unhandledRejection'];

        test('is SKIPPED under jest: startServer adds no signal/crash listeners', async () => {
            const before = Object.fromEntries(GUARD_EVENTS.map(e => [e, process.listenerCount(e)]));
            await startServer(baseConfig());
            for (const e of GUARD_EVENTS) {
                // JEST_WORKER_ID is set → installProcessGuards() returns early.
                expect(process.listenerCount(e)).toBe(before[e]);
            }
        });

        test('installs exactly once (idempotent) when NOT under jest', () => {
            // Temporarily unmask jest so the guard body actually runs. Everything
            // here is synchronous, so no signal/rejection can fire in the window
            // between install and cleanup.
            const savedWorkerId = process.env.JEST_WORKER_ID;
            const snapshot = Object.fromEntries(
                GUARD_EVENTS.map(e => [e, process.listeners(e).slice()]));
            try {
                delete process.env.JEST_WORKER_ID;

                installProcessGuards();
                const afterFirst = GUARD_EVENTS.map(e => process.listenerCount(e));
                // One handler added per event.
                GUARD_EVENTS.forEach((e, i) =>
                    expect(afterFirst[i]).toBe(snapshot[e].length + 1));

                installProcessGuards(); // second call — guarded by processGuardsInstalled
                GUARD_EVENTS.forEach((e, i) =>
                    expect(process.listenerCount(e)).toBe(afterFirst[i]));
            } finally {
                // Remove only the handlers we added; restore the jest mask.
                for (const e of GUARD_EVENTS) {
                    for (const l of process.listeners(e)) {
                        if (!snapshot[e].includes(l)) process.removeListener(e, l);
                    }
                }
                if (savedWorkerId === undefined) delete process.env.JEST_WORKER_ID;
                else process.env.JEST_WORKER_ID = savedWorkerId;
            }
        });
    });
});
