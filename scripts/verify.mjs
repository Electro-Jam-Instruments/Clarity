#!/usr/bin/env node
// The verification gate.
//
//   npm run verify             the full set, as GitHub runs it on every pull request
//   npm run verify -- --push   what a push needs (.githooks/pre-push): the guards,
//                              and the unit tests the change can reach. A commit
//                              GitHub has passed needs the guards alone.
//                              (scripts/what-changed.mjs)
//
// The full set runs, sequentially (never two jest processes at once — on Windows, concurrent
// jest runs collide on shared temp and coverage files and fail with EBUSY):
//   1. private-details guard
//   2. docs rules: wording the docs keep in one place only
//   3. decision gate: what Brett hears or sees changes only with his approval
//   4. clarity-server full jest suite
//   5. frontend full jest suite
//   6. frontend production build
//
// Exit code 0 = all green. The release workflow's cloud test gate stays as the
// final backstop, once per tag.

import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import fs from 'fs';
import path from 'path';
import { installHooks } from './install-hooks.mjs';
import { checkRunsOf, pushNeeds, testsSinceMain } from './what-changed.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';

// Every clone runs the checks by itself from here on: quick ones on commit,
// this gate on push (.githooks).
installHooks();

// A FRESH CLONE HAS NO PACKAGES. Say so in one line, before any suite fails on
// a missing module. (The repo root has no packages of its own.)
const missing = ['clarity-server', 'frontend']
  .filter(dir => !fs.existsSync(path.join(repoRoot, dir, 'node_modules', '.package-lock.json')));
if (missing.length) {
  console.log(`[verify] No packages installed in ${missing.join(' and ')}. Run "npm run setup" at the repo root first.`);
  process.exit(1);
}

let steps = [
  {
    // First and fast: nothing private reaches the public repo.
    name: 'private-details guard',
    cmd: 'node',
    args: ['scripts/private-guard.mjs', '--check'],
    cwd: repoRoot
  },
  {
    // Fast: wording the docs keep in one place only, such as Tailscale.
    name: 'docs rules',
    cmd: 'node',
    args: ['scripts/docs-rules.mjs'],
    cwd: repoRoot
  },
  {
    // Second and fast: what Brett hears or sees changes only with his approval
    // (docs/decisions/approved.json; docs/TESTING.md).
    name: 'decision gate',
    cmd: 'node',
    args: ['scripts/decision-gate.mjs'],
    cwd: repoRoot
  },
  {
    name: 'clarity-server suite',
    tests: 'clarity-server/',
    cmd: 'node',
    args: ['--experimental-vm-modules', 'node_modules/jest/bin/jest.js'],
    cwd: path.join(repoRoot, 'clarity-server')
  },
  {
    name: 'frontend suite',
    tests: 'frontend/',
    cmd: isWin ? 'npx.cmd' : 'npx',
    args: ['jest', '--config', 'tests/jest.config.js'],
    cwd: path.join(repoRoot, 'frontend')
  },
  {
    name: 'frontend build',
    fullOnly: true,
    cmd: isWin ? 'npm.cmd' : 'npm',
    args: ['run', 'build'],
    cwd: path.join(repoRoot, 'frontend'),
    // A source-level esbuild warning FAILS this step even though vite exits 0.
    //
    // WHY (a real broken install, 2026-09-08): a duplicate JSX attribute shipped
    // in v0.7.6 because verify only ever looked at the exit code, and esbuild
    // reports that as a warning. It then broke the INSTALLER outright — install.ps1
    // runs the build under $ErrorActionPreference = "Stop", where PowerShell 5.1
    // turns any stderr line from a native command into a terminating error, so the
    // warning killed vite before it wrote dist/ and the frontend was never built.
    //
    // Matches only warnings esbuild attributes to a FILE. The long-standing
    // chunk-size notice has no `[plugin:` prefix and is deliberately not caught.
    failOnStderr: /\[plugin:vite:/
  }
];

if (process.argv.includes('--push')) {
  const needs = pushNeeds(process.env.CLARITY_PUSH_REFS || '', checkRunsOf(repoRoot));
  const reached = needs === 'reached' ? testsSinceMain(repoRoot) : null;
  if (needs === 'guards') {
    console.log('[verify] GitHub has passed this commit: the guards alone.');
    steps = steps.filter(s => !s.tests && !s.fullOnly);
  } else if (reached && !reached.all) {
    console.log(`[verify] ${reached.changed.length} files changed since main reach ${reached.tests.length} test files. GitHub runs them all before the merge.`);
    steps = steps.filter(s => !s.fullOnly).flatMap(s => {
      if (!s.tests) return [s];
      const its = reached.tests.filter(t => t.startsWith(s.tests)).map(t => t.slice(s.tests.length));
      if (its.join(' ').length > 7000) return [s];   // too long for one Windows command line
      return its.length ? [{ ...s, name: `${s.name}, ${its.length} files`, args: [...s.args, '--runTestsByPath', ...its] }] : [];
    });
  } else {
    console.log(`[verify] The full set: ${reached ? reached.all : 'GitHub has not passed this commit'}.`);
  }
}

const started = Date.now();
const results = [];

for (const step of steps) {
  console.log(`\n===== VERIFY: ${step.name} =====`);
  const t0 = Date.now();
  // Steps that police their warnings need stderr in hand; the rest stream straight
  // through. Either way the user sees the same output.
  const capture = Boolean(step.failOnStderr);
  const r = spawnSync(step.cmd, step.args, {
    cwd: step.cwd,
    stdio: capture ? ['inherit', 'inherit', 'pipe'] : 'inherit',
    shell: isWin,
    encoding: capture ? 'utf8' : undefined
  });
  const secs = Math.round((Date.now() - t0) / 1000);

  let ok = r.status === 0;
  if (capture) {
    const stderr = r.stderr || '';
    process.stderr.write(stderr);
    if (ok && step.failOnStderr.test(stderr)) {
      ok = false;
      console.log(`\n[verify] ${step.name} exited 0 but emitted a build warning that must not ship — see above.`);
    }
  }
  results.push({ name: step.name, ok, secs });
  if (!ok) {
    // Fail fast: a red suite makes the remaining steps noise.
    break;
  }
}

const totalSecs = Math.round((Date.now() - started) / 1000);
console.log('\n===== VERIFY SUMMARY =====');
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.secs}s)`);
}
const skipped = steps.length - results.length;
if (skipped > 0) console.log(`SKIP  ${skipped} step(s) after first failure`);
const allOk = results.length === steps.length && results.every(r => r.ok);
console.log(allOk ? `ALL GREEN (${totalSecs}s) — safe to push` : `VERIFY FAILED (${totalSecs}s) — do NOT push`);
process.exit(allOk ? 0 : 1);
