/**
 * ACPClient - JSON-RPC 2.0 client for GitHub Copilot CLI via ACP protocol
 *
 * Spawns `copilot --acp --stdio` and communicates over NDJSON.
 * Handles the full session lifecycle: initialize → session/new → session/prompt
 * Emits streaming events (session/update notifications) via callbacks.
 */

import { spawnAgent, killTree } from '../../../lib/agentSpawn.js';
import { EventEmitter } from 'events';
import { logLevelAtLeast } from '../../logLevel.js';

// Max bytes we BUFFER for a single NDJSON frame before discarding it. Raised
// from 1MB (2026-07-20): agents can legitimately emit large frames (e.g. echoing
// a multi-image user prompt), and — critically — an oversized frame must NOT be
// fatal. _onData now DISCARDS an over-limit frame and keeps the session alive
// instead of emitting 'error' (which AcpProviderBase treats as CLIENT_ERROR and
// tears the whole session down — the "session died sending several images" bug).
const MAX_LINE_LENGTH = 8 * 1024 * 1024; // 8MB
const REQUEST_TIMEOUT_MS = 300000;   // 5min timeout for HANDSHAKE JSON-RPC requests (initialize/auth/session-new/…)
// session/prompt gets its own, larger IDLE timeout that resets on streamed
// activity — a long agentic task (training run, big build) is not a hung request.
const PROMPT_IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 min of NO activity before a prompt is declared hung

function acpLog(tag, msg, data = {}) {
  const ts = new Date().toISOString().slice(11, 23);
  const extra = Object.keys(data).length ? ' ' + JSON.stringify(data) : '';
  console.log(`[ACP ${ts}] [${tag}]${msg ? ' ' + msg : ''}${extra}`);
}

// Surface the REAL cause of a JSON-RPC error. Agents put the generic short text
// in `error.message` ("Internal error") and the actual reason in `error.data`.
// e.g. Grok on an exhausted balance sends:
//   { code:-32603, message:'Internal error',
//     data:{ message:'API error (status 402 Payment Required): Grok Build usage
//            balance exhausted\n\nRequest URL: …', http_status:402 } }
// Returning the data.message means the user hears "Payment Required / balance
// exhausted" instead of a mystery "-32603 Internal error" (2026-07-22).
export function formatRpcError(error) {
  if (!error || typeof error !== 'object') return String(error ?? 'RPC error');
  const data = error.data;
  let detail = '';
  if (typeof data === 'string') detail = data;
  else if (data && typeof data === 'object') detail = data.message || data.error || '';
  if (detail && typeof detail === 'string') {
    // Drop the trailing "Request URL: …" noise for a cleaner (screen-reader) line.
    const clean = detail.split(/\n\s*Request URL:/i)[0].trim();
    return clean || detail.trim();
  }
  const base = error.message || 'RPC error';
  return error.code != null ? `RPC error ${error.code}: ${base}` : base;
}

class ACPClient extends EventEmitter {
  constructor(options = {}) {
    super();
    this.process = null;
    this.buffer = '';
    this.nextId = 1;
    this.pendingRequests = new Map(); // id → { resolve, reject, timer }
    this.activePromptId = null; // Track the current prompt request ID for cancellation
    this.state = 'idle'; // idle | spawning | ready | error | closed
    this.requestTimeout = options.requestTimeout || REQUEST_TIMEOUT_MS;
    // session/prompt runs an open-ended agentic task (a long training run can take
    // far longer than a handshake), so it uses a separate, larger IDLE timeout
    // that RESETS on every streamed session/update (2026-07-22). A prompt only
    // times out after this long with NO activity at all — never mid-work. Handshake
    // requests keep the short requestTimeout. Per-project override via projects.json
    // `prompt_timeout_minutes` (→ options.promptTimeoutMs).
    this.promptIdleTimeout = options.promptTimeoutMs || PROMPT_IDLE_TIMEOUT_MS;
    this.maxLineLength = options.maxLineLength || MAX_LINE_LENGTH;
    this.command = options.command || 'copilot';
    // --allow-all: auto-approve all tools/paths/URLs (Copilot's equivalent of
    //   Claude's --dangerously-skip-permissions). No permission prompts.
    // --no-ask-user: disable the ask_user tool so the agent runs autonomously
    //   without pausing to ask clarifying questions.
    this.commandArgs = options.commandArgs || ['--acp', '--stdio', '--allow-all', '--no-ask-user'];
    /** @type {string} recent stderr for startup failure messages */
    this._stderrTail = '';
  }

