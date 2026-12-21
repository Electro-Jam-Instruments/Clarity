// scripts/private-guard.mjs
//
// THE PRIVATE-DETAILS GUARD. Fails if text going public carries private
// details: the network map (real machine names, real private and Tailscale
// addresses, tailnet names), account names, user paths, secrets and keys,
// personal email addresses, and the owner's own private words.
//
// This script holds no values of its own repo, so it could be copied to
// another repo unchanged. The repo's values are in the settings file beside
// it, private-guard.config.json. File paths there are relative to that file.
//   words_env             the variable that names the private-words file
//   git_config_key        the git setting that asks for patterns only
//   allow_file            the reviewed false positives
//   machines_everywhere   machine names any file may use
//   machines_in_tests     more machine names that test files may use
//   machine_placeholders  words that stand for "a machine name here": http://name:port
//   user_placeholders     user names in paths that are placeholders
//   test_file             a pattern for the paths of test files
//   own_folder            a pattern for the owner's own folder layout, and its label
//   machine_fields        the fields that hold a machine name
//   example_names         the file of approved example names, and for each of
//                         its lists the fields it covers and how names match
//
// MACHINE NAMES are checked against an ALLOWED set. Where text names a machine
// - a URL host (http://NAME:3001, NAME.local, NAME.example.ts.net) or a
// machine field - only these pass: machines_everywhere, in test files
// machines_in_tests too, and always localhost, 127.x addresses, ::1, dotted
// domains and the placeholders. Any other name there is 'machine name'. A
// field whose name ends in id may add a suffix to an allowed name
// (home-server-dev-ab2c).
//
// EXAMPLE NAMES: where text names something in one of the example_names
// fields, only a name on that list passes. Matching is "words" (each part
// between colons, any case), "program" (a command's first word without
// folder or extension: C:\\bin\\grok.exe is grok) or "squashed" (the part after
// the last colon, without case, spaces or dashes: "Photo Sorter" is
// photosorter). Any other name there is 'example name'.
//
// Everything else is caught by PATTERN. Allowed by pattern: addresses
// 192.168.1.x and 100.64.0.x, example.ts.net, example.com/.org/.net, noreply
// addresses, user names starting "your" or "example", made-up secrets.
//
// PRIVATE WORDS come from a file OUTSIDE the repo, named by the words_env
// variable: one word or phrase per line, blank lines and # lines ignored.
// They match in any case. A word of 5 or more characters matches anywhere,
// even inside a longer word. A shorter one matches only as a whole word.
// Without the variable the guard FAILS, unless patterns only was asked for:
// with --patterns-only, or once per clone with git config <git_config_key>
// patterns-only. A set variable whose file is missing, unreadable or empty
// fails too.
//
// A real false positive goes in the allow file: the file, optionally the exact
// matched text, and why. An entry without text covers pattern findings only,
// never a private word.
//
//   node scripts/private-guard.mjs                 lists findings in the working tree, exits 0
//   node scripts/private-guard.mjs --check         the same, exits 1 if any (npm run guard:private)
//   node scripts/private-guard.mjs --check --staged   checks what is staged for commit
//   node scripts/private-guard.mjs --text [file]   checks a file, or stdin, exits 1 if any (npm run guard:text)
//   add --patterns-only to run without private words when words_env is not set
//
// Findings print masked, so a log never repeats what it found.

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---- the settings -----------------------------------------------------------

/** A pattern for "field: 'value'", capturing the field and the quoted value. Pure. */
const fieldRe = (fields) => new RegExp(`(?<![A-Za-z0-9_])["']?(${fields.join('|')})["']?\\s*[:=]\\s*[\\[{]?\\s*(["'\`])([^"'\`$\\r\\n]*)\\2`, 'gi');

/** The settings file, ready to use. */
export function loadConfig(file = path.join(HERE, 'private-guard.config.json')) {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    const dir = path.dirname(file);
    return {
        wordsEnv: c.words_env,
        gitKey: c.git_config_key,
        allowFile: path.resolve(dir, c.allow_file),
        machines: c.machines_everywhere,
        testMachines: [...c.machines_everywhere, ...c.machines_in_tests],
        machinePlaceholders: c.machine_placeholders,
        userPlaceholders: new Set(c.user_placeholders),
        testFile: new RegExp(c.test_file),
        ownFolder: new RegExp(c.own_folder.pattern, 'gi'),
        ownFolderLabel: c.own_folder.label,
        machineField: fieldRe(c.machine_fields),
        exampleNamesFile: path.resolve(dir, c.example_names.file),
        exampleLists: c.example_names.lists,
    };
}

