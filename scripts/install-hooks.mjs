#!/usr/bin/env node
// Points git at the repo's own hooks in .githooks, so every commit runs the
// quick checks, every commit message and push is checked for private details,
// and every push runs npm run verify, without anyone having to remember. Run by "npm run setup" and by every "npm run verify". The setting
// is shared by every worktree of the clone.

import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function installHooks() {
  const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  let current = '';
  try { current = git('config', '--get', 'core.hooksPath'); } catch { /* not set */ }
  if (current === '.githooks') return false;
  git('config', 'core.hooksPath', '.githooks');
  console.log('[hooks] git now runs .githooks: quick checks on commit, npm run verify on push.');
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) installHooks();
