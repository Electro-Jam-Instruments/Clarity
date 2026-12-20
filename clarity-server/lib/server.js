// clarity-server/lib/server.js
// Main server entry point - Clarity Server

// FIRST, before any other module reads the environment: the machine's settings
// file (lib/machineEnv.js), then this server's own .env (lib/config.js).
import './machineEnv.js';
import express from 'express';
import cors from 'cors';
import http from 'http';
import https from 'https';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import chokidar from 'chokidar';

// File logging — tee console to a rotating file so output survives EVERY run
// mode, not just WinSW service mode. Initialized first so startup output is
// captured too. See lib/logger.js.
import { initFileLogging, say } from './logger.js';
import { readyLine, shouldOpenPage, openPage } from './startup.js';
initFileLogging();

// Routes
import healthRouter, { noteResumesSessions } from './routes/health.js';
import { meantForMiddleware, meantForSocketGuard } from './meantFor.js';
import clientLogRouter, { setViewRequester } from './routes/clientLog.js';
import logLevelRouter from './routes/logLevel.js';
import updateRouter, { readLastUpdateResult, lastUpdateLine, setUpdateBroadcaster, currentUpdateState } from './routes/update.js';
import { createLockedAuthRouter, createRequestDecisionRouter } from './routes/authKeys.js';
import fleetRouter from './routes/fleet.js';
import { createSecurityRouter } from './routes/security.js';
import { createSessionControlRouter } from './routes/sessionControl.js';
import { createJoinRouter } from './routes/joins.js';
import { initJoins } from './joins.js';
import activityRouter from './routes/activity.js';
import { createFrontendRouter, createLocalhostRedirect } from './frontendStatic.js';
import kokoroVoiceRouter, { createKokoroAddonStatic } from './routes/kokoroVoice.js';
import { setKokoroBroadcaster, kokoroStatus, fetchIfWantedAtStart } from './kokoroAddon.js';
import { initActivity, trackClient } from './activity.js';
import { checkCurrentLink, installLayout, codeDir, oldLayoutLine } from './installLayout.js';
import { ExitCode } from './exitCodes.js';
import { writeAgentsInUse } from './agents/inUse.js';
import { buildCatalog, offeredModel, onCatalogAsked, refreshCatalogSources, reportSavedModelsNotOffered, whenAgentAsked, whenLiveQueriesSettled } from './modelCatalog/index.js';
import { initFleet, requestSync, syncOnClientConnect, standAlone, sendToPeer, listChanged, linkApproved } from './fleet.js';
import { initAllowedOrigins, refreshAllowedOrigins, corsOptions, allowedOriginsNow } from './allowedOrigins.js';
import { requestDiscovery, stopLooking } from './tailnetDiscovery.js';
import os from 'os';
import projectsRouter, { getProjectConfig, loadProjectsFromConfig, projectStore, fetchGitInfoForAllProjects, setGitInfoCompleteCallback, setProjectSessionStopper } from './routes/projects.js';
import modelsRouter from './routes/models.js';
import agentsRouter from './routes/agents.js';

// Socket handlers
import { initializeSocketHandlers, resumeClaudeSession } from './socket/handlers.js';
import { setLaunchModelResolver } from './socket/launchModel.js';
import { attachUnifiedHandlers, resumeAcpSession } from './socket/unified-handlers.js';
import { initSessionRecord, takeRecordedSessions, recordSessionStarted, recordSessionEnded, recordSessionWorking, recordSessionHistory, freezeSessionRecord, resumeRecordedSessions } from './sessionRecord.js';

// Who can use this server: locked (paired keys, lib/authKeys.js) or unlocked
// (open); lib/access.js decides at every start.
import { createAuthMiddleware, createSocketAuthGuard, takesPartInSet, bodyReaders } from './auth.js';
import { initAccess, isLocked } from './access.js';
import { watchLockedSockets, onSetChange, setPeerSend, setNode, activeMembers, awayServers, ownIdentity, nextCounter, requestCount } from './authKeys.js';
import { attachPairRequestSockets, waitingRequests, handleLinkApprovals } from './pairRequests.js';
import { watchListeners, relisten, listeningHost, hostFor, listenOf } from './listen.js';
import { initUsage } from './keyUsage.js';
import { initControlLog } from './controlLog.js';
import { initSessionControl, noteWorking as notePassWorking, noteEnded as notePassEnded } from './sessionControl.js';
import { setSelfPorts, listInstances } from './instances.js';
import { siblingInstances, olderSiblingRunning, normalizeWorkingDir } from './siblingGuard.js';
import { initFolderClaims, releaseAllFolders, watchFoldersElsewhere } from './folderClaims.js';
import { migrateSharedConfigNames } from './configNames.js';
import { initServerIdentity, serverIdentity, machineAddresses } from './serverIdentity.js';
import { getServerRole, isProduction } from '../src/serverRole.js';

// Session manager — Node spawns the Claude CLI directly (no Python bridge or SDK involved)
import DirectCliSessionManager from '../src/DirectCliSessionManager.js';

// ACP providers (GitHub Copilot + Grok CLI + OpenAI Codex)
import CopilotProvider from '../src/providers/copilot/CopilotProvider.js';
import GrokProvider from '../src/providers/grok/GrokProvider.js';
import CodexProvider from '../src/providers/codex/CodexProvider.js';

// Config for HTTPS and loading configuration
// Note: config.js handles dotenv loading early to ensure CORS_ORIGINS is available
import { getCertPath, getKeyPath, certsExist, loadConfig, projectsRoot, checkNetworkExposure, envFileFor, getConfigDir, isTemporaryRun, isTestRun, testReconnectAttempts, testRefusesCors, launcherBindHost, launcherOpensPage, forgetStartSettings } from './config.js';

// Update checker
import { logUpdateNotice, getCurrentVersion } from './update-checker.js';

