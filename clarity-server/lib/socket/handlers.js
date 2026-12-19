// clarity-server/lib/socket/handlers.js
// WebSocket handlers for Claude Code CLI integration

import { Server } from 'socket.io';
import { execFile } from 'child_process';
import { safeOn } from './safeOn.js';
import { pageAnswer } from './tagHistory.js';
import { historyPage } from '../historyCap.js';
import { logLevelAtLeast } from '../../src/logLevel.js';
import { corsOptions } from '../allowedOrigins.js';
import { addSessionLookup } from '../controlLog.js';
import { launchModel, modelsReady } from './launchModel.js';

// ONE place that resolves a project's launch parameters from the store, with the
// unknown-project guard. getProjectConfig returns undefined for a project deleted
// from projects.json mid-run (round-3 removed the root-session fallback), so instead
// of every caller hand-rolling `getProjectConfig() || {}` (and one forgetting → the
// 015 B1 TypeError on restart), start-session, restart-session and the restore
// after a server restart all go through here: a missing project is a
// uniform { ok:false }.
//
// MODEL AND EFFORT COME FROM THE PROJECT, ONLY (2026-10-29). projects.json is
// where every device saves them (PATCH /api/projects/:id), so whichever device
// starts or restarts a session, it runs on the saved choice. The app sends none:
// a browser's own copy is what made server-b and Server-C disagree.
// Which model that is on THIS machine is launchModel.js's question.

export function resolveLaunchParams(getProjectConfig, project_id) {
    const cfg = getProjectConfig(project_id);
    if (!cfg || !cfg.working_dir) {
        return { ok: false, error: `Unknown project: ${project_id}` };
    }
    // REFUSE a project whose launch restrictions are malformed. Launching it
    // anyway would mean launching it WITHOUT them — for the locked session,
    // with skip-permissions on and onto the shared folder's unlocked
    // conversation. See validateLaunchSettings in routes/projects.js.
    if (cfg.launch_error) {
        return { ok: false, error: `Project "${project_id}" will not start: ${cfg.launch_error}` };
    }
    // Only Claude Code starts here. Any other type - an ACP agent, or one whose
    // plugin is not loaded - must never fall back to it (with skip-permissions on).
    const sessionType = cfg.session_type || 'claude';
    if (sessionType !== 'claude') {
        return { ok: false, error: `Project "${project_id}" runs ${sessionType}, not Claude Code` };
    }
    return {
        ok: true,
        working_dir: cfg.working_dir,
        chrome: cfg.chrome || false,
        effort: cfg.effort || null,
        // THE MODEL IT SHOWS IS THE MODEL IT RUNS (Brett, 2026-10-30: the picker
        // said Opus 5.5 1M while the session was running Opus 5). The saved
        // model when Claude Code offers it here; with none saved, or one it no
        // longer lists, Claude Code's own default - never an id written into
        // the code, and never a failed start.
        effectiveModel: launchModel('claude', cfg.model || null),
        // Claude Code launch restrictions. Stored on the session by
        // startSession, which is what keeps a crash relaunch restricted too.
        launchOpts: {
            skipPermissions: cfg.skip_permissions !== false,
            allowContinue: cfg.continue !== false,
            cliArgs: Array.isArray(cfg.cli_args) ? cfg.cli_args : []
        }
    };
}

/**
 * A PROMPT AS THE CONVERSATION SHOWS IT: what goes into a session's buffer (and
 * so to every client that joins later) for something the user sent. Images
 * become [Image] in the text; the CLI is given the original input.
 * `client_message_id` is the sending view's own id for the prompt, carried back
 * so that view knows its own prompt and shows it once.
 */
function userInputEvent(input, project_id, client_message_id = null) {
    const isArrayContent = Array.isArray(input);
    const imageCount = isArrayContent ? input.filter(block => block.type === 'image').length : 0;
    const displayContent = isArrayContent
        ? input.map(block => (block.type === 'text' ? block.text : block.type === 'image' ? '[Image]' : '')).join(' ')
        : input;
    return {
        type: 'user',
        content: displayContent,
        message: { role: 'user', content: displayContent },
        has_images: imageCount > 0,
        image_count: imageCount,
        timestamp: new Date().toISOString(),
        project_id,
        ...(client_message_id ? { client_message_id } : {})
    };
}