  /**
   * Spawn the CLI subprocess and perform ACP initialization handshake
   * @param {Object} options - Spawn options
   * @param {string} options.cwd - Working directory for the CLI
   * @returns {Promise<Object>} Initialize response result
   */
  async start(options = {}) {
    if (this.state !== 'idle') {
      throw new Error(`Cannot start: client is in "${this.state}" state`);
    }

    this.state = 'spawning';

    // GH_TOKEN / GITHUB_TOKEN STRIPPED (2026-08-05). The Copilot CLI resolves its
    // credential in the order COPILOT_GITHUB_TOKEN -> GH_TOKEN -> GITHUB_TOKEN, and
    // only falls back to the interactive login stored in the credential store when
    // none is set. The server carries GH_TOKEN for GIT PUSHES — a token with no
    // "Copilot Requests" permission — and it was inherited by every spawned agent,
    // where it SHADOWED a perfectly good `copilot login` and produced:
    //   "Error: Authorization error, you may need to run /login"
    // Passing a credential that is wrong for this process, and which outranks the
    // right one, is the defect.
    //
    // COPILOT_GITHUB_TOKEN PASSES (Brett, 2026-11-13: API keys are allowed for every
    // agent). It is Copilot's own name, set only to mean "use this for Copilot";
    // without it Copilot uses the `copilot login` in the credential store. GH_TOKEN
    // and GITHUB_TOKEN stay stripped: they are this server's git-push credential.
    // A PASS (lib/sessionPass.js), when Clarity to Clarity control is on: a
    // fourth pipe only this agent's processes inherit, behind a cmd.exe.
    const env = { GH_TOKEN: undefined, GITHUB_TOKEN: undefined, ...(options.env || {}) };
    // options.env merges on top (e.g. Grok unsets GROK_SANDBOX for full FS/network).
    // No --resume flag needed: resume is handled via session/load RPC after initialization
    const args = this.commandArgs;

    acpLog('SPAWN', `command=${this.command}`, { args, cwd: options.cwd });

    return new Promise((resolve, reject) => {
      try {
        this.process = spawnAgent(this.command, args, { cwd: options.cwd, env, pass: options.pass || null });
      } catch (err) {
        this.state = 'error';
        reject(new Error(`Failed to spawn gh process: ${err.message}`));
        return;
      }

      this.process.stdout.setEncoding('utf-8');
      this.process.stderr.setEncoding('utf-8');
      this._stderrTail = '';

      this.process.stdout.on('data', (chunk) => this._onData(chunk));

      this.process.stderr.on('data', (data) => {
        const text = typeof data === 'string' ? data : String(data);
        this._stderrTail = (this._stderrTail + text).slice(-4000);
        this.emit('stderr', data);
      });

      // stdin 'error' (e.g. EPIPE when the child dies mid-write) MUST have a listener:
      // an unhandled stream 'error' event throws and would take down the whole server.
      // The child's 'close' handler owns the real cleanup; here we only log.
      this.process.stdin.on('error', (err) => {
        acpLog('STDIN_ERROR', `write to child stdin failed: ${err.message}`);
      });

      // A program that is not there fails here, before anyone listens for
      // 'error' (#121): emitting it then would throw and stop the whole server.
      // While starting, the start's own promise carries the failure.
      this.process.on('error', (err) => {
        const starting = this.state === 'spawning';
        this.state = 'error';
        const reason = err.code === 'ENOENT'
          ? new Error(`The agent program was not found: ${this.command}`)
          : new Error(`Process error: ${err.message}`);
        this._rejectAll(reason);
        if (starting) { reject(reason); return; }
        this.emit('error', err);
      });

      this.process.on('close', (code, signal) => {
        const prevState = this.state;
        this.state = 'closed';
        const stderrHint = (this._stderrTail || '').trim().replace(/\s+/g, ' ').slice(0, 500);
        const exitDetail = stderrHint
          ? `Process exited (code=${code}, signal=${signal}): ${stderrHint}`
          : `Process exited (code=${code}, signal=${signal})`;
        this._rejectAll(new Error(exitDetail));
        this.emit('close', code, signal);

        // If we were still spawning, reject the start promise (include stderr —
        // e.g. Windows "grok is not recognized" when PATH is incomplete)
        if (prevState === 'spawning') {
          reject(new Error(
            stderrHint
              ? `Process exited during startup (code=${code}, signal=${signal}): ${stderrHint}`
              : `Process exited during startup (code=${code}, signal=${signal})`
          ));
        }
      });

      // Send initialize request
      this._sendRequest('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true
        }
      }).then((result) => {
        this.state = 'ready';
        resolve(result);
      }).catch((err) => {
        this.kill();
        this.state = 'error'; // override 'closed' set by kill()
        reject(err);
      });
    });
  }

  /**
   * Authenticate with the agent (required by some ACP agents, e.g. Grok CLI).
   * Copilot typically does not need this; Grok expects it after initialize.
   * @param {string} methodId - Auth method id from initialize.authMethods (e.g. 'cached_token', 'xai.api_key')
   * @param {Object} [meta] - Optional _meta payload (default { headless: true })
   * @returns {Promise<Object>} Authenticate result
   */
  async authenticate(methodId, meta = { headless: true }) {
    this._assertReady();
    if (!methodId) {
      throw new Error('authenticate requires methodId');
    }
    acpLog('AUTH', `authenticating`, { methodId });
    const result = await this._sendRequest('authenticate', {
      methodId,
      _meta: meta
    });
    acpLog('AUTH', `authenticate ok`, { methodId });
    return result ?? {};
  }

  /**
   * Create a new session
   * @param {string} cwd - Working directory for the session
   * @returns {Promise<Object>} Session creation result with sessionId
   */
  async createSession(cwd) {
    this._assertReady();
    acpLog('SESSION', `creating session`, { cwd });
    const result = await this._sendRequest('session/new', { cwd, mcpServers: [] });
    acpLog('SESSION', `session created`, { sessionId: result?.sessionId });
    return result;
  }

  /**
   * Load (resume) an existing session by id — ACP `session/load`. The agent replays
   * the prior conversation via session/update notifications and then resolves, so the
   * model continues with full prior context — no history injection into the prompt.
   * Only valid when the agent advertises agentCapabilities.loadSession === true.
   * @param {string} sessionId - The prior session id to resume
   * @param {string} cwd - Working directory
   * @returns {Promise<Object>} Load result (may be empty; sessionId is the one passed in)
   */
  async loadSession(sessionId, cwd) {
    this._assertReady();
    acpLog('SESSION', `loading session`, { sessionId, cwd });
    // While this request runs the agent REPLAYS the prior conversation as
    // session/update notifications. The provider reads this flag to keep that
    // replay as HISTORY instead of sending it out as new messages (2026-10-23).
    this.replaying = true;
    try {
      const result = await this._sendRequest('session/load', { sessionId, cwd, mcpServers: [] });
      acpLog('SESSION', `session loaded`, { sessionId });
      return result || { sessionId };
    } finally {
      this.replaying = false;
    }
  }

  /**
   * List the agent's prior sessions (ACP `session/list`).
   *
   * Only meaningful when the agent advertises sessionCapabilities.list —
   * Copilot and Codex do, Grok does not. Codex NEEDS this: it keeps session
   * state in SQLite rather than in files, so asking is the only sane way to find
   * something to resume. Callers must treat a rejection as "nothing to resume"
   * rather than an error; being unable to find a prior conversation is a reason
   * to start a new one, not to fail the start.
   *
   * @param {Object} [params] - { cwd, cursor }: the folder to list, and the
   *   nextCursor of the previous page
   * @returns {Promise<Object>} { sessions: [...], nextCursor } as the agent reports it
   */
  async listSessions(params = {}) {
    this._assertReady();
    acpLog('SESSION', 'listing sessions', params);
    return this._sendRequest('session/list', params);
  }

  async setModel(sessionId, modelId) {
    this._assertReady();
    acpLog('SESSION', `setting model`, { sessionId, modelId });
    return this._sendRequest('session/set_model', { sessionId, modelId });
  }

  /**
   * Set a session config option (agent, reasoning_effort, etc.). In ACP mode the
   * CLI `--agent`/`--effort` flags do NOT apply to the created session — they must
   * be set via this RPC after session/new. `configId: 'agent'` selects a custom
   * agent persona; value is the agent name (or '' for the default Copilot agent).
   * @param {string} sessionId - Session ID from createSession
   * @param {string} configId - Config option id (e.g. 'agent', 'reasoning_effort')
   * @param {string} value - The option value
   */
  async setConfigOption(sessionId, configId, value) {
    this._assertReady();
    acpLog('SESSION', `setting config option`, { sessionId, configId, value });
    return this._sendRequest('session/set_config_option', { sessionId, configId, value });
  }

  /**
   * Send a prompt to an active session
   * @param {string} sessionId - Session ID from createSession
   * @param {string} prompt - User prompt text (will be wrapped in content array for ACP)
   * @returns {Promise<Object>} Prompt completion result with stopReason
   */
  async sendPrompt(sessionId, prompt) {
    this._assertReady();
    // ACP expects prompt as array of content blocks
    const promptContent = typeof prompt === 'string'
      ? [{ type: 'text', text: prompt }]
      : prompt;

    // Track the prompt request ID so cancel can resolve it locally
    const id = this.nextId; // _sendRequest will use this and increment
    this.activePromptId = id;
    acpLog('PROMPT', `sending prompt`, { sessionId, promptLen: prompt.length, requestId: id });

    try {
      const result = await this._sendRequest('session/prompt', { sessionId, prompt: promptContent });
      acpLog('PROMPT', `prompt completed`, { sessionId, stopReason: result?.stopReason, requestId: id });
      this.activePromptId = null;
      return result;
    } catch (err) {
      acpLog('PROMPT', `prompt failed`, { sessionId, error: err.message, requestId: id });
      this.activePromptId = null;
      throw err;
    }
  }

  /**
   * Cancel an active prompt. Sends the ACP cancel notification AND
   * locally resolves the pending prompt request so callers don't hang.
   * @param {string} sessionId - Session ID to cancel
   */
  cancel(sessionId) {
    this._assertReady();
    this._sendNotification('session/cancel', { sessionId });

    // Locally resolve the pending prompt so sendPrompt() doesn't hang
    if (this.activePromptId && this.pendingRequests.has(this.activePromptId)) {
      const pending = this.pendingRequests.get(this.activePromptId);
      clearTimeout(pending.timer);
      this.pendingRequests.delete(this.activePromptId);
      pending.resolve({ stopReason: 'cancelled' });
      this.activePromptId = null;
    }
  }

  /**
   * Respond to a permission request from the agent
   * @param {number} requestId - The JSON-RPC id from the permission request
   * @param {string} optionId - The selected option ID
   */
  respondToPermission(requestId, optionId) {
    acpLog('PERM', `responding to permission`, { requestId, optionId });
    this._sendResponse(requestId, {
      outcome: { type: 'selected', optionId }
    });
  }

  /**
   * Respond successfully to an agent→client JSON-RPC request (e.g. fs/read_text_file).
   * @param {number|string} requestId
   * @param {Object|null} result
   */
  respondToRequest(requestId, result) {
    acpLog('RPC', `responding to agent request`, { requestId, hasResult: result !== undefined });
    this._sendResponse(requestId, result ?? null);
  }

  /**
   * Respond with a JSON-RPC error to an agent→client request.
   * @param {number|string} requestId
   * @param {number} code
   * @param {string} message
   */
  respondWithError(requestId, code, message) {
    acpLog('RPC', `error response to agent request`, { requestId, code, message });
    this._sendError(requestId, code, message);
  }

  /**
   * Kill the subprocess
   */
  kill() {
    if (this.process && !this.process.killed) {
      // The whole tree: on Windows this.process.pid is the cmd.exe running the
      // agent's .cmd shim (lib/platform.js killTree; docs/research/009 H1).
      killTree(this.process, 'SIGTERM');
    }
    this.state = 'closed';
    this._rejectAll(new Error('Client killed'));
  }

  /**
   * Clean up all resources
   */
  destroy() {
    this.kill();
    this.removeAllListeners();
    this.pendingRequests.clear();
    this.buffer = '';
  }

  // --- Private methods ---

  _assertReady() {
    if (this.state !== 'ready') {
      throw new Error(`Client not ready (state="${this.state}")`);
    }
  }

  /**
   * Handle incoming data from stdout - NDJSON line parsing
   */
  _onData(chunk) {
    // If a prior oversized frame is being discarded, drop bytes until its
    // terminating newline, then resume parsing after it.
    if (this._discardingFrame) {
      const nl = chunk.indexOf('\n');
      if (nl === -1) return; // still inside the oversized frame
      this._discardingFrame = false;
      this.buffer = '';
      chunk = chunk.slice(nl + 1);
    }

    this.buffer += chunk;

    let newlineIdx;
    while ((newlineIdx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newlineIdx).trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);

      if (line.length === 0) continue;

      try {
        const msg = JSON.parse(line);
        this._onMessage(msg);
      } catch (err) {
        this.emit('parse-error', { error: err, line });
      }
    }

    // After consuming every COMPLETE line, if the trailing incomplete frame is
    // already over the limit, discard it (and its continuation) — a huge line is
    // a big frame, NOT a fatal protocol error. Emit a NON-fatal parse-error for
    // diagnostics and keep the session alive. (Before 2026-07-20 this emitted
    // 'error' → CLIENT_ERROR → the whole session was torn down.)
    if (this.buffer.length > this.maxLineLength) {
      this.emit('parse-error', {
        error: new Error(`Oversized NDJSON frame (>${this.maxLineLength} bytes) — discarded`),
        line: ''
      });
      this.buffer = '';
      this._discardingFrame = true;
    }
  }

  /**
   * Route a parsed JSON-RPC message
   */
  _onMessage(msg) {
    // Log non-streaming messages (session/update is too noisy)
    if (msg.method !== 'session/update') {
      acpLog('MSG', `incoming`, { id: msg.id, method: msg.method, hasResult: msg.result !== undefined, hasError: msg.error !== undefined, hasParams: !!msg.params });
    }

    // Response to a pending request (has id + result or error)
    if (msg.id != null && (msg.result !== undefined || msg.error !== undefined)) {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.id);

        if (msg.error) {
          acpLog('MSG', `RPC error response`, { id: msg.id, code: msg.error.code, message: msg.error.message, data: msg.error.data });
          pending.reject(new Error(formatRpcError(msg.error)));
        } else {
          acpLog('MSG', `RPC success response`, { id: msg.id, resultKeys: Object.keys(msg.result || {}) });
          pending.resolve(msg.result);
        }
      } else {
        acpLog('MSG', `orphan response (no pending request)`, { id: msg.id });
      }
      return;
    }

    // Request from the agent (has id + method) - e.g., permission requests
    if (msg.id != null && msg.method) {
      acpLog('MSG', `agent request`, { id: msg.id, method: msg.method, paramsKeys: Object.keys(msg.params || {}) });
      this.emit('request', msg);
      return;
    }

    // Notification (has method, no id) - e.g., session/update streaming events
    if (msg.method && msg.id == null) {
      this.emit('notification', msg);

      // Emit specific event for session/update
      if (msg.method === 'session/update' && msg.params) {
        // THE WIRE, WHEN ASKED FOR IT (2026-10-17). Every chunk and status
        // notification an agent sends arrives here, and until now none of it
        // was logged at any level — so questions like "what does Codex
        // actually send?" could only be answered by reading its source. Off by
        // default because it is one line per token chunk; see src/logLevel.js.
        if (logLevelAtLeast('debug')) {
          const update = msg.params.update || {};
          const kind = update.sessionUpdate || '(no sessionUpdate)';
          const detail = { kind, keys: Object.keys(update) };
          if (logLevelAtLeast('trace')) {
            // Full payload: conversation text included. That is the point of
            // trace, and the reason it is not the default.
            try {
              detail.payload = JSON.stringify(msg.params);
            } catch {
              detail.payload = '(payload could not be serialised)';
            }
          }
          acpLog('WIRE', `session/update`, detail);
        }

        // Streaming activity ⇒ the agent is alive and working. Reset the ACTIVE
        // prompt's idle timeout so a long-but-live task doesn't falsely time out.
        if (this.activePromptId != null && this.pendingRequests.has(this.activePromptId)) {
          this._armRequestTimer(this.activePromptId);
        }
        this.emit('session-update', msg.params);
      }
      return;
    }

    // Unknown message shape — logged for protocol-drift diagnosis (no consumer).
    acpLog('MSG', `UNKNOWN message shape`, { keys: Object.keys(msg) });
  }

  /**
   * Send a JSON-RPC request and wait for response
   */
  // (Re)arm the timeout for a pending request. Called on send and — for a
  // session/prompt — again on every streamed session/update, so an actively-
  // working prompt never fires while a genuinely hung one still does.
  _armRequestTimer(id) {
    const pending = this.pendingRequests.get(id);
    if (!pending) return;
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      acpLog('RPC', `REQUEST TIMEOUT`, { id, method: pending.method, idleMs: pending.timeoutMs });
      this.pendingRequests.delete(id);
      const mins = Math.round(pending.timeoutMs / 60000);
      pending.reject(new Error(
        pending.method === 'session/prompt'
          ? `Request timeout: ${pending.method} (id=${id}) — no activity for ${mins} min`
          : `Request timeout: ${pending.method} (id=${id})`
      ));
    }, pending.timeoutMs);
  }

  _sendRequest(method, params) {
    const id = this.nextId++;
    const msg = { jsonrpc: '2.0', id, method, params };
    if (method !== 'session/prompt') {
      acpLog('RPC', `sending request`, { id, method });
    }
    const timeoutMs = method === 'session/prompt' ? this.promptIdleTimeout : this.requestTimeout;

    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject, timer: null, timeoutMs, method });
      this._armRequestTimer(id);
      if (!this._write(msg)) {
        const pending = this.pendingRequests.get(id);
        if (pending?.timer) clearTimeout(pending.timer);
        this.pendingRequests.delete(id);
        reject(new Error(`Cannot send ${method}: process stdin not available`));
      }
    });
  }

  /**
   * Send a JSON-RPC notification (no response expected)
   */
  _sendNotification(method, params) {
    const msg = { jsonrpc: '2.0', method, params };
    this._write(msg);
  }

  /**
   * Send a JSON-RPC response to an agent request
   */
  _sendResponse(id, result) {
    const msg = { jsonrpc: '2.0', id, result };
    this._write(msg);
  }

  /**
   * Send a JSON-RPC error response to an agent request
   */
  _sendError(id, code, message) {
    const msg = { jsonrpc: '2.0', id, error: { code, message } };
    this._write(msg);
  }

  /**
   * Write a JSON message to the subprocess stdin. NEVER throws — a dead child's
   * stdin used to throw here, and fire-and-forget callers (notifications,
   * responses, respondToPermission from event handlers) had no try/catch, so one
   * dead Copilot/Grok child could escalate to whole-server exit(1) via the fatal
   * process guards (docs/research/007 H5). Awaited requests still fail fast:
   * _sendRequest rejects when this returns false.
   * @returns {boolean} true if the write was issued, false if stdin is unavailable
   */
  _write(msg) {
    if (!this.process || !this.process.stdin || this.process.stdin.destroyed) {
      acpLog('WRITE_DROP', `stdin unavailable — dropping ${msg.method || 'response id=' + msg.id}`);
      return false;
    }
    this.process.stdin.write(JSON.stringify(msg) + '\n');
    return true;
  }

  /**
   * Reject all pending requests (used on process exit/error)
   */
  _rejectAll(err) {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pendingRequests.clear();
  }
}

export default ACPClient;