// Get __dirname equivalent for ES modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Module-level state
let app = null;
let server = null;      // HTTP server
let httpsServer = null; // HTTPS server (optional)
let io = null;
let stopWatchingFolders = null;
let sessionManager = null;
// sessionType -> ACP provider. Held at module scope so stopServer and the
// process guards can stop their child processes. A MAP rather than one variable
// per agent: shutdown iterates it, so an agent added below cannot be forgotten
// there and leak a spawned CLI as a zombie.
let acpProviders = {};
let isRunning = false;
let projectsWatcher = null; // File watcher for projects.json
let agentsUpdatedWatcher = null; // File watcher for the agents' updater's mark (agents-updated.json)
let stopCatalogEvents = null; // Unsubscribes this start from the model catalog's rounds
let processGuardsInstalled = false;
let shuttingDown = false;
// What came back after this start: broadcast when the sessions are
// resumed, and sent again to each client that connects - reconnecting usually
// takes longer than resuming.
let restoreNotice = null;

/**
 * Create and configure the Express app
 * @param {Object} config - Configuration object
 * @returns {express.Application}
 */
function createApp(config) {
    const app = express();

    // WHICH APP PAGES THIS SERVER ANSWERS: the fleet's, plus its own and
    // whatever .env CORS_ORIGINS adds (lib/allowedOrigins.js) - and, locked,
    // any home-network page, which can read only refusals without a key. A function,
    // not a list, so a server added to the fleet is answered without a restart.
    // FIRST, before everything: a page this refuses cannot read even /health, so
    // it cannot tell this server from a dead one.
    app.use(cors(testRefusesCors() ? { origin: false } : corsOptions()));   // a test run may answer as an older build does

    // THE APP ITSELF (lib/frontendStatic.js) - public, before the keys:
    // a browser loads the page before it can present one. Nothing when this
    // checkout has no built app (Vite serves it in development).
    const frontend = createFrontendRouter({ distDir: path.join(__dirname, '..', '..', 'frontend', 'dist'), reconnectAttempts: testReconnectAttempts(), speechTrace: !isProduction() });
    // On this computer a locked server's page lives at localhost only (frontendStatic.js).
    if (frontend) app.use(createLocalhostRedirect({ port: config.serverPort, isLocked, listensOn: () => listeningHost() || config.bindHost }), frontend);
    // The Kokoro voice add-on's files: public like the app, for any page.
    app.use(createKokoroAddonStatic());

    // A REQUEST A PAGE MEANT FOR ANOTHER SERVER (lib/meantFor.js): refused
    // before the keys, so this server neither acts on it nor counts it as a key's use.
    app.use(meantForMiddleware);

    // Access keys BEFORE ANYTHING READS A BODY: when keys are configured every
    // route checks them, EXCEPT the public paths the middleware lists itself.
    // Mounting it before the body parsers and all routers means no handler -
    // including /api/updates and the key API itself - runs unchecked, and a
    // caller without a key cannot make this server read 10 MB first.
    app.use(createAuthMiddleware());

    // A SIGNED BODY IS CHECKED AS IT IS READ (lib/auth.js bodyReaders).
    app.use(bodyReaders());

    // Mount routes (protected by the middleware above when keys are set)
    app.use(healthRouter);
    // A locked server's key routes and its joins (TODO 023, 7.6). An unlocked
    // server has no keys, so none of them exists there (404).
    const lockedAuthRouter = express.Router().use(createLockedAuthRouter({ port: config.serverPort, bindHost: config.bindHost }), createJoinRouter());
    // An unlocked server has one of them: deciding a waiting request - its links (issue #64).
    const decisionRouter = createRequestDecisionRouter();
    app.use((req, res, next) => (isLocked() ? lockedAuthRouter(req, res, next) : decisionRouter(req, res, next)));
    app.use(fleetRouter);       // the shared server list, one entry per identity (017)
    app.use(createSecurityRouter({ port: config.serverPort }));   // a locked server's settings (TODO 023)
    app.use(createSessionControlRouter());   // Clarity to Clarity control (TODO 023, 4.5)
    app.use(clientLogRouter);   // browser diagnostics -> this server's log
    app.use(logLevelRouter);    // turn ACP/event logging up and down at runtime
    app.use(updateRouter);      // side-by-side self-update (POST /api/update)
    app.use(kokoroVoiceRouter); // the Kokoro voice add-on: its state, and fetching it
    app.use(activityRouter);    // is it quiet? which sessions are working (GET /api/activity)
    app.use(projectsRouter);
    app.use(modelsRouter);
    app.use(agentsRouter);

    // NOTE: the /api/debug/messages and /api/debug/normalizer endpoints were DELETED
    // (docs/research/009 H2) along with their only senders — the frontend/shared debug
    // telemetry loops. Each did a synchronous multi-hundred-KB writeFileSync on the
    // event loop for every client's 2s POST, in production.

    return app;
}

/**
 * Start the Clarity server
 * @param {Object} config - Configuration object
 * @returns {Promise<void>}
 */
