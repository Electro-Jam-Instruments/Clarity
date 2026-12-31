/**
 * Unified Socket Handlers - Socket.io handlers for ACP agent sessions
 * (GitHub Copilot + Grok CLI + OpenAI Codex)
 *
 * Runs on the `/unified` namespace, completely isolated from the
 * Claude Code handlers on the default namespace.
 *
 * N-WAY, NOT TWO-WAY (2026-09-07, docs/TODOs/017 C2). Every routing decision
 * here used to be `sessionType === 'grok' ? grok : copilot` — a two-way choice
 * repeated in six places. Adding a third ACP agent meant finding all six, and
 * missing one would not have failed loudly: it would have started a COPILOT
 * session under a Codex name and only looked wrong once the model answered.
 * Routing is now a lookup in `providers`, whose keys ARE session types, against
 * the shared ACP_SESSION_TYPES list. Adding a fifth agent touches no logic here.
 *
 * THE SERVER NAMES SESSIONS (2026-08-02). The browser used to compute
 * `${type}-${projectId}` so it could work out what to join without asking. That
 * name identified a project SLOT rather than a RUN, so every session ever run in
 * a project shared it — a replaced session could not be told apart from its
 * replacement, and clients were left guessing from event arrival order. Clients
 * now ASK (unified:join-project) and are TOLD the name. This is the same model
 * the Claude family has always used, which is why it never had these bugs.
 *
 * Routing:
 *   - New sessions: the project's session_type in projects.json, by project_id
 *   - Existing sessions: whichever provider has the sessionId
 *   - The `<type>-` name prefix is a routing convenience only — it is NOT what
 *     makes a name unique (a uuid is)
 *
 * Socket events (client → server):
 *   unified:join-project   - "what is running for this project?" (discovery)
 *   unified:start-session  - Start a new ACP session (server returns its name)
 *   unified:send-message   - Send a prompt to active session
 *   unified:cancel         - Cancel current prompt
 *   unified:stop-session   - Stop session and clean up
 *   unified:join-session   - Join session room by name (reconnect)
 *
 * Socket events (server → client):
 *   unified:session-started - Session ready
 *   unified:message         - Normalized event: a stream ends with metadata.is_final;
 *                             an accepted prompt is one (metadata.source 'user')
 *   unified:working         - A turn started or ended (the ONE turn signal)
 *   unified:prompts-withdrawn - Stop took these queued prompts back
 *   unified:activity        - A quiet turn is still working (token pulse; no content)
 *   unified:session-ended   - Session completed/stopped/crashed
 *   unified:error           - Error occurred
 */

import { randomUUID } from 'crypto';
import { ACP_SESSION_TYPES, DEFAULT_ACP_SESSION_TYPE } from '../../../shared/config/sessionTypes.js';
import { projectStore } from '../routes/projects.js';
import { serverIdentity } from '../serverIdentity.js';
import { safeOn } from './safeOn.js';
import { addSessionLookup, callerFromSocket, recordControl } from '../controlLog.js';
import { pageAnswer } from './tagHistory.js';
import { wordsOnce } from './wordsOnce.js';
import { historyPage } from '../historyCap.js';
import { logLevelAtLeast } from '../../src/logLevel.js';
import { launchModel, modelsReady } from './launchModel.js';
import { assertNotRunningOnSibling } from '../siblingGuard.js';
import { claimFolder, releaseFolder } from '../folderClaims.js';
import { issuePass } from '../sessionPass.js';
import { pluginLaunchOptions, pluginProjectSettings } from '../plugins.js';
import { stoppedSession } from '../sessionRecord.js';
import { readSentBy } from '../sentBy.js';
import { isUnattended } from '../../../shared/config/sentBy.js';

/**
 * Every registered ACP provider, in ACP_SESSION_TYPES order.
 *
 * Ordered by the shared list rather than by the object's own key order so that
 * "which provider is asked first" is a stated decision in one file, not an
 * accident of how the map happened to be built at the call site.
 *
 * @returns {Array<[string, Object]>} [sessionType, provider] pairs
 */
function acpProviderEntries(providers) {
  return ACP_SESSION_TYPES
    .filter(type => providers?.[type])
    .map(type => [type, providers[type]]);
}

/**
 * Name a session run (2026-08-02). THE SERVER NAMES SESSIONS — the browser used
 * to compute `${type}-${projectId}` so it could work out what to join without
 * asking. That name identified a SLOT, so every run of a project shared it and
 * a replaced session was indistinguishable from its replacement. A fresh name
 * per run makes a stale event self-identifying, which is how the Claude family
 * has always worked.
 *
 * The type prefix is retained purely so providerForSession can route without a
 * lookup — it is not what makes the name unique.
 */
function mintSessionId(sessionType) {
  const type = ACP_SESSION_TYPES.includes(sessionType) ? sessionType : DEFAULT_ACP_SESSION_TYPE;
  return `${type}-${randomUUID()}`;
}

/**
 * The live session for a project, across every provider.
 *
 * RETURNS THE TYPE TOO, and callers must check it. A project's session_type can
 * change while a session is running (the brain menu writes it), so "the session
 * for this project" and "a session of the agent this project now uses" are NOT
 * the same question. Answering the first while the caller meant the second is
 * how a live Copilot session gets attached and announced as Codex.
 *
 * @returns {{ type: string, provider: Object, session: Object }|null}
 */
