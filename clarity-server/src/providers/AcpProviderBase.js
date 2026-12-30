/**
 * AcpProviderBase — shared orchestration for ACP-speaking CLI agents.
 *
 * Both CopilotProvider and GrokProvider were the same orchestrator written
 * twice (~430–470 near-identical lines, already drifted in lastAssistantText
 * capture — see docs/research/005 D1). This template-method base class is now
 * the ONE place ACP session reliability lives:
 *
 *   - single-flight prompt queue (replaces the racy 50ms `state` poll — two
 *     queued prompts could both observe 'ready' in the same tick, 005 S6)
 *   - `parse-error` subscription so corrupted NDJSON frames are logged instead
 *     of vanishing silently (005 S7)
 *   - per-session ACP terminal sweep on stopSession/close so crashed agents
 *     don't leak terminal records/processes (005 S8)
 *   - a single `_captureAssistantText` resolving the confirmed summary drift:
 *     Copilot's progressive capture (which also handles lone non-delta
 *     assistant messages) was the correct side; Grok's inline finalization-only
 *     capture missed that case.
 *
 * THE SESSION CORE AND THE CONNECTOR (plugin API 2). This class owns the
 * whole session: startSession, the lifecycle machine, prompts, history and
 * teardown. What differs per agent is a CONNECTOR (`options.connector`), a
 * plain object a plugin supplies (docs/plugins.md):
 *   - createClient(options, session) → an ACPClient-shaped client
 *   - optional hooks: startOptions, agentDir, prepare, configure, findSession, findOwnSession,
 *     startupError, hasResumableSession, isUserEcho, onNotification, dispose
 *   - plain fields: source, logPrefix, usageClosesMessage, endsOwnTurns,
 *     resumeByDefault, capabilities
 * Hooks are given a SESSION HANDLE (_sessionView), never the internal state.
 *
 * Events emitted (consumed by lib/socket/unified-handlers.js and lib/server.js):
 * - 'session-started': { session_id, project_id, working_dir, acp_session_id, available_commands, provider[, model, model_refused] }
 * - 'session-model': { session_id, model } - the model now running: a live change the agent took, or the model it says it ran
 * - 'session-output': { session_id, event } (normalized message; a streamed
 *   message ends with its whole text and metadata.is_final - see _closeStream;
 *   an accepted prompt is one too, metadata.source 'user')
 * - 'session-working': { session_id, project_id, working[, turn_sent_by] } (a turn starts or ends)
 * - 'session-compacting': { session_id, project_id, compacting } (a compaction starts or ends)
 * - 'session-prompts-withdrawn': { session_id, message_ids } (Stop took queued prompts back)
 * - 'session-error': { session_id, error, type } ('prompt': one turn failed;
 *   the session lives on unless a session-ended follows)
 * - 'session-ended': { session_id, project_id, stop_reason[, exit_code, signal] }
 * - 'session-picture': { session_id, project_id, picture_id, alt } - alt text written for a picture
 * - 'pictures-without-words': { project_id, command, images } - for the server only
 * - 'permission-request': { session_id, request_id, tool_call, options, auto_approved }
 */

import { EventEmitter } from 'events';
import { realpathSync } from 'fs';
import { randomUUID } from 'crypto';
import { createMachine } from '../../../shared/lifecycle/machine.js';
import { capKept, historyPage } from '../../lib/historyCap.js';
import { recordAnswer, recordSentBy, restoreSentBy, wordsOf } from '../../lib/sentBy.js';
import { releaseFolder } from '../../lib/folderClaims.js';
import { isUnattended, lineForAgent, wordsForAgent } from '../../../shared/config/sentBy.js';
import { hasPictures, picturesNamed, recordPictures, restorePictures, takePictures } from '../../lib/pictures.js';
import {
  normalizeACPEvent,
  buildSessionResultMessage,
  buildCompactingMessage,
  withSource,
  generateId
} from './copilot/CopilotNormalizer.js';
import { tryHandleAcpFsRequest } from './copilot/acpFsHandlers.js';
import {
  tryHandleAcpTerminalRequest,
  releaseTerminalsForSession,
  releaseFinishedTerminalsForSession
} from './copilot/acpTerminalHandlers.js';

import { CAPABILITY_DEFAULTS, normalizeCapabilities } from '../../../shared/config/capabilities.js';

const DEFAULT_SOURCE = 'copilot-cli';

// What a session can do (CAPABILITY_DEFAULTS), shared with the page.
export { CAPABILITY_DEFAULTS, normalizeCapabilities };

/**
 * A launch-binary override from options.command: a string replaces the binary;
 * an array is [binary, ...prefixArgs] (a wrapper and its subcommand). The
 * process run MUST speak ACP. @returns {{ command, prefixArgs }}
 */
export function resolveCommand(options = {}, defaultCommand) {
  let command = defaultCommand;
  let prefixArgs = [];
  if (Array.isArray(options.command) && options.command.length > 0) {
    command = options.command[0];
    prefixArgs = options.command.slice(1);
  } else if (typeof options.command === 'string' && options.command.trim()) {
    command = options.command.trim();
  }
  return { command, prefixArgs };
}

/** Codex's word on a sub-agent, in the title it sends: 'start', 'complete' or null. */
const subagentStep = (msg) => /^(start|complete) subagent\b/i.exec(String(msg.metadata?.tool_name || ''))?.[1].toLowerCase() || null;
const subagentName = (msg) => msg.metadata?.tool_input?.subagent_type || 'sub-agent';

/** A normalized message's kind: a change of kind ends a streamed message. */
const messageTypeOf = (m) => m.message_type || `${m.primary_category}:${m.secondary_type}`;

/**
 * Pick the session to resume for a folder from an ACP `session/list` answer.
 *
 * Measured shape (Copilot 1.0.91 and codex-acp alike): `{ sessions: [{ sessionId,
 * cwd, title, updatedAt }] }`. The most recent session in THIS folder wins;
 * undated sessions sort last rather than being dropped — an undated session is
 * still better than starting over.
 *
 * @returns {string|null} the sessionId to load, or null to start fresh
 */
/**
 * USAGE FROM A TURN'S RESULT (Brett, 2026-11-01: Grok's status bar showed no
 * context use). Codex reports context use as a session/update (usage_update);
 * Grok does not - it puts the turn's tokens in the session/prompt result
 * (_meta.usage / _meta.totalTokens) and the model's window in its model list
 * (availableModels[]._meta.totalContextTokens). Pure.
 */
export function contextSizeFrom(sessionResult) {
  const models = sessionResult?.models
  const list = Array.isArray(models?.availableModels) ? models.availableModels : []
  const current = list.find(m => m?.modelId === models?.currentModelId)
  const size = current?._meta?.totalContextTokens ?? list.find(m => m?._meta?.totalContextTokens)?._meta?.totalContextTokens
  return Number.isFinite(size) && size > 0 ? size : null
}

export function usedFromPromptResult(result) {
  const meta = result?._meta
  if (!meta) return null
  const u = meta.usage || {}
  const used = meta.totalTokens ?? u.totalTokens ?? ((u.inputTokens ?? meta.inputTokens ?? 0) + (u.outputTokens ?? meta.outputTokens ?? 0))
  return Number.isFinite(used) && used > 0 ? used : null
}

/**
 * Set the requested model and say what the session really runs: the
 * requested model when the agent accepts it; when it refuses, the model the
 * agent reports as current, else 'default' (the app's "the agent decides").
 * 'auto' and nothing both mean "send nothing - the agent picks". Never throws:
 * a refused model must not stop a working session. Shared by every agent that
 * takes ACP session/set_model after the session exists (Codex).
 * @returns {Promise<{ runningModel: string|null, modelRefused: string|null }>}
 */
export async function applyModel(client, result, requestedModel, { session_id: sessionId = null, log = () => {} } = {}) {
  const reported = result?.models?.currentModelId || null;
  if (!requestedModel || requestedModel === 'auto') return { running_model: reported, model_refused: null };
  try {
    await client.setModel(result.sessionId, requestedModel);
    log('START', 'model set', { session_id: sessionId, model: requestedModel });
    return { running_model: requestedModel, model_refused: null };
  } catch (e) {
    // Loud, because the alternative is a session quietly running a model the
    // user did not choose.
    log('START', 'SET MODEL FAILED — session runs the agent default',
      { session_id: sessionId, model: requestedModel, error: e.message });
    return { running_model: reported || 'default', model_refused: requestedModel };
  }
}

/**
 * A folder's real location, through any junction or symlink. Two paths are the
 * same folder when they lead to the same place: a project reached through a
 * link must find the conversations the agent saved under the real path. A path
 * that does not resolve (a deleted folder in an old conversation) stays as given.
 */
export function realFolder(p) {
  if (!p) return '';
  try { return realpathSync.native(String(p)); } catch { return String(p); }
}