export async function startServer(config = {}) {
    if (isRunning) {
        console.log('Server is already running');
        return;
    }

    // Merge with environment variables (SERVER_PORT, HTTPS_PORT from batch file)
    const serverPort = config.serverPort || (process.env.SERVER_PORT || '3001').toString().trim();
    const finalConfig = {
        serverPort: serverPort,
        corsOrigins: config.corsOrigins,
        trustedOrigins: config.trustedOrigins || [],
        https: config.https !== undefined ? config.https : 'auto',
        // HTTPS port from env var (batch file) or CLI config, or default pattern: 30xx -> 34xx
        httpsPort: config.httpsPort || (process.env.HTTPS_PORT ? parseInt(process.env.HTTPS_PORT) : (parseInt(serverPort) + 400)),
        // Network binding (loopback-only unless configured)
        bindHost: config.bindHost || (process.env.BIND_HOST ? process.env.BIND_HOST.trim() : '127.0.0.1'),
        allowInsecureBind: config.allowInsecureBind === true,
        // Locked or unlocked (lib/config.js resolveAccessState; a caller that skips loadConfig: unlocked).
        accessStart: config.accessStart || { locked: false, access: null, problem: null, file: null }
    };

    // Defense-in-depth: the same exposure rule loadConfig applies, so a
    // programmatic caller that skips loadConfig can never expose an
    // unlocked, code-executing server. A locked server needs a key from every caller.
    if (!finalConfig.accessStart.locked) {
        const exposure = checkNetworkExposure(finalConfig);
        if (!exposure.ok) throw new Error(exposure.message);
    }
    // Read: nothing this server starts may inherit them (lib/config.js).
    forgetStartSettings();

    // Which device used which key - per port: a dev and a prod server under one account must not share it.
    initUsage(path.join(getConfigDir(), `auth-usage-${finalConfig.serverPort}.json`));

    setSelfPorts({ port: parseInt(finalConfig.serverPort, 10), https_port: parseInt(finalConfig.httpsPort, 10) });
    // WHICH SERVER THIS IS - settled once and saved (lib/serverIdentity.js).
    // (Under jest, a test server must not write into the developer's own .env.)
    const writesNothing = process.env.NODE_ENV === 'test' || isTemporaryRun();   // see isTemporaryRun (config.js)
    // OLD CONFIGURATION NAMES are renamed before projects.json is read - unless
    // an older Clarity server shares the files (lib/configNames.js). A run that
    // writes nothing neither renames nor asks the other servers.
    await migrateSharedConfigNames(projectsRoot(), {
        olderSibling: writesNothing ? null : await olderSiblingRunning(siblingInstances(listInstances())),
        temporary: writesNothing
    });
    // The project store (projects.js does not load it on import). Fatal config
    // errors (missing/bad PROJECTS_ROOT) throw ProjectConfigError BEFORE
    // anything binds a port or spawns a child; the entry point (the auto-start
    // below) converts error.exitCode to the process exit code. Runtime reloads
    // of the same function are caught by their callers and must never exit
    // the process (docs/research/007 R-1/H2).
    loadProjectsFromConfig();
    if (isTestRun()) stopLooking('A test run does not look for servers on Tailscale');   // see isTestRun (config.js)
    initServerIdentity({ port: parseInt(finalConfig.serverPort, 10), envFileFor: writesNothing ? null : envFileFor });
    console.log(`[IDENTITY] Server identity: id=${serverIdentity().server_id}, name=${serverIdentity().server_name}`);
    // ONE LIVE SESSION PER PROJECT FOLDER ON THIS MACHINE (lib/folderClaims.js):
    // claimed beside the shared projects.json. A run that writes nothing shares nothing.
    initFolderClaims({
        root: writesNothing ? null : projectsRoot(),
        port: parseInt(finalConfig.serverPort, 10),
        role: getServerRole(),
        server_name: serverIdentity().server_name,
        nameOf: projectNameFor
    });
    // WHO CAN USE THIS SERVER (TODO 023): the state decided for this start.
    initAccess({
        start: finalConfig.accessStart,
        accessFile: writesNothing ? null : finalConfig.accessStart.file,
        temporaryPort: isTemporaryRun() ? parseInt(finalConfig.serverPort, 10) : null,
        server_id: serverIdentity().server_id,
        server_name: serverIdentity().server_name,
        broadcast: (event, payload) => io?.to('global-broadcast').emit(event, payload),
        // WHERE IT LISTENS (TODO 023, 4.8): changed in place, no restart (lib/listen.js).
        relisten: (listen) => relisten(hostFor(listen)),
        listenNow: () => listenOf(listeningHost() || finalConfig.bindHost),
        listenByLauncher: () => !!launcherBindHost()
    });
    // <root>\current READS THROUGH (lib/installLayout.js, Server-B 2026-10-31):
    // a link naming this version but reading empty is rebuilt here.
    if (!writesNothing) {
        const link = checkCurrentLink();
        if (link.state === 'failed') console.warn(`[INSTALL] ${installLayout()?.current} does not read through and could not be rebuilt: ${link.reason}`);
    }

    // Set below, once the certificates are read: is HTTPS listening?
    let httpsEnabled = false;

    // THE FLEET LIST (lib/fleet.js): kept per instance, shared between servers.
    initFleet({
        selfId: serverIdentity().server_id,
        selfName: serverIdentity().server_name,
        selfRole: getServerRole(),
        locked: () => isLocked(),           // an unlocked server links and shares (issue #64)
        // THE ADDRESSES THIS SERVER LISTENS ON:
        // from where it is bound right now, and its https port only when HTTPS
        // runs (lib/serverIdentity.js). Never localhost or 127.0.0.1. Asked
        // again at each statement, so a new IP is published.
        selfAddresses: () => machineAddresses(finalConfig.serverPort, httpsEnabled ? finalConfig.httpsPort : null, listeningHost() || finalConfig.bindHost),
        filePath: writesNothing ? null : path.join(getConfigDir(), `fleet-${serverIdentity().server_id}.json`),
        inSet: () => takesPartInSet(),
        identity: () => ownIdentity(),      // signs every call to a member (lib/serverKeys.js)
        nextCount: () => nextCounter(),     // the counter each statement carries
        requestCount: () => requestCount(), // each signed request's place among this server's (review M1)
        // The members of its set, and those that need to rejoin it (identity step 2, lib/serverSet.js).
        members: () => activeMembers(),
        away: () => awayServers(),
        // A server removed from the set is listed by the set, never by the list's word (review M5).
        wasMember: (server_id) => !!setNode()?.isDropped(server_id),
        // Every sync is the set's exchange with each member: records and the list both ways.
        syncSet: () => setNode()?.requestSync('a sync') || Promise.resolve(),
        onChange: (servers) => {
            // The fleet decides which app pages are answered, so it is
            // rebuilt here - a machine added anywhere is reachable at once.
            refreshAllowedOrigins();
            io?.to('global-broadcast').emit('fleet-changed', { servers });
        }
    });
    // AN APPROVED LINK REQUEST links the asking server (issue #64).
    handleLinkApprovals(linkApproved);
    // THE SET'S WAY OUT (identity step 2): every message of the set is one signed
    // call through the fleet's transport. A temporary run shares nothing.
    if (!isTemporaryRun()) setPeerSend(sendToPeer, { addresses: () => machineAddresses(finalConfig.serverPort, httpsEnabled ? finalConfig.httpsPort : null, listeningHost() || finalConfig.bindHost) });
    // The set changed who is listed: every page hears the list; out of a set, the other servers go from it.
    onSetChange(() => { if (setNode()?.view().mode !== 'member') standAlone(); listChanged(); });   // by what the set IS, never a field an event lacks

    // The socket layer asks this which model a project is started on, so what a
    // session RUNS is what the app shows (2026-10-30).
    setLaunchModelResolver(offeredModel, whenAgentAsked);

    // EVERY ROUND OF ASKING THE AGENTS ENDS IN AN EVENT (2026-12-01): the first
    // at this start, and every reload after it. Each page takes the new lists
    // from 'models-changed' (no reload, no asking again), and every project
    // saved on a model its agent does not offer here now is said once in the
    // log. Nothing is rewritten.
    stopCatalogEvents?.();
    stopCatalogEvents = onCatalogAsked(() => {
        reportSavedModelsNotOffered(projectStore);
        io?.to('global-broadcast').emit('models-changed', { catalog: buildCatalog() });
    });

    initAllowedOrigins({
        port: parseInt(finalConfig.serverPort, 10),
        httpsPort: parseInt(finalConfig.httpsPort, 10) || null,
        extra: finalConfig.corsOrigins,
        trusted: finalConfig.trustedOrigins,
        locked: isLocked
    });
    const answering = allowedOriginsNow();
    console.log('[CORS] Answering app pages on ' + answering.hosts.join(', ') + ' at ports ' + answering.ports.join(', ') + (answering.extra.length ? ', plus ' + answering.extra.join(', ') : ''));
    console.log('[CORS] Trusted without a key: its own page' + (finalConfig.trustedOrigins.length ? ', ' + finalConfig.trustedOrigins.join(', ') : '') + ' (CORS_ORIGINS)');

    // WHAT WAS RUNNING BEFORE THIS START (lib/sessionRecord.js): taken now,
    // before anything can start, and resumed once the server is listening.
    initSessionRecord({
        file: writesNothing ? null : path.join(getConfigDir(), `running-sessions-${finalConfig.serverPort}.json`),
        history: writesNothing ? null : path.join(getConfigDir(), `running-history-${finalConfig.serverPort}`)
    });
    const sessionsToResume = takeRecordedSessions();
    noteResumesSessions(sessionsToResume.length > 0);   // /health: this boot says its own return
    const startedAt = new Date().toISOString();
    restoreNotice = null;

    // Create app
    app = createApp(finalConfig);

    // Always create HTTP server (for localhost access)
    server = http.createServer(app);

    // Initialize the session manager — Node spawns the Claude CLI directly.
    // (The direct subprocess manager is the only session manager.)
    sessionManager = new DirectCliSessionManager();
    // Model ids in the words the app shows - from the model catalog.
    sessionManager.describeModel = (id) => {
        if (!id) return null;
        try {
            for (const entry of Object.values(buildCatalog()?.agents || {})) {
                const m = (entry?.models || []).find(x => x.id === id);
                if (m) return m.short_name || m.name || id;
            }
        } catch { /* the id itself */ }
        return id;
    };

    // Create HTTPS server if enabled and certs exist
    if (finalConfig.https !== false) {  // 'auto' or true
        if (certsExist()) {
            try {
                const httpsOptions = {
                    key: fs.readFileSync(getKeyPath()),
                    cert: fs.readFileSync(getCertPath())
                };
                httpsServer = https.createServer(httpsOptions, app);
                httpsEnabled = true;
                console.log('🔐 HTTPS enabled with certificates from ~/.clarity-server/');
            } catch (error) {
                console.warn('⚠️ Failed to load SSL certificates:', error.message);
                console.warn('   Running HTTP only. Use "node bin/generate-cert.js" to create certificates.');
            }
        } else if (finalConfig.https === true) {
            // Explicitly requested HTTPS but no certs
            throw new Error(
                'HTTPS requested but no certificates found.\n' +
                'Run "node bin/generate-cert.js" to create self-signed certificates.'
            );
        } else {
            // Auto mode, no certs - just use HTTP
            console.log('ℹ️ No SSL certificates found. Running HTTP only.');
            console.log('   Run "node bin/generate-cert.js" to enable HTTPS.');
        }
    }

    // Initialize Socket.IO on HTTP server (always available for localhost)
    io = initializeSocketHandlers(server, sessionManager, getProjectConfig);

    // Update progress and "going offline" reach EVERY connected client.
    setUpdateBroadcaster((event, payload) => io.to('global-broadcast').emit(event, payload));
    // And the Kokoro voice add-on's state, as it changes.
    setKokoroBroadcaster((event, payload) => io.to('global-broadcast').emit(event, payload));
    // Every control action is recorded, and every page told of one the app did
    // not make (stage 1).
    initControlLog({
        file: writesNothing ? null : path.join(getConfigDir(), `control-log-${finalConfig.serverPort}.jsonl`),
        server_id: serverIdentity().server_id,
        broadcast: (event, payload) => io.to('global-broadcast').emit(event, payload),
        project_name: (id) => projectStore[id]?.name || null
    });

    // A client connecting is one of the moments the fleet syncs (no timer -
    // Brett, 2026-10-19). One leaving is not (lib/fleet.js).
    syncOnClientConnect(io);
    // "What do your pages see?" (routes/clientLog.js): each page connected here posts its view once.
    setViewRequester(() => { const room = io.sockets.adapter.rooms.get('global-broadcast'); io.to('global-broadcast').emit('report-view', {}); return room ? room.size : 0; });
    io.on('connection', (socket) => {
        trackClient(socket);   // is the app being used? (GET /api/activity)
        if (restoreNotice) socket.emit('sessions-restored', restoreNotice);
        // Whether this server has the Kokoro voice: each page learns it as it connects.
        socket.emit('kokoro-voice-state', kokoroStatus());
        // A page that connects while requests wait opens the approve dialog for each (5.6): a
        // locked server's pairings and joins, an unlocked one's links (issue #64).
        const waiting = waitingRequests();
        for (const r of waiting) socket.emit('pair-request', { server_id: serverIdentity().server_id, ...r, waiting: waiting.length });
    });

    // The key check on the Socket.IO handshake (none on an unlocked server), for
    // the default namespace and the /unified (ACP) namespace.
    const socketGuard = createSocketAuthGuard();
    // ...after refusing a socket a page meant for another server (lib/meantFor.js).
    io.use(meantForSocketGuard);
    io.of('/unified').use(meantForSocketGuard);
    io.use(socketGuard);
    io.of('/unified').use(socketGuard);
    watchLockedSockets(io);
    attachPairRequestSockets(io);   // "Ask to pair": the requester's own namespace, no key (TODO 023, 7.5)
    initJoins({ io, port: parseInt(finalConfig.serverPort, 10), httpsPort: parseInt(finalConfig.httpsPort, 10) || null });   // joining servers (7.6)

    // If HTTPS is enabled, also attach Socket.IO to HTTPS server for secure wss://
    // This allows both ws://localhost:3001 (local dev) and wss://IP:3401 (network)
    if (httpsEnabled && httpsServer) {
        io.attach(httpsServer);
        console.log('🔌 Socket.IO attached to both HTTP and HTTPS servers');
    }

    // Initialize ACP providers and attach unified handlers on /unified namespace
    // Completely isolated from the Claude Code handlers on the default namespace.
    // Routing: the client's declared sessionType, else projects.json session_type,
    // else Copilot. The KEYS here are those session types — see
    // shared/config/sessionTypes.js.
    acpProviders = {
        copilot: new CopilotProvider(),
        grok: new GrokProvider(),
        codex: new CodexProvider(),
    };
    attachUnifiedHandlers(io, acpProviders);
    initActivity({ sessionManager, acpProviders });

    // Changing a project's agent must END that project's session, and only the
    // server can guarantee it — the browser that asked may be closed, offline,
    // or one of several. Registered here because this is where the providers
    // live; routes/projects.js must not import them.
    //
    // Matched on working directory, not project id: a session records the
    // COMPOSITE key its client sent ("serverId:projectId"), while the routes
    // know the plain project_id. The directory is the identifier both agree on.
    setProjectSessionStopper((workingDir) => {
        let stopped = 0;
        for (const provider of Object.values(acpProviders)) {
            stopped += provider.stopSessionsForWorkingDir?.(workingDir) || 0;
        }
        return stopped;
    });
    console.log(`🤖 ACP providers initialized (${Object.keys(acpProviders).join(', ')}), /unified namespace ready`);

    // THE RUNNING-SESSIONS RECORD: every start and end, from Claude and
    // each ACP agent, so a restart can resume what was running.
    sessionManager.on('session-started', (d) => recordSessionStarted({ ...d, agent: 'claude' }));
    sessionManager.on('session-ended', recordSessionEnded);
    sessionManager.on('session-working', recordSessionWorking);
    // ...and what each Claude session shows, saved at the end of every turn.
    sessionManager.on('session-output', ({ session_id: sessionId, event }) => {
        if (event?.type !== 'result') return;
        const s = sessionManager.sessions[sessionId];
        if (s) recordSessionHistory(s.project_id, sessionManager.getSessionHistory(sessionId));
    });
    for (const [agent, provider] of Object.entries(acpProviders)) {
        provider.on('session-started', (d) => recordSessionStarted({ ...d, agent }));
        provider.on('session-ended', recordSessionEnded);
        provider.on('session-working', recordSessionWorking);
    }

    // CLARITY TO CLARITY CONTROL (TODO 023, 4.5): every running session, each
    // with how to restart it with resume - the switch restarts them between
    // turns to give them passes. The turn-end signal is 'session-working'.
    initSessionControl({
        io,
        broadcast: (event, payload) => io.to('global-broadcast').emit(event, payload),
        server_id: serverIdentity().server_id,
        server_name: serverIdentity().server_name,
        address: () => `http://127.0.0.1:${finalConfig.serverPort}`,
        nameOf: (project_id) => projectNameFor({ project_id }),
        sessions: () => [
            ...sessionManager.getActiveSessions().filter(s => s.status === 'running').map(s => ({
                session_id: s.id, project_id: s.project_id, session_name: projectNameFor({ project_id: s.project_id }),
                working: sessionManager.isWorking(s.id),
                restart: () => sessionManager.restartSession(s.id, '', 'resume', null)
            })),
            ...Object.values(acpProviders).flatMap(provider => [...provider.sessions.values()].map(s => ({
                session_id: s.id, project_id: s.project_id, session_name: projectNameFor({ project_id: String(s.project_id || '').split(':').slice(1).join(':'), workingDir: s.working_dir }),
                working: s.state === 'prompting',
                restart: async () => { provider.stopSession(s.id); await resumeAcpSession(acpProviders, { project_id: s.project_id }); }
            })))
        ]
    });
    for (const emitter of [sessionManager, ...Object.values(acpProviders)]) {
        emitter.on('session-working', notePassWorking);
        emitter.on('session-ended', notePassEnded);
    }

    // Crash/signal guards: without these, one unhandled exception (or a console
    // Ctrl+C) kills the server with NO cleanup and strands every spawned
    // claude/copilot/grok child as a zombie on Windows.
    installProcessGuards();

    // Register callback to notify clients when git info fetch completes
    // This emits ONE event after ALL git info is fetched (not per-project)
    setGitInfoCompleteCallback(({ updatedCount, elapsed }) => {
        if (io && updatedCount > 0) {
            const projectCount = Object.keys(projectStore).length;
            io.to('global-broadcast').emit('projects-config-changed', {
                timestamp: Date.now(),
                project_count: projectCount,
                git_info_updated: true
            });
            console.log(`[CONFIG] Notified clients: git info ready for ${updatedCount} projects`);
        }
    });

    // Now that callback is registered, fetch git info for initial project load.
    // Fire-and-forget: a rejection here must never become an unhandledRejection
    // (the process guards treat those as fatal).
    Promise.resolve(fetchGitInfoForAllProjects()).catch(e =>
        console.warn('[CONFIG] Initial git info fetch failed:', e?.message || e));

    // Set up file watcher for projects.json to notify clients of config changes
    setupProjectsWatcher();
    // ANOTHER CLARITY SERVER HERE TAKES OR FREES A PROJECT FOLDER
    // (lib/folderClaims.js): every page reads the list again - the rail's "In
    // use on production, port 3001" comes and goes - and hears once each
    // project that is free now.
    stopWatchingFolders = watchFoldersElsewhere((changes) => {
        const namesAt = (folder) => Object.values(projectStore)
            .filter(p => p.working_dir && normalizeWorkingDir(p.working_dir) === folder).map(p => p.name || p.project_id);
        for (const c of changes) {
            const by = c.after || c.before;
            console.log(`[CLAIMS] ${c.after ? 'In use' : 'Free'}: ${namesAt(c.folder).join(', ') || c.folder} (Clarity ${by.role} on port ${by.port})`);
        }
        // Each with the claim that went: a page showing two servers that share
        // these folders hears the same claim from both, and says it once.
        const freed = changes.filter(c => !c.after).flatMap(c => namesAt(c.folder).map(name => ({ name, claim: c.before.claim })));
        io?.to('global-broadcast').emit('projects-config-changed', {
            timestamp: Date.now(),
            project_count: Object.keys(projectStore).length,
            folders_in_use: true,
            ...(freed.length ? { freed } : {})
        });
    });
    // ...and for the agents' updater's mark, so an agent updated while this
    // server runs is asked again (a test run asks no real agent).
    if (!writesNothing) setupAgentsUpdatedWatcher();

    // Bind to the configured interface (loopback by default; 0.0.0.0 opt-in via
    // BIND_HOST, which the exposure check above allowed only with enforced keys
    // or the explicit insecure opt-in).
    const bindHost = finalConfig.bindHost || '127.0.0.1';
    return new Promise((resolve, reject) => {
        let httpStarted = false;
        let httpsStarted = !httpsEnabled; // If no HTTPS, mark as "started"
        let settled = false; // resolved or rejected exactly once — guards double-settle

        // Startup-scoped bind-failure handler. A pre-'listening' error
        // (EADDRINUSE/EACCES) must fail startup fast (reject → the entry point
        // maps error.exitCode to a non-zero process exit). It is REMOVED once
        // both servers are listening (see checkAllStarted) and replaced by
        // onRuntimeError, so a LATER transient error (e.g. EMFILE on accept) can
        // no longer flip isRunning=false and thereby silently disarm
        // stopServer()'s child cleanup (docs/research/015 R-4/T2).
        const onStartupError = (error) => {
            if (settled) return;
            settled = true;
            isRunning = false;
            server.removeListener('error', onStartupError);
            if (httpsServer) httpsServer.removeListener('error', onStartupError);
            reject(error);
        };

        // Post-'listening' error handler: the server is already up, so a runtime
        // error must NOT tear down isRunning (that would no-op a later stopServer
        // and strand every spawned child). Log it and keep serving — the socket
        // reference stays valid so an operator Ctrl+C still runs full cleanup.
        const onRuntimeError = (error) => {
            console.error(`[SERVER] Runtime error after startup (server stays up, shutdown cleanup preserved): ${error?.message || error}`);
        };

        const checkAllStarted = () => {
            if (httpStarted && httpsStarted && !settled) {
                settled = true;
                isRunning = true;

                // Startup succeeded — retire the fail-fast startup handler and
                // install the benign runtime handler on both servers so a later
                // transient 'error' cannot disable shutdown cleanup.
                server.removeListener('error', onStartupError);
                server.on('error', onRuntimeError);
                if (httpsServer) {
                    httpsServer.removeListener('error', onStartupError);
                    httpsServer.on('error', onRuntimeError);
                }

                const httpUrl = `http://localhost:${finalConfig.serverPort}`;
                // The detail, for the log; the one line, for the screen (lib/startup.js).
                console.log(`[SERVER] Listening on ${bindHost}: HTTP ${finalConfig.serverPort}, ${httpsEnabled ? `HTTPS ${finalConfig.httpsPort}` : 'no HTTPS (run "node bin/generate-cert.js")'}; ${isLocked() ? 'locked' : 'unlocked'}; working directory ${process.cwd()}`);
                say(readyLine({ version: getCurrentVersion(), port: finalConfig.serverPort, locked: isLocked() }));
                if (shouldOpenPage({ asked: launcherOpensPage() })) openPage(httpUrl);

                resolve();
            }
        };

        // Its connections followed, and where it listens, so a locked server can
        // change that in place (lib/listen.js).
        watchListeners([server, httpsEnabled ? httpsServer : null], bindHost);
        // Start HTTP server. Attach the startup error handler BEFORE listen so a
        // synchronous bind refusal (EADDRINUSE/EACCES) is caught and fails fast.
        server.on('error', onStartupError);
        server.listen(finalConfig.serverPort, bindHost, () => {
            httpStarted = true;
            // DID THE LAST UPDATE WORK? The server that ran it is gone - this
            // process is its replacement - so the only evidence that crossed
            // the gap is the file the updater wrote. Logged on every start so
            // a failed update is discoverable from the log alone, and served
            // to clients at /api/update/last so the app can say it out loud
            // once it reconnects.
            try {
                const line = lastUpdateLine(readLastUpdateResult());
                if (line) console.log(line);
            } catch { /* never let a diagnostic stop the server starting */ }
            checkAllStarted();
            // This server starting is one of the moments the fleet syncs
            // (never from a temporary run: it shares nothing). The set's start
            // sync first: a server that was off hears where its set stands, and
            // signs nothing before it has (Rule A).
            if (!isTemporaryRun()) { setNode()?.start(); requestSync('this server started'); }
            // The Kokoro voice, when addons/kokoro.wanted asks for it: the
            // installer's -WithKokoro, or an update from an install that had it
            // (lib/kokoroAddon.js wantedAtStart).
            if (!isTemporaryRun()) fetchIfWantedAtStart();
            // ...and of looking for servers on Tailscale (lib/tailnetDiscovery.js) -
            // never from a test run either: it would ask the real Tailscale and machines.
            if (!writesNothing) requestDiscovery();
            // What this server launches for each agent, for the agents' updater
            // (lib/agents/inUse.js) - in the background, never holding the start.
            if (!writesNothing) writeAgentsInUse(path.join(getConfigDir(), `agents-in-use-${finalConfig.serverPort}.json`));
            // BACK UP AFTER A RESTART: resume what was running, the way a
            // client's Resume would, and tell every client - both namespaces -
            // so it rejoins them and says so once (see restoreNotice).
            // AFTER the first model check (2026-10-30): a project starts on its
            // saved model when the agent offers it, and before the agents have
            // said what they offer there is no list to check it against. The
            // check's own end is the signal.
            whenLiveQueriesSettled().catch(() => {}).then(() => resumeRecordedSessions(sessionsToResume, {
                resume: (e) => (e.agent === 'claude'
                    ? resumeClaudeSession(sessionManager, getProjectConfig, e)
                    : resumeAcpSession(acpProviders, e)),
                nameOf: projectNameFor,
                broadcast: (result) => {
                    restoreNotice = { ...result, server_name: serverIdentity().server_name, server_started_at: startedAt };
                    io?.to('global-broadcast').emit('sessions-restored', restoreNotice);
                    io?.of('/unified').emit('sessions-restored', restoreNotice);
                }
            })).catch((e) => console.error(`[RESTORE] ${e.message}`));
        });

        // Start HTTPS server if enabled
        if (httpsEnabled && httpsServer) {
            httpsServer.on('error', onStartupError);
            httpsServer.listen(finalConfig.httpsPort, bindHost, () => {
                httpsStarted = true;
                checkAllStarted();
            });
        }
    });
}