function findRunningForProject(project_id, providers) {
  for (const [type, provider] of acpProviderEntries(providers)) {
    const session = provider?.findByProject?.(project_id);
    if (session) return { type, provider, session };
  }
  return null;
}

function uhLog(tag, msg, data = {}) {
  const ts = new Date().toISOString().slice(11, 23);
  const extra = Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
  console.log(`[UH ${ts}] [${tag}]${msg ? ' ' + msg : ''}${extra}`);
}

/** This server's own project of this key, from the store, or null. */
function ownProject(project_id) {
  const own = `${serverIdentity().server_id}:`;
  return (typeof project_id === 'string' && project_id.startsWith(own) && projectStore[project_id.slice(own.length)]) || null;
}

/**
 * A project's folder, agent and launch settings, from the project store BY ID.
 *
 * THE FOLDER COMES FROM THE SERVER. The client names a project and nothing
 * else: a client that could name the folder could start an agent anywhere on
 * this machine, and settings looked up by that folder were whatever matched it.
 * An unknown
 * project, one whose launch settings are malformed, or one whose agent is not
 * an ACP agent this server runs is refused - never started some other way.
 *
 * On this namespace a project is named by the app's key for it,
 * "<server_id>:<project_id>" (sessions are found by it, and every client uses
 * the same one), so the store is read under this server's own id only.
 *
 * @returns {{ok: true, working_dir: string, acpType: string, launch: Object} | {ok: false, error: string}}
 */
function resolveAcpProject(project_id, providers) {
  const cfg = ownProject(project_id);
  if (!cfg || !cfg.working_dir) return { ok: false, error: `Unknown project: ${project_id}` };
  if (cfg.launch_error) return { ok: false, error: `Project "${project_id}" will not start: ${cfg.launch_error}` };
  const acpType = cfg.session_type || 'claude';
  if (!ACP_SESSION_TYPES.includes(acpType) || !providers?.[acpType]) {
    return { ok: false, error: `Project "${project_id}" runs ${acpType}, which this server does not start here` };
  }
  // Claude Code projects keep the names they were saved with: skip_permissions,
  // cli_args and a top-level chrome. Renaming them is an owner decision.
  const claude = acpType === 'claude';
  const args = claude ? cfg.cli_args : cfg.agent_args;
  return {
    ok: true,
    working_dir: cfg.working_dir,
    acpType,
    launch: {
      // What runs and what is shown must be the same thing: the saved model when the agent offers it here, else the
      // agent's own default; nothing when it has no list (it then picks).
      model: launchModel(acpType, cfg.model) || undefined,
      effort: cfg.effort || undefined,
      context: cfg.context || undefined,
      agent: cfg.agent || undefined,
      agentArgs: Array.isArray(args) ? args : undefined,
      command: cfg.command || undefined,
      // always_approve / sandbox (defaults: always approve, no sandbox), for an agent that takes them
      alwaysApprove: (claude ? cfg.skip_permissions : cfg.always_approve) !== false,
      sandbox: cfg.sandbox === undefined ? null : cfg.sandbox,
      continue: cfg.continue !== false,
      // Per-project prompt idle timeout for long agentic/training runs (minutes).
      promptTimeoutMinutes: Number(cfg.prompt_timeout_minutes) > 0 ? Number(cfg.prompt_timeout_minutes) : undefined,
      // A plugin agent's own settings (lib/plugins.js), as the project saved them.
      plugin: acpPluginSettings(cfg, acpType),
    }
  };
}

/**
 * The settings a project saved for the plugin it runs on (`plugins.<id>` in
 * projects.json), checked against the plugin's projectSettings schema with its
 * defaults filled in, or undefined when there are none. Each plugin sees its
 * own object only. Throws when they do not fit (the project has a launch_error).
 */
function acpPluginSettings(cfg, acpType) {
  const own = acpType === 'claude' && cfg.chrome !== undefined
    ? { chrome: cfg.chrome, ...cfg.plugins?.claude }
    : cfg.plugins?.[acpType];
  const settings = pluginProjectSettings(acpType, own);
  return own === undefined && !Object.keys(settings).length ? undefined : settings;
}

// ONE START AT A TIME PER PROJECT. "Is it running?" and "start it" are apart by
// awaits (the sibling check, the agent's own start), so two callers - a page's
// Resume and a program's message to a stopped session - could both see nothing
// running and start two agents on one conversation. Each start for a project
// waits for the one before it to settle, then decides afresh.
const projectStarts = new Map();
function oneStartAtATime(project_id, fn) {
  const before = projectStarts.get(project_id) || Promise.resolve();
  const run = before.then(fn);
  const settled = run.then(() => {}, () => {});
  projectStarts.set(project_id, settled);
  settled.then(() => { if (projectStarts.get(project_id) === settled) projectStarts.delete(project_id); });
  return run;
}