const CONFIG = loadConfig();

// ---- what counts as an example ----------------------------------------------

const isPlaceholderUser = (u, cfg) => cfg.userPlaceholders.has(u) || /^(your|example)/.test(u);
// Made-up secrets: runs of x, or words no real key carries.
const PLACEHOLDER_SECRET = /x{6,}|test|fake|dummy|example|placeholder|your|changeme/i;
const EXAMPLE_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const NOREPLY_EMAIL = /^(no-?reply|noreply\+.*|your)@|@users\.noreply\.github\.com$|^git@github\.com$/i;

/** True for a file the tests own, by the settings' test_file pattern. Pure. */
export const isTestFile = (file, cfg = CONFIG) => cfg.testFile.test(file);

// ---- the patterns -----------------------------------------------------------

const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\d|\.\d)/g;

/** 'private address' / 'Tailscale address' for a real-looking private IPv4, else null. Pure. */
export function classifyIp(a, b, c, d) {
    if ([a, b, c, d].some((n) => n > 255)) return null;
    if (d === 0 || d === 255) return null;                       // range bounds in code, not hosts
    if (a === 192 && b === 168) return c === 1 ? null : 'private address';
    if (a === 10) return 'private address';
    if (a === 172 && b >= 16 && b <= 31) return 'private address';
    if (a === 100 && b >= 64 && b <= 127) return b === 64 && c === 0 ? null : 'Tailscale address';
    return null;
}

