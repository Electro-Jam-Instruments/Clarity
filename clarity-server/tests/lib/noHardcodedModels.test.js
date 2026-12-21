/**
 * NO MODEL ID IS WRITTEN INTO THE CODE (Brett, 2026-10-30: "I thought we killed
 * the hardcoded anything here - how do we make sure this is always gone?").
 *
 * WHAT THIS PROTECTS. A model id in the code is a lie with a long fuse: it is
 * right the day it is typed and wrong from the next release on, and nothing
 * fails - the session simply runs a model nobody chose. Claude Code's session
 * manager fell back to 'claude-opus-5[1m]' when no model was given, so a session ran
 * Opus 5 while the app showed this server's default, Opus 5.5 1M (2026-10-30).
 *
 * WHERE MODELS MAY BE NAMED:
 *   - shared/config/projectSchema.js - the documentation of projects.json,
 *     which shows people examples of what to write.
 * NOWHERE ELSE - there is no compiled-in list any more (2026-11-21): a model is
 * one the agent installed on the machine answered with, or one that machine's
 * models.json names. Everything asks the catalog (lib/modelCatalog:
 * offeredModel, buildCatalog) or the project's saved choice. Comments may hold
 * examples; only code is checked.
 */
import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCAN = ['clarity-server/lib', 'clarity-server/src', 'clarity-server/plugins', 'frontend/src', 'shared'];
const ALLOWED = ['shared/config/projectSchema.js'];

// An id names a family and a version: claude-opus-5, gpt-6-astra, grok-4.6.
// A bare word like 'claude-code' (the CLI) is a program, not a model.
const MODEL_ID = /\b(claude-(?:opus|sonnet|haiku|fable)-\d|gpt-\d|grok-\d|gemini-\d)/;

/** Code only: an example in a comment is documentation, not behaviour. */
function withoutComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    // Either line ending: "." never matches \r, so a CRLF line kept its comment.
    .split(/\r?\n/)
    .map(line => line.replace(/(^|[^:])\/\/.*$/, '$1'))
    .join('\n');
}

function filesToScan() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(js|jsx|mjs|cjs)$/.test(entry.name)) continue;
      const rel = path.relative(REPO, full).replace(/\\/g, '/');
      if (ALLOWED.includes(rel)) continue;
      out.push({ rel, full });
    }
  };
  for (const dir of SCAN) walk(path.join(REPO, dir));
  return out;
}

describe('no model id is written into the code', () => {
  const files = filesToScan();

  it('is looking at the code it means to', () => {
    // Without this, an empty scan would pass while checking nothing.
    expect(files.length).toBeGreaterThan(100);
    expect(files.some(f => f.rel === 'clarity-server/plugins/claude/cli.js')).toBe(true);
    expect(files.some(f => f.rel === 'frontend/src/hooks/useSessionView.js')).toBe(true);
  });

  it('finds none outside the model list and the schema documentation', () => {
    const found = [];
    for (const { rel, full } of files) {
      const code = withoutComments(fs.readFileSync(full, 'utf8'));
      code.split('\n').forEach((line, i) => {
        const m = line.match(MODEL_ID);
        if (m) found.push(`${rel}:${i + 1}  ${line.trim().slice(0, 100)}`);
      });
    }
    expect(found).toEqual([]);
  });

  it('would catch one: the fallback that sent Brett\'s session to the wrong model', () => {
    const code = withoutComments("const effectiveModel = model || 'claude-opus-5[1m]'\nargs.push('--model', effectiveModel)");
    expect(MODEL_ID.test(code)).toBe(true);
  });
});
