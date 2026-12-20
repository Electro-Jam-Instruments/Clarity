#!/usr/bin/env node
// Docs rules: wording the docs keep in one place only.
//
//   node scripts/docs-rules.mjs        (npm run check:docs; part of npm run verify)
//
// TAILSCALE (2026-12-13, Brett): the docs name Tailscale in ONE doc, in ONE
// section: "Connecting from anywhere" in docs/USING-FROM-ANOTHER-COMPUTER.md,
// with the not-affiliated note. Every other doc that needs it links there.
// Not checked: CHANGELOG.md, which is release history, and code and tests,
// which may need to check whether Tailscale is there.
//
// RAIL (2026-12-13, Brett): the list of servers and sessions is "the session
// list". The old word "rail" is never used in the docs. CHANGELOG.md is not
// checked.
//
// ISSUES (2026-12-13, Brett): a doc points at an issue by its full link in this
// repo, such as [issue 2](https://github.com/Electro-Jam-Instruments/Clarity/issues/2).
// A bare number like #228, or a link to the old repo, fails: it would point at
// the wrong issue once the repo moves. CHANGELOG.md is not checked.
//
// docs/DOCS-STYLE.md explains these rules, so it names what they forbid: not checked.
//
// Exit 0 = every rule holds. Each finding is one line: file:line and the rule.

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const RULES = [
  {
    name: 'Tailscale is named only in "Connecting from anywhere"',
    word: /tailscale/i,
    home: { file: 'docs/USING-FROM-ANOTHER-COMPUTER.md', section: 'Connecting from anywhere' },
    notChecked: ['CHANGELOG.md', 'docs/DOCS-STYLE.md'],
  },
  {
    name: 'Say "session list", never "rail"',
    word: /\brails?\b/i,
    home: null,
    notChecked: ['CHANGELOG.md', 'docs/DOCS-STYLE.md'],
  },
  {
    name: 'Issues are full links to Electro-Jam-Instruments/Clarity',
    word: /(?<![\w\/&])#\d+\b|github\.com\/(?!Electro-Jam-Instruments\/Clarity\/)[^\s)]*\/(issues|pull)\//i,
    home: null,
    notChecked: ['CHANGELOG.md', 'docs/DOCS-STYLE.md'],
  },
];

/** The "## " section each line of a markdown file sits under, outside code fences. */
function sectionsOf(text) {
  let section = null, fenced = false;
  return text.split(/\r?\n/).map(line => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    else if (!fenced && /^## /.test(line)) section = line.slice(3).trim();
    return { line, section };
  });
}

const docs = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], { cwd: repoRoot, encoding: 'utf8' })
  .split('\n').map(f => f.trim()).filter(f => f && fs.existsSync(path.join(repoRoot, f)));

const findings = [];
for (const rule of RULES) {
  let homeFound = false;
  for (const file of docs) {
    if (rule.notChecked.includes(file)) continue;
    const full = path.join(repoRoot, file);
    if (!fs.existsSync(full)) continue;
    sectionsOf(fs.readFileSync(full, 'utf8')).forEach(({ line, section }, i) => {
      if (!rule.word.test(line)) return;
      if (rule.home && file === rule.home.file && section === rule.home.section) { homeFound = true; return; }
      findings.push(`${file}:${i + 1}: ${rule.name}`);
    });
  }
  if (rule.home && !homeFound) findings.push(`${rule.home.file}: no "${rule.home.section}" section naming it: ${rule.name}`);
}

for (const f of findings) console.log(f);
console.log(`Docs rules: ${findings.length} finding(s) in ${docs.length} .md files.`);
process.exit(findings.length ? 1 : 0);