/**
 * A project's name for the restore message: by id (Claude sessions carry the
 * plain project id) or by folder (ACP sessions carry the composite key their
 * client sent).
 */
function projectNameFor({ project_id, workingDir }) {
    const norm = (p) => String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
    const cfg = projectStore[project_id]
        || (workingDir ? Object.values(projectStore).find(p => norm(p.working_dir) === norm(workingDir)) : null);
    return cfg?.name || project_id;
}

/**
 * Stop every child process the server has spawned: Claude CLI sessions
 * (DirectCliSessionManager) and Copilot/Grok ACP children. Failures are logged
 * per-session and never thrown — shutdown must always proceed. Report is honest:
 * logs how many stopped cleanly vs failed.
 */
async function stopAllChildSessions() {
    // Claude CLI sessions — graceful ladder (/exit → SIGTERM → tree-kill) per session.
    if (sessionManager && sessionManager.sessions) {
        const ids = Object.keys(sessionManager.sessions);
        if (ids.length > 0) {
            console.log(`[SHUTDOWN] Stopping ${ids.length} Claude CLI session(s)...`);
            const results = await Promise.allSettled(ids.map(id => sessionManager.stopSession(id)));
            const failed = results.filter(r => r.status === 'rejected');
            failed.forEach((r, i) => console.error(`[SHUTDOWN] Failed to stop a CLI session: ${r.reason?.message || r.reason}`));
            console.log(`[SHUTDOWN] CLI sessions: ${results.length - failed.length} stopped, ${failed.length} failed`);
        }
    }
    // ACP providers — synchronous stopAll() kills their children.
    for (const [name, provider] of Object.entries(acpProviders)) {
        if (provider && typeof provider.stopAll === 'function') {
            try {
                provider.stopAll();
            } catch (e) {
                console.error(`[SHUTDOWN] ${name} provider stopAll failed: ${e.message}`);
            }
        }
    }
}