/**
 * RESUME A PROJECT'S CLAUDE SESSION after a server restart: the start a
 * client's Resume makes when nothing is running - the same launch settings and
 * mode 'resume', which reopens the project's latest conversation - with no
 * prompt. If a client got there first, its session stands. `history` - what the
 * session showed before the restart - goes back into it, so a client that
 * rejoins sees the conversation, not an empty session.
 * @returns {Promise<{session_id: string, already_running?: boolean}>}
 */
export async function resumeClaudeSession(sessionManager, getProjectConfig, { project_id, history = null }) {
    const running = sessionManager.getActiveSessions()
        .find(s => s.project_id === project_id && (s.status === 'running' || s.status === 'starting'));
    if (running) return { session_id: running.id, already_running: true };
    const launch = resolveLaunchParams(getProjectConfig, project_id);
    if (!launch.ok) throw new Error(launch.error);
    const session = await sessionManager.startSession(launch.working_dir, '', 'resume', project_id,
        launch.effectiveModel, launch.chrome, launch.effort, launch.launchOpts);
    if (history?.length) sessionManager.seedHistory(session.session_id, history);
    return { session_id: session.session_id };
}

/**
 * Initialize socket.io server with handlers
 * @param {http.Server} httpServer - HTTP server instance
 * @param {SessionManager} sessionManager - Session manager instance
 * @param {Function} getProjectConfig - Function to get project config by ID
 * @param {string[]} [corsOrigins] - Allowed browser origins (from config / .env
 *   CORS_ORIGINS). Falls back to DEFAULT_CORS_ORIGINS when omitted/empty.
 * @param {Server} [injectedIo] - TEST SEAM (docs/research/005 H4/T1): tests pass
 *   a fake io so the handlers can be driven without a real websocket. Production
 *   callers omit it and get a real socket.io Server. No behavior change.
 * @returns {Server} Socket.io server instance
 */
