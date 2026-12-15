/**
 * ACP client filesystem request handlers
 *
 * We advertise fs.readTextFile / fs.writeTextFile in initialize. Grok (and some
 * other ACP agents) then call fs/read_text_file and fs/write_text_file as
 * agent→client JSON-RPC requests. If we never answer, the prompt hangs forever
 * (thinking then silence) and later messages queue behind the stuck turn.
 *
 * Protocol: https://agentclientprotocol.com/protocol/v1/file-system
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, resolve, normalize } from 'path';

const MAX_READ_BYTES = 2 * 1024 * 1024; // 2MB safety cap

/**
 * Resolve path and optionally enforce it stays under workingDir.
 * Absolute paths outside cwd are allowed only when they resolve successfully
 * (Grok may pass absolute paths); we still normalize.
 * @param {string} filePath
 * @param {string} [workingDir]
 * @returns {string}
 */
function resolvePath(filePath, workingDir) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('path is required');
  }
  // Absolute on Windows/Unix
  if (/^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('/') || filePath.startsWith('\\')) {
    return normalize(filePath);
  }
  if (workingDir) {
    return normalize(resolve(workingDir, filePath));
  }
  return normalize(resolve(filePath));
}

/**
 * Handle fs/read_text_file
 * @param {Object} params - { path, line?, limit? }
 * @param {string} [workingDir]
 * @returns {{ content: string }}
 */
export function handleReadTextFile(params = {}, workingDir) {
  const abs = resolvePath(params.path, workingDir);
  if (!existsSync(abs)) {
    const err = new Error(`File not found: ${abs}`);
    err.code = -32002;
    throw err;
  }

  let content = readFileSync(abs, 'utf8');
  if (Buffer.byteLength(content, 'utf8') > MAX_READ_BYTES) {
    content = content.slice(0, MAX_READ_BYTES);
  }

  // Optional 1-based line range
  const line = params.line != null ? Number(params.line) : null;
  const limit = params.limit != null ? Number(params.limit) : null;
  if (line != null && Number.isFinite(line) && line >= 1) {
    const lines = content.split(/\r?\n/);
    const start = line - 1;
    const end = limit != null && Number.isFinite(limit) && limit > 0
      ? start + limit
      : lines.length;
    content = lines.slice(start, end).join('\n');
  }

  return { content };
}

/**
 * Handle fs/write_text_file
 * @param {Object} params - { path, content }
 * @param {string} [workingDir]
 * @returns {null}
 */
export function handleWriteTextFile(params = {}, workingDir) {
  const abs = resolvePath(params.path, workingDir);
  const content = params.content != null ? String(params.content) : '';
  const dir = dirname(abs);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(abs, content, 'utf8');
  return null;
}

/**
 * Process an ACP agent→client request if it is a known FS method.
 * Returns true if handled (response already sent), false if caller should continue.
 *
 * @param {Object} msg - JSON-RPC request { id, method, params }
 * @param {import('./ACPClient.js').default} client
 * @param {string} [workingDir]
 * @param {(tag:string,msg:string,data?:object)=>void} [log]
 * @returns {boolean}
 */
export function tryHandleAcpFsRequest(msg, client, workingDir, log) {
  if (!msg || msg.id == null || !msg.method) return false;

  if (msg.method === 'fs/read_text_file') {
    try {
      const result = handleReadTextFile(msg.params || {}, workingDir);
      log?.('FS', `read_text_file ok`, { path: msg.params?.path, len: result.content?.length });
      client.respondToRequest(msg.id, result);
    } catch (err) {
      log?.('FS', `read_text_file failed`, { path: msg.params?.path, error: err.message });
      client.respondWithError(msg.id, err.code || -32000, err.message || 'read failed');
    }
    return true;
  }

  if (msg.method === 'fs/write_text_file') {
    try {
      handleWriteTextFile(msg.params || {}, workingDir);
      log?.('FS', `write_text_file ok`, { path: msg.params?.path });
      client.respondToRequest(msg.id, null);
    } catch (err) {
      log?.('FS', `write_text_file failed`, { path: msg.params?.path, error: err.message });
      client.respondWithError(msg.id, err.code || -32000, err.message || 'write failed');
    }
    return true;
  }

  return false;
}