// THE ONE FRESH START of an ACP session - a client's start (after its attach /
// replace decision) and the server's restore after a restart both come
// through here, so a restored session starts exactly as a clicked one would.
// onSessionId lets a socket join the session's room before events flow.
async function startAcpSession(providers, { project_id, acpType, working_dir: workingDir, launch, resume, context, onSessionId }) {
  let sessionId = null;
  const provider = providers[acpType];
  // Only reachable if the DEFAULT provider itself was never registered —
  // a wiring mistake in server.js, not a user error. Said plainly here so
  // it does not surface as "Cannot read properties of undefined".
  if (!provider) throw new Error(`No ACP provider is registered for session type "${acpType}"`);
  // Not while another Clarity server on this machine runs this folder - checked
  // here, before a socket joins: a server that does not claim folders is asked (lib/siblingGuard.js),
  // and the folder is claimed machine-wide (lib/folderClaims.js) until the
  // session ends (AcpProviderBase._endSession).
  await assertNotRunningOnSibling(workingDir);
  // The server names this run; the client learns it from the ack.
  sessionId = mintSessionId(acpType);
  claimFolder(workingDir, { session_id: sessionId, project_id });
  if (onSessionId) onSessionId(sessionId);

  // continue: false (projects.json) - resume only the project's own
  // conversation, never the folder's latest (AcpProviderBase.startSession).
  const continueEnabled = launch.continue !== false;
  const takes = pluginLaunchOptions(acpType);
  const startOpts = {
    project_id, // the session records its project so it can be found by it
    resume: !!resume,
    continue: continueEnabled,
    // The project's saved model and effort only (2026-10-29).
    model: launch.model,
    effort: launch.effort,
    // context/agent go only to an agent whose plugin says it takes them
    // (launchOptions; Copilot's does). This was `isGrok ? undefined : ...`,
    // then `acpType === 'copilot'` - a test that named one agent, and would
    // have handed Copilot's --context/--agent to the wrong agent sooner or later.
    context: takes.has('context') ? (context || launch.context) : undefined,
    agent: takes.has('agent') ? launch.agent : undefined,
    agentArgs: launch.agentArgs,
    command: launch.command,
    // always_approve / sandbox from projects.json, likewise only to an agent
    // whose plugin takes them (Grok's does).
    alwaysApprove: takes.has('alwaysApprove') ? launch.alwaysApprove : undefined,
    sandbox: takes.has('sandbox') ? launch.sandbox : undefined,
    // Per-project prompt idle timeout (long training/agentic runs)
    promptTimeoutMinutes: launch.promptTimeoutMinutes,
    plugin: launch.plugin,
    // A pass when Clarity to Clarity control is on (lib/sessionPass.js), for the client's spawn only.
    pass: issuePass({ session_id: sessionId, project_id }),
  };
  uhLog('RCV', 'launch config resolved', {
    session_id: sessionId,
    provider: acpType,
    model: startOpts.model || null,
    effort: startOpts.effort || null,
    context: startOpts.context || null,
    agent: startOpts.agent || null,
    agentArgs: startOpts.agentArgs || null,
    // null, not a guessed binary name: the default command belongs to the
    // provider (Codex's is `codex-acp`, not `codex`), and a log that
    // invents one is a log that misleads whoever is debugging a spawn.
    command: startOpts.command || null,
    alwaysApprove: startOpts.alwaysApprove !== false,
    sandbox: startOpts.sandbox ?? null,
    resume: startOpts.resume,
    continue: continueEnabled,
  });

  let result;
  try {
    result = await provider.startSession(sessionId, workingDir, startOpts);
  } catch (e) {
    releaseFolder(sessionId);   // it never started
    throw e;
  }
  return { session_id: sessionId, result, provider };
}

/**
 * RESUME A PROJECT'S ACP SESSION after a server restart: the start a
 * client's Resume makes when nothing is running - the project's folder, agent
 * and launch config from the store, and resume:true, which reopens the folder's
 * latest conversation. If a client got there first, its session stands.
 * @returns {Promise<{session_id: string, already_running?: boolean}>}
 */
export function resumeAcpSession(providers, { project_id }) {
  return oneStartAtATime(project_id, async () => {
    const running = findRunningForProject(project_id, providers);
    if (running) return { session_id: running.session.id, already_running: true };
    const project = resolveAcpProject(project_id, providers);
    if (!project.ok) throw new Error(project.error);
    const { session_id: sessionId } = await startAcpSession(providers, { project_id, acpType: project.acpType, working_dir: project.working_dir, launch: project.launch, resume: true });
    return { session_id: sessionId };
  });
}

/**
 * Find which provider owns an existing session.
 *
 * Note the fallback: an id no provider claims resolves to the DEFAULT provider
 * rather than to null, which is long-standing behaviour several callers rely on
 * (they check hasSession themselves). A truthy provider therefore proves
 * nothing about whether the session exists.
 *
 * @param {string} sessionId
 * @param {Object} providers - sessionType -> provider
 */
function providerForSession(sessionId, providers) {
  for (const [, provider] of acpProviderEntries(providers)) {
    if (provider.hasSession(sessionId)) return provider;
  }
  // Not started yet (e.g. check-resumable): fall back to the type prefix the
  // server itself minted into the name (`<type>-<uuid>`). A plugin's type may
  // hold dashes itself, so the longest type the name starts with wins.
  const id = String(sessionId || '');
  const prefix = [...ACP_SESSION_TYPES].sort((a, b) => b.length - a.length).find(t => id.startsWith(`${t}-`));
  if (prefix && providers?.[prefix]) {
    return providers[prefix];
  }
  return providers?.[DEFAULT_ACP_SESSION_TYPE];
}