export function pickResumableSession(listResult, workingDir) {
  const sessions = listResult?.sessions;
  if (!Array.isArray(sessions) || sessions.length === 0) return null;

  const norm = p => realFolder(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const target = norm(workingDir);

  const here = sessions.filter(s => norm(s?.cwd) === target);
  if (here.length === 0) return null;

  const score = s => Date.parse(s?.updatedAt || s?.createdAt || '') || 0;
  here.sort((a, b) => score(b) - score(a));

  return here[0]?.sessionId || here[0]?.id || null;
}

// How a model the agent reports is named (lib/modelCatalog runningModelId),
// wired in by the server as launchModel is: the catalog starts agent CLIs.
let runningModelId = (_sessionType, reported) => reported;
export function setRunningModelId(fn) {
  runningModelId = typeof fn === 'function' ? fn : (_sessionType, reported) => reported;
}

class AcpProviderBase extends EventEmitter {
  /**
   * @param {Object} options
   * @param {string} [options.id] - the session type (session-started `provider`)
   * @param {Object} [options.connector] - the agent's connector (file header)
   * @param {Object} [options.capabilities] - the manifest's capabilities (the connector's win)
   * @param {string} [options.source] - metadata.source tag (the connector's wins)
   * @param {string} [options.logPrefix] - console log prefix (the connector's wins)
   */
  constructor(options = {}) {
    super();
    this.sessions = new Map(); // sessionId → session state
    const connector = options.connector || null;
    this.connector = connector;
    this.id = options.id || null;
    this.capabilities = normalizeCapabilities({ ...options.capabilities, ...connector?.capabilities });
    this.source = connector?.source || options.source || DEFAULT_SOURCE;
    // DOES THIS AGENT'S USAGE REPORT END THE MESSAGE IT WAS WRITING? A property
    // of the agent, measured, never assumed: Codex sends its usage_update
    // after the last chunk of a message (and may end the turn seconds later),
    // so for Codex the report is the close. Other agents may report usage in
    // the middle of a message - closing there would split it - so it is off
    // unless a provider says so.
    this.usageClosesMessage = !!connector?.usageClosesMessage;
    // DOES THIS AGENT SAY WHEN A TURN OF ITS OWN ENDS? Grok speaks unasked (a
    // background task ended, a sub-agent woke it) and says when that turn is
    // over; a provider that does closes the stream there (_closeStream), so
    // its chunks outside a turn stream like any reply. Without that signal a
    // chunk outside a turn is sent whole (_publish). Off unless measured.
    this.endsOwnTurns = !!connector?.endsOwnTurns;

    const prefix = connector?.logPrefix || options.logPrefix || 'ACP-P';
    this._log = (tag, msg, data = {}) => {
      const ts = new Date().toISOString().slice(11, 23);
      const extra = Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
      console.log(`[${prefix} ${ts}] [${tag}]${msg ? ' ' + msg : ''}${extra}`);
    };
  }

  // =========================================================================
  // Starting a session (the connector supplies the agent-specific parts)
  // =========================================================================

  /**
   * Start a session: make the connector's client, start it, open (or resume)
   * the agent's session, apply the settings, and say it started.
   *
   * @param {string} sessionId - the caller's id for the session
   * @param {string} workingDir - the project folder
   * @param {Object} [options] - project launch settings (docs/plugins.md
   *   "Session options"): project_id, resume, continue, model, effort, command,
   *   agentArgs, promptTimeoutMinutes, pass, plugin (validated plugin settings)...
   * @returns {Promise<{session_id, acp_session_id, available_commands, provider}>}
   */
  async startSession(sessionId, workingDir, options = {}) {
    const connector = this.connector;
    if (!connector || typeof connector.createClient !== 'function') {
      throw new Error('This provider has no connector (createClient) to start a session with');
    }
    if (this.sessions.has(sessionId)) {
      throw new Error(`Session ${sessionId} already exists`);
    }

    const session = this._createSessionState(sessionId, workingDir, null, options.project_id ?? null);
    session.command = options.command;
    session.look_only = !!options.look_only;
    const view = this._sessionView(session);
    const wantsResume = this.capabilities.resume &&
      (options.resume === true || (!!connector.resumeByDefault && options.resume !== false));
    // A PROJECT THAT MAY NOT RESUME THE FOLDER'S LATEST (continue: false) shares
    // its folder: the latest conversation there can be another project's. It
    // resumes only the conversation it ran itself, for an agent whose connector
    // can name it (findOwnSession); any other starts fresh.
    const ownOnly = options.continue === false;
    const shouldResume = wantsResume && (!ownOnly || typeof connector.findOwnSession === 'function');
    const agentDir = connector.agentDir?.(options, workingDir) || workingDir;

    try {
      session.client = connector.createClient(options, view);
      if (!session.client || typeof session.client.start !== 'function') {
        throw new Error('createClient() did not return a client with start()');
      }
    } catch (err) {
      return this._startFailed(session, err, options);
    }
    session.reading_back = shouldResume;
    this.sessions.set(sessionId, session);
    const client = session.client;
    this._log('START', `resume=${shouldResume}`, { session_id: sessionId, working_dir: workingDir, agent_dir: agentDir });

    const alive = () => {
      if (session.state === 'ended') throw new Error(`Session ${sessionId} was stopped while starting`);
    };

    try {
      const prior = !shouldResume ? undefined
        : ownOnly ? (await connector.findOwnSession(agentDir, view, options)) || null
          : connector.findSession ? (await connector.findSession(agentDir, view)) || null : undefined;
      const extra = connector.startOptions ? (await connector.startOptions(options, view)) || {} : {};
      const init = await client.start({ ...extra, cwd: workingDir, pass: options.pass });
      alive();
      // LISTEN BEFORE ASKING (2026-09-08): a resume makes the agent replay, and a
      // replaying agent asks us things - unanswered, it waits forever.
      this._attachClientHandlers(session);
      if (connector.prepare) await connector.prepare(client, init, options, view);
      alive();

      const opened = await this._openSession(client, init, agentDir, { session_id: sessionId, shouldResume, prior });
      alive();
      session.acp_session_id = opened.sessionId;
      if (opened.memory === 'resumed') this._finishReplay(session);
      session.reading_back = false;
      // Kept for a live model change: the agent's own model list, and the effort.
      session.opened = opened;
      session.effort = options.effort || null;

      const applied = (connector.configure ? await connector.configure(client, opened, options, view) : null) || {};
      alive();
      if (applied.context_size != null) session.contextSize = applied.context_size;
      if (applied.model !== undefined) session.running_model = applied.model;
      session.machine.send('SPAWN_OK');

      const started = {
        session_id: sessionId,
        project_id: session.project_id,
        working_dir: workingDir,
        acp_session_id: opened.sessionId,
        // Did the conversation come back? 'resumed' or 'fresh' (#107).
        memory: opened.memory,
        available_commands: opened.availableCommands || [],
        provider: this.id
      };
      session.memory = opened.memory;
      if (applied.model !== undefined) {
        started.model = applied.model;
        started.model_refused = applied.model_refused ?? null;
      }
      this.emit('session-started', started);
      return {
        session_id: sessionId,
        acp_session_id: opened.sessionId,
        memory: opened.memory,
        available_commands: started.available_commands,
        provider: this.id
      };
    } catch (err) {
      return this._startFailed(session, err, options);
    }
  }

  /**
   * A start that did not finish. Stopped by the user: said by session-ended
   * already, so only the start's caller is told. Otherwise session-error
   * 'startup', in the connector's words when it has some.
   */
  _startFailed(session, err, options) {
    const stopped = session.endReason === 'stop';
    session.machine.send('SPAWN_FAIL', { emitEnded: false });
    if (stopped) throw new Error(`Session ${session.id} was stopped while starting`);
    let message = err?.message || String(err);
    try {
      message = this.connector?.startupError?.(err, options) || message;
    } catch { /* the raw message stands */ }
    this._log('START', 'startup failed', { session_id: session.id, error: message });
    this.emit('session-error', { session_id: session.id, error: message, type: 'startup' });
    if (message === err?.message) throw err;
    const wrapped = new Error(message);
    wrapped.cause = err;
    throw wrapped;
  }

  /**
   * The handle a connector is given for a session: what it may read and do,
   * never the internal state. One per session.
   */
  _sessionView(session) {
    if (session.view) return session.view;
    const provider = this;
    const view = Object.freeze({
      session_id: session.id,
      project_id: session.project_id,
      working_dir: session.working_dir,
      get acp_session_id() { return session.acp_session_id; },
      log: (tag, msg, data = {}) => provider._log(tag, msg, { session_id: session.id, ...data }),
      subagentStarted: (key, name) => provider._subagentStarted(session, key, name),
      subagentFinished: (key) => provider._subagentFinished(session, (r) => r.key === key),
      working: (on, after) => provider._ownTurn(session, on, after),
      compacting: (on) => provider._setCompacting(session, on),
      endTurn: () => provider._closeStream(session),
      modelRunning: (model) => provider._modelRunning(session, model)
    });
    Object.defineProperty(session, 'view', { value: view, enumerable: false, configurable: true });
    return view;
  }

  /** Release what the connector holds (a plugin unloaded, a server stopping). */
  async dispose() {
    await this.connector?.dispose?.();
  }

  // =========================================================================
  // Shared public API
  // =========================================================================

  /**
   * Send a prompt to an active session. Returns the whole turn; the caller
   * that only needs "accepted" does not wait for it.
   *
   * Single-flight: prompts for the same session are chained on a per-session
   * promise queue, so a second prompt waits for the in-flight turn to settle
   * before its state check runs. This replaces the old 50ms `state` poll,
   * which could wake two waiters in the same tick and double-prompt one ACP
   * session (005 S6).
   *
   * @param {string} sessionId - Session ID
   * @param {string|Object[]} prompt - User prompt text or Claude-format blocks
   * @param {Object} [opts]
   * @param {string} [opts.client_message_id] - the sending device's own id for
   *   this prompt, carried back on the prompt it is sent (so that device, and
   *   only it, can say "sent")
   * @param {Object} [opts.sent_by] - who sent it, as lib/sentBy.js read it
   * @returns {Promise<Object>} Prompt completion result
   */
  async sendPrompt(sessionId, prompt, { client_message_id: clientMessageId = null, sent_by: sentBy = null } = {}) {
    const session = this._getSession(sessionId);

    // AN OPEN QUESTION TAKES THE NEXT MESSAGE as its answer, at once: the turn
    // that asked is waiting for it, so it cannot queue behind that turn.
    const client = session.client;
    if (this.capabilities.questions && client?.pendingQuestion && typeof client.answerQuestion === 'function') {
      const text = Array.isArray(prompt)
        ? prompt.filter(b => b?.type === 'text').map(b => b.text).join('\n')
        : String(prompt ?? '');
      let answered;
      // A person's answer makes the rest of the turn theirs, and it is told (#168).
      const sender = session.turnSender;
      if (!isUnattended(sentBy)) session.turnSender = null;
      try {
        answered = await client.answerQuestion(wordsForAgent({ sent_by: sentBy, text_content: text }));
        if (!answered) session.turnSender = sender;
      } catch (e) {
        session.turnSender = sender;
        this.emit('session-error', { session_id: sessionId, error: `Could not answer the agent's question: ${e.message}`, type: 'prompt' });
        throw e;
      }
      if (answered) {
        const message = this._recordPrompt(session, prompt, { queued: false, client_message_id: clientMessageId, sent_by: sentBy });
        recordSentBy(message, session.messageHistory, session.droppedWords, this._whereOf(session));
        return { stop_reason: 'answered' };
      }
    }

    // ACCEPTED, SO EVERY CLIENT SEES IT NOW. The prompt is kept and sent to
    // every client of the session at this moment - the one that sent it and
    // every other device alike - instead of each sender drawing its own copy.
    // A prompt behind a running turn is marked queued: this queue is the one
    // queue, so whether it waits is the server's to say.
    const entry = {
      message: this._recordPrompt(session, prompt, {
        queued: session.state === 'prompting' || session.waiting.length > 0,
        client_message_id: clientMessageId,
        sent_by: sentBy
      }),
      withdrawn: false
    };
    session.waiting.push(entry);

    const prior = session.promptQueue || null;
    const turn = (async () => {
      try {
        if (prior) {
          this._log('QUEUE', `waiting for previous prompt to finish`, { session_id: sessionId, state: session.state });
          await this._waitForTurn(session, prior);
        }
      } finally {
        session.waiting = session.waiting.filter(e => e !== entry);
      }
      // Stop took it back before its turn came (withdrawQueued).
      if (entry.withdrawn) return { stop_reason: 'withdrawn' };
      return this._runPrompt(session, prompt, entry.message);
    })();

    // THE QUEUE TAIL MUST ALWAYS REPRESENT THE WHOLE CHAIN, settled only when
    // this turn is genuinely over.
    //
    // It used to be assigned here and nowhere else, which was fine — until a
    // waiter gave up. A rejected wait settled `turn`, and therefore settled
    // this tail, WHILE the previous turn was still running. Every later prompt
    // then saw a settled queue, skipped the wait entirely, and was rejected by
    // the state check with "not ready (state=prompting)". Measured in
    // production: one 40-minute Codex turn, and from the moment the first
    // waiter timed out every subsequent message failed instantly until the
    // session was restarted.
    //
    // The wait below no longer times out, so that cannot recur — and the tail
    // is built so that even a future give-up cannot detach it from the real
    // turn: a waiter that fails leaves `prior` in place as the tail rather than
    // replacing it with its own settled promise.
    session.promptQueue = turn.then(() => {}, () => prior || undefined);
    return turn;
  }

  /**
   * Stop: cancel the running turn AND take back every prompt waiting behind it.
   * Nobody presses Stop meaning "go on to the next one", and cancelling the
   * turn is exactly what would release the next queued prompt.
   * @param {string} sessionId - Session ID
   * @returns {string[]} the text of each prompt taken back, oldest first
   */
  cancelPrompt(sessionId) {
    const session = this._getSession(sessionId);
    const returned = this._withdrawQueued(session);
    session.client.cancel(session.acp_session_id);
    return returned;
  }

  /**
   * Take every waiting prompt off the queue: it will not run, it leaves the
   * history, and every client is told to take its line away
   * ('session-prompts-withdrawn'). Its text goes back to whoever pressed Stop,
   * for their edit box - never an agent's or a program's words (#168): that
   * sender hears by its message's id that it was taken back.
   */
  _withdrawQueued(session) {
    const taken = session.waiting.filter(e => !e.withdrawn);
    if (taken.length === 0) return [];
    for (const e of taken) e.withdrawn = true;
    const ids = new Set(taken.map(e => e.message.id));
    session.messageHistory = session.messageHistory.filter(m => !ids.has(m.id));
    this.emit('session-prompts-withdrawn', { session_id: session.id, message_ids: [...ids] });
    return taken.filter(e => !isUnattended(e.message.sent_by)).map(e => e.message.text_content).filter(Boolean);
  }

  /** The waiting messages of agents and programs, which a Stop takes back: for the control log, never their words. */
  waitingUnattended(sessionId) {
    return (this.sessions.get(sessionId)?.waiting || []).map(e => (e.withdrawn ? null : e.message)).filter(m => isUnattended(m?.sent_by))
      .map(m => ({ message_id: m.id, sent_by: m.sent_by, length: String(m.text_content || '').length }));
  }

  /**
   * Change the model (setModel) or reasoning effort (setEffort) on a session
   * that is ALREADY RUNNING.
   *
   * ASK THE AGENT, DO NOT ASSUME. Whether either can change mid-session is a
   * property of the agent, and the only reliable way to find out is to try:
   * Codex accepts it (measured 2026-09-07 — `session/set_config_option` on a
   * live session returned a result), Copilot Free has no such option at all,
   * and Grok takes effort as a spawn flag so the RPC has nowhere to land. All
   * three are handled by attempting it and reporting what happened, which means
   * no list of "agents that support live effort" to keep in sync with reality.
   *
   * Returning false is NOT a failure — it is the caller's signal to fall back to
   * stopping the session so the next start picks the value up. What matters is
   * that the user is told which of the two actually happened.
   *
   * @param {string} sessionId
   * @param {string} model
   * @returns {Promise<boolean>} true when applied to the live session
   */
  async setModel(sessionId, model) {
    const session = this.sessions.get(sessionId);
    if (!this.capabilities.model_change) return false;
    if (!session?.client || !session.acp_session_id) return false;

    try {
      // The id this agent takes (Codex: the model with its effort, as at start).
      const wanted = this.connector?.liveModelId
        ? this.connector.liveModelId(session.opened, model, session.effort)
        : model;
      await session.client.setModel(session.acp_session_id, wanted);
      // Every page names the model now running, as session-started does.
      if (session.running_model !== undefined) session.running_model = model;
      this.emit('session-model', { session_id: sessionId, model });
      return true;
    } catch (error) {
      // As for effort: the caller restarts instead.
      this._log?.('MODEL', 'live model change refused — caller will restart', {
        session_id: sessionId, model, error: error?.message
      });
      return false;
    }
  }

  /**
   * Change reasoning effort on a running session, as setModel does the model.
   * @returns {Promise<boolean>} true when applied to the live session
   */
  async setEffort(sessionId, effort) {
    const session = this.sessions.get(sessionId);
    if (!this.capabilities.effort_change) return false;
    if (!session?.client || !session.acp_session_id) return false;

    try {
      await session.client.setConfigOption(session.acp_session_id, 'reasoning_effort', effort);
      session.effort = effort;
      return true;
    } catch (error) {
      // Expected on any agent without a live effort option. Logged rather than
      // thrown: the caller restarts instead, and a session must never die
      // because a setting could not be nudged.
      this._log?.('EFFORT', 'live effort change refused — caller will restart', {
        session_id: sessionId, effort, error: error?.message
      });
      return false;
    }
  }

  /**
   * Stop every session running in a working directory.
   *
   * MATCHED ON DIRECTORY, NOT PROJECT ID, and that is deliberate: a session's
   * project_id is whatever the CLIENT sent, which is its composite key
   * ("serverId:projectId"), while the server's own routes know the plain
   * project_id. Those two namespaces do not meet. The working directory is the
   * one identifier both ends agree on.
   *
   * Used when a project's agent changes: the old agent's session has to end,
   * and the server is the only place that can guarantee it — a client can be
   * closed, offline, or a different machine entirely.
   *
   * @param {string} workingDir
   * @returns {number} how many sessions were stopped
   */
  stopSessionsForWorkingDir(workingDir) {
    if (!workingDir) return 0;
    const norm = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const target = norm(workingDir);

    // Collected first: stopSession mutates this.sessions, and deleting from a
    // Map while iterating it is how you silently skip half the entries.
    const ids = [...this.sessions.entries()]
      .filter(([, session]) => norm(session?.working_dir) === target)
      .map(([id]) => id);

    for (const id of ids) this.stopSession(id);
    return ids.length;
  }

  /**
   * Stop a session and clean up (including any ACP terminals it spawned)
   * @param {string} sessionId - Session ID
   * @param {{ reason?: string }} [options] - the stop_reason session-ended carries
   */
  stopSession(sessionId, { reason = 'stopped' } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.endReason ??= 'stop';
    // All teardown (deregister-first, sweep, destroy, emit-once) lives in the
    // machine's ended-entry action — ONE home, every terminal path (011 §3.2).
    // reason 'idle' (#108): a quiet session stopped by lib/idleStop.js.
    session.machine.send('STOP', { stop_reason: reason });
  }

  /**
   * THE SUB-AGENTS STILL RUNNING (Brett, 2026-11-11). A turn can end while a
   * sub-agent carries on. Measured with a real Codex session: "Start subagent
   * ping" at 7 s, the turn ended at 9.6 s (and the thread said "idle"), and
   * "Complete subagent ping" came at 42 s - after the turn, as an event nothing
   * had asked for. Codex says nothing else about it, so the count is the starts
   * minus the completes, by the titles codex-acp puts on the wire (the same ones
   * CopilotNormalizer classifies). Each tool call is counted once. The list lives
   * on the session, so it goes when the session does. Emits 'session-tasks'.
   * Agents whose sub-agents say nothing like this simply never have a count.
   */
  _noteSubagentLifecycle(session, msg) {
    if (msg.primary_category !== 'SUBAGENT') return;
    const step = subagentStep(msg);
    if (!step) return;
    const callId = msg.metadata?.tool_id;
    const seen = session._subagentCalls || (session._subagentCalls = new Set());
    if (callId) {
      if (seen.has(callId)) return;
      if (seen.size >= 500) seen.delete(seen.values().next().value);
      seen.add(callId);
    }
    const name = subagentName(msg);
    // Codex gives a start and its completion DIFFERENT call ids, so a completion is
    // matched to a running sub-agent of the same name.
    if (step === 'start') this._subagentStarted(session, callId || name, name, msg.turn_sent_by || null);
    else this._subagentFinished(session, (r) => r.name === name);
  }

  /** A sub-agent is running now. `key` identifies it; the same key twice is one. */
  /**
   * THE AGENT SAYS WHICH MODEL RUNS (#87): every page names that one, as for
   * a live change. Said only when it differs from what the session is named by.
   */
  _modelRunning(session, reported) {
    if (!reported || typeof reported !== 'string') return;
    const model = runningModelId(this.id, reported, session.running_model ?? null);
    if (!model || model === session.running_model) return;
    session.running_model = model;
    this.emit('session-model', { session_id: session.id, model });
  }

  _subagentStarted(session, key, name, sender = this._senderNow(session, {})) {
    const running = session.runningSubagents || (session.runningSubagents = []);
    if (running.some((r) => r.key === key)) return;
    running.push({ key, name: name || 'sub-agent', sender });
    this._noteStarted(session, key, sender);
    this.emit('session-tasks', this.getBackgroundTasks(session.id));
  }

  /** The first running sub-agent `match` picks has finished. Nothing to finish: nothing happens. */
  _subagentFinished(session, match) {
    const running = session.runningSubagents;
    if (!running) return;
    const i = running.findIndex(match);
    if (i < 0) return;
    running.splice(i, 1);
    this.emit('session-tasks', this.getBackgroundTasks(session.id));
  }

  /**
   * A notification that is not a session update: the agent's own extensions (Grok sends
   * its own under _x.ai/). Handed to the connector's onNotification, if it has one.
   */
  _onAgentNotification(session, msg) {
    this.connector?.onNotification?.(msg, this._sessionView(session));
  }

  /** { sessionId, project_id, agents, others, tasks } - the same shape the Claude family sends. */
  getBackgroundTasks(sessionId) {
    const session = this.sessions.get(sessionId);
    const running = session?.runningSubagents || [];
    return {
      session_id: sessionId,
      project_id: session?.project_id,
      agents: running.length,
      others: 0,
      tasks: running.map((r) => ({ id: String(r.key), kind: 'agent', description: r.name, agent_type: null }))
    };
  }

  getEventBuffer(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return [];

    // Return finalized message history (not raw deltas)
    // If there's a pending delta being accumulated, include it too
    const history = [...session.messageHistory];
    if (session.pendingDelta) {
      history.push({ ...session.pendingDelta, text_content: session.pendingDelta.content });
    }
    return history;
  }

  /**
   * One page of a session's history, newest first: the entries just
   * before place `before` (none: the newest), sliced from the end of the
   * finalized history - the reply still being built is the newest entry.
   * @returns {{ events, start, older, total }} (lib/historyCap.js historyPage)
   */
  getHistoryPage(sessionId, before, limit) {
    const session = this.sessions.get(sessionId);
    if (!session) return historyPage([], { before, limit });
    const tail = session.pendingDelta ? { ...session.pendingDelta, text_content: session.pendingDelta.content } : null;
    // The newest page reaches back to every sub-agent still running (lib/historyCap.js).
    return historyPage(session.messageHistory, { dropped: session.history_dropped, before, limit, tail, keepRunningSubagents: true });
  }

  /**
   * Check if a session exists and is active
   * @param {string} sessionId - Session ID
   * @returns {boolean}
   */
  hasSession(sessionId) {
    return this.sessions.has(sessionId);
  }

  /**
   * The session currently running for a project, if any (2026-08-02).
   *
   * This is what replaced the client-side session name. The browser used to
   * compute `${type}-${projectId}` so it could work out what to join without
   * asking — which meant the name identified a SLOT, not a RUN, and every run
   * of that project shared it. Sessions are deleted from the map the moment
   * they end, so anything found here is live.
   *
   * @param {string} project_id
   * @returns {Object|null} the live session, or null
   */
  /**
   * Stops this project's sessions, and only its own: another project may share
   * the folder (archive, #110). A session records the key its client sent,
   * "serverId:projectId", so the part after the first colon is the project.
   *
   * @param {string} projectId - the plain project id
   * @returns {number} how many were stopped
   */
  stopSessionsForProject(projectId) {
    if (!projectId) return 0;
    const own = (key) => key === projectId || String(key || '').slice(String(key || '').indexOf(':') + 1) === projectId;
    const ids = [...this.sessions.entries()].filter(([, s]) => own(s?.project_id)).map(([id]) => id);
    for (const id of ids) this.stopSession(id);
    return ids.length;
  }

  findByProject(project_id) {
    if (!project_id) return null;
    for (const session of this.sessions.values()) {
      if (session.project_id === project_id) return session;
    }
    return null;
  }

  /**
   * Stop all sessions and clean up
   */
  stopAll() {
    for (const [sessionId] of this.sessions) {
      this.stopSession(sessionId);
    }
  }

  // =========================================================================
  // Connector hooks (overridable; the connector answers by default)
  // =========================================================================

  /**
   * Agent-specific user-echo filter (the connector's isUserEcho), applied
   * BEFORE the shared duplicate check. Return true to drop the message (e.g.
   * Grok drops oversized or resume-context echoes).
   * @param {Object} session
   * @param {Object} _msg - normalized message
   * @param {string} text - trimmed text content
   * @returns {boolean} true to drop
   */
  _filterUserEcho(session, _msg, text) {
    return !!this.connector?.isUserEcho?.(text, this._sessionView(session));
  }

  /**
   * True when `text` is (part of) the user prompt we already recorded for the
   * current turn, so the agent's user_message_chunk echo of it is redundant and
   * must be dropped. Matches: an EMPTY fragment (an image content-block echoes
   * as empty text — "[No content]" in the UI), the WHOLE joined prompt, or any
   * single text block / line of it. Grok splits the echo PER CONTENT BLOCK
   * (text / image / text), so a whole-prompt-only match let the fragments
   * through as separate user bubbles (bug fix 2026-07: fragmented image send).
   * @param {Object} session
   * @param {string} text - trimmed echo text
   * @returns {boolean}
   */
  _matchesRecordedUserPrompt(session, text) {
    // An empty echo is never worth its own bubble — the prompt this server
    // already sent every client represents the send (image included).
    if (!text) return true;
    // The prompt of the turn now running - not simply the newest one recorded,
    // which can be a prompt still queued behind this turn.
    const ref = session.turnPrompt;
    if (!ref) return false;
    // The line the agent got above it (#148) comes back with it, or on its own.
    const line = lineForAgent(ref);
    if (line && text.startsWith(line)) return this._matchesRecordedUserPrompt(session, text.slice(line.length).trim());
    const joined = String(
      typeof ref.text_content === 'string' ? ref.text_content
        : Array.isArray(ref.content)
          ? ref.content.filter(b => b?.type === 'text').map(b => b.text).join('\n')
          : ref.content ?? ''
    ).trim();
    if (!joined) return false;
    if (text === joined) return true;
    // Per-block / per-line pieces of the recorded prompt.
    const pieces = new Set();
    joined.split('\n').forEach(l => { const t = l.trim(); if (t) pieces.add(t); });
    if (Array.isArray(ref.content)) {
      ref.content.forEach(b => {
        if (b?.type === 'text' && typeof b.text === 'string') {
          const t = b.text.trim();
          if (t) pieces.add(t);
        }
      });
    }
    return pieces.has(text);
  }

  /**
   * Open the agent session: RESUME the folder's previous one natively if the
   * agent can, otherwise create a fresh one. ONE path for every agent that
   * supports ACP `session/list` + `session/load`.
   *
   * WHY THIS IS SHARED (2026-10-17): Copilot used to fake resume by reading its
   * previous session's events.jsonl off disk and pasting the transcript into
   * the first prompt. That was written when Copilot could not load sessions
   * (copilot-cli#936) — and it went on running after Copilot learned to: 1.0.91
   * advertises loadSession and session/list. The injection was worse than just
   * redundant: the pasted transcript became the new session's first prompt, so
   * Copilot titled the session after it ("[CONVERSATION HISTORY FROM PREVIOUS
   * SESSION…"), and the next resume would paste THAT in again. Native load
   * reopens the real conversation instead.
   *
   * ASK, never scan: failing to find a prior session is a reason to start a new
   * one, never a reason to fail the start. Every route to "start fresh" logs
   * which one it was, because "resume did nothing" otherwise looks exactly like
   * "there was nothing to resume".
   *
   * @returns {Promise<object>} the session/new or session/load result (has sessionId)
   */
  async _openSession(client, initResult, workingDir, { session_id: sessionId, shouldResume, prior }) {
    const canLoad = !!initResult?.agentCapabilities?.loadSession;
    // The connector found the session itself (findSession): load it, no list.
    if (prior !== undefined) {
      if (shouldResume && prior && canLoad) {
        this._log('RESUME', 'resuming via ACP session/load', { session_id: sessionId, prior });
        const loaded = await client.loadSession(prior, workingDir);
        return { ...(loaded || {}), sessionId: loaded?.sessionId || prior, memory: 'resumed' };
      }
      if (prior && !canLoad) this._log('RESUME', 'agent lacks loadSession — starting fresh', { session_id: sessionId });
      return { ...(await client.createSession(workingDir)), memory: 'fresh' };
    }
    if (shouldResume) {
      const canList = !!initResult?.agentCapabilities?.sessionCapabilities?.list &&
        this.capabilities.list_sessions && typeof client.listSessions === 'function';
      if (!canLoad || !canList) {
        this._log('RESUME', 'agent cannot load/list sessions — starting fresh', { session_id: sessionId, canLoad, canList });
      } else {
        try {
          // Ask for this folder's conversations, newest first, a page at a
          // time: the agent may list only part of them per answer.
          const folder = realFolder(workingDir);
          let count = 0, prior = null, cursor = null;
          const asked = new Set();
          do {
            asked.add(cursor);
            const listed = await client.listSessions(cursor ? { cwd: folder, cursor } : { cwd: folder });
            count += Array.isArray(listed?.sessions) ? listed.sessions.length : 0;
            prior = pickResumableSession(listed, folder);
            cursor = listed?.nextCursor || null;
          } while (!prior && cursor && !asked.has(cursor));
          if (prior) {
            this._log('RESUME', 'resuming via ACP session/load', { session_id: sessionId, prior, count });
            const loaded = await client.loadSession(prior, workingDir);
            return { ...(loaded || {}), sessionId: loaded?.sessionId || prior, memory: 'resumed' };
          }
          // `count` separates "no sessions at all" from "sessions exist but none
          // for this folder" — i.e. our folder matching being wrong.
          this._log('RESUME', 'no prior session for this folder — starting fresh', { session_id: sessionId, working_dir: workingDir, count });
        } catch (error) {
          this._log('RESUME', 'session/list failed — starting fresh', { session_id: sessionId, error: error?.message });
        }
      }
    }
    return { ...(await client.createSession(workingDir)), memory: 'fresh' };
  }

  /**
   * Is there something to resume here? For agents resumed through _openSession
   * the honest answer is "ask at start" — so offer Resume and let the start
   * decide. A connector that cannot be asked (Grok) answers itself.
   */
  hasResumableSession(workingDir) {
    if (!this.capabilities.resume) return false;
    const answer = this.connector?.hasResumableSession?.(workingDir);
    return answer === undefined ? true : !!answer;
  }

  // =========================================================================
  // Shared internals
  // =========================================================================

  _getSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    return session;
  }

  /**
   * Build the initial session state object (shared shape for all providers).
   * `state` is READ-ONLY — the lifecycle machine is its single writer
   * (011 §3.1 rule 1); lifecycle changes go through `session.machine.send()`.
   */
  _createSessionState(sessionId, workingDir, client, project_id = null) {
    const session = {
      id: sessionId,
      // Which project this session belongs to. Clients discover a session by
      // ASKING for its project (unified:join-project) — they no longer compute
      // a name for it, so the server must be able to answer that question.
      project_id,
      acp_session_id: null,
      working_dir: workingDir,
      client,
      machine: null, // lifecycle machine: starting | ready | prompting | ended
      reading_back: false, // A resume whose conversation is not whole yet: no page is given it (join-project)
      _endedEmitted: false, // session-ended emit-once guard (one per generation)
      get state() { return this.machine.state; },
      messageHistory: [], // Finalized complete messages (non-delta) for reconnect
      pendingDelta: null, // Accumulates current streaming delta for finalization
      outOfTurnEntry: null, // History entry the next chunk outside a turn may join (_keepOutOfTurnChunk)
      lastAssistantText: '', // Final assistant text of the current turn (summary source for session_result)
      lastUsage: null, // Latest usage_update payload (token/cost) for session_result
      promptQueue: null, // Tail of the single-flight prompt chain
      waiting: [], // Accepted prompts not yet run: { message, withdrawn }
      turnPrompt: null, // The recorded prompt of the turn running now (echo check)
      turnSender: null, // The turn's turn_sent_by, when an agent or a program started it (#168)
      ownTurn: null, // A turn of the agent's own, running now: { sender } (_ownTurn)
      marked: new Map(), // Message id -> which message it is in the file of senders (recordAnswer)
      startedBy: null, // Map: tool call or sub-agent id -> the turn_sent_by it was started under, or null
      // Trips exactly once, when this session reaches `ended`. A queued prompt
      // races it so that killing a session releases its waiters AT THAT MOMENT,
      // rather than leaving them awaiting a turn whose client may never answer.
      // This is the event the old 120s ceiling was standing in for.
      endedSignal: null,
      _tripEndedSignal: null
    };
    session.endedSignal = new Promise(resolve => { session._tripEndedSignal = resolve; });
    session.machine = this._createSessionMachine(session);
    return session;
  }

  /**
   * The ACP session lifecycle machine (011 §3.2). Events:
   *   SPAWN_OK / SPAWN_FAIL  - subclass startSession outcome
   *   PROMPT / TURN_DONE / TURN_FAIL - one prompt turn (single-flight queue serializes)
   *   STOP                   - stopSession
   *   CLIENT_CLOSED / CLIENT_ERROR - ACPClient process events
   * Every road into `ended` runs ONE entry action (_endSession): deregister →
   * sweep terminals → destroy client → emit session-ended exactly once.
   */
  _createSessionMachine(session) {
    return createMachine({
      name: `acp:${session.id}`,
      initial: 'starting',
      onIllegal: (name, state, event) =>
        this._log('FSM', `ignored illegal event ${event} in state ${state}`, { sid: session.id }),
      states: {
        starting: {
          SPAWN_OK: 'ready',
          SPAWN_FAIL: 'ended',
          STOP: 'ended',
          CLIENT_CLOSED: 'ended',
          CLIENT_ERROR: 'ended'
        },
        ready: {
          PROMPT: 'prompting',
          STOP: 'ended',
          CLIENT_CLOSED: 'ended',
          // BUG-A1 fix (2026-07-15, 011): a dead client ends the session
          // instead of leaving a zombie ready-session/error-client composite.
          CLIENT_ERROR: 'ended'
        },
        prompting: {
          // WORKING, AS THE SERVER KNOWS IT (2026-10-29): only the client that
          // sent the prompt used to know a turn was running - a reloaded page or
          // another device showed "Ready" all through it (SongSketch's Codex, a long
          // browser test). Entering and leaving this state is said to every client.
          $enter: () => this._sayWorking(session, true),
          $exit: () => {
            this._setCompacting(session, false);
            this._sayWorking(session, false);
          },
          TURN_DONE: 'ready',
          // BUG-A1 fix: back to ready ONLY while the ACPClient survived the
          // failed turn; otherwise the session dies honestly.
          TURN_FAIL: (ctx) => (ctx && ctx.clientReady ? 'ready' : 'ended'),
          STOP: 'ended',
          CLIENT_CLOSED: 'ended',
          CLIENT_ERROR: 'ended'
        },
        ended: {
          // Idempotent self-loops: late/duplicate terminal events after
          // teardown are normal (destroy() fires 'close'; double-stop; a
          // turn resolving after stop) — silent no-ops, no re-entry.
          SPAWN_FAIL: 'ended',
          STOP: 'ended',
          CLIENT_CLOSED: 'ended',
          CLIENT_ERROR: 'ended',
          TURN_DONE: 'ended',
          TURN_FAIL: 'ended',
          $enter: (ctx) => this._endSession(session, ctx || {})
        }
      }
    });
  }

  /** A turn started or ended, and whose it is (#168). */
  _sayWorking(session, working) {
    this.emit('session-working', {
      session_id: session.id, project_id: session.project_id, working,
      ...(session.turnSender ? { turn_sent_by: session.turnSender } : {})
    });
  }

  /**
   * A TURN OF THE AGENT'S OWN started or ended (the connector says so). `after`:
   * the ids of the work that ended before it (tool calls, sub-agents). It is an
   * agent's or a program's turn when all of that work was started in such turns;
   * not known, it is told (#168).
   */
  _ownTurn(session, on, after = []) {
    if (on) {
      const senders = after.map(id => session.startedBy?.get(id));
      session.ownTurn = { sender: senders.length && senders.every(Boolean) ? senders.at(-1) : null };
    }
    const sender = session.ownTurn?.sender;
    if (!on) session.ownTurn = null;
    if (!on && sender) this._recordAnswer(session, sender);
    // A prompt has waited for this turn, and its own starts now: still working,
    // and for whom. Without it the end of this silent turn was the last word.
    if (!on && sender && session.state === 'prompting') {
      this._sayWorking(session, true);
      return;
    }
    this.emit('session-working', {
      session_id: session.id, project_id: session.project_id, working: !!on, since: on ? new Date().toISOString() : null,
      ...(sender ? { turn_sent_by: sender } : {})
    });
  }

  /**
   * WHOSE TURN BROUGHT THIS (#168): a message of a turn that an agent or a
   * program started says so (turn_sent_by), and the page tells nothing of it by
   * itself. What a sub-agent or a background task brings is of the turn that
   * started it, whatever runs by then. What is still told goes without the field:
   * a question the agent waits on, an error, a turn of its own that failed.
   */
  _ofTurn(session, msg) {
    const { tool_id: id, parent_tool_use_id: parent, agent_work: work, is_error: failed } = msg.metadata || {};
    if (session.ownTurn && failed && msg.secondary_type === 'session_result') session.ownTurn.sender = null;
    const done = this._finishedSubagent(session, msg);
    const call = !done && msg.type === 'tool_call';
    let sender;
    if (parent || work) sender = session.startedBy?.get(parent || work);
    else if (done) sender = done.sender;
    else if (!call && session.startedBy?.has(id)) sender = session.startedBy.get(id);
    else sender = this._senderNow(session, msg);
    // What this call starts is the same turn's. An id used again is the newer call's.
    if (id && (call || done)) this._noteStarted(session, id, sender);
    if (!sender || msg.message_type === 'SYSTEM:error' || session.client?.pendingQuestion) return msg;
    return { ...msg, turn_sent_by: sender };
  }

  /** An agent's or a program's turn is over: how far its answer goes is kept for a restart (#148). */
  _recordAnswer(session, sender) {
    if (sender) recordAnswer(session.marked.get(sender.message_id), sender.message_id, session.messageHistory, this._whereOf(session));
  }

  /** The sender of the turn a message with no work of its own belongs to, or null. */
  _senderNow(session, msg) {
    if (session.ownTurn) return session.ownTurn.sender;
    if (session.state === 'prompting') return session.turnSender;
    // Between turns: the last piece of the turn just answered (Copilot), unless
    // what a person's turn started still runs and may be speaking.
    const late = msg.metadata?.is_delta && !this.endsOwnTurns && !(session.runningSubagents || []).some(r => !r.sender);
    return late ? session.turnSender : null;
  }

  /** The turn that started this work (null: a person's), kept for as long as the work may report. */
  _noteStarted(session, id, sender) {
    session.startedBy ??= new Map();
    session.startedBy.delete(id);
    session.startedBy.set(id, sender || null);
    // Past this the oldest are told again, as anything not known is.
    if (session.startedBy.size > 5000) session.startedBy.delete(session.startedBy.keys().next().value);
  }

  /** The running sub-agent whose finish this is (Codex names it in the title), or null. */
  _finishedSubagent(session, msg) {
    const name = msg.primary_category === 'SUBAGENT' && subagentStep(msg) === 'complete' && subagentName(msg);
    return (name && session.runningSubagents?.find(r => r.name === name)) || null;
  }

  /**
   * COMPACTING, AS THE SERVER KNOWS IT (#151): said to every client as it starts
   * and as it ends. Claude Code says both, in the middle of a turn. The other
   * agents send nothing while they compact, so there a /compact turn is it.
   */
  _setCompacting(session, on) {
    if (!!session.compacting === !!on) return;
    session.compacting = !!on;
    this.emit('session-compacting', { session_id: session.id, project_id: session.project_id, compacting: !!on });
  }

  /**
   * ended-entry action — the ONE teardown home (invariant 1: ended ⇒
   * deregistered, even when child teardown fails).
   * DEREGISTER FIRST (bug fix 2026-07-15): stop must ALWAYS free the session
   * id — even when tearing down the child fails — or the next start of this
   * id errors "already exists" forever. A destroy failure is logged honestly
   * instead of holding the slot hostage.
   * @param {Object} session
   * @param {Object} ctx - { stopReason, exitCode?, signal?, emitEnded? }
   *   emitEnded:false (SPAWN_FAIL) preserves the start-failure contract:
   *   the caller's session-error + rejected start ack report the failure — no
   *   session-ended is emitted for a session that never started.
   */
  _endSession(session, ctx) {
    // FIRST, so every queued waiter is freed even if the teardown below throws.
    session._tripEndedSignal?.();
    this._setCompacting(session, false);
    this.sessions.delete(session.id);
    releaseFolder(session.id);   // the folder is free for another server (lib/folderClaims.js)
    this._sweepTerminals(session.id);
    try {
      session.client?.destroy();
    } catch (err) {
      this._log('STOP', `client destroy failed — session force-removed anyway`, {
        sid: session.id,
        error: err?.message
      });
    }

    if (ctx.emitEnded === false || session._endedEmitted) return;
    session._endedEmitted = true;
    const payload = {
      session_id: session.id,
      project_id: session.project_id,
      stop_reason: ctx.stop_reason || 'stopped'
    };
    if (ctx.exit_code !== undefined) {
      payload.exit_code = ctx.exit_code;
      payload.signal = ctx.signal;
    }
    this.emit('session-ended', payload);
  }

  /**
   * Wait for the prior queued turn to settle, then verify the session survived.
   * Returns early if the session ends first. Mirrors the old poll's error
   * contract: the only throw is "ended while waiting".
   */
  async _waitForTurn(session, prior) {
    // NO TIMEOUT. How long a turn takes is the AGENT's business, and any
    // ceiling here is a guess about it. The old one was two minutes; a real
    // Codex turn in production ran forty, so the guess was wrong by a factor of
    // twenty — and giving up did not merely reject one message, it detached the
    // queue from the running turn and broke the session for every message after.
    //
    // A turn that genuinely never ends is bounded elsewhere, where it belongs:
    // ACPClient's session/prompt IDLE timeout settles `prior` (it resets on
    // every streamed update, so it measures silence rather than guessing at
    // length), as do process exit, kill and Stop. Those end the TURN, which
    // releases this wait truthfully — rather than abandoning a waiter while
    // the turn carries on.
    //
    // The session ending is the one release that must NOT wait for the client
    // to answer, so it is raced directly. Neither side of this race rejects:
    // the queue tail swallows turn failures by design, and the signal only
    // resolves. Killing a session therefore frees its waiters at once —
    // which is the event the old ceiling was a poor stand-in for.
    await Promise.race([prior, session.endedSignal]);

    // The session can die while queued. That IS a reason not to send.
    if (session.state === 'ended') {
      throw new Error(`Session ${session.id} ended while waiting`);
    }
  }

  /**
   * Execute one prompt turn (state checks → send → finalize → session_result).
   * Runs strictly single-flight per session via sendPrompt's queue.
   */
  async _runPrompt(session, prompt, promptMessage) {
    const sessionId = session.id;

    // ONE GATE, NOT TWO. This used to reject anything that was not
    // 'ready' — including 'prompting', which is precisely what the queue above
    // exists to handle. Two mechanisms guarding one invariant disagree
    // eventually, and when they did the throwing one won and the user's
    // message was destroyed.
    //
    // By the time a prompt reaches here it has waited for every prior turn, so
    // 'prompting' is no longer a thing that can legitimately be seen. What
    // remains worth refusing is a session that cannot accept a prompt at all:
    // dead, or not yet started. Those are real, and the queue cannot fix them.
    if (session.state === 'ended') {
      throw new Error(`Session ${sessionId} has ended`);
    }
    if (session.state !== 'ready') {
      // Not expected — the queue should have left us ready. Say so loudly
      // rather than failing quietly with a state name the user cannot act on.
      this._log('PROMPT', `UNEXPECTED state at send; the queue should have waited`,
        { session_id: sessionId, state: session.state });
      // The prompt was accepted and shown, so its failure is said to every client.
      const error = `Session ${sessionId} is not ready (state=${session.state})`;
      this.emit('session-error', { session_id: sessionId, error, type: 'prompt' });
      throw new Error(error);
    }

    // A turn starting ends whatever the agent was still saying on its own.
    this._closeStream(session);
    session.turnSender = isUnattended(promptMessage?.sent_by)
      ? { ...promptMessage.sent_by, message_id: promptMessage.id }
      : null;
    session.machine.send('PROMPT');
    session.turnPrompt = this._handOver(session, promptMessage);
    recordPictures(session.turnPrompt, session.messageHistory, this._whereOf(session));
    const which = recordSentBy(session.turnPrompt, session.messageHistory, session.droppedWords, this._whereOf(session));
    if (which) session.marked.set(promptMessage.id, which);
    // When this turn began - GET /api/activity says how long it has been working.
    session.turnStartedAt = new Date();

    // Reset the per-turn assistant-text accumulator so the session_result
    // summary reflects only what the agent said during THIS turn.
    session.lastAssistantText = '';

    // The prompt may be a plain string (text-only) or a Claude-format content-block
    // array (text + images). Derive the text portion (for resume-injection,
    // history & logging) and build the ACP content array sent to the agent.
    const promptText = Array.isArray(prompt)
      ? prompt.filter(b => b.type === 'text').map(b => b.text).join('\n')
      : prompt;

    const acpContent = withLine(toAcpBlocks(prompt, promptText), lineForAgent(promptMessage || {}));

    // A /compact TURN. The agents send nothing while they compact, so
    // the notice Claude shows is said here as it begins; the turn ends with
    // "Conversation compacted" instead of a bare "Completed".
    session.compactTurn = String(promptText || '').trim().toLowerCase() === '/compact';
    if (session.compactTurn) {
      const notice = this._ofTurn(session, buildCompactingMessage({ source: this.source }));
      this._pushHistory(session, notice);
      this.emit('session-output', { session_id: session.id, event: notice });
      this._setCompacting(session, true);
    }

    const imageCount = Array.isArray(prompt) ? prompt.filter(b => b.type === 'image').length : 0;
    this._log('PROMPT', `state→prompting`, { session_id: sessionId, promptLen: (promptText || '').length, image_count: imageCount });

    // A RESUME'S REPLAY ENDS HERE at the latest: it is what the agent sent
    // before we asked it anything. Most agents finish it inside session/load
    // (ACPClient clears the flag then); this covers one that streams it after.
    session.client.replaying = false;

    try {
      this._log('PROMPT', `calling client.sendPrompt`, { session_id: sessionId, acp_session_id: session.acp_session_id });
      const result = await session.client.sendPrompt(session.acp_session_id, acpContent);
      this._log('PROMPT', `sendPrompt returned (ack)`, { session_id: sessionId, resultKeys: Object.keys(result || {}) });
      // The model that answered, where the agent's result says it (Grok, Codex).
      if (this.connector?.reportedModel) this._modelRunning(session, this.connector.reportedModel(result));

      // The end of the turn closes the message it was streaming, before
      // 'working: false' goes out, so every client has the whole of it first.
      this._closeStream(session);

      session.machine.send('TURN_DONE');
      this._log('PROMPT', `state→ready`, { session_id: sessionId });

      // Emit a turn-completion marker mirroring the Claude path's
      // SESSION:session_result message. ACP signals completion via the
      // session/prompt response (`stopReason`), so we synthesize the end marker
      // here. This flows through unified:message as a discrete (non-delta)
      // message, rendering 🏁 and triggering the "Completed" announcement.
      // On a USER CANCEL, ACP resolves session/prompt with stopReason 'cancelled' —
      // the agent's authoritative confirmation the turn stopped. Surface an
      // explicit "Stopped" so the screen reader confirms the interrupt happened.
      // An agent that reports its tokens only in the turn's result (Grok): that
      // is this turn's context use, unless a usage_update already said it.
      const resultUsed = usedFromPromptResult(result);
      const updatedThisTurn = session.lastUsage?.at && session.turnStartedAt && new Date(session.lastUsage.at) >= session.turnStartedAt;
      if (resultUsed && !updatedThisTurn) {
        session.lastUsage = { used: resultUsed, size: session.contextSize ?? null, cost: undefined, at: new Date().toISOString() };
        this.emit('session-activity', { session_id: sessionId, project_id: session.project_id, used: resultUsed, size: session.contextSize ?? null, at: session.lastUsage.at });
      }

      const stopReason = result?.stopReason || 'end_turn';
      const isCancelled = stopReason === 'cancelled';
      // An agent that sums up its own turn (_meta.clarity.summary: Claude Code's
      // result says it) is taken at its word, with what it reports of the turn.
      const own = result?._meta?.clarity || {};
      const summary = isCancelled
        ? 'Stopped'
        : ((typeof own.summary === 'string' && own.summary.trim()) || (session.lastAssistantText || '').trim() ||
          (session.compactTurn ? 'Conversation compacted' : 'Completed'));
      const built = buildSessionResultMessage({
        stop_reason: stopReason,
        usage: session.lastUsage || null,
        summary,
        source: this.source,
        extra_metadata: own.metadata
      });
      // "Stopped" is told: it answers whoever pressed Stop.
      const resultMsg = isCancelled || !session.turnSender ? built : { ...built, turn_sent_by: session.turnSender };
      this._noteRepeat(session, resultMsg);
      this._pushHistory(session, resultMsg);
      this._recordAnswer(session, session.turnSender);
      // The turn is over: drop the output of commands that already finished.
      try { releaseFinishedTerminalsForSession(sessionId); } catch { /* never block the result */ }
      this._log('PROMPT', `emitting session_result`, {
        session_id: sessionId,
        stop_reason: stopReason,
        summaryLen: summary.length,
        summaryPreview: summary.slice(0, 200)
      });
      this.emit('session-output', {
        session_id: sessionId,
        event: resultMsg
      });

      // Not 'session-ended': the turn is over ('working: false' said so), the
      // session is not. That fires only for real endings (crashed/stopped).
      return { stop_reason: stopReason };
    } catch (err) {
      // A session stopped mid-turn is already ended: its clients were told
      // that, and this turn's failure is only the stop's echo.
      if (session.state === 'ended') throw err;

      // A failed turn closes its message too, or the next reply is glued onto
      // the end of it.
      this._closeStream(session);
      this._recordAnswer(session, session.turnSender);

      // BUG-A1 fix (2026-07-15, 011 §3.2): TURN_FAIL consults the ACPClient —
      // back to 'ready' only when the client still reports ready; a dead
      // client (request timeout, process error without close) ends the
      // session (deregister + sweep + destroy + session-ended once) instead
      // of leaving a zombie-ready session that fails every later prompt.
      // So 'prompt' errors are a TURN that failed; a broken session is told
      // by its session-ended.
      session.turnSender = null;   // a failure is told, whoever sent the message (#168)
      session.machine.send('TURN_FAIL', {
        clientReady: session.client.state === 'ready',
        stop_reason: 'crashed'
      });

      this.emit('session-error', {
        session_id: sessionId,
        error: err.message,
        type: 'prompt'
      });

      throw err;
    }
  }

  /**
   * Keep and send a prompt as it is accepted (sendPrompt). Kept as the user
   * sent it, but with each image replaced by an [Image] placeholder and its
   * address in `images` (lib/pictures.js): history is replayed on every join and
   * kept for the whole session, and a pasted image can be megabytes.
   */
  _recordPrompt(session, prompt, { queued, client_message_id: clientMessageId = null, sent_by: sentBy = null }) {
    const text = Array.isArray(prompt)
      ? prompt.filter(b => b.type === 'text').map(b => b.text).join('\n')
      : prompt;
    const message = {
      id: `user-${randomUUID()}`,
      type: 'user',
      role: 'user',
      ...(hasPictures(prompt) ? takePictures(prompt, this._whereOf(session)) : { content: prompt }),
      text_content: text,
      timestamp: new Date().toISOString(),
      primary_category: 'USER',
      secondary_type: 'user_text',
      message_type: 'USER:user_text',
      ...(sentBy ? { sent_by: sentBy } : {}),
      context: queued ? ['queued'] : [],
      is_history: false,
      metadata: {
        source: 'user',
        ...(queued ? { queued: true } : {}),
        ...(clientMessageId ? { client_message_id: clientMessageId } : {})
      }
    };
    this._pushHistory(session, message);
    this.emit('session-output', { session_id: session.id, event: message });
    this._askForWords(session, message.images);
    return message;
  }

  /** Whose pictures these are (lib/pictures.js). */
  _whereOf(session) {
    return { project_id: session.project_id, conversation_id: session.acp_session_id, folder: session.working_dir };
  }

  /** A whole reply, just ended, with the pictures it names in the project folder. */
  _withNamedPictures(session, msg) {
    if (msg.secondary_type !== 'assistant_text') return msg;
    const images = picturesNamed(msg.content, session.working_dir, this._whereOf(session));
    if (!images.length) return msg;
    const reply = { ...msg, text_content: msg.content, images };
    recordPictures(reply, session.messageHistory, this._whereOf(session));
    this._askForWords(session, images);
    return reply;
  }

  /** New pictures that came without alt text (lib/describePictures.js writes some, when it is on). */
  _askForWords(session, images = []) {
    const without = images.filter(p => p.url && !p.alt);
    if (without.length) this.emit('pictures-without-words', { project_id: session.project_id, command: session.command, images: without });
  }

  /** A picture's alt text, written since: into every message that has it, and to every client. */
  setPictureWords(projectId, pictureId, alt) {
    for (const session of this.sessions.values()) {
      if (session.project_id !== projectId) continue;
      for (const m of session.messageHistory) for (const p of m.images || []) if (p.id === pictureId && !p.alt) p.alt = alt;
      this.emit('session-picture', { session_id: session.id, project_id: projectId, picture_id: pictureId, alt });
    }
  }

  /**
   * A person's message, replayed by a resume. Codex and Grok send each piece of
   * it (words, a picture, words) on its own, and say which message it is of:
   * the pieces are one message again, as it was sent.
   */
  _takeReplayedPrompt(session, msg) {
    const { piece_of: piece = null, ...metadata } = msg.metadata || {};
    const pictures = hasPictures(msg.content);
    let next = {
      ...msg, metadata, is_history: true,
      ...(pictures ? takePictures(msg.content, this._whereOf(session)) : {}),
      text_content: pictures ? msg.content.filter(b => b?.type === 'text').map(b => b.text).join('\n') : msg.text_content
    };
    const h = session.messageHistory;
    const last = h[h.length - 1];
    if (piece !== null && piece === session.replayedPiece && !session.pendingDelta && last?.secondary_type === 'user_text') {
      const blocks = (m) => (Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]);
      const text = [last.text_content, next.text_content].filter(Boolean).join('\n');
      const images = [...(last.images || []), ...(next.images || [])];
      h[h.length - 1] = {
        ...last, text_content: text,
        ...(images.length ? { content: [...blocks(last), ...blocks(next)], images } : { content: text })
      };
      return;
    }
    session.replayedPiece = piece;
    this._bufferEvent(session, next);
  }

  /** A resume's replay is all here: its last message is whole, and its pictures and senders are back. */
  _finishReplay(session) {
    if (session.pendingDelta?.is_history) this._closeStream(session);
    session.messageHistory = restorePictures(session.messageHistory, this._whereOf(session));
    session.messageHistory = restoreSentBy(session.messageHistory, session.droppedWords, this._whereOf(session));
  }

  /**
   * A QUEUED PROMPT GOES TO THE AGENT NOW. It was sent to every client marked
   * queued when it was accepted; it is sent again, the same message (same id)
   * no longer queued, at the moment its turn starts - in history too. That is
   * when the device that sent it says "sent". A prompt that never waited was
   * already sent unqueued, and nothing more is said.
   * @returns {Object} the prompt as it now stands
   */
  _handOver(session, message) {
    if (!message?.metadata?.queued) return message;
    const { queued: _queued, ...metadata } = message.metadata;
    const running = { ...message, context: [], metadata };
    const i = session.messageHistory.findIndex(m => m.id === message.id);
    if (i >= 0) session.messageHistory[i] = running;
    this.emit('session-output', { session_id: session.id, event: running });
    return running;
  }

  /**
   * THE ONE PLACE A STREAMED MESSAGE ENDS. The message being streamed is kept
   * whole and sent with metadata.is_final: true - its last piece - at the
   * moment it closes: when a different kind of output starts, when a whole
   * (non-delta) event arrives, and when the turn ends or fails. Clients close
   * their stream on it and on nothing else, so no device has to guess.
   * A resume's replay is history, never news: it is kept, not sent.
   */
  _closeStream(session) {
    let p = session.pendingDelta;
    if (!p) return;
    session.pendingDelta = null;
    p.text_content = p.content;
    if (p.is_history) {
      this._pushHistory(session, p);
      return;
    }
    p = this._withNamedPictures(session, p);
    p.metadata.is_final = true;
    // A turn ending on assistant text: that text is its summary (session_result).
    if (p.secondary_type === 'assistant_text' || p.type === 'text') {
      session.lastAssistantText = p.content || session.lastAssistantText;
    }
    this._pushHistory(session, { ...p });
    this.emit('session-output', { session_id: session.id, event: p });
  }

  /**
   * Send one live message from the agent, closing the stream before it when it
   * is not more of the same.
   *
   * A CHUNK OUTSIDE A TURN (Copilot flushes its last chunk after it has
   * answered session/prompt) has no end of turn behind it to close it, so it is
   * sent as a whole message rather than opening a stream nothing would close -
   * unless the agent says when its own turns end (endsOwnTurns).
   */
  _publish(session, msg) {
    const outOfTurn = msg.metadata?.is_delta && session.state !== 'prompting' && !this.endsOwnTurns;
    if (outOfTurn) {
      const { is_delta: _delta, ...metadata } = msg.metadata;
      msg = { ...msg, text_content: msg.content, metadata: { ...metadata, is_final: true } };
    }
    if (!msg.metadata?.is_delta && this._isToolRepeat(session, msg)) return;
    const p = session.pendingDelta;
    if (p && (!msg.metadata?.is_delta || p.message_type !== messageTypeOf(msg))) this._closeStream(session);
    if (outOfTurn) this._keepOutOfTurnChunk(session, msg);
    else this._bufferEvent(session, msg);
    // ONE ID PER MESSAGE, FIRST WORD TO LAST: every piece of a stream carries the
    // id of the message it builds (pendingDelta, set when the stream opened) -
    // the id its last piece and its history entry have. A client keys its row
    // on it, so the row is the same from the first word to the end, and after a
    // reload (Brett, 2026-11-19: focus jumped to the top as a reply finished).
    if (msg.metadata?.is_delta && session.pendingDelta) msg = { ...msg, id: session.pendingDelta.id };
    this._noteSubagentLifecycle(session, msg);
    this.emit('session-output', { session_id: session.id, event: msg });
  }

  /**
   * One message from the agent: an echo of the prompt is dropped, a resume's
   * replay is kept as history, anything else is published (_publish).
   */
  _take(session, msg) {
    // Skip agent user_message_chunk echoes — already recorded and sent to
    // every client in sendPrompt. Prevents double user lines.
    if (msg.secondary_type === 'user_text' || msg.message_type === 'USER:user_text') {
      const text = String(msg.text_content || (typeof msg.content === 'string' ? msg.content : '')).trim();
      // Provider-specific echo filter first (e.g. Grok's oversized/resume blobs)
      if (this._filterUserEcho(session, msg, text)) {
        return;
      }
      // The agent echoes the just-sent prompt back as user_message_chunk(s).
      // We already recorded it and sent it to every client (sendPrompt),
      // so every echo of it is redundant. Grok splits the
      // echo PER CONTENT BLOCK, so match the whole prompt AND its
      // blocks/lines AND empty (image) fragments — not just the joined whole.
      if (session.client.replaying && (text || hasPictures(msg.content))) {
        this._takeReplayedPrompt(session, msg);
        return;
      }
      if (this._matchesRecordedUserPrompt(session, text)) {
        this._log('EVENT', `skipping duplicate user_message_chunk`, { sid: session.id, len: text.length });
        return;
      }
    }

    // A RESUME's REPLAY is history, not news (2026-10-23). session/load makes
    // the agent replay the whole prior conversation; sent out live, every old
    // message was added to the open transcript again and read aloud ("it gives
    // ALL the old info"). Kept as history here; the start-session answer hands
    // it to the client, which shows it in place of what it had.
    if (session.client.replaying) {
      this._bufferEvent(session, { ...msg, is_history: true });
      return;
    }

    msg = this._ofTurn(session, msg);

    // The end of a turn the agent started itself (Claude Code).
    if (msg.secondary_type === 'session_result') this._noteRepeat(session, msg);

    this._publish(session, msg.metadata?.is_delta ? msg : this._withNamedPictures(session, msg));
  }

  /**
   * THE ANSWER IS SHOWN ONCE (#42). A turn's end carries the turn's last reply as
   * its summary. When that reply is a message already, the end says so, and gets
   * no row of its own (shared/utils/rowKinds.js). An end that says something
   * else ("Stopped", a turn with no reply) keeps its row.
   */
  _noteRepeat(session, resultMsg) {
    const reply = (session.lastAssistantText || '').trim();
    if (reply && (resultMsg.text_content || '').trim() === reply) {
      resultMsg.metadata = { ...resultMsg.metadata, repeats_reply: true };
    }
    session.lastAssistantText = '';
  }

  _attachClientHandlers(session) {
    const { client } = session;

    // The agent's own extension notifications (not session updates).
    client.on('notification', (msg) => this._onAgentNotification(session, msg));

    // Streaming events → normalize → emit
    client.on('session-update', (params) => {
      // Capture token/cost usage for the turn-completion (session_result) message.
      // ACP sends this as a session/update; it carries no chat content, so stash it
      // on the session and skip normalization (otherwise it renders as an "Unknown
      // event" system notification).
      const update = params?.update;
      if (update && (update.sessionUpdate === 'usage_update')) {
        // For an agent whose usage report ends the message (usageClosesMessage),
        // the open text or thought is closed - its last piece sent - first.
        const open = session.pendingDelta;
        if (this.usageClosesMessage && open && !open.is_history &&
            (open.secondary_type === 'assistant_text' || open.secondary_type === 'thinking')) {
          this._closeStream(session);
        }
        session.lastUsage = { used: update.used, size: update.size, cost: update.cost, at: new Date().toISOString() };
        this._log('EVENT', `usage_update`, { sid: session.id, used: update.used, size: update.size });

        // PROOF OF LIFE, FORWARDED.
        //
        // This carries no chat content, so it is not normalized into a message
        // — doing that would render an "Unknown event" in the transcript. But
        // swallowing it entirely was its own bug: a Codex turn measured here ran
        // for five minutes emitting NOTHING ELSE, so the browser had no evidence
        // the agent was alive, and the last text it streamed sat in an open
        // bubble still marked "streaming...".
        //
        // It goes out as a SIGNAL, not a message: no messageHistory, no
        // reconnect buffer, nothing announceable. The client uses it to show
        // that the turn is working, and to close a text bubble the agent has
        // clearly finished with.
        this.emit('session-activity', {
          session_id: session.id,
          project_id: session.project_id,
          used: update.used,
          size: update.size,
          cost: update.cost,
          at: new Date().toISOString()
        });
        return;
      }

      let messages = normalizeACPEvent(params);
      if (this.source && this.source !== DEFAULT_SOURCE) {
        messages = withSource(messages, this.source);
      }
      for (const msg of messages) this._take(session, msg);
    });

    // A CLIENT THAT NORMALIZES ITS OWN OUTPUT (Claude Code: its stream-json is
    // made into Clarity's messages by shared/utils/messageNormalizer.js, the
    // same messages its sessions have always shown) sends them as they are.
    // They go the one way every agent's messages go (_take).
    // Each is whole, so its text or thought is its own last piece (is_final), as
    // a streamed one's is when it closes (_closeStream).
    client.on('messages', (messages) => {
      for (const msg of Array.isArray(messages) ? messages : []) {
        const said = msg.secondary_type === 'assistant_text' || msg.secondary_type === 'thinking';
        this._take(session, said ? { ...msg, metadata: { ...msg.metadata, is_final: true } } : msg);
      }
    });

    // Corrupted / oversized NDJSON frames used to vanish without a trace
    // ("the turn thinks forever" — 005 S7). Log them so protocol corruption
    // is diagnosable.
    client.on('parse-error', ({ error, line }) => {
      this._log('PARSE', `dropped unparseable ACP frame: ${error?.message}`, {
        sid: session.id,
        lineLen: line?.length ?? 0,
        linePreview: String(line || '').slice(0, 200)
      });
    });

    // Agent → client requests: FS, terminals, permissions.
    // Permission requests are auto-approved: the ACP subprocess blocks until a
    // response is sent, and the frontend does not yet have a permission dialog.
    // Without auto-approve, the session locks up permanently.
    client.on('request', (msg) => {
      this._log('EVENT', `client request`, {
        sid: session.id,
        method: msg.method,
        id: msg.id,
        tool_name: msg.params?.toolCall?.name,
        options: msg.params?.options?.map(o => o.id || o)
      });

      // A session that may only look (lib/describePictures.js) is refused everything.
      if (session.look_only) {
        try { client.respondWithError(msg.id, -32000, 'Not allowed: this session only looks at a picture'); } catch { /* already gone */ }
        return;
      }

      // Answer FS requests so agents that use client-side FS don't hang the turn
      if (tryHandleAcpFsRequest(msg, client, session.working_dir, this._log)) {
        return;
      }
      // Shell tools (if agent uses ACP terminal capability). Terminals are
      // keyed by the owning session so stopSession/close can sweep them.
      if (tryHandleAcpTerminalRequest(msg, client, session.working_dir, this._log, session.id)) {
        return;
      }

      if (msg.method === 'session/request_permission') {
        // Auto-approve: find the best "allow" option (prefer session-wide allow)
        // ACP uses optionId field (not id)
        const options = msg.params?.options || [];
        const allowOption = options.find(o =>
          o.optionId === 'allow_always' || o.kind === 'allow_always'
        ) || options.find(o =>
          o.optionId === 'allow_once' || o.kind === 'allow_once'
        ) || options[0];
        const optionId = allowOption?.optionId || allowOption?.id || 'allow_once';

        this._log('EVENT', `auto-approving permission`, {
          sid: session.id,
          request_id: msg.id,
          option_id: optionId,
          tool_name: msg.params?.toolCall?.name
        });
        client.respondToPermission(msg.id, optionId);

        // Still emit so the UI can show what happened
        this.emit('permission-request', {
          session_id: session.id,
          request_id: msg.id,
          tool_call: msg.params?.toolCall,
          options: msg.params?.options,
          auto_approved: true
        });
        return;
      }

      // Unknown agent→client request: reject so the agent doesn't hang
      this._log('EVENT', `unhandled agent request — rejecting`, {
        sid: session.id,
        method: msg.method,
        id: msg.id
      });
      try {
        client.respondWithError(msg.id, -32601, `Method not supported: ${msg.method}`);
      } catch {
        // ignore write failures if process already dead
      }
    });

    // Process errors. session-error is emitted first (pre-existing contract),
    // then CLIENT_ERROR ends a live session (BUG-A1/GAP-A2 fix, 2026-07-15,
    // 011 §3.2): 'error' does not imply the child died, so the ended-entry's
    // destroy() tree-kills it instead of leaving a zombie-ready composite.
    // In 'ended' this is a silent no-op.
    client.on('error', (err) => {
      this._log('ERROR', `client error`, { sid: session.id, error: err.message });
      // An error from a process this session already tore down (Stop kills
      // it) is not news to anyone; its clients were told the session ended.
      if (session.state === 'ended') return;
      this.emit('session-error', {
        session_id: session.id,
        error: err.message,
        type: 'process'
      });
      session.turnSender = null;   // a failure is told (#168)
      session.machine.send('CLIENT_ERROR', { stop_reason: 'crashed' });
    });

    // Process closed unexpectedly. In 'ended' (stop already tore down —
    // destroy() fires 'close') this is a silent no-op; otherwise the machine's
    // ended-entry deregisters, sweeps and emits session-ended once.
    client.on('close', (code, signal) => {
      this._log('CLOSE', `client closed`, { sid: session.id, code, signal, state: session.state });
      session.turnSender = null;   // a failure is told (#168)
      session.machine.send('CLIENT_CLOSED', {
        stop_reason: 'crashed',
        exit_code: code,
        signal
      });
    });

    // stderr output (for debugging — logged only; no client consumes a stderr event)
    client.on('stderr', (data) => {
      this._log('STDERR', data?.toString?.().trim(), { sid: session.id });
    });
  }

  /** An exact repeat of a tool call's last state: neither kept nor sent. */
  _isToolRepeat(session, event) {
    const toolId = event.secondary_type === 'tool_result' ? event.metadata?.tool_id : null;
    if (!toolId || event.is_history) return false;
    const i = this._toolResultIndex(session, toolId);
    if (i < 0) return false;
    const prev = session.messageHistory[i];
    const hasText = !!String(event.text_content || event.content || '').trim();
    return !hasText && prev.metadata?.status === event.metadata?.status;
  }

  /**
   * Keep an event in the replay history.
   * @returns {boolean} false for an exact repeat of a tool call's last state
   *   (nothing kept, nothing to send)
   */
  _bufferEvent(session, event) {
    // ONE ENTRY PER TOOL CALL. Codex repeats a running command's update, often
    // "completed" and empty; stored as new entries, one command would push the
    // whole conversation out within seconds. A later update
    // replaces its call's entry; with no new text it keeps the call's text; an
    // exact repeat is dropped.
    if (this._isToolRepeat(session, event)) return false;
    const toolId = event.secondary_type === 'tool_result' ? event.metadata?.tool_id : null;
    if (toolId && !event.is_history) {
      const i = this._toolResultIndex(session, toolId);
      if (i >= 0) {
        const prev = session.messageHistory[i];
        const hasText = !!String(event.text_content || event.content || '').trim();
        session.messageHistory[i] = hasText ? event : { ...event, content: prev.content, text_content: prev.text_content };
        return true;
      }
    }

    // Build message history: consolidate deltas into complete messages.
    // Reconnecting clients get these finalized messages (plus the in-progress
    // pendingDelta) from getEventBuffer — not raw streaming fragments.
    // A LIVE stream is already closed (and sent whole) by _publish before
    // anything else is kept; what is closed silently below is a resume's replay.
    if (event.metadata?.is_delta) {
      if (!session.pendingDelta) {
        session.pendingDelta = this._newPendingDelta(event);
      } else {
        // Type transition — finalize old, start new. Crossing from a resume's
        // replay (history) to live output is a transition too: an old reply must
        // never be glued to the start of a new one.
        const eventType = messageTypeOf(event);
        if (session.pendingDelta.message_type !== eventType || !!session.pendingDelta.is_history !== !!event.is_history) {
          session.pendingDelta.text_content = session.pendingDelta.content;
          session.messageHistory.push(session.pendingDelta);
          session.pendingDelta = this._newPendingDelta(event, eventType);
        } else {
          session.pendingDelta.content += (event.content || '');
          if (!event.turn_sent_by) delete session.pendingDelta.turn_sent_by;   // part of it is told: all of it is (#168)
        }
      }
    } else {
      // Non-delta event: finalize any pending delta, then add this event
      if (session.pendingDelta) {
        session.pendingDelta.text_content = session.pendingDelta.content;
        session.messageHistory.push(session.pendingDelta);
        session.pendingDelta = null;
      }
      session.messageHistory.push(event);
    }

    this._captureAssistantText(session, event);

    this._capHistory(session);
    return true;
  }

  /**
   * A CHUNK OUTSIDE A TURN IS KEPT AS PART OF ITS MESSAGE ("the grok reload is
   * really screwed, I get words at a time" - Brett, 2026-11-19). Grok speaks
   * unasked when a background task ends; each chunk is sent whole (_publish),
   * and each used to be kept as its own entry too: photo-sorter's history held one
   * reply as 50 one-word messages, so a reload drew it a few words per row and
   * tokens filled the history. A chunk that follows one of the same kind, with
   * nothing between them, is added to that entry - which keeps its place; the
   * copy kept is not the message already sent.
   */
  _keepOutOfTurnChunk(session, msg) {
    const h = session.messageHistory;
    const open = session.outOfTurnEntry;
    if (open && h[h.length - 1] === open && open.message_type === messageTypeOf(msg)) {
      open.content += msg.content || '';
      open.text_content = open.content;
    } else {
      session.outOfTurnEntry = { ...msg, message_type: messageTypeOf(msg), metadata: { ...msg.metadata } };
      this._pushHistory(session, session.outOfTurnEntry);
    }
    this._captureAssistantText(session, session.outOfTurnEntry);
    this._recordAnswer(session, msg.turn_sent_by);
  }

  /** The history entry holding this tool call's result, searched from the newest; -1 if none. */
  _toolResultIndex(session, toolId) {
    const h = session.messageHistory;
    for (let i = h.length - 1; i >= 0 && i >= h.length - 500; i--) {
      if (h[i].secondary_type === 'tool_result' && h[i].metadata?.tool_id === toolId) return i;
    }
    return -1;
  }

  /** Add to the replay history - always through the cap (docs/research/020 L4). */
  _pushHistory(session, msg) {
    session.messageHistory.push(msg);
    this._capHistory(session);
  }

  /**
   * The replay history: the newest entries, a long limit for every kind
   * (lib/historyCap.js).
   */
  _capHistory(session) {
    const list = session.messageHistory;
    capKept(session, 'messageHistory');
    // Which of the same words a message is (lib/sentBy.js) counts the ones dropped too.
    for (const m of list.slice(0, list.length - session.messageHistory.length)) {
      if (m.secondary_type !== 'user_text') continue;
      const words = wordsOf(m);
      session.droppedWords ??= new Map();
      session.droppedWords.set(words, (session.droppedWords.get(words) || 0) + 1);
    }
  }

  /**
   * Track the latest assistant-text content of the turn so the session_result
   * marker can carry a real summary of what was done.
   *
   * This is the single, canonical resolution of the Copilot↔Grok drift
   * (005 D1): capture progressively from the accumulating pendingDelta AND
   * from lone non-delta assistant messages (the case Grok's inline
   * finalization-only capture missed).
   */
  _captureAssistantText(session, event) {
    if (session.pendingDelta &&
        (session.pendingDelta.secondary_type === 'assistant_text' || session.pendingDelta.type === 'text')) {
      session.lastAssistantText = session.pendingDelta.content || session.lastAssistantText;
    } else if (!event.metadata?.is_delta &&
        (event.secondary_type === 'assistant_text' || event.type === 'text')) {
      session.lastAssistantText = event.text_content || event.content || session.lastAssistantText;
    }
  }

  _newPendingDelta(event, messageType = null) {
    return {
      // Unique: replies built in the same millisecond shared `history-<ms>`,
      // and a page of history put above them then matched the wrong row.
      id: generateId('history'),
      type: event.type || 'text',
      role: event.role || 'assistant',
      content: event.content || '',
      primary_category: event.primary_category || 'ASSISTANT',
      secondary_type: event.secondary_type || 'assistant_text',
      message_type: messageType || event.message_type || `${event.primary_category}:${event.secondary_type}`,
      timestamp: new Date().toISOString(),
      context: [],
      is_history: !!event.is_history,   // a resume's replay stays history (2026-10-23)
      ...(event.turn_sent_by ? { turn_sent_by: event.turn_sent_by } : {}),
      metadata: { source: this.source }
    };
  }

  /**
   * Release any ACP terminals owned by a session (005 S8: without this, an
   * agent that crashed mid-command leaked the terminal record — up to 1MB of
   * buffered output — and possibly a still-running child process).
   */
  _sweepTerminals(sessionId) {
    try {
      const released = releaseTerminalsForSession(sessionId);
      if (released > 0) {
        this._log('TERM', `swept ${released} terminal(s) for ended session`, { sid: sessionId });
      }
    } catch (err) {
      this._log('TERM', `terminal sweep failed`, { sid: sessionId, error: err.message });
    }
  }
}

