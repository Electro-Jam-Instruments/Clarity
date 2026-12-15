/**
 * ACP client terminal handlers (agent → client).
 *
 * We advertise clientCapabilities.terminal = true. Grok uses terminal/create
 * for run_terminal_command; without these handlers every shell tool fails and
 * the UI floods with TOOL:tool_error (protocol noise, not user-facing work).
 *
 * Protocol: https://agentclientprotocol.com/protocol/v1/terminals
 */

import { spawn } from 'child_process';
import { killTree } from '../../../lib/platform.js';
import { passLineForSession } from '../../../lib/sessionPass.js';
import { randomUUID } from 'crypto';

/** @type {Map<string, TerminalRecord>} */
const terminals = new Map();

/**
 * @typedef {Object} TerminalRecord
 * @property {string} id
 * @property {string|null} owner - owning provider session id (for per-session sweep)
 * @property {import('child_process').ChildProcess} proc
 * @property {string} output
 * @property {number} outputByteLimit
 * @property {boolean} truncated
 * @property {{ exitCode: number|null, signal: string|null }|null} exitStatus
 * @property {Array<() => void>} waiters
 */

function appendOutput(rec, chunk) {
  const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
  rec.output += text;
  const limit = rec.outputByteLimit || 1024 * 1024;
  const bytes = Buffer.byteLength(rec.output, 'utf8');
  if (bytes > limit) {
    // Truncate from the start at a character boundary
    let slice = rec.output;
    while (Buffer.byteLength(slice, 'utf8') > limit && slice.length > 0) {
      slice = slice.slice(Math.floor(slice.length / 10) || 1);
    }
    rec.output = slice;
    rec.truncated = true;
  }
}

function finishTerminal(rec, exitCode, signal) {
  if (rec.exitStatus) return;
  rec.exitStatus = {
    exitCode: exitCode == null ? null : exitCode,
    signal: signal == null ? null : String(signal)
  };
  const waiters = rec.waiters.splice(0, rec.waiters.length);
  for (const w of waiters) {
    try { w(); } catch { /* ignore */ }
  }
}

/**
 * terminal/create — start command, return terminalId immediately
 * @param {Object} params
 * @param {string} [defaultCwd]
 * @param {string|null} [ownerId] - owning provider session id (enables per-session sweep)
 */
export function handleTerminalCreate(params = {}, defaultCwd, ownerId = null) {
  const command = params.command;
  if (!command || typeof command !== 'string') {
    const err = new Error('command is required');
    err.code = -32602;
    throw err;
  }

  const args = Array.isArray(params.args) ? params.args.map(String) : [];
  const cwd = (params.cwd && typeof params.cwd === 'string')
    ? params.cwd
    : (defaultCwd || process.cwd());

  const env = { ...process.env };
  if (Array.isArray(params.env)) {
    for (const entry of params.env) {
      if (entry?.name) env[String(entry.name)] = entry.value != null ? String(entry.value) : '';
    }
  }

  const terminalId = `term_${randomUUID()}`;
  const outputByteLimit = typeof params.outputByteLimit === 'number' && params.outputByteLimit > 0
    ? params.outputByteLimit
    : 1024 * 1024;

  // A SHELL, DELIBERATELY: the agent asks for a command line to be run on the
  // user's behalf - builtins, pipes and .cmd shims included. The agent already
  // runs commands; there is nothing to inject that it could not run itself.
  // THE SESSION'S PASS, when it has one (lib/sessionPass.js): this command is
  // the agent's tool, run by Clarity for it, so it gets the same kind of pipe
  // the agent's own processes inherit. The shell in front keeps it inheritable.
  const passLine = ownerId ? passLineForSession(ownerId) : null;
  const proc = spawn(command, args, {
    cwd,
    env,
    shell: process.platform === 'win32',
    windowsHide: true,
    ...(passLine ? { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] } : {})
  });
  if (passLine) { proc.stdio[3]?.on?.('error', () => {}); proc.stdio[3]?.write?.(passLine); }

  /** @type {TerminalRecord} */
  const rec = {
    id: terminalId,
    owner: ownerId || null,
    proc,
    output: '',
    outputByteLimit,
    truncated: false,
    exitStatus: null,
    waiters: []
  };
  terminals.set(terminalId, rec);

  proc.stdout?.setEncoding('utf8');
  proc.stderr?.setEncoding('utf8');
  proc.stdout?.on('data', (d) => appendOutput(rec, d));
  proc.stderr?.on('data', (d) => appendOutput(rec, d));
  proc.on('error', (err) => {
    appendOutput(rec, `\n[spawn error] ${err.message}\n`);
    finishTerminal(rec, 1, null);
  });
  proc.on('close', (code, signal) => {
    finishTerminal(rec, code, signal);
  });

  return { terminalId };
}

/**
 * terminal/output
 */
export function handleTerminalOutput(params = {}) {
  const rec = terminals.get(params.terminalId);
  if (!rec) {
    const err = new Error(`Unknown terminalId: ${params.terminalId}`);
    err.code = -32002;
    throw err;
  }
  const result = {
    output: rec.output,
    truncated: rec.truncated
  };
  if (rec.exitStatus) {
    result.exitStatus = rec.exitStatus;
  }
  return result;
}

/**
 * terminal/wait_for_exit
 * @returns {Promise<{exitCode:number|null, signal:string|null}>}
 */