/** Whose turn runs, or ran last, for a page that joins: turn_sent_by, or nothing (#168). */
const turnSenderOf = (session) => (session?.turnSender ? { turn_sent_by: session.turnSender } : {});

/** The room of every page that has a project open. */
const projectRoom = (projectId) => `unified-project-${projectId}`;

/**
 * Wire a provider's events onto the unified namespace session rooms.
 * @param {import('events').EventEmitter} provider
 * @param {import('socket.io').Namespace} unifiedNs
 */
function wireProviderEvents(provider, unifiedNs) {
  if (!provider) return;

  provider.on('session-started', (data) => {
    uhLog('EMIT', 'session-started', { session_id: data.session_id, provider: data.provider });
    // EVERY PAGE CONNECTS TO EVERY RUNNING SESSION: a page that has this
    // project open joins the new session too, wherever it was started.
    if (data.project_id) unifiedNs.in(projectRoom(data.project_id)).socketsJoin(`unified-${data.session_id}`);
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:session-started', data);
  });

  provider.on('session-model', (data) => {
    uhLog('EMIT', 'session-model', data);
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:session-model', data);
  });

  provider.on('session-output', (data) => {
    // Per-event trace is VERY chatty — it fires for every streaming delta (every
    // token chunk). Since console output is now teed to a rotating file
    // (lib/logger.js), leaving this ungated meant a synchronous disk write per
    // token: event-loop pressure during streaming (a stalled loop misses the
    // 20s heartbeat and the server drops healthy clients) and a rotation window
    // measured in hours, which would roll away the very overnight evidence the
    // file logger exists to capture. Gated. Runtime-switchable via /api/log-level.
    if (logLevelAtLeast('debug')) {
      uhLog('EMIT', 'session-output→unified:message', {
        session_id: data.session_id,
        msgType: data.event?.message_type,
        is_delta: !!data.event?.metadata?.is_delta,
        is_final: !!data.event?.metadata?.is_final,
        contentLen: data.event?.content?.length,
        secondary_type: data.event?.secondary_type
      });
    }
    // WHOSE IT IS, ON EVERY MESSAGE (#104): one connection may follow many
    // sessions, and the agents' own events often carry no id at all.
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:message', {
      ...wordsOnce(data.event),
      session_id: data.session_id,
      project_id: provider.sessions?.get?.(data.session_id)?.project_id ?? null
    });
  });

  // A TURN IS ALIVE BUT QUIET. Forwarded as a signal, never as a message, so it
  // cannot land in the transcript or be announced. Not logged per pulse either:
  // the provider already logs every usage_update, and one disk write every ten
  // seconds per live session buys nothing the provider log does not already have.
  provider.on('session-activity', (data) => {
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:activity', data);
  });

  // Working or not (the session machine's 'prompting' state) - to every client.
  provider.on('session-working', (data) => {
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:working', data);
  });

  provider.on('session-compacting', (data) => {
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:compacting', data);
  });

  // Stop took queued prompts back: every client takes their lines away.
  provider.on('session-prompts-withdrawn', (data) => {
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:prompts-withdrawn', data);
  });

  // A picture that came without alt text has some now (lib/describePictures.js).
  provider.on('session-picture', (data) => {
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:picture', data);
  });

  // The sub-agents still running after the turn ended (2026-11-11).
  provider.on('session-tasks', (data) => {
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:tasks', data);
  });

  provider.on('session-ended', (data) => {
    uhLog('EMIT', 'session-ended', { session_id: data.session_id, reason: data.stop_reason });
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:session-ended', data);
    // The session is gone: take every connection out of its room, so long-lived
    // sockets do not keep one room per ended session (docs/research/020 L5).
    unifiedNs.to(`unified-${data.session_id}`).socketsLeave(`unified-${data.session_id}`);
  });

  provider.on('session-error', (data) => {
    uhLog('EMIT', 'session-error', { session_id: data.session_id, error: data.error, type: data.type });
    unifiedNs.to(`unified-${data.session_id}`).emit('unified:error', data);
  });
}

/**
 * Attach unified handlers to a Socket.io server.
 *
 * TAKES A MAP, NOT POSITIONAL PROVIDERS (2026-09-07). The signature was
 * `(io, copilotProvider, grokProvider)`, which meant a third agent became a
 * third positional argument and a fourth a fourth — and a caller that passed
 * them in the wrong order would wire Grok's events to Copilot's rooms silently.
 * The map's KEYS ARE SESSION TYPES, which is what every routing decision below
 * looks up, so registering an agent is now adding one key.
 *
 * @param {import('socket.io').Server} io
 * @param {Object<string, Object>} providers - sessionType -> ACP provider.
 *        Keys must come from ACP_SESSION_TYPES; anything else is ignored.
 *        A missing agent is simply absent — a project that runs it is refused.
 */