/**
 * Install process-level lifecycle guards (idempotent). SIGINT/SIGTERM shut down
 * gracefully; uncaughtException/unhandledRejection log loudly, stop all child
 * sessions, and exit(1) — the alternative is a dead server that strands every
 * spawned CLI/ACP child as a zombie. Skipped under jest so tests keep their own
 * error handling.
 */
function installProcessGuards() {
    if (processGuardsInstalled || process.env.JEST_WORKER_ID !== undefined) return;
    processGuardsInstalled = true;

    const shutdown = async (reason, exitCode) => {
        if (shuttingDown) return;   // double Ctrl+C / crash-during-shutdown
        shuttingDown = true;
        console.log(`\n[SHUTDOWN] ${reason} — stopping children and closing servers...`);
        // Tell every client first, so the rail shows it at once instead of
        // waiting to notice the connection is gone.
        try {
            io?.to('global-broadcast').emit('server-going-offline', {
                reason: currentUpdateState() ? 'update' : 'shutdown',
                at: new Date().toISOString()
            });
        } catch { /* never block shutdown on a notice */ }
        // Hard deadline: never hang a dying process on a stuck child.
        const force = setTimeout(() => {
            console.error('[SHUTDOWN] Timed out after 15s — forcing exit');
            process.exit(exitCode);
        }, 15000);
        force.unref();
        try {
            await stopServer();
        } catch (e) {
            console.error(`[SHUTDOWN] Error during shutdown: ${e.message}`);
        }
        process.exit(exitCode);
    };

    // However the process ends, the folders it claimed are free (lib/folderClaims.js).
    process.on('exit', releaseAllFolders);
    process.on('SIGINT', () => shutdown('SIGINT (Ctrl+C)', 0));
    process.on('SIGTERM', () => shutdown('SIGTERM', 0));
    // THE TEST HARNESS'S GRACEFUL STOP (2026-10-30). Windows cannot send SIGINT
    // to another process, so a test could only kill the server outright - and
    // every real update stops it gracefully: "going offline", sessions ended,
    // every socket closed by the server. That path is where a Codex row stayed
    // in error after Server-A restarted. Only with CLARITY_STDIN_SHUTDOWN=1, which
    // nothing but scripts/headless-devtest.mjs sets.
    if (process.env.CLARITY_STDIN_SHUTDOWN === '1' && process.stdin) {
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (d) => { if (/shutdown/.test(String(d))) shutdown('stdin: shutdown (test harness)', 0); });
    }
    process.on('uncaughtException', (err) => {
        console.error('[FATAL] Uncaught exception:', err);
        shutdown(`uncaughtException: ${err.message}`, 1);
    });
    process.on('unhandledRejection', (reason) => {
        console.error('[FATAL] Unhandled promise rejection:', reason);
        shutdown(`unhandledRejection: ${reason?.message || reason}`, 1);
    });
}