export function handleTerminalWaitForExit(params = {}) {
  const rec = terminals.get(params.terminalId);
  if (!rec) {
    const err = new Error(`Unknown terminalId: ${params.terminalId}`);
    err.code = -32002;
    throw err;
  }
  if (rec.exitStatus) {
    return Promise.resolve({
      exitCode: rec.exitStatus.exitCode,
      signal: rec.exitStatus.signal
    });
  }
  return new Promise((resolve) => {
    rec.waiters.push(() => {
      resolve({
        exitCode: rec.exitStatus?.exitCode ?? null,
        signal: rec.exitStatus?.signal ?? null
      });
    });
  });
}

/**
 * terminal/kill
 * Module-internal (de-exported in the 2026-07 convergence pass — called only from
 * this file: handleTerminalRelease, releaseTerminalsForSession, and the
 * terminal/kill dispatch case; zero external importers).
 */
function handleTerminalKill(params = {}) {
  const rec = terminals.get(params.terminalId);
  if (!rec) {
    const err = new Error(`Unknown terminalId: ${params.terminalId}`);
    err.code = -32002;
    throw err;
  }
  if (!rec.exitStatus && rec.proc && !rec.proc.killed) {
    killTree(rec.proc, 'SIGTERM');
  }
  return {};
}

/**
 * terminal/release
 */
export function handleTerminalRelease(params = {}) {
  const rec = terminals.get(params.terminalId);
  if (!rec) {
    // Idempotent release
    return {};
  }
  try {
    handleTerminalKill({ terminalId: params.terminalId });
  } catch { /* ignore */ }
  terminals.delete(params.terminalId);
  return {};
}

/**
 * Release every terminal owned by a provider session: kill any still-running
 * process and drop the record. Called from AcpProviderBase on stopSession and
 * on unexpected client close, so a crashed agent can no longer leak terminal
 * records (with up to 1MB of buffered output each) until server restart.
 * @param {string} ownerId - owning provider session id
 * @returns {number} number of terminals released
 */
export function releaseTerminalsForSession(ownerId) {
  if (!ownerId) return 0;
  let released = 0;
  for (const [id, rec] of terminals) {
    if (rec.owner !== ownerId) continue;
    try {
      handleTerminalKill({ terminalId: id });
    } catch { /* ignore */ }
    terminals.delete(id);
    released++;
  }
  return released;
}

/**
 * Release a session's terminals whose command has FINISHED, keeping any still
 * running. Called at the end of each turn (docs/research/020 L3): a finished
 * command's output (up to 1MB) was otherwise kept until the session ended.
 * @param {string} ownerId - owning provider session id
 * @returns {number} number of terminals released
 */
export function releaseFinishedTerminalsForSession(ownerId) {
  if (!ownerId) return 0;
  let released = 0;
  for (const [id, rec] of terminals) {
    if (rec.owner !== ownerId || rec.exitStatus === null) continue;
    terminals.delete(id);
    released++;
  }
  return released;
}

/**
 * Route an agent→client terminal request. Returns true if handled.
 * @param {Object} msg
 * @param {import('./ACPClient.js').default} client
 * @param {string} [workingDir]
 * @param {(tag:string,msg:string,data?:object)=>void} [log]
 * @param {string|null} [ownerId] - owning provider session id (keys terminal/create)
 * @returns {boolean}
 */
export function tryHandleAcpTerminalRequest(msg, client, workingDir, log, ownerId = null) {
  if (!msg || msg.id == null || !msg.method?.startsWith('terminal/')) {
    return false;
  }

  const respondOk = (result) => {
    try { client.respondToRequest(msg.id, result); } catch (e) {
      log?.('TERM', `respond failed`, { error: e.message });
    }
  };
  const respondErr = (err) => {
    try {
      client.respondWithError(msg.id, err.code || -32000, err.message || 'terminal error');
    } catch (e) {
      log?.('TERM', `error respond failed`, { error: e.message });
    }
  };

  try {
    switch (msg.method) {
      case 'terminal/create': {
        const result = handleTerminalCreate(msg.params || {}, workingDir, ownerId);
        log?.('TERM', `create`, { terminalId: result.terminalId, command: msg.params?.command });
        respondOk(result);
        return true;
      }
      case 'terminal/output': {
        respondOk(handleTerminalOutput(msg.params || {}));
        return true;
      }
      case 'terminal/wait_for_exit': {
        // Async — respond when process exits
        handleTerminalWaitForExit(msg.params || {})
          .then((result) => respondOk(result))
          .catch((err) => respondErr(err));
        return true;
      }
      case 'terminal/kill': {
        respondOk(handleTerminalKill(msg.params || {}));
        return true;
      }
      case 'terminal/release': {
        respondOk(handleTerminalRelease(msg.params || {}));
        return true;
      }
      default: {
        respondErr(Object.assign(new Error(`Method not supported: ${msg.method}`), { code: -32601 }));
        return true;
      }
    }
  } catch (err) {
    log?.('TERM', `${msg.method} failed`, { error: err.message });
    respondErr(err);
    return true;
  }
}

/** Test helper: clear all terminals */
export function _resetTerminalsForTests() {
  for (const [id, rec] of terminals) {
    try { rec.proc?.kill?.(); } catch { /* ignore */ }
    terminals.delete(id);
  }
}