export function attachUnifiedHandlers(io, providers = {}) {
  const unifiedNs = io.of('/unified');

  for (const [, provider] of acpProviderEntries(providers)) {
    wireProviderEvents(provider, unifiedNs);
  }
  // The control log names the project an ACP session id belongs to.
  addSessionLookup((id) => {
    for (const [, provider] of acpProviderEntries(providers)) {
      const p = provider.sessions?.get?.(id)?.project_id;
      if (p) return p;
    }
    return null;
  });

  unifiedNs.on('connection', (socket) => {
    console.log(`[Unified] Client connected: ${socket.id}`);

    // WHAT IS RUNNING FOR THIS PROJECT? (2026-08-02)
    //
    // The ACP counterpart of the Claude family's join-project, and the thing
    // that replaced the client-computed session name. A client opens a project
    // and ASKS; it does not work out a name and hope something answers to it.
    // The reply carries the name the SERVER gave the run, which the client then
    // uses for send/stop/cancel.
    // with_history: the newest page of history too (see join-project).
    safeOn(socket, 'unified:join-project', (data, ack) => {
      const { project_id, session_type: sessionType, with_history: withHistory = false } = data || {};
      if (!project_id) {
        if (typeof ack === 'function') ack({ error: 'project_id required' });
        return;
      }
      // So a session started later, from anywhere, reaches this page too.
      socket.join(projectRoom(project_id));

      const running = findRunningForProject(project_id, providers);

      // A SESSION OF ANOTHER AGENT IS NOT THIS PROJECT'S SESSION.
      //
      // The agent can change while a session is live, and the old one takes a
      // moment to die. Answering "yes, something is running" during that window
      // handed the caller a dying Codex session for a project that now says
      // Grok: it attached, believed it was Grok, and nothing ever arrived —
      // the stall. Reported as NOT running, which is the truthful answer to
      // "is my agent running here", and lets the client start cleanly.
      const staleAgent = running
        && ACP_SESSION_TYPES.includes(sessionType)
        && running.type !== sessionType;

      // A RESUME STILL READING ITS CONVERSATION BACK has part of it, without its
      // pictures and senders. A page given that keeps it: what it has already is
      // not replaced. So it is not running yet, and session-started, which comes
      // once the conversation is whole, brings this page in.
      const readingBack = !!running?.session.reading_back;

      if (!running || staleAgent || readingBack) {
        uhLog('RCV', staleAgent
          ? 'join-project: running session belongs to another agent — reporting not running'
          : readingBack ? 'join-project: its conversation is still being read back — reporting not running yet'
            : 'join-project: nothing running',
          { project_id, session_type: sessionType, running_type: running?.type ?? null });
        if (typeof ack === 'function') ack({ ok: true, running: false, session_id: null, buffered_events: [] });
        return;
      }

      const sessionId = running.session.id;
      socket.join(`unified-${sessionId}`);
      // The ack states WHICH AGENT is running, because the answer can differ
      // from the project's configured session_type: the config can be changed
      // from the brain menu while a session is live. A client that assumes it
      // got the agent it expected would label the session wrongly.
      // Replay tagging is single-homed in tagHistory (011 inv5) — replayed
      // events must never re-enter the client announce path as realtime.
      // Only the NEWEST PAGE: older pages come by unified:get-history;
      // start/older/older_counts/total say where this one sits.
      const { events: bufferedEvents, ...page } = pageAnswer(withHistory ? running.provider.getHistoryPage(sessionId) : historyPage([]));
      uhLog('RCV', 'join-project: attached to running session', {
        project_id, session_id: sessionId, buffered_count: bufferedEvents.length, total: page.total
      });
      if (typeof ack === 'function') {
        // usage: the last known context use, so the status bar has it at once.
        ack({ ok: true, running: true, session_id: sessionId, session_type: running.type, buffered_events: bufferedEvents, ...page,
          usage: running.session.lastUsage || null,
          // The model it is really running - not necessarily the one asked for.
          model: running.session.running_model || null,
          // Mid-turn now? The server's own record, never guessed by the client.
          working: running.session.state === 'prompting',
          compacting: !!running.session.compacting,
          ...turnSenderOf(running.session),
          // Sub-agents still running - always said, so a joining client keeps no old count.
          background_agents: running.provider.getBackgroundTasks?.(sessionId)?.agents || 0 });
      }
    });

    // OLDER HISTORY, A PAGE AT A TIME - the ACP counterpart of the Claude
    // family's get-history, same fields: the `limit` entries before place
    // `before` (an earlier page's start). Read-only, and only for a socket in
    // the running session's room (one that has joined it).
    safeOn(socket, 'unified:get-history', (data, ack) => {
      const { project_id, before, limit } = data || {};
      if (typeof ack !== 'function') return;
      const running = project_id ? findRunningForProject(project_id, providers) : null;
      if (!running) {
        ack({ ok: true, ...historyPage([]) });
        return;
      }
      if (!socket.rooms.has(`unified-${running.session.id}`)) {
        ack({ ok: false, error: 'not joined to this session' });
        return;
      }
      ack({ ok: true, ...pageAnswer(running.provider.getHistoryPage(running.session.id, before, limit)) });
    });

    // "IF I STARTED HERE, COULD I RESUME?" — so it must be answered by the agent
    // that WOULD be started, resolved exactly as unified:start-session resolves
    // it: from the project, by id. (Routing on the session id asked Copilot
    // about every first start, before any session existed, so a Grok project
    // with real history silently started empty.)
    safeOn(socket, 'unified:check-resumable', (data, ack) => {
      const { project_id } = data || {};
      const project = resolveAcpProject(project_id, providers);
      const provider = project.ok ? providers[project.acpType] : null;
      const resumable = provider?.hasResumableSession
        ? provider.hasResumableSession(project.working_dir)
        : false;
      uhLog('RCV', 'unified:check-resumable', { project_id, acpType: project.acpType ?? null, resumable, ...(project.ok ? {} : { refused: project.error }) });
      if (typeof ack === 'function') ack({ resumable });
    });

    safeOn(socket, 'unified:start-session', async (data, ack) => {
      const { project_id, resume, context } = data || {};
      uhLog('RCV', 'unified:start-session', { project_id, resume, context });

      // A saved model is checked against what the agent offers, so THIS
      // project's agent has to have been asked once - its own query only,
      // bounded by that query's timeout (settled long before any normal start).
      const agentOf = resolveAcpProject(project_id, providers);
      if (agentOf.ok) await modelsReady(agentOf.acpType);

      // Folder, agent and launch settings come from the project, never the
      // client. Resolved BEFORE the attach decision below, because whether we
      // may attach depends on which agent this project now runs.
      const project = resolveAcpProject(project_id, providers);
      if (!project.ok) {
        const err = { error: project.error };
        if (typeof ack === 'function') ack(err);
        socket.emit('unified:error', err);
        return;
      }
      const { acpType, launch, working_dir: workingDir } = project;

      // Hoisted: the catch below reports which session failed, and the name is
      // minted inside the try.
      let sessionId = null;

      // One start at a time per project: a second start waits for the first,
      // then sees its session and attaches (Resume) or replaces it (New).
      await oneStartAtATime(project_id, async () => {
      try {
        // RESUME ATTACHES — NEW REPLACES.
        //
        // Sessions live on the SERVER and every client connects to every running
        // session; a client may never destroy a session it did not explicitly ask
        // to end. The client no longer names sessions, so "is something already
        // running here?" is a question about the PROJECT, and the `resume` flag
        // is what says whether to join it or replace it:
        //
        //   resume:true  (UI "Resume") -> NEVER destructive. If the session is
        //       already running, ATTACH to it: return the tagged buffer exactly
        //       like unified:join-session and leave the agent untouched. Before
        //       this, Resume ran the replace below and KILLED a conversation that
        //       another machine was actively using.
        //   resume:false (UI "New")    -> destructive BY INTENT. Replace: stop the
        //       stale session, then start fresh. This is the escape hatch when a
        //       session is wedged or Resume fails, and it must keep working.
        //
        // The replace also still covers the original bug it was written for (a
        // lost fire-and-forget stop leaving an id that can never be restarted) —
        // that path goes through "New", which is exactly what a user reaches for
        // when a session will not come back.
        const running = findRunningForProject(project_id, providers);
        if (running) {
          // ATTACHING ACROSS AGENTS IS NOT ALLOWED (2026-09-07).
          //
          // A project's session_type can change WHILE a session runs — the brain
          // menu writes it — and the client's stop is skipped entirely when its
          // socket happens to be down. So a live Copilot session can still be
          // registered for a project that now says Codex. Attaching to it would
          // hand back a Copilot session under a Codex name: the toolbar, the
          // "Ask Codex" placeholder and every spoken label would say Codex while
          // every reply came from Copilot. Nothing on screen would disagree.
          //
          // It is not resumable as the new agent in any case, so the honest move
          // is to replace it — which is what the user asking for the new agent
          // already implied.
          if (resume && running.type !== acpType) {
            uhLog('RCV', 'start-session: running session belongs to ANOTHER agent => replacing, not attaching', {
              project_id, session_id: running.session.id, running_type: running.type, requestedType: acpType
            });
            running.provider.stopSession(running.session.id);
          } else if (resume) {
            // Its newest page, as every replay sends it.
            const { events: bufferedEvents, ...page } = pageAnswer(running.provider.getHistoryPage(running.session.id));
            uhLog('RCV', 'start-session: session already running + resume => ATTACH (not replaced)', {
              project_id, session_id: running.session.id, session_type: running.type, buffered_count: bufferedEvents.length
            });
            socket.join(`unified-${running.session.id}`);
            if (typeof ack === 'function') {
              ack({
                ok: true,
                session_id: running.session.id,
                // Stated so a client can tell what it actually attached to
                // rather than assuming it got what it asked for.
                session_type: running.type,
                attached: true,
                already_running: true,
                // Joined a running session: its memory is the one it has (#107).
                memory: 'attached',
                acp_session_id: running.session.acp_session_id || null,
                model: running.session.running_model || null,
                buffered_events: bufferedEvents,
                ...page
              });
            }
            return;
          } else {
            uhLog('RCV', 'start-session: NEW requested => replacing running session', {
              project_id, session_id: running.session.id
            });
            running.provider.stopSession(running.session.id);
          }
        }

        const started = await startAcpSession(providers, {
          project_id, acpType, working_dir: workingDir, launch, resume, context,
          onSessionId: (id) => { sessionId = id; socket.join(`unified-${id}`); }
        });
        const { result, provider } = started;
        // A resumed session's replayed conversation (kept as history while the
        // agent reloaded it) goes back with the answer, so the client shows it
        // once, in place of what it had - never as new messages.
        // Its newest page, as every replay sends it.
        const { events: replayed, ...page } = pageAnswer(provider.getHistoryPage(sessionId));
        uhLog('RCV', 'start-session success', { project_id, session_id: sessionId, replayed: replayed.length });
        // The client learns the name of its session HERE — it no longer invents one.
        if (typeof ack === 'function') ack({ ok: true, ...result, session_id: sessionId, ...(replayed.length ? { buffered_events: replayed, ...page } : {}) });
      } catch (err) {
        // Another Clarity server on this machine runs the folder: a fact, with
        // who, told to this page only - never an error (lib/folderClaims.js).
        if (err.in_use_elsewhere) {
          uhLog('RCV', 'start-session not started: in use on another server', { project_id, error: err.message });
          if (typeof ack === 'function') ack({ session_id: sessionId, error: err.message, in_use_elsewhere: err.in_use_elsewhere });
          return;
        }
        uhLog('RCV', 'start-session FAILED', { session_id: sessionId, error: err.message });
        const errData = { session_id: sessionId, error: err.message, type: 'startup' };
        if (typeof ack === 'function') ack(errData);
        socket.emit('unified:error', errData);
      }
      });
    });

    safeOn(socket, 'unified:send-message', async (data, ack) => {
      const { session_id: sessionId, prompt, client_message_id: clientMessageId, sent_by: sentBy } = data || {};
      uhLog('RCV', 'unified:send-message', { session_id: sessionId, promptLen: prompt?.length });

      if (!sessionId || !prompt) {
        const err = { error: 'session_id and prompt are required' };
        if (typeof ack === 'function') ack(err);
        return;
      }

      // THE ACK SAYS ACCEPTED, NOTHING MORE. The turn's progress and end reach
      // every client of the session alike - the prompt itself, the stream,
      // 'unified:working', and a failed turn's unified:error from the provider -
      // so the sender learns them exactly as another device does. A send that
      // is not accepted is told only to its sender, in this ack.
      let provider = providerForSession(sessionId, providers);
      let target = sessionId;
      let started = false;
      if (!provider?.hasSession(sessionId)) {
        // A MESSAGE TO A STOPPED SESSION STARTS IT AGAIN (#108), with its
        // conversation, then is given to it - as the page does when you type
        // to a stopped session. The ack names the new session.
        const stopped = stoppedSession(sessionId);
        if (stopped) {
          try {
            target = (await resumeAcpSession(providers, { project_id: stopped.project_id })).session_id;
            provider = providerForSession(target, providers);
            socket.join(`unified-${target}`);
            started = true;
            uhLog('RCV', 'send-message started a stopped session again', { session_id: sessionId, now: target });
          } catch (err) {
            uhLog('RCV', 'send-message could not start a stopped session again', { session_id: sessionId, error: err.message });
            if (typeof ack === 'function') ack({ session_id: sessionId, error: err.message, type: 'prompt' });
            return;
          }
        }
      }
      if (!provider?.hasSession(target)) {
        const error = `Session ${sessionId} not found`;
        uhLog('RCV', 'send-message REFUSED', { session_id: sessionId, error });
        if (typeof ack === 'function') ack({ session_id: sessionId, error, type: 'prompt' });
        return;
      }
      // The sender's own id for this prompt, carried back on it (a short string
      // or nothing - it is only ever compared, never shown).
      const ownId = typeof clientMessageId === 'string' && clientMessageId.length <= 100 ? clientMessageId : null;
      let sender = readSentBy(sentBy);
      // Who it is to: the name the program gave, else the project's. Said in its row and to its agent (#148).
      const to = isUnattended(sender) && !sender.to && ownProject(provider.sessions?.get?.(target)?.project_id)?.name;
      if (to) sender = { ...sender, to };
      provider.sendPrompt(target, prompt, { client_message_id: ownId, ...(sender ? { sent_by: sender } : {}) }).then(
        (result) => uhLog('RCV', 'send-message turn over', { session_id: target, stop_reason: result?.stop_reason }),
        (err) => uhLog('RCV', 'send-message turn FAILED', { session_id: target, error: err.message })
      );
      if (typeof ack === 'function') ack(started ? { ok: true, started: true, session_id: target } : { ok: true });
    });

    // CHANGE EFFORT ON A LIVE SESSION, IF THE AGENT ALLOWS IT.
    //
    // Measured 2026-09-07: Codex accepts session/set_config_option on a running
    // session, so restarting to change effort would destroy a conversation for
    // no reason. Grok takes effort as a spawn flag and Copilot Free has no such
    // option, so for them it cannot apply and the client restarts instead.
    //
    // The ack says WHICH happened, and the client speaks accordingly — the user
    // must never be told a session was kept when it was replaced, or the reverse.
    // The model, the same way: applied in place when the agent takes it, else
    // the client restarts.
    safeOn(socket, 'unified:set-model', async (data, ack) => {
      const { session_id: sessionId, model } = data || {};
      const provider = providerForSession(sessionId, providers);
      const applied = sessionId && model && provider?.hasSession(sessionId)
        ? await provider.setModel(sessionId, model)
        : false;
      uhLog('RCV', 'unified:set-model', { session_id: sessionId, model, applied });
      if (typeof ack === 'function') ack({ applied });
    });

    safeOn(socket, 'unified:set-effort', async (data, ack) => {
      const { session_id: sessionId, effort } = data || {};
      const provider = providerForSession(sessionId, providers);
      const applied = sessionId && effort && provider?.hasSession(sessionId)
        ? await provider.setEffort(sessionId, effort)
        : false;
      uhLog('RCV', 'unified:set-effort', { session_id: sessionId, effort, applied });
      if (typeof ack === 'function') ack({ applied });
    });

    // STOP. This was the ONLY handler here that logged nothing, which meant the
    // one question asked of it — "did the user's Stop reach the agent?" — could
    // not be answered from a server log, and an absence of lines was briefly
    // mistaken for an absence of cancels (2026-10-17). It logs what it did and,
    // just as importantly, what it declined to do.
    // The ack hands back the text of every queued prompt Stop took back, so it
    // can go back into the edit box of whoever pressed Stop.
    safeOn(socket, 'unified:cancel', (data, ack) => {
      const { session_id: sessionId } = data || {};
      const provider = providerForSession(sessionId, providers);
      const live = !!(sessionId && provider?.hasSession(sessionId));
      const unattended = live ? provider.waitingUnattended?.(sessionId) || [] : [];
      const returned = live ? provider.cancelPrompt(sessionId) || [] : [];
      // Not among `returned`, so not in anyone's edit box: the control log keeps that it was taken back (#168).
      for (const m of unattended) recordControl('message-taken-back', callerFromSocket(socket), { session_id: sessionId, ...m });
      uhLog('RCV', live ? 'unified:cancel -> cancelPrompt' : 'unified:cancel IGNORED (no live session)',
        { session_id: sessionId, returned: returned.length });
      if (typeof ack === 'function') ack({ ok: live, returned });
    });

    safeOn(socket, 'unified:stop-session', (data, ack) => {
      const { session_id: sessionId } = data || {};
      const provider = providerForSession(sessionId, providers);
      // NOT gated on hasSession — the provider receives the stop and handles
      // unknown ids itself (pinned contract, unified-handlers.gaps fence).
      const hadSession = !!(sessionId && provider?.hasSession(sessionId));
      if (sessionId && provider) {
        provider.stopSession(sessionId);
      }
      // HONEST STOP ACK (additive, bug fix 2026-07-15): stop-session was
      // fire-and-forget, so the client could never know a stop was lost or a
      // no-op — the root of "stop → restart → already exists". Existing clients
      // that pass no ack are unaffected.
      if (typeof ack === 'function') {
        ack({ ok: true, stopped: hadSession });
      }
    });

    safeOn(socket, 'unified:join-session', (data, ack) => {
      const { session_id: sessionId } = data || {};
      if (!sessionId) {
        if (typeof ack === 'function') ack({ error: 'session_id required' });
        return;
      }

      socket.join(`unified-${sessionId}`);

      // SAY WHETHER IT IS RUNNING (2026-08-02). Every session type must answer
      // the client's "is this running?" the same way — the Claude family answers
      // it with session.isConnectable on join-project, and this is the ACP
      // counterpart. Previously this acked a bare { ok: true, bufferedEvents },
      // so the client had to INFER liveness from whether any output had arrived
      // yet: a running-but-quiet session (just started, or waiting on the user)
      // was indistinguishable from no session at all, and showed as idle.
      //
      // hasSession is the whole answer here: an ACP session is deleted from the
      // map the moment it ends (AcpProviderBase._endSession), so anything still
      // registered is starting/ready/prompting — all connectable. Note that
      // providerForSession falls back to the copilot provider for an UNKNOWN id,
      // so a truthy provider proves nothing; only hasSession does.
      const provider = providerForSession(sessionId, providers);
      const running = Boolean(provider?.hasSession(sessionId));
      // BUG FIX (2026-07-15, reconnect replay re-read): tag the replayed buffer
      // as history AT THE SOURCE. Replayed events must never re-enter the client
      // announce path as realtime (005 D12). Tagging is single-homed in
      // tagHistory (011 inv5); only the newest page goes (pageAnswer).
      const { events: bufferedEvents, ...page } = pageAnswer(running ? provider.getHistoryPage(sessionId) : historyPage([]));
      if (typeof ack === 'function') {
        ack({ ok: true, running, buffered_events: bufferedEvents, ...page,
          working: running && provider.sessions?.get?.(sessionId)?.state === 'prompting',
          compacting: running && !!provider.sessions?.get?.(sessionId)?.compacting,
          ...turnSenderOf(running && provider.sessions?.get?.(sessionId)) });
      }
    });

    safeOn(socket, 'disconnect', (reason) => {
      // Same diagnostic as the default namespace (serverSocket.js): socket.io passes
      // WHY the connection ended and it was being discarded here too, so an
      // overnight drop on the ACP/Copilot side — the path that misbehaves most —
      // left no evidence at all. 'ping timeout' (nobody answered the heartbeat)
      // and 'transport close' (the connection genuinely dropped) are different
      // faults with different fixes; connectedFor distinguishes a drop after
      // hours of idle from one seconds after connecting.
      const connectedMs = socket.handshake?.issued ? Date.now() - socket.handshake.issued : null;
      const connectedFor = connectedMs == null ? 'unknown' : `${Math.round(connectedMs / 1000)}s`;
      console.log(`[Unified] Client disconnected: ${socket.id} reason="${reason}" connectedFor=${connectedFor} transport=${socket.conn?.transport?.name || 'unknown'}`);
    });
  });

  return unifiedNs;
}

// Exported for unit tests
export {
  resolveAcpProject,
  providerForSession
};