/**
 * Stop the Clarity server
 * @returns {Promise<void>}
 */
export async function stopServer() {
    if (!isRunning || !server) {
        return;
    }

    // Stopping the server is not the user ending their sessions: keep them in
    // the record, so the next start resumes them.
    freezeSessionRecord();

    // Cleanup file watcher
    cleanupProjectsWatcher();
    stopCatalogEvents?.();
    stopCatalogEvents = null;

    // Stop child processes FIRST — closing the sockets/HTTP server does not stop
    // spawned claude/copilot/grok children, and a stopped server that leaves them
    // running strands zombies (Windows especially).
    await stopAllChildSessions();
    releaseAllFolders();   // every folder this server ran is free for another server
    stopWatchingFolders?.();
    stopWatchingFolders = null;

    return new Promise((resolve) => {
        // Close all socket connections
        if (io) {
            io.close();
        }

        let httpClosed = false;
        let httpsClosed = !httpsServer; // If no HTTPS, mark as "closed"

        const checkAllClosed = () => {
            if (httpClosed && httpsClosed) {
                isRunning = false;
                app = null;
                server = null;
                httpsServer = null;
                io = null;
                sessionManager = null;
                acpProviders = {};
                resolve();
            }
        };

        // Close the HTTP server
        server.close(() => {
            httpClosed = true;
            checkAllClosed();
        });

        // Close the HTTPS server if it exists
        if (httpsServer) {
            httpsServer.close(() => {
                httpsClosed = true;
                checkAllClosed();
            });
        }
    });
}