/**
 * Convert a Claude-format prompt (string or content-block array) to ACP
 * ContentBlocks.
 *   text  : { type:'text', text }                                  (identical)
 *   image : { type:'image', source:{ type:'base64', media_type, data } }
 *             → { type:'image', mimeType, data }   (ACP / MCP shape)
 * Unknown/unsupported blocks (e.g. URL images that weren't pre-fetched) are
 * dropped rather than sent malformed.
 * Module-internal (de-exported in the 2026-07 convergence pass — only caller is
 * sendMessage above; zero external importers repo-wide).
 */
function toAcpBlocks(prompt, promptText) {
  if (!Array.isArray(prompt)) return [{ type: 'text', text: prompt }];
  const blocks = [];
  for (const b of prompt) {
    if (b.type === 'image' && b.source?.type === 'base64' && b.source.data) {
      blocks.push({ type: 'image', mimeType: b.source.media_type || 'image/png', data: b.source.data });
    } else if (b.type === 'image' && (b.mimeType || b.source?.media_type) && (b.data || b.source?.data)) {
      // Already ACP-shaped (or close enough) — normalize field names.
      blocks.push({ type: 'image', mimeType: b.mimeType || b.source.media_type, data: b.data || b.source.data });
    } else if (b.type === 'text') {
      blocks.push({ type: 'text', text: b.text });
    }
  }
  return blocks.length > 0 ? blocks : [{ type: 'text', text: promptText || '' }];
}

/** The line above an agent's or a program's words (#148), in the same block as the words after it. */
function withLine(blocks, line) {
  if (!line) return blocks;
  const [first, ...rest] = blocks;
  return first.type === 'text'
    ? [{ ...first, text: [line, first.text].filter(Boolean).join('\n\n') }, ...rest]
    : [{ type: 'text', text: line }, ...blocks];
}

export default AcpProviderBase;