const SECRETS = [
    /\bsk-[A-Za-z0-9_-]{20,}/g,                                      // Anthropic, OpenAI
    /\bxai-[A-Za-z0-9]{20,}/g,
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g,                    // GitHub tokens
    /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,                               // Slack
    /\bAKIA[0-9A-Z]{16}\b/g,                                         // AWS
    /\bAIza[0-9A-Za-z_-]{35}/g,                                      // Google
    /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g,
    /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
];
// NAME_TOKEN=value, as in a .env file or a set/export line.
const ENV_SECRET = /^\s*(?:export\s+|set\s+"?|\$env:)?[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*\s*=\s*["']?([A-Za-z0-9+/_=.-]{16,})/;

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const TAILNET = /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\b/g;
const WIN_USER_PATH = /\b[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)([^\\/:*?"'`<>|\r\n%$]+?)(?=\\|\/|["'`\s,;)\]]|$)/gi;
const NIX_USER_PATH = /(?<![\w.])\/(?:home|Users)\/([A-Za-z][A-Za-z0-9._-]*)/g;
const ONEDRIVE_ORG = /\bOneDrive - [A-Za-z0-9][^\\/\r\n"'`]*/g;
const RUN_AS = /(?:\/user:|-User(?:Name)?\s+["']?)([A-Za-z0-9._-]+\\[A-Za-z0-9._$-]+)/gi;

// A URL host that names a machine: one label, or a label before .local/.lan/.ts.net.
const URL_MACHINE = /\b(?:https?|wss?):\/\/([A-Za-z][A-Za-z0-9_-]*)(?:\.(?:local|lan|home|[A-Za-z0-9-]+\.ts\.net))?(?=[:/?#"'`\s)\]},;<>]|\.?$|\.\s)/g;

/** True when a value in a machine-name position is an allowed name. Pure. */
export function isAllowedMachine(value, { test = false, field = '', cfg = CONFIG } = {}) {
    const v = value.trim().toLowerCase().replace(/:\d+$/, '');
    if (v === '' || v === 'localhost' || /^127\.\d+\.\d+\.\d+$/.test(v) || /^\[?::1\]?$/.test(v) || /^[\d.]+$/.test(v) || v.startsWith('[')) return true;
    const label = /\.(local|lan|home|[a-z0-9-]+\.ts\.net)$/.test(v) ? v.split('.')[0] : v;
    if (label.includes('.')) return true;                         // a real domain, not a machine
    const names = test ? cfg.testMachines : cfg.machines;
    if (names.includes(label) || cfg.machinePlaceholders.includes(label)) return true;
    return /id$/i.test(field) && names.some((n) => label.startsWith(`${n}-`));
}

// ---- example names ----------------------------------------------------------

export const squashedKey = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
export const programKey = (v) => v.trim().split(/\s+/)[0].split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
const KEYS = { words: (v) => v.toLowerCase(), program: programKey, squashed: squashedKey };

/** The approved example names: one { re, match, approved } per list in the settings. */
export function loadExampleNames(cfg = CONFIG) {
    const n = JSON.parse(fs.readFileSync(cfg.exampleNamesFile, 'utf8'));
    return Object.entries(cfg.exampleLists).map(([list, { match, fields }]) => ({ re: fieldRe(fields), match, approved: new Set(n[list].map(KEYS[match])) }));
}

/** True when a value in an example-name position is approved (or empty, or a template). Pure. */
export function isApprovedName(match, value, approved) {
    const v = value.trim();
    if (v === '' || /[<>{}]/.test(v) || !/^[A-Za-z]/.test(v)) return true;   // empty, a placeholder such as <name>, or not a name (^1.0.0)
    if (match === 'words') return v.split(':').every((part) => approved.has(KEYS.words(part)));
    if (match === 'program') return approved.has(programKey(v));
    return approved.has(squashedKey(v.split(':').pop()));
}

// ---- private words ----------------------------------------------------------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The words in a private-words file's text: no blanks, no # lines. Pure. */
export const parseWords = (text) => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

const gitSetting = (root, key) => {
    try { return execFileSync('git', ['config', '--get', key], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; }
};

/** The private words and a line saying where they came from. Throws, in one plain line, when they are needed and missing. */
export function privateWords({ patternsOnly = false, env = process.env, root = process.cwd(), cfg = CONFIG } = {}) {
    const file = env[cfg.wordsEnv];
    if (!file) {
        if (patternsOnly || gitSetting(root, cfg.gitKey) === 'patterns-only') return { words: [], source: 'patterns only (asked for)' };
        throw new Error(`${cfg.wordsEnv} is not set, so private words cannot be checked. Set it to your private-words file, or ask for patterns only: add --patterns-only, or run "git config ${cfg.gitKey} patterns-only" once in this clone.`);
    }
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw new Error(`${cfg.wordsEnv} is set, but the file it names cannot be read (${e.code || e.message}).`); }
    const words = parseWords(text);
    if (!words.length) throw new Error(`${cfg.wordsEnv} is set, but the file it names has no words in it.`);
    return { words, source: `${words.length} private words from ${cfg.wordsEnv}` };
}

// ---- scanning ---------------------------------------------------------------

/** Every finding in one text, as { line, category, match }. test: the text is a test file's. Pure. */
export function scanText(text, words = [], { test = false, names = null, cfg = CONFIG } = {}) {
    // 5 or more characters: anywhere. Shorter: whole words only.
    const wordRes = words.map((w) => new RegExp(w.length >= 5 ? escapeRe(w) : `(?<![A-Za-z0-9])${escapeRe(w)}(?![A-Za-z0-9])`, 'gi'));
    const out = [];
    text.split(/\r?\n/).forEach((line, i) => {
        const add = (category, match) => out.push({ line: i + 1, category, match });
        for (const m of line.matchAll(IPV4)) {
            const c = classifyIp(+m[1], +m[2], +m[3], +m[4]);
            if (c) add(c, m[0]);
        }
        for (const m of line.matchAll(TAILNET)) if (!/(^|\.)example\.ts\.net$/i.test(m[0])) add('tailnet name', m[0]);
        for (const re of [WIN_USER_PATH, NIX_USER_PATH]) {
            for (const m of line.matchAll(re)) if (!isPlaceholderUser(m[1].trim().toLowerCase(), cfg)) add('user path', m[0]);
        }
        for (const m of line.matchAll(ONEDRIVE_ORG)) add('user path', m[0]);
        for (const m of line.matchAll(cfg.ownFolder)) add(cfg.ownFolderLabel, m[0]);
        for (const m of line.matchAll(RUN_AS)) add('account name', m[1]);
        for (const re of SECRETS) for (const m of line.matchAll(re)) if (!PLACEHOLDER_SECRET.test(m[0])) add('secret or key', m[0]);
        const env = line.match(ENV_SECRET);
        if (env && /[A-Za-z]/.test(env[1]) && /\d/.test(env[1]) && !PLACEHOLDER_SECRET.test(env[1])) add('secret or key', env[1]);
        for (const m of line.matchAll(EMAIL)) {
            const domain = m[0].split('@')[1];
            if (!EXAMPLE_EMAIL_DOMAIN.test(domain) && !NOREPLY_EMAIL.test(m[0])) add('email address', m[0]);
        }
        for (const m of line.matchAll(URL_MACHINE)) if (!isAllowedMachine(m[1], { test, cfg })) add('machine name', m[1]);
        for (const m of line.matchAll(cfg.machineField)) if (!isAllowedMachine(m[3], { test, field: m[1], cfg })) add('machine name', m[3]);
        for (const n of names || []) for (const m of line.matchAll(n.re)) if (!isApprovedName(n.match, m[3], n.approved)) add('example name', m[3]);
        for (const re of wordRes) for (const m of line.matchAll(re)) add('private word', m[0]);
    });
    return out;
}

/** True when an allowlist entry covers this finding. A whole-file entry never covers a private word. Pure. */
export function isAllowed(file, finding, allow) {
    return allow.some((a) => a.file === file && (a.text === undefined ? finding.category !== 'private word' : a.text === finding.match));
}

/** Masks a found value so a log never repeats it. Pure. */
export const mask = (s) => (s.length <= 4 ? '****' : `${s.slice(0, 2)}${'*'.repeat(Math.min(s.length - 2, 8))} (${s.length} chars)`);

/** A file's text: UTF-8, or UTF-16 with a byte-order mark. null for any other file with a NUL byte (binary). Pure. */
export function decode(buf) {
    if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
    if (buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, buf.length - (buf.length % 2))).swap16().toString('utf16le');
    return buf.subarray(0, 8000).includes(0) ? null : buf.toString('utf8');
}

const gitRoot = () => execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();

/**
 * Scans the working tree's files that git tracks or would commit (new files too,
 * so one not yet added is never skipped). staged: scans what is staged for
 * commit instead, as staged.
 */
export function scanRepo({ root = gitRoot(), words = [], cfg = CONFIG, names = loadExampleNames(cfg), allow = JSON.parse(fs.readFileSync(cfg.allowFile, 'utf8')).allow, staged = false } = {}) {
    const git = (...a) => execFileSync('git', a, { cwd: root, maxBuffer: 256 << 20 });
    const list = staged ? git('diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR') : git('ls-files', '-z', '--cached', '--others', '--exclude-standard');
    const files = list.toString('utf8').split('\0').filter(Boolean);
    const findings = [];
    for (const file of files) {
        const full = path.join(root, file);
        if (!staged && !(fs.existsSync(full) && fs.statSync(full).isFile())) continue;
        const text = decode(staged ? git('show', `:${file}`) : fs.readFileSync(full));
        if (text === null) continue;
        for (const f of scanText(text, words, { test: isTestFile(file, cfg), names, cfg })) {
            if (!isAllowed(file, f, allow)) findings.push({ file, ...f });
        }
    }
    return { files: files.length, findings };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    try {
        const root = gitRoot();
        const { words, source } = privateWords({ patternsOnly: args.includes('--patterns-only'), root });
        if (args.includes('--text')) {
            const file = args.find((a) => !a.startsWith('--'));
            const findings = scanText(fs.readFileSync(file ?? 0, 'utf8'), words, { names: loadExampleNames() });
            for (const f of findings) console.log(`${file ?? 'text'}:${f.line}  ${f.category}  ${mask(f.match)}`);
            console.log(`Private-details guard: ${findings.length} finding(s) in the text, ${source}.`);
            process.exit(findings.length ? 1 : 0);
        }
        const staged = args.includes('--staged');
        const { files, findings } = scanRepo({ root, words, staged });
        for (const f of findings) console.log(`${f.file}:${f.line}  ${f.category}  ${mask(f.match)}`);
        console.log(`Private-details guard: ${findings.length} finding(s) in ${files} ${staged ? 'staged ' : ''}files, ${source}.`);
        if (args.includes('--check') && findings.length) process.exit(1);
    } catch (e) {
        console.error(`[ERROR] Private-details guard: ${e.message}`);
        process.exit(1);
    }
}