/**
 * Set up file watcher for projects.json
 * Notifies connected clients when config changes
 */
function setupProjectsWatcher() {
    // Use PROJECTS_ROOT from env (same as project loader in routes/projects.js)
    const rootFolder = projectsRoot();
    if (!rootFolder) {
        console.log('[CONFIG] PROJECTS_ROOT not set - file watcher not started');
        return;
    }
    const projectsJsonPath = path.join(rootFolder, 'projects.json');

    // Don't set up if path doesn't exist
    if (!fs.existsSync(projectsJsonPath)) {
        console.log('[CONFIG] projects.json not found at', projectsJsonPath, '- watcher not started');
        return;
    }

    projectsWatcher = chokidar.watch(projectsJsonPath, {
        ignoreInitial: true,
        awaitWriteFinish: {
            stabilityThreshold: 500,  // Wait 500ms after last write
            pollInterval: 100
        },
        usePolling: false  // Use native events when available
    });

    projectsWatcher.on('change', (filepath) => {
        console.log('[CONFIG] projects.json changed, notifying clients...');

        // Reload the project store in memory
        try {
            loadProjectsFromConfig();
            const projectCount = Object.keys(projectStore).length;
            console.log(`[CONFIG] Reloaded ${projectCount} projects from config`);

            // Broadcast to all connected clients via global-broadcast room
            // Using room-targeted emit (proven pattern) instead of io.emit() (untested)
            if (io) {
                io.to('global-broadcast').emit('projects-config-changed', {
                    timestamp: Date.now(),
                    project_count: projectCount
                });
                console.log('[CONFIG] Notified all connected clients via global-broadcast room');
            }
        } catch (e) {
            console.error('[CONFIG] Failed to reload projects.json:', e.message);
        }
    });

    projectsWatcher.on('error', (error) => {
        console.error('[CONFIG] File watcher error:', error);
    });

    console.log(`[CONFIG] Watching ${projectsJsonPath} for changes`);
}

