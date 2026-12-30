// WHAT A CHANGE NEEDS TESTED (docs/TESTING.md, "What runs when").
//
// A push runs the unit tests the change can reach, not all of them. GitHub runs
// them all, once, before the merge. A commit GitHub has passed is not tested
// here again for the merge or the tag.
//
// When this file cannot tell, the answer is "everything".

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { PACKAGE_PATHS } from './build-dev-package.mjs';

const CODE = /\.(m?js|jsx|cjs)$/;
const TEST = /^(clarity-server|frontend)\/tests\/.*\.test\.jsx?$/;
// What every test stands on: packages, test settings, the setup tests share, the checks themselves.
const EVERYTHING = /(^|\/)package(-lock)?\.json$|jest\.config|^(clarity-server|frontend)\/tests\/(setup|helpers)\/|jestScratchProfile|^\.githooks\/|^\.github\/workflows\/|^scripts\/(verify|what-changed)\.mjs$/;
const IMPORT = /(?:from\s*|import\s*\(?\s*|require\(\s*|requireActual\(\s*|[mM]ock(?:Module)?\(\s*)['"]((?:\.|@shared\/)[^'"]+)['"]/g;

const git = (repo, ...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });

/**
 * The test files a change reaches: a changed test, a test that imports a
 * changed file (through any number of files), and one that names a changed file
 * or uses a helper that does: how a program is started and a fixture is read.
 * @param {string[]} changed - paths from the repo root, with forward slashes
 * @param {Map<string,string>} files - every code file: path -> its text
 * @returns {{ all: string|null, tests: string[] }} all: why everything runs, or null
 */
export function testsFor(changed, files) {
  const every = changed.find(f => EVERYTHING.test(f));
  if (every) return { all: `${every} changed`, tests: [] };
  const usedBy = new Map();
  for (const [file, text] of files) {
    for (const [, spec] of text.matchAll(IMPORT)) {
      const to = spec.startsWith('@shared/') ? `shared/${spec.slice(8)}` : path.posix.join(path.posix.dirname(file), spec);
      const found = [to, `${to}.js`, `${to}.jsx`, `${to}.mjs`, `${to}/index.js`, `${to}/index.jsx`].find(p => files.has(p) || changed.includes(p));
      if (found) usedBy.set(found, [...(usedBy.get(found) || []), file]);
    }
  }
  const names = changed.map(f => path.posix.basename(f));
  const naming = [...files].filter(([file, text]) => /^(clarity-server|frontend)\/tests\//.test(file) && names.some(n => text.includes(n))).map(([file]) => file);
  const seen = new Set([...changed, ...naming]), queue = [...seen];
  while (queue.length) {
    for (const user of usedBy.get(queue.pop()) || []) if (!seen.has(user)) { seen.add(user); queue.push(user); }
  }
  return { all: null, tests: [...seen].filter(f => TEST.test(f) && files.has(f)).sort() };
}

/** Every file changed since main, and what it reaches. */
export function testsSinceMain(repo) {
  const base = git(repo, 'merge-base', 'HEAD', 'origin/main').trim();
  const changed = git(repo, 'diff', '--name-only', '--no-renames', base).split('\n').filter(Boolean);
  const files = new Map(git(repo, 'ls-files').split('\n').filter(f => CODE.test(f) && fs.existsSync(path.join(repo, f)))
    .map(f => [f, fs.readFileSync(path.join(repo, f), 'utf8')]));
  return { changed, ...testsFor(changed, files) };
}

/** Whether GitHub passed this commit on both systems, from its check runs. One still going (the merge starts them again) takes nothing back. */
export const passedAtGitHub = (runs) => ['Verify (Windows)', 'Verify (Linux)'].every(name => {
  const its = runs.filter(r => r.name === name);
  return its.some(r => r.conclusion === 'success') && its.every(r => !r.conclusion || r.conclusion === 'success');
});

/**
 * What a push runs: 'guards' (GitHub passed this very commit), 'reached' (a
 * branch: GitHub runs the rest before the merge) or 'all'.
 * @param {string} refs - git's lines for the pre-push hook: local ref, local sha, remote ref, remote sha
 * @param {(sha: string) => object[]} checkRuns - a commit's check runs at GitHub
 */
export function pushNeeds(refs, checkRuns) {
  const sent = refs.split('\n').map(l => l.trim().split(/\s+/)).filter(p => p.length === 4 && /[^0]/.test(p[1]));
  if (!sent.length) return 'all';
  const needs = sent.map(([, sha, remote]) => {
    if (/^refs\/heads\//.test(remote) && remote !== 'refs/heads/main') return 'reached';
    try { return passedAtGitHub(checkRuns(sha)) ? 'guards' : 'all'; } catch { return 'all'; }
  });
  return ['all', 'reached', 'guards'].find(n => needs.includes(n));
}

export const checkRunsOf = (repo) => (sha) => {
  const commit = git(repo, 'rev-parse', `${sha}^{commit}`).trim();
  return JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/commits/${commit}/check-runs?per_page=100`],
    { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 30000 })).check_runs;
};

/**
 * The browser checks an alpha runs: the core set, and those of each area a
 * changed file belongs to (MODES_BY_AREA in browser-suite.mjs): a file name, the
 * end of a path, a folder ending in / or a name with a star. Files of the app
 * (what ships: PACKAGE_PATHS) that no area names are returned; a test keeps that
 * list empty.
 */
export function modesFor(changed, areas, core) {
  const parts = Object.values(areas).map(({ files, modes }) => [modes, files
    .map(w => new RegExp(`(^|/)${w.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}${w.endsWith('/') ? '' : '$'}`))]);
  const app = changed.filter(f => PACKAGE_PATHS.some(p => p === f || (p.endsWith('/') && f.startsWith(p))) && !/\/tests\/|\.md$|(^|\/)LICENSE$/.test(f));
  const modes = new Set(core), unnamed = [];
  for (const file of app) {
    const hit = parts.filter(([, names]) => names.some(n => n.test(file)));
    if (!hit.length) unnamed.push(file);
    for (const [its] of hit) for (const m of its) modes.add(m);
  }
  return { modes: [...modes], unnamed };
}