export function initializeSocketHandlers(httpServer, sessionManager, getProjectConfig, injectedIo = null) {
    // Initialize socket.io with CORS configuration
    const io = injectedIo || new Server(httpServer, {
        // The same answer as the HTTP side, from the same place: a
        // socket must not be refused where a request is allowed, or the rail
        // shows a server it cannot talk to.
        cors: corsOptions({ methods: ['GET', 'POST'] }),
        transports: ['websocket', 'polling'],
        // CRITICAL: Increase buffer size to support base64-encoded images
        // Default is 1MB which causes "transport close" when sending images
        // Set to 10MB to match Express body parser limit
        maxHttpBufferSize: 10 * 1024 * 1024  // 10MB
    });

    // Enable TCP keepalive on raw sockets for connection health
    // This helps detect stale connections at the OS level (complementary to Socket.IO's ping/pong)
    io.engine.on('connection', (socket) => {
        // Access the underlying TCP socket through the transport's request
        const rawSocket = socket.request?.socket;
        if (rawSocket && typeof rawSocket.setKeepAlive === 'function') {
            // Enable TCP keepalive with 60-second idle timeout
            // After 60s of inactivity, OS will send TCP keepalive probes
            rawSocket.setKeepAlive(true, 60000);
            console.log('[WebSocket] TCP keepalive enabled for connection');
        }
    });

    // The control log names the project a Claude session id belongs to.
    addSessionLookup((id) => sessionManager.sessions?.[id]?.project_id || null);

    // Wire SessionManager events to WebSocket broadcasting
    // MULTI-PROJECT: Emit ONLY to project rooms (not session-specific rooms)
    sessionManager.on('session-started', (data) => {
        const { session_id: sessionId } = data;
        const session = sessionManager.sessions[sessionId];
        const projectRoom = session ? `project-${session.project_id}` : null;

        console.log(`[WebSocket] Broadcasting session-started for ${sessionId} to project room: ${projectRoom}`);

        if (projectRoom) {
            io.to(projectRoom).emit('session-started', {
                ...data,
                project_id: session.project_id,
                model: session.model || null,
                effort: session.effort || null
            });
        }
    });

    // Context used, for the status bar: to the project's room, like its output.
    // Working or not, as the server knows it (DirectCliSessionManager._setTurn).
    sessionManager.on('session-working', (data) => {
        if (data?.project_id) io.to(`project-${data.project_id}`).emit('session-working', data);
    });

    sessionManager.on('session-usage', (data) => {
        if (data?.project_id) io.to(`project-${data.project_id}`).emit('session-usage', data);
    });

    // The background sub-agents / tasks still running, as the CLI reports them.
    sessionManager.on('session-tasks', (data) => {
        if (data?.project_id) io.to(`project-${data.project_id}`).emit('session-tasks', data);
    });

    // Handle session restart completion
    sessionManager.on('session-restarted', (data) => {
        const { session_id: sessionId } = data;
        const session = sessionManager.sessions[sessionId];
        const projectRoom = session ? `project-${session.project_id}` : null;

        console.log(`[WebSocket] Broadcasting session-restarted for ${sessionId} to project room: ${projectRoom}`);

        if (projectRoom) {
            io.to(projectRoom).emit('session-restarted', {
                ...data,
                project_id: session.project_id
            });
        }
    });

    sessionManager.on('session-output', (data) => {
        const { session_id: sessionId, event } = data;
        const session = sessionManager.sessions[sessionId];
        const projectRoom = session ? `project-${session.project_id}` : null;

        // Per-event trace — very chatty on active sessions; opt in with log
        // level debug (LOG_LEVEL, or /api/log-level at runtime).
        if (logLevelAtLeast('debug')) {
            console.log(`[WebSocket] Broadcasting session-output for ${sessionId} to project room: ${projectRoom}, event type: ${event.type}`);
        }

        if (projectRoom) {
            const eventWithProject = {
                ...event,
                project_id: session.project_id,
                session_id: sessionId
            };
            io.to(projectRoom).emit('session-output', eventWithProject);
        }
    });

    sessionManager.on('session-error', (data) => {
        const { session_id: sessionId, error, type } = data;
        const session = sessionManager.sessions[sessionId];
        const projectRoom = session ? `project-${session.project_id}` : null;

        console.error(`[WebSocket] Session error (${type}):`, error);

        if (projectRoom) {
            io.to(projectRoom).emit('session-error', {
                session_id: sessionId,
                error,
                type,
                ...(data.crashed_at ? { crashed_at: data.crashed_at } : {}),
                project_id: session.project_id
            });
        }
    });

    sessionManager.on('session-ended', (data) => {
        const { session_id: sessionId, exit_code: exitCode, signal, project_id } = data;
        // Use project_id from event data (saved before cleanup) instead of looking up session
        // Session may already be deleted from sessions map by stopSession
        const projectRoom = project_id ? `project-${project_id}` : null;

        console.log(`[WebSocket] Broadcasting session-ended for ${sessionId} to project room: ${projectRoom}`);

        if (projectRoom) {
            io.to(projectRoom).emit('session-ended', {
                session_id: sessionId,
                exit_code: exitCode,
                signal,
                project_id
            });
        }
    });

    // THE SESSION A PROJECT'S CLIENTS CONNECT TO, or none. A session on its way
    // out is not one (`isConnectable`: crashed-and-parked and draining both
    // report 'completed').
    //
    // PREFER LIVE OVER PARKED (2026-09-21): a project can hold a parked
    // crashed session AND a newer live one (a Resume after the crash).
    // `find` returned whichever was registered first — the crashed one —
    // so a reconnect after sleep pointed the UI at an hours-old crash,
    // and the user's next message relaunched it beside the live session
    // (two claude processes on one conversation). The crash is the answer
    // only when it is the project's sole connectable session.
    const projectSession = (project_id) => {
        const connectable = Object.values(sessionManager.sessions).filter(
            session => session.project_id === project_id && session.isConnectable
        );
        return connectable.find(s => s.machine?.state !== 'crashed') || connectable[0];
    };

    // A history page as it goes to a client in an event of its own (pageAnswer).
    const historyAnswer = (project_id, page) => ({ project_id, ...pageAnswer(page, { project_id }) });

    // A session's NEWEST history page as a start-session / join-session answer
    // carries it: the events as `history`, with where they sit
    // (start, older, older_counts, total) - older pages come by get-history.
    const historyInAnswer = (sessionId) => {
        const { events, ...at } = pageAnswer(sessionManager.getHistoryPage(sessionId));
        return { history: events, ...at };
    };

    // WebSocket connection handler
    io.on('connection', (socket) => {
        console.log(`[WebSocket] Client connected: ${socket.id}`);

        // Join global broadcast room for server-wide events (e.g., projects-config-changed)
        // This ensures io.to('global-broadcast').emit() reaches all connected clients
        socket.join('global-broadcast');

        // Open project folder in system file explorer
        safeOn(socket, 'open-folder', (data, callback) => {
            const { project_id } = data;
            const projectConfig = getProjectConfig(project_id);

            if (!projectConfig || !projectConfig.working_dir) {
                if (typeof callback === 'function') {
                    callback({ success: false, error: 'Project not found' });
                }
                return;
            }

            const folderPath = projectConfig.working_dir;
            console.log(`[WebSocket] Opening folder: ${folderPath}`);

            // The folder is ONE argument to the file manager, never part of a
            // shell command line: a folder name with $(...) or quotes in it is
            // just a name.
            const opener = process.platform === 'win32' ? 'explorer'
                : process.platform === 'darwin' ? 'open' : 'xdg-open';

            execFile(opener, [folderPath], { windowsHide: true }, (error) => {
                // explorer.exe exits 1 even when it opened the window.
                if (error && !(process.platform === 'win32' && error.code === 1)) {
                    console.error(`[WebSocket] Failed to open folder:`, error.message);
                    if (typeof callback === 'function') {
                        callback({ success: false, error: error.message });
                    }
                } else {
                    if (typeof callback === 'function') {
                        callback({ success: true, path: folderPath });
                    }
                }
            });
        });

        // Handle project room join (multi-project support).
        // with_history: send the session's newest page of history too.
        // A page joins EVERY project, one at a time, each with its newest page,
        // so every session is ready before the user visits it.
        // ack: answered once everything is sent - the page's load queue goes on
        // to the next session on it; a throw here is answered { success:false }
        // by safeOn, so a failed join never holds that queue.
        safeOn(socket, 'join-project', (data, ack) => {
            const { project_id, with_history: withHistory = false } = data;
            const room = `project-${project_id}`;

            console.log(`[WebSocket] Client ${socket.id} joining project room: ${room}`);
            socket.join(room);

            // Announce the session this client should CONNECT to (projectSession).
            // The client adopts this unconditionally (the local-attachment gate is
            // gone, 2026-08-02), so a session on its way out must not be announced.
            const activeSession = projectSession(project_id);

            if (activeSession) {
                socket.emit('session-started', {
                    session_id: activeSession.id,
                    working_dir: activeSession.working_dir,
                    project_id: project_id,
                    // WHAT THIS SESSION IS ACTUALLY RUNNING (2026-10-30): a
                    // client that joins a session started hours ago must show
                    // its model, not the one a new session would get.
                    model: activeSession.model || null,
                    effort: activeSession.effort || null
                });
                console.log(`[WebSocket] Sent current session state for ${project_id} to ${socket.id}`);
                // ...and the last known context use, so the status bar has it at once.
                if (activeSession.usage) socket.emit('session-usage', { session_id: activeSession.id, project_id, ...activeSession.usage });
                // ...and the sub-agents still running - always sent, empty or not, so a
                // client that joins is told the truth rather than keeping an old count.
                socket.emit('session-tasks', sessionManager.getBackgroundTasks(activeSession.id));

                // The history, when asked for, as ONE message rather than one per
                // event - and only its NEWEST PAGE: older pages are asked
                // for with get-history. start/older/total say where it sits.
                const page = sessionManager.getHistoryPage(activeSession.id);
                if (withHistory && page.events.length > 0) {
                    console.log(`[WebSocket] Sending ${page.events.length} of ${page.total} history events to ${socket.id} for ${project_id}`);
                    socket.emit('session-history', historyAnswer(project_id, page));
                }

                const projectConfig = getProjectConfig(project_id);
                // count: the session's history length, sent or not.
                // working: the server's own record, never guessed from the last message.
                socket.emit('history-loaded', { project_id, count: page.total, project_name: projectConfig?.name || project_id, working: sessionManager.isWorking(activeSession.id) });
                console.log(`[WebSocket] Sent history-loaded signal to ${socket.id} for ${project_id} (${page.total} events)`);
            } else {
                socket.emit('history-loaded', { project_id, count: 0, working: false });
                console.log(`[WebSocket] Sent history-loaded signal (no active session) to ${socket.id} for ${project_id}`);
            }

            socket.emit('joined-project', { project_id, room });
            // The answer names the session it announced (null: none running), so a
            // client rejoining after a Disconnect addresses the session running NOW -
            // after a restart it is not the one the client saw last.
            if (typeof ack === 'function') ack({ success: true, session_id: activeSession ? activeSession.id : null });
        });

        // OLDER HISTORY, A PAGE AT A TIME: the `limit` entries before place
        // `before` (an earlier page's start) of the session this project runs.
        // Read-only, and only for a page in the project's room - one that has
        // joined it. Nothing running: an empty page.
        safeOn(socket, 'get-history', (data, ack) => {
            const { project_id, before, limit } = data || {};
            if (typeof ack !== 'function') return;
            if (!socket.rooms.has(`project-${project_id}`)) {
                ack({ success: false, error: 'not joined to this project' });
                return;
            }
            const session = projectSession(project_id);
            const page = session
                ? sessionManager.getHistoryPage(session.id, before, limit)
                : historyPage([]);
            ack({ success: true, ...historyAnswer(project_id, page) });
        });

        // Handle project room LEAVE — the symmetric counterpart to join-project.
        // A client "disconnect" from a session leaves that project's room so the
        // server stops broadcasting its session-output to this client. The shared
        // per-server socket stays connected (other projects on it keep flowing) and
        // the CLI session keeps running. Reconnect re-joins via join-project /
        // join-session (both call socket.join) and replays tagged history to catch up.
        safeOn(socket, 'leave-project', (data) => {
            const { project_id } = data;
            const room = `project-${project_id}`;
            console.log(`[WebSocket] Client ${socket.id} leaving project room: ${room}`);
            socket.leave(room);
        });

        // Handle session start
        safeOn(socket, 'start-session', async (data, callback) => {
            const { prompt, mode = 'resume', project_id = 'root-session' } = data;

            // One source of truth for launch params + the unknown-project guard (an
            // unknown project must be a clean error ack, not a crash). Model and
            // effort are the project's saved ones (resolveLaunchParams).
            await modelsReady('claude');
            const launch = resolveLaunchParams(getProjectConfig, project_id);
            if (!launch.ok) {
                if (typeof callback === 'function') {
                    callback({ success: false, error: launch.error });
                }
                return;
            }
            const { working_dir: workingDir, chrome, effort, effectiveModel, launchOpts } = launch;

            console.log(`[WebSocket] Client ${socket.id} starting session - project: ${project_id}, dir: ${workingDir} (from store), mode: ${mode}, model: ${effectiveModel || 'default'}, effort: ${effort || 'model default'}, chrome: ${chrome}`);

            try {
                // RESUME ATTACHES — NEW REPLACES (mirrors the /unified namespace).
                //
                // Sessions live on the SERVER and every client connects to every
                // running session. Claude session ids are fresh uuids and there was
                // NO check for an existing session for this project, so a Resume
                // from a second machine (or a second tab) silently spawned a TWIN
                // CLI: two agents in one working directory, both writing to disk,
                // their output interleaved into a single transcript, and only one
                // of them visible to join-project / validate-session.
                //
                // mode is the discriminator: 'resume' must never spawn a second
                // agent — if one is already running for this project, ATTACH to it.
                // 'fresh' (UI "New") REPLACES: every existing session for the
                // project - running, wedged, or parked after a crash - is stopped
                // first (docs/research/020 M3). Before, New left a crashed session's
                // buffer in memory for good, and a client that had lost track of a
                // live session spawned a second CLI (0.3-0.6 GB each).
                if (mode === 'resume') {
                    const running = sessionManager.getActiveSessions()
                        .find(s => s.project_id === project_id && (s.status === 'running' || s.status === 'starting'));
                    if (running) {
                        socket.join(`project-${project_id}`);
                        sessionManager.addClient(running.id, socket.id);
                        console.log(`[WebSocket] Resume on a LIVE session — attaching ${socket.id} to ${running.id} (project ${project_id}); no new process spawned`);
                        callback({
                            success: true,
                            attached: true,
                            session: { session_id: running.id, working_dir: running.working_dir, project_id },
                            ...historyInAnswer(running.id)
                        });
                        return;
                    }
                }

                if (mode !== 'resume') {
                    for (const old of sessionManager.getActiveSessions().filter(s => s.project_id === project_id && s.status !== 'stopping')) {
                        try {
                            await sessionManager.stopSession(old.id);
                            console.log(`[WebSocket] New replaces session ${old.id} (${old.status}) for project ${project_id}`);
                        } catch (e) {
                            console.warn(`[WebSocket] New could not stop session ${old.id} for project ${project_id}: ${e.message}`);
                        }
                    }
                }

                const session = await sessionManager.startSession(workingDir, prompt, mode, project_id, effectiveModel, chrome, effort, launchOpts);

                // Join socket.io room for this project
                socket.join(`project-${project_id}`);
                sessionManager.addClient(session.session_id, socket.id);

                console.log(`[WebSocket] Session ${session.session_id} started - joined project room: project-${project_id}`);

                // Send session history to new client.
                // BUG FIX (2026-07-15, 009 M7 / 011 inv5): this ack replay was the
                // LAST untagged replay source — untagged history re-entered the
                // client announce path as realtime and was re-read to the screen
                // reader on start/resume. All replay entry points now tag through
                // the single tagHistory home.
                const history = historyInAnswer(session.session_id);

                // The prompt it started with is part of the conversation, like every
                // later one (2026-10-24): kept for a client that joins or reloads
                // later, and for a restore after a restart - before, they showed the
                // reply without the question. Kept AFTER the reply's history is
                // taken: the starting client shows the prompt already.
                if (prompt) sessionManager.addEventToBuffer(session.session_id, userInputEvent(prompt, project_id));

                callback({
                    success: true,
                    session,
                    ...history
                });

            } catch (error) {
                // Another Clarity server on this machine runs the folder: a fact,
                // said with who, never an error (lib/folderClaims.js).
                if (error.in_use_elsewhere) {
                    console.log(`[WebSocket] Not started: ${error.message}`);
                    callback({ success: false, error: error.message, in_use_elsewhere: error.in_use_elsewhere });
                    return;
                }
                console.error('[WebSocket] Failed to start session:', error.message);
                callback({
                    success: false,
                    error: error.message
                });
            }
        });

        // Handle session stop
        safeOn(socket, 'stop-session', async (data, callback) => {
            const { session_id: sessionId } = data;

            console.log(`[WebSocket] Client ${socket.id} stopping session ${sessionId}`);

            try {
                await sessionManager.stopSession(sessionId);
                callback({ success: true });
            } catch (error) {
                console.error('[WebSocket] Failed to stop session:', error.message);
                callback({
                    success: false,
                    error: error.message
                });
            }
        });

        // Handle interrupt — stop the CURRENT TURN, keep the session running.
        // (stop-session above ends the whole session; the toolbar Stop is this.)
        safeOn(socket, 'interrupt-session', (data, callback) => {
            const { session_id: sessionId } = data || {};
            try {
                if (typeof sessionManager.interruptSession !== 'function') {
                    throw new Error('Interrupt is not supported by this session manager');
                }
                const result = sessionManager.interruptSession(sessionId);
                console.log(`[WebSocket] Client ${socket.id} interrupt ${sessionId}: ${JSON.stringify(result)}`);
                if (typeof callback === 'function') callback({ success: true, ...result });
            } catch (error) {
                console.error('[WebSocket] Failed to interrupt session:', error.message);
                if (typeof callback === 'function') callback({ success: false, error: error.message });
            }
        });

        // Handle session restart
        safeOn(socket, 'restart-session', async (data, callback) => {
            const { session_id: sessionId, prompt, mode = 'resume' } = data;

            // Same ONE resolver as start-session — no hand-rolled getProjectConfig guard
            // (015 B1). It restarts on the project's SAVED model and effort - the way
            // a change of either reaches a running session. Restart is intentionally
            // LENIENT: if the project was deleted from projects.json mid-run, it
            // restarts on what the session already ran.
            const session = sessionManager.sessions[sessionId];
            await modelsReady('claude');
            const launch = resolveLaunchParams(getProjectConfig, session?.project_id);
            const settings = launch.ok ? { model: launch.effectiveModel, effort: launch.effort } : null;

            console.log(`[WebSocket] Client ${socket.id} restarting session ${sessionId} in ${mode} mode, model: ${settings ? (settings.model || 'default') : 'unchanged'}, effort: ${settings ? (settings.effort || 'default') : 'unchanged'}`);

            try {
                await sessionManager.restartSession(sessionId, prompt, mode, settings);
                callback({ success: true });
            } catch (error) {
                console.error('[WebSocket] Failed to restart session:', error.message);
                callback({
                    success: false,
                    error: error.message
                });
            }
        });

        // NO LIVE MODEL SWITCH. The Claude CLI cannot change the
        // model of a running process, so 'switch-model-live' only ever answered
        // "success" and the app announced a switch that had not happened. The
        // model is a launch setting, like effort: it applies to the next session.

        // Handle joining existing session (for reconnection)
        safeOn(socket, 'join-session', (data, callback) => {
            const { session_id: sessionId } = data;

            console.log(`[WebSocket] Client ${socket.id} joining session ${sessionId}`);

            try {
                if (!sessionManager.hasSession(sessionId)) {
                    throw new Error(`Session not found: ${sessionId}`);
                }

                const session = sessionManager.sessions[sessionId];
                if (!session) {
                    throw new Error(`Session metadata not found: ${sessionId}`);
                }

                const projectRoom = `project-${session.project_id}`;
                socket.join(projectRoom);
                sessionManager.addClient(sessionId, socket.id);

                console.log(`[WebSocket] Client ${socket.id} joined project room: ${projectRoom} for session ${sessionId}`);

                // BUG FIX (2026-07-15, reconnect replay re-read): tag the ack history
                // exactly like the join-project replay does. Untagged events re-entered
                // the frontend announce path as REALTIME messages on rejoin/recovery,
                // so the screen reader suddenly re-read the whole session buffer
                // (docs/research 005 D12 / 007 M7 replay asymmetry). Tagging is
                // single-homed in tagHistory (011 inv5).
                callback({
                    success: true,
                    ...historyInAnswer(sessionId),
                    working: sessionManager.isWorking(sessionId)
                });

            } catch (error) {
                console.error('[WebSocket] Failed to join session:', error.message);
                callback({
                    success: false,
                    error: error.message
                });
            }
        });

        // Handle sending input to session
        // Input can be either:
        // - A string (text-only content)
        // - An array of content blocks: [{type: 'text', text: '...'}, {type: 'image', source: {...}}]
        safeOn(socket, 'send-input', (data, callback) => {
            const { session_id: sessionId, input, client_message_id: clientMessageId } = data;

            // Detect if input contains images
            const isArrayContent = Array.isArray(input);
            const imageCount = isArrayContent
                ? input.filter(block => block.type === 'image').length
                : 0;

            console.log(`[WebSocket] Client ${socket.id} sending input to session ${sessionId}`, {
                is_array_content: isArrayContent,
                image_count: imageCount,
                contentBlocks: isArrayContent ? input.length : 1
            });

            try {
                const session = sessionManager.sessions[sessionId];
                if (!session) {
                    throw new Error(`Session not found: ${sessionId}`);
                }

                const projectRoom = `project-${session.project_id}`;

                // The user's message as the conversation shows it; the CLI gets the original input.
                const userEvent = userInputEvent(input, session.project_id,
                    typeof clientMessageId === 'string' ? clientMessageId : null);

                sessionManager.addEventToBuffer(sessionId, userEvent);

                // Broadcast user message to PROJECT ROOM
                console.log(`[WebSocket] Broadcasting user input to project room: ${projectRoom}`);
                io.to(projectRoom).emit('session-output', userEvent);

                // Send input to Claude CLI (pass original input - string or array)
                const routedTo = sessionManager.sendInput(sessionId, input);

                // A crashed session whose project already has a live session is
                // never relaunched beside it — the input is handed to the live
                // one (DirectCliSessionManager._findLiveTwin). Keep the user's
                // message in THAT session's replay buffer too.
                if (routedTo && routedTo !== sessionId && sessionManager.hasSession(routedTo)) {
                    sessionManager.addEventToBuffer(routedTo, userEvent);
                    callback({ success: true, session_id: routedTo });
                    return;
                }

                callback({ success: true });
            } catch (error) {
                console.error('[WebSocket] Failed to send input:', error.message);
                callback({
                    success: false,
                    error: error.message
                });
            }
        });

        // Handle clearing session history (keeps session running)
        safeOn(socket, 'clear-session-history', (data, callback) => {
            const { session_id: sessionId } = data;

            console.log(`[WebSocket] Client ${socket.id} clearing history for session ${sessionId}`);

            try {
                sessionManager.clearSessionHistory(sessionId);
                callback({ success: true });
            } catch (error) {
                console.error('[WebSocket] Failed to clear session history:', error.message);
                callback({
                    success: false,
                    error: error.message
                });
            }
        });

        // Get active sessions by working directory (for session recovery)
        safeOn(socket, 'get-sessions-by-workdir', (data, callback) => {
            const { working_dir: workingDir } = data;

            console.log(`[WebSocket] Client ${socket.id} querying sessions for workdir: ${workingDir}`);

            try {
                const sessions = sessionManager.getSessionsByWorkingDir(workingDir);
                console.log(`[WebSocket] Found ${sessions.length} session(s) for workdir: ${workingDir}`);

                callback({
                    success: true,
                    sessions: sessions
                });
            } catch (error) {
                console.error('[WebSocket] Failed to get sessions by workdir:', error.message);
                callback({
                    success: false,
                    error: error.message,
                    sessions: []
                });
            }
        });

        // Validate if a session still exists (for reconnect after server restart)
        safeOn(socket, 'validate-session', (data, callback) => {
            const { project_id: projectId, session_id: sessionId } = data;

            console.log(`[WebSocket] Client ${socket.id} validating session for project: ${projectId}, session: ${sessionId || 'any'}`);

            try {
                // If sessionId is provided, check if that specific session exists
                if (sessionId) {
                    const exists = sessionManager.hasSession(sessionId);
                    const session = exists ? sessionManager.sessions[sessionId] : null;

                    callback({
                        success: true,
                        valid: exists,
                        session_id: exists ? sessionId : null,
                        // Live statuses are 'starting'/'running' — never 'active' (015 B2:
                        // the old ===\'active\' check was dead, always false in prod, and a
                        // test fixture set the impossible status:'active' to hide it).
                        is_active: session?.status === 'running' || session?.status === 'starting'
                    });
                    return;
                }

                // If only projectId is provided, check if any session exists for this project
                const activeSessions = sessionManager.getActiveSessions();
                const projectSession = activeSessions.find(s => s.project_id === projectId);

                callback({
                    success: true,
                    valid: !!projectSession,
                    session_id: projectSession?.id || null,
                    // Same statuses as the sessionId branch above (015 B2): live is
                    // 'running'/'starting' — 'active' never occurs.
                    is_active: projectSession?.status === 'running' || projectSession?.status === 'starting'
                });
            } catch (error) {
                console.error('[WebSocket] Failed to validate session:', error.message);
                callback({
                    success: false,
                    valid: false,
                    error: error.message
                });
            }
        });

        // Handle disconnect
        safeOn(socket, 'disconnect', (reason) => {
            // WHY the connection ended is the whole diagnostic, and it used to be
            // thrown away — socket.io passes `reason` and we ignored it, so an
            // overnight drop left no way to tell a heartbeat failure from a real
            // transport loss. They are different bugs with different fixes:
            //   'ping timeout'   -> no pong within pingTimeout (20s default). One
            //                       side was too busy to answer; nobody "went away".
            //   'transport close'-> the underlying connection actually dropped.
            //   'transport error'-> socket/protocol error.
            //   'client namespace disconnect' -> the browser closed it deliberately.
            // Duration matters too: a drop after hours of idle points somewhere very
            // different than one seconds after connecting.
            const connectedMs = socket.handshake?.issued ? Date.now() - socket.handshake.issued : null;
            const connectedFor = connectedMs == null ? 'unknown' : `${Math.round(connectedMs / 1000)}s`;
            console.log(`[WebSocket] Client disconnected: ${socket.id} reason="${reason}" connectedFor=${connectedFor} transport=${socket.conn?.transport?.name || 'unknown'}`);

            // Remove client from all sessions
            const sessions = sessionManager.getActiveSessions();
            sessions.forEach(session => {
                sessionManager.removeClient(session.id, socket.id);
            });
        });
    });

    return io;
}

export default { initializeSocketHandlers };