/**
 * AN AGENT UPDATED WHILE THIS SERVER RUNS (2026-12-01). The agents' updater
 * (scripts/update-agents.ps1) writes agents-updated.json in the config folder
 * after it changes an agent; every Clarity server on the machine watches that
 * file and asks every agent again, so each shows what the agents offer now -
 * not only the server the update restarted. An event, not a poll.
 */
function setupAgentsUpdatedWatcher() {
    const mark = path.join(getConfigDir(), 'agents-updated.json');
    agentsUpdatedWatcher = chokidar.watch(mark, { ignoreInitial: true, usePolling: false });
    const askAgain = () => {
        console.log('[MODELS] The agents were updated - asking every agent again');
        refreshCatalogSources().catch((e) => console.error(`[MODELS] Asking again failed: ${e.message}`));
    };
    agentsUpdatedWatcher.on('add', askAgain);
    agentsUpdatedWatcher.on('change', askAgain);
    agentsUpdatedWatcher.on('error', (error) => console.error('[MODELS] agents-updated watcher error:', error));
}

/**
 * Cleanup file watcher
 */
function cleanupProjectsWatcher() {
    if (projectsWatcher) {
        projectsWatcher.close();
        projectsWatcher = null;
        console.log('[CONFIG] File watcher closed');
    }
    if (agentsUpdatedWatcher) {
        agentsUpdatedWatcher.close();
        agentsUpdatedWatcher = null;
    }
}

// Auto-start ONLY when this file is the process entry point (node lib/server.js
// or `npm start`). Detected by the entry FILENAME. The previous heuristic also
// matched any argv[1] that merely *contained* "clarity-server" — but the jest
// binary lives under a clarity-server/ directory, so that made an in-process
// test import of this module look like a direct run and try to bind the real
// prod port. `endsWith('server.js')` still matches the real `node lib/server.js`
// entry (and the subprocess exit-code test) without matching the jest binary.
const isMainModule = !!(process.argv[1] && process.argv[1].endsWith('server.js'));

if (isMainModule) {
    // AN UPDATER'S TRIAL START OUTSIDE <root>\versions (proposal C4): an
    // install still in the old layout that pressed Update runs its OWN old
    // updater, which stages this version beside itself. Failing its trial
    // start here makes that updater remove the staging and keep the running
    // version. Only an updater sets CLARITY_VERIFY_ONLY; dev runs never do.
    if (isTemporaryRun() && !installLayout()) {
        console.error(oldLayoutLine(codeDir()));
        process.exit(ExitCode.ERR_NOT_IN_LAYOUT);
    }
    // Running directly with: node lib/server.js
    // Must call loadConfig() to properly read CORS_ORIGINS and other env vars
    loadConfig().then(config => {
        console.log('[SERVER] Loaded config, corsOrigins:', config.corsOrigins);
        return startServer(config);
    }).then(() => {
        // Check for updates after server starts (non-blocking)
        logUpdateNotice().catch(() => {});
    }).catch((error) => {
        console.error('Failed to start server:', error);
        // ProjectConfigError carries the shared exit code (10/11 — see
        // shared/exit-codes.json); launchers (start-dev.ps1 etc.) key off it.
        process.exit(error?.exitCode || 1);
    });
}

// Export for testing and CLI. `isRunning`/`installProcessGuards`/
// `stopAllChildSessions` are exported so the in-process lifecycle tests can
// assert the running-flag transitions, the process-guard install (idempotent +
// jest-skip), and the child-cleanup fan-out without spawning a real subprocess.
export { app, server, io, sessionManager, projectStore, getProjectConfig, loadProjectsFromConfig, isRunning, installProcessGuards, stopAllChildSessions, createApp };
