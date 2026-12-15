#!/usr/bin/env node
// scripts/decision-gate.mjs
//
// THE DECISION GATE (Brett, 2026-12-11). What Brett hears or sees is his to
// decide, not an agent's. This gate FAILS `npm run verify` (and so CI) when a
// change since the approved baseline touches what is said, what is shown, where
// focus goes, or a default, until Brett has approved that exact change.
//
//   node scripts/decision-gate.mjs                 check against the baseline (verify runs this)
//   node scripts/decision-gate.mjs --since <rev>   list what changed since <rev> instead
//   node scripts/decision-gate.mjs --to <rev>      compare with <rev> instead of the working tree
//   node scripts/decision-gate.mjs --approve <id> --note "<Brett's words>"
//                                                  record Brett's yes; run only AFTER he says yes
//
// Approvals live in docs/decisions/approved.json: `baseline` (a commit; what it
// held counts as approved) and `approved` (one entry per approved change). An
// item's id is a hash of its file, category and changed lines (not its line
// number), so it stays approved while the change stays the same. Approvals for
// changes that are no longer there are ignored.
//
// What counts (test files, comments and whitespace-only changes never do):
//   what is said     scripts/speech-goldens/** (any change), the speech test's
//                    rules (scripts/compare-announcements.mjs), the reading code
//                    (frontend/src/reading/**, services/liveRegion.js,
//                    shared/utils/stripMarkdownForSpeech.js, streamingPhraseBreaker.js);
//                    in frontend/src and shared, lines calling announce,
//                    announceToScreenReader, announceToLiveRegion,
//                    announceAfterDialogs, announcer, handleMessageAnnounce,
//                    speak or say*(), and aria-live / role="alert|status|log";
//                    in clarity-server/lib, tellPages(), say() and say*()
//   the wording      string literals in the word files: frontend/src/**/*Words*
//                    and *Notice*, shared/config/*Words*, clarity-server/lib/startup.js,
//                    and on or inside a const/function named *_WORDS, *Words,
//                    *Message(s), *Notice or *Text
//   what is shown    in .jsx: JSX text and aria-label, aria-description,
//                    aria-roledescription, aria-valuetext, title, placeholder,
//                    label, alt, hint, validationMessage props; in frontend/src
//                    label/title/placeholder/hint/description keys with words;
//                    installer, updater, service setup and start-servers output
//                    (Write-Host, Say, Write-Detail, Write-Error, Write-Warning,
//                    Write-NotFinished, Write-Log, Read-Host with words; echo)
//   where focus goes in frontend/src: .focus(, focusXxx(, autoFocus, tabIndex,
//                    inertTrapFocus, trapFocus, restoreFocus, returnFocus*,
//                    disabledFocusable
//   defaults         inside a DEFAULT_* / DEFAULTS / *Defaults object, a
//                    `default:` / defaultXxx key or prop, DEFAULT_X = ...;
//                    shared/config/messageTypeConfig.js (any code line);
//                    the PowerShell scripts' param() defaults, start-servers DEFAULT_*

import { execFileSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const CATEGORIES = {
    said: 'what is said',
    words: 'the wording',
    shown: 'what is shown',
    focus: 'where focus goes',
    defaults: 'defaults'
};

export const APPROVALS = 'docs/decisions/approved.json';

const PATHSPECS = ['scripts/speech-goldens', 'scripts/compare-announcements.mjs', 'frontend/src', 'shared',
    'clarity-server/lib', 'install.ps1', 'scripts/update-swap.ps1', 'scripts/setup-service.ps1', 'start-servers.bat'];

const GOLDEN = /^scripts\/speech-goldens\//;
const SPEECH_CODE = /^(scripts\/compare-announcements\.mjs|frontend\/src\/reading\/.*|frontend\/src\/services\/liveRegion\.js|shared\/utils\/(stripMarkdownForSpeech|streamingPhraseBreaker)\.js)$/;
const WORD_FILE = /^((frontend\/src\/.*\/)?[^/]*(Words|Notice)[^/]*\.m?jsx?|shared\/config\/[^/]*Words[^/]*\.m?js|clarity-server\/lib\/startup\.js)$/;
const WORD_FILE_FE = /^frontend\/src\/.*(Words|Notice)[^/]*\.m?jsx?$/;
const DEFAULTS_FILE = /^shared\/config\/messageTypeConfig\.js$/;
const FRONT = /^(frontend\/src|shared)\/.*\.(m?js|jsx)$/;
const SERVER = /^clarity-server\/lib\/.*\.m?js$/;
const PS1 = /^(install\.ps1|scripts\/update-swap\.ps1|scripts\/setup-service\.ps1)$/;
const BAT = /^start-servers\.bat$/;

const SAY_FRONT = /\b(announce|announceToScreenReader|announceToLiveRegion|announceAfterDialogs|announcer|handleMessageAnnounce|speak|say[A-Z]\w*)\s*\(|\baria-live\b|\brole\s*=\s*["'{]*\s*["']?(alert|status|log)\b/;
const SAY_SERVER = /\b(tellPages|say|say[A-Z]\w*)\s*\(/;
const FOCUS = /\.focus(\?\.)?\s*\(|\b(focus|returnFocus)[A-Z]\w*\s*\(|\b(autoFocus|tabIndex|inertTrapFocus|trapFocus|restoreFocus|disabledFocusable)\b/;
const SHOWN_PROP = /(^|[\s{(])(aria-label|aria-description|aria-roledescription|aria-valuetext|title|placeholder|label|alt|hint|validationMessage)\s*=/;
const SHOWN_KEY = /\b(label|title|placeholder|ariaLabel|hint|description)\s*:\s*(['"`])/;
const DEFAULT_LINE = /\b(DEFAULT_[A-Z0-9_]+|DEFAULTS)\s*=(?!=)|\bdefault\s*:|\bdefault[A-Z]\w*\s*(:|=(?!=))\s*(['"`\d{[-]|true\b|false\b|null\b)/;
const DEFAULTS_OPEN = /\b(DEFAULTS?|DEFAULT_[A-Z0-9_]+|\w*Defaults)\s*[=:]\s*(Object\.freeze\(\s*)?[{[]/;
const WORD_DECL = /\b(const|let|var|function)\s+\w*(WORDS|NOTICE|MESSAGES?|Words|Notice|Message|Text)\s*[=(]/;
const PS_SHOWN = /\b(Write-Host|Say|Write-Detail|Write-Error|Write-Warning|Write-NotFinished|Write-Log|Read-Host)\b/;
const PS_SELFTEST = /^\s*function\s+\S*SelfTest\b/i;
const PS_PARAM_DEFAULT = /^\s*(\[[^\]]+\]\s*)+\$\w+\s*=\s*\S/;

const LITERAL = /(['"`])((?:\\.|(?!\1).)*)\1/g;

/** Does this string read as words a person sees or hears ("Cancel", "it answered.", "needs to rejoin")? */
export function looksLikeWords(s) {
    const t = String(s).replace(/\$\{[^}]*\}/g, 'x').replace(/%\w+%/g, 'x').trim();
    return /[A-Za-z]{2}/.test(t) && (/\s/.test(t) || /^[A-Z]/.test(t) || /[.!?:]$/.test(t));
}

const literals = (code) => [...code.matchAll(LITERAL)].map((m) => m[2]);
const hasWords = (code) => literals(code).some(looksLikeWords);

/** Remove a trailing comment that starts outside quotes. */
function cutTrailing(line, marker) {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
        if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
        if (line.startsWith(marker, i) && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    }
    return line;
}

/** The code on a line, without comments. '' for a comment-only line. */
export function codeOf(file, line) {
    const t = line.trim();
    if (GOLDEN.test(file)) return t;
    if (PS1.test(file)) return t.startsWith('#') || t.startsWith('<#') ? '' : cutTrailing(t, '#').trim();
    if (BAT.test(file)) return /^(rem\b|::)/i.test(t) ? '' : t;
    if (/^(\/\/|\/\*|\*|\{\s*\/\*)/.test(t)) return '';
    return cutTrailing(t.replace(/\/\*.*?\*\//g, ''), '//').trim();
}

const norm = (s) => s.replace(/\s+/g, '');

/** Is line `idx` inside a block whose opening line matches `opener`? */
function inBlock(lines, idx, opener) {
    let need = 0;
    for (let j = idx - 1; j >= 0; j--) {
        const s = lines[j].replace(LITERAL, '""');
        need += (s.match(/[}\])]/g) || []).length - (s.match(/[{[(]/g) || []).length;
        if (need < 0) {
            if (opener.test(lines[j])) return true;
            need = 0;
        }
    }
    return false;
}

/** The first line of a PowerShell file's code after its param() block: functions start here. */
const firstFunction = (lines) => {
    const i = lines.findIndex((l) => /^\s*function\s/i.test(l));
    return i < 0 ? lines.length : i;
};

/** Which category a changed line falls in, or null. `lines` is its side of the file, `idx` its index there. */
export function classify(file, code, lines, idx) {
    if (!code) return null;
    if (GOLDEN.test(file) || SPEECH_CODE.test(file)) return 'said';
    if (FRONT.test(file)) {
        if (/^(import|exports+{[^}]*}s+from)/.test(code)) return null;
        if (FOCUS.test(code)) return 'focus';
        if (SAY_FRONT.test(code)) return 'said';
        if (hasWords(code) && (WORD_FILE.test(file) || WORD_DECL.test(code) || inBlock(lines, idx, WORD_DECL))) return 'words';
        if (DEFAULTS_FILE.test(file) || DEFAULT_LINE.test(code) || inBlock(lines, idx, DEFAULTS_OPEN)) return 'defaults';
        if (SHOWN_KEY.test(code) && hasWords(code)) return 'shown';
        if (file.endsWith('.jsx') && jsxShows(code)) return 'shown';
        return null;
    }
    if (SERVER.test(file)) {
        if (SAY_SERVER.test(code)) return 'said';
        if (hasWords(code) && (WORD_FILE.test(file) || WORD_DECL.test(code) || inBlock(lines, idx, WORD_DECL))) return 'words';
        if (DEFAULT_LINE.test(code) || inBlock(lines, idx, DEFAULTS_OPEN)) return 'defaults';
        return null;
    }
    if (PS1.test(file)) {
        if (inBlock(lines, idx, PS_SELFTEST)) return null;
        if (idx < firstFunction(lines) && PS_PARAM_DEFAULT.test(code)) return 'defaults';
        if (PS_SHOWN.test(code) && hasWords(code)) return 'shown';
        return null;
    }
    if (BAT.test(file)) {
        if (/^set\s+"?DEFAULT_\w+=/i.test(code)) return 'defaults';
        if (/^@?echo\s+(?!(off|on)\b)[^.]/i.test(code) && /[A-Za-z]{2}/.test(code.replace(/^@?echo/i, ''))) return 'shown';
    }
    return null;
}

/** JSX text or a label-like prop on a .jsx line. */
function jsxShows(code) {
    if (SHOWN_PROP.test(code)) return true;
    for (const m of code.matchAll(/>\s*([A-Za-z][^<>{}()=;&|]*?)\s*</g)) if (looksLikeWords(m[1])) return true;
    for (const m of code.matchAll(/(.)?\{\s*(['"`])((?:\\.|(?!\2).)*)\2\s*\}/g)) if (m[1] !== '=' && looksLikeWords(m[3])) return true;
    const bare = code.replace(/\{[^{}]*\}/g, 'x');
    return /^[A-Z][^=(){};<>`'",]*\s[^=(){};<>`'"]*$/.test(bare) && looksLikeWords(bare);
}

export const isTestPath = (file) => /(^|\/)(tests?|__tests__)\//.test(file) || /\.(test|spec|selftest)\.[cm]?[jt]sx?$/.test(file);

function git(repo, args) {
    return execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function show(repo, rev, file) {
    try { return git(repo, ['show', `${rev}:${file}`]).split(/\r?\n/); } catch { return []; }
}

/** Parse `git diff -U0` into per-file changed lines: { file, hunk, sign, text, no }. */
function parseDiff(out) {
    const changes = [];
    let file = null, oldNo = 0, newNo = 0, hunk = 0, header = false;
    for (const raw of out.split('\n')) {
        const line = raw.replace(/\r$/, '');
        if (line.startsWith('diff --git ')) { file = null; header = true; continue; }
        if (header && line.startsWith('+++ ')) { file = line === '+++ /dev/null' ? file : line.slice(6); continue; }
        if (header && line.startsWith('--- ')) { if (line !== '--- /dev/null') file = line.slice(6); continue; }
        const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (h) { oldNo = +h[1]; newNo = +h[2]; hunk++; header = false; continue; }
        if (!file) continue;
        if (line.startsWith('-')) changes.push({ file, hunk, sign: '-', text: line.slice(1), no: oldNo++ });
        else if (line.startsWith('+')) changes.push({ file, hunk, sign: '+', text: line.slice(1), no: newNo++ });
    }
    return changes;
}

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

/**
 * Every change since `base` (to `to`, or the working tree) that touches what
 * Brett hears or sees: [{ id, category, file, line, was: [], now: [] }].
 */
export function findItems({ repo, base, to = null }) {
    const range = to ? [base, to] : [base];
    let changes = parseDiff(git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', ...range, '--', ...PATHSPECS]));
    if (!to) {
        const untracked = git(repo, ['ls-files', '--others', '--exclude-standard', '--', ...PATHSPECS]).split('\n').filter(Boolean);
        for (const file of untracked) {
            const text = fs.readFileSync(path.join(repo, file), 'utf8').split(/\r?\n/);
            text.forEach((t, i) => changes.push({ file, hunk: `new-${file}`, sign: '+', text: t, no: i + 1 }));
        }
    }
    changes = changes.filter((c) => !isTestPath(c.file));

    const sides = new Map();
    const sideOf = (file, sign) => {
        const key = `${sign}${file}`;
        if (!sides.has(key)) {
            sides.set(key, sign === '-' ? show(repo, base, file)
                : to ? show(repo, to, file)
                    : (fs.existsSync(path.join(repo, file)) ? fs.readFileSync(path.join(repo, file), 'utf8').split(/\r?\n/) : []));
        }
        return sides.get(key);
    };

    // Classify each changed line; a line removed and added with the same code
    // (moved, or only its spacing changed) cancels out.
    const hits = [];
    for (const c of changes) {
        const code = codeOf(c.file, c.text);
        const category = classify(c.file, code, sideOf(c.file, c.sign), c.no - 1);
        if (category) hits.push({ ...c, code, category, key: norm(code) });
    }
    const pending = new Map();
    for (const h of hits) {
        const k = `${h.file}\0${h.category}\0${h.key}`;
        const list = pending.get(k) || pending.set(k, []).get(k);
        const other = list.findIndex((o) => o.sign !== h.sign);
        if (other >= 0) { list[other].cancelled = true; h.cancelled = true; list.splice(other, 1); } else list.push(h);
    }

    // One item per hunk and category; a golden file is one item.
    const groups = new Map();
    for (const h of hits.filter((x) => !x.cancelled)) {
        const g = GOLDEN.test(h.file) ? `${h.file}\0golden` : `${h.file}\0${h.hunk}\0${h.category}`;
        const list = groups.get(g) || groups.set(g, []).get(g);
        list.push(h);
    }
    const items = [];
    for (const list of groups.values()) {
        const { file, category } = list[0];
        const id = hash([file, category, ...list.map((h) => `${h.sign}${h.key}`)].join('\n'));
        const firstNew = list.find((h) => h.sign === '+');
        items.push({
            id, category, file,
            line: (firstNew || list[0]).no,
            was: list.filter((h) => h.sign === '-').map((h) => h.code),
            now: list.filter((h) => h.sign === '+').map((h) => h.code)
        });
    }
    return items;
}

export function readApprovals(repo) {
    const p = path.join(repo, APPROVALS);
    if (!fs.existsSync(p)) return { baseline: null, approved: [] };
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { baseline: data.baseline || null, approved: Array.isArray(data.approved) ? data.approved : [] };
}

const clip = (s, n = 100) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

export function describe(item) {
    const now = item.now.length ? `now "${clip(item.now[0])}"${item.now.length > 1 ? ` and ${item.now.length - 1} more lines` : ''}` : 'removed';
    const was = item.was.length ? `, was "${clip(item.was[0])}"` : '';
    return `${item.file} line ${item.line}: ${now}${was}`;
}

function report(items, heading) {
    console.log(`${heading}: ${items.length} change${items.length === 1 ? '' : 's'}.`);
    for (const [cat, label] of Object.entries(CATEGORIES)) {
        const these = items.filter((i) => i.category === cat);
        if (!these.length) continue;
        console.log(`${these.length} in ${label}:`);
        for (const i of these.slice(0, 40)) console.log(`  ${i.id}, ${describe(i)}`);
        if (these.length > 40) console.log(`  and ${these.length - 40} more.`);
    }
}

function arg(argv, name) {
    const i = argv.indexOf(name);
    return i < 0 ? undefined : (argv[i + 1] ?? '');
}

export function main(argv = process.argv.slice(2)) {
    const repo = path.resolve(arg(argv, '--repo') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
    const approvals = readApprovals(repo);
    const since = arg(argv, '--since');
    const to = arg(argv, '--to') || null;
    const base = since || approvals.baseline;
    if (!base) {
        console.log(`[decision-gate] No baseline in ${APPROVALS}.`);
        return 1;
    }
    try { git(repo, ['cat-file', '-e', `${base}^{commit}`]); } catch {
        console.log(`[decision-gate] The baseline ${base} is not in this checkout's history. A shallow clone needs the full history (fetch-depth 0).`);
        return 1;
    }
    const items = findItems({ repo, base, to });
    const approvedIds = new Set(approvals.approved.map((a) => a.id));

    const approveId = arg(argv, '--approve');
    if (approveId !== undefined) {
        const note = (arg(argv, '--note') || '').trim();
        if (!note || note.startsWith('--')) {
            console.log('[decision-gate] Refused: --approve needs --note "<Brett\'s words>". Only Brett approves a change to what he hears or sees.');
            return 2;
        }
        const item = items.find((i) => i.id === approveId);
        if (!item) {
            console.log(`[decision-gate] Refused: no change with id ${approveId} is waiting for a decision.`);
            return 2;
        }
        if (approvedIds.has(item.id)) { console.log(`[decision-gate] ${item.id} is already approved.`); return 0; }
        const file = path.join(repo, APPROVALS);
        const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { baseline: approvals.baseline, approved: [] };
        data.approved = [...(data.approved || []), {
            id: item.id, file: item.file, summary: `${CATEGORIES[item.category]}: ${describe(item)}`,
            approved_by: 'Brett', date: new Date().toISOString().slice(0, 10), note
        }];
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
        console.log(`[decision-gate] Approved ${item.id}: ${describe(item)}`);
        return 0;
    }

    const open = items.filter((i) => !approvedIds.has(i.id));
    if (since) {
        report(open, `Changes since ${since} to what Brett hears or sees`);
        return open.length ? 1 : 0;
    }
    if (!open.length) {
        console.log(`[decision-gate] PASS: nothing Brett hears or sees changed without his approval (${items.length - open.length} approved).`);
        return 0;
    }
    report(open, "Needs Brett's decision");
    console.log('After Brett says yes to one, record it with his words:');
    console.log('  node scripts/decision-gate.mjs --approve <id> --note "<Brett\'s words>"');
    return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exit(main());
}
