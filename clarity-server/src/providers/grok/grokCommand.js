/**
 * WHERE THE GROK CLI LIVES — binary resolution and PATH fixups.
 *
 * Split out of GrokProvider.js (2026-09-06). Two callers need this and they
 * MUST agree: the provider that spawns a session, and the model catalog's live
 * query (lib/modelCatalog/liveQuery.js). If the query resolved `grok` its own
 * way it could report the agent unavailable on a box where sessions start
 * perfectly well — a contradiction nobody would think to look for.
 *
 * Its own module rather than an import from GrokProvider because that file
 * pulls in ACPClient and AcpProviderBase — the whole ACP stack — and locating a
 * binary should not cost that. (It also broke lib/server.test.js, which mocks
 * GrokProvider with only a default export.)
 */

import { existsSync } from 'fs';
import { join, dirname } from 'path';
import os from 'os';

/**
 * Resolve the Grok CLI binary to an absolute path when possible.
 *
 * Clarity is often started from a shell/service that only has Machine PATH.
 * The Grok installer puts `grok` on the *user* PATH (`~/.grok/bin`), so a bare
 * `grok` is then not found and the launch fails at once.
 *
 * @param {string} [command='grok'] - binary name or path override
 * @returns {string}
 */
// The values Grok's --reasoning-effort flag takes (its CLI help). One copy, for
// the session that passes the flag and the model catalog that offers the levels.
export const GROK_EFFORT_LEVELS = ['low', 'medium', 'high'];

export function resolveGrokCommand(command = 'grok') {
  const raw = (command && String(command).trim()) || 'grok';
  // Explicit absolute / relative path override
  if (raw !== 'grok' && (raw.includes('/') || raw.includes('\\') || /\.exe$/i.test(raw))) {
    if (existsSync(raw)) return raw;
    return raw; // let spawn surface the real error
  }
  const home = os.homedir();
  const candidates = process.platform === 'win32'
    ? [
        join(home, '.grok', 'bin', 'grok.exe'),
        join(home, 'AppData', 'Local', 'grok', 'bin', 'grok.exe'),
      ]
    : [
        join(home, '.grok', 'bin', 'grok'),
        join(home, '.local', 'bin', 'grok'),
        '/usr/local/bin/grok',
      ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return raw;
}

/**
 * Ensure the directory of a resolved binary is on PATH for child processes
 * (covers nested tool invocations that shell out to `grok` by name).
 */
export function withGrokBinOnPath(env, commandPath) {
  const next = { ...env };
  if (!commandPath || commandPath === 'grok') return next;
  const dir = dirname(commandPath);
  // Windows env is case-insensitive; Node may expose Path or PATH
  const current = next.Path || next.PATH || process.env.Path || process.env.PATH || '';
  const parts = current.split(process.platform === 'win32' ? ';' : ':').filter(Boolean);
  if (!parts.some(p => p.toLowerCase() === dir.toLowerCase())) {
    const joined = process.platform === 'win32' ? `${dir};${current}` : `${dir}:${current}`;
    next.PATH = joined;
    if (process.platform === 'win32') next.Path = joined;
  }
  return next;
}
