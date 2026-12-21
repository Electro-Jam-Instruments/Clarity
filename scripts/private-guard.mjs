// scripts/private-guard.mjs
//
// THE SENSITIVE-LIST GUARD. Fails if a file git tracks, or would commit, carries private
// details: the network map (real machine names, real private and Tailscale
// addresses, tailnet names), account names, user paths, secrets and keys, and
// personal email addresses.
//
// This file ships in the public repo, so it holds NO real private names.
//
// Machine names are checked against an ALLOWED set. Where text names a machine
// - a URL host (http://NAME:3001, NAME.local, NAME.example.ts.net) or a
// server_name / server_id / host / hostname / machine field - only these pass:
//   everywhere          DOCS_MACHINES (home-server, workstation, laptop)
//   in test files only  those plus TEST_MACHINES
//   always              localhost, 127.x addresses, ::1, dotted domains, and
//                       the placeholders name, host and ip
// Any other name there is flagged as 'machine name'. A server_id may add a
// suffix to an allowed name (home-server-dev-ab2c).
//
// The maintainer's own folder layout - the drive C folder named dev, any case,
// either slash - is flagged as 'own folder' in every tracked file (Brett,
// 2026-12-06): Clarity's examples use C:\Clarity, C:\Clarity\current,
// C:\Clarity\versions\<v>, C:\Clarity\Projects or <root>.
//
// Everything else is caught by PATTERN. Allowed by pattern: addresses
// 192.168.1.x and 100.64.0.x, example.ts.net, example.com/.org/.net, noreply
// addresses.
//
// Example names are checked against APPROVED lists too, in
// scripts/example-names.json (made-up names only, so it is safe to publish).
// Where text names a Copilot agent (an agent field), a launch command (a
// command field, or the first item of a command list) or a project (a
// project_id / projectId / serverProjectId / project / project_name /
// projectName / sessionName field, or the project part of
// "machine:project"), only an approved name passes. Project names match
// without case, spaces or dashes: "Photo Sorter" is photosorter. Any other
// name there is flagged as 'example name'. A new name means a new entry in
// that file, which is a decision for Brett: never a real name.
//
// As an extra check, exact private words come from a file OUTSIDE the repo:
//
//   CLARITY_PRIVATE_WORDS_FILE=C:\somewhere\private-words.txt
//     One word or phrase per line (machine names, account names, the tailnet
//     name, project names, people's names). Blank lines and lines starting
//     with # are ignored. Matched case-insensitively, as whole words, in any
//     text. If the variable is not set, this part is skipped quietly (as in
//     public CI).
//
// A real false positive goes in scripts/private-guard-allow.json: the file,
// optionally the exact matched text, and why. Keep it short and explicit. An
// entry without text covers pattern findings only, never a private word.
//
//   node scripts/private-guard.mjs            lists findings, exits 0
//   node scripts/private-guard.mjs --check    lists findings, exits 1 if any
//   npm run guard:private                     the same as --check
//
// Findings print masked, so a CI log never repeats what it found.

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const ALLOW_FILE = path.join(HERE, 'private-guard-allow.json');

// ---- what counts as an example ------------------------------------------

// Placeholder user names in paths (plus anything starting "your" or "example").
const PLACEHOLDER_USERS = new Set([
    'public', 'default', 'default user', 'all users', 'you', 'user', 'username', 'name', 'me', 'someone',
    'runneradmin', 'foo', 'bar', 'test', 'app', 'src', 'scratch', 's',
]);
const isPlaceholderUser = (u) => PLACEHOLDER_USERS.has(u) || /^(your|example)/.test(u);
// Made-up secrets: runs of x, or words no real key carries.
const PLACEHOLDER_SECRET = /x{6,}|test|fake|dummy|example|placeholder|your|changeme/i;
const EXAMPLE_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const NOREPLY_EMAIL = /^(no-?reply|noreply\+.*|your)@|@users\.noreply\.github\.com$|^git@github\.com$/i;

// The machines the docs, README, installer and app text use as examples.
export const DOCS_MACHINES = ['home-server', 'workstation', 'laptop'];
// The extra machines tests may use when they need more than those three.
export const TEST_MACHINES = ['office-server', 'server-4', 'server-5', 'server-6', 'server-7', 'server-8'];
// Words that stand for "a machine name here" in help text: http://name:port.
const PLACEHOLDER_MACHINES = ['name', 'host', 'ip'];

/** True for a file the tests own: a tests folder, *.test.*, *.spec.*, a self-test, or a test script. Pure. */
export const isTestFile = (file) => /(^|\/)(tests?|__tests__|e2e)\//.test(file) || /\.(test|spec)\.|selftest|testbed|devtest|browser-suite|flood-check/.test(path.basename(file));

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
// C, a colon, slashes, dev, and then not more of a name (C:\devices is not it).
const OWN_FOLDER = /(?<![A-Za-z0-9])c:(?:\\|\/)+dev(?![A-Za-z0-9_.-])/gi;
const RUN_AS = /(?:\/user:|-User(?:Name)?\s+["']?)([A-Za-z0-9._-]+\\[A-Za-z0-9._$-]+)/gi;

// A URL host that names a machine: one label, or a label before .local/.lan/.ts.net.
const URL_MACHINE = /\b(?:https?|wss?):\/\/([A-Za-z][A-Za-z0-9_-]*)(?:\.(?:local|lan|home|[A-Za-z0-9-]+\.ts\.net))?(?=[:/?#"'`\s)\]},;<>]|\.?$|\.\s)/g;
// A field that holds a machine name: server_name: 'laptop', "host": "laptop:3001".
const FIELD_MACHINE = /(?<![A-Za-z0-9_])["']?(server_?name|server_?id|host|hostname|machine(?:_?name)?|computer_?name)["']?\s*[:=]\s*(["'`])([^"'`$\r\n]*)\2/gi;

/** True when a value in a machine-name position is an allowed name. Pure. */
export function isAllowedMachine(value, { test = false, field = '' } = {}) {
    const v = value.trim().toLowerCase().replace(/:\d+$/, '');
    if (v === '' || v === 'localhost' || /^127\.\d+\.\d+\.\d+$/.test(v) || /^\[?::1\]?$/.test(v) || /^[\d.]+$/.test(v) || v.startsWith('[')) return true;
    const label = /\.(local|lan|home|[a-z0-9-]+\.ts\.net)$/.test(v) ? v.split('.')[0] : v;
    if (label.includes('.')) return true;                         // a real domain, not a machine
    const names = test ? [...DOCS_MACHINES, ...TEST_MACHINES] : DOCS_MACHINES;
    if (names.includes(label) || PLACEHOLDER_MACHINES.includes(label)) return true;
    return /id$/i.test(field) && names.some((n) => label.startsWith(`${n}-`));
}

// Fields that hold an example name. Each captures the field and the quoted value.
export const AGENT_FIELD = /(?<![A-Za-z0-9_])["']?(agent)["']?\s*[:=]\s*(["'`])([^"'`$\r\n]*)\2/gi;
export const COMMAND_FIELD = /(?<![A-Za-z0-9_])["']?(command)["']?\s*[:=]\s*\[?\s*(["'`])([^"'`$\r\n]*)\2/gi;
export const PROJECT_FIELD = /(?<![A-Za-z0-9_])["']?(project_?id|projectId|serverProjectId|project|project_?name|projectName|sessionName)["']?\s*[:=]\s*\{?\s*(["'`])([^"'`$\r\n]*)\2/gi;

const NAMES_FILE = path.join(HERE, 'example-names.json');
export const projectKey = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
// A command's program: its first word, without folder or extension (C:\\bin\\grok.exe is grok).
export const commandKey = (v) => v.trim().split(/\s+/)[0].split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');

/** The approved example names: { agents, commands, projects } as Sets of keys. */
export function loadExampleNames(file = NAMES_FILE) {
    const n = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
        agents: new Set(n.agents.map((a) => a.toLowerCase())),
        commands: new Set(n.commands.map(commandKey)),
        projects: new Set(n.projects.map(projectKey)),
    };
}

/** True when a value in an example-name position is approved (or empty, or a template). Pure. */
export function isApprovedName(kind, value, names) {
    const v = value.trim();
    if (v === '' || /[<>{}]/.test(v) || !/^[A-Za-z]/.test(v)) return true;   // empty, a placeholder such as <name>, or not a name (^1.0.0)
    if (kind === 'agent') return v.split(':').every((part) => names.agents.has(part.toLowerCase()));
    if (kind === 'command') return names.commands.has(commandKey(v));
    return names.projects.has(projectKey(v.split(':').pop()));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Words from the private-words file, or [] if none is configured. */
export function loadPrivateWords(file = process.env.CLARITY_PRIVATE_WORDS_FILE) {
    if (!file) return [];
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

/** Every finding in one text, as { line, category, match }. test: the text is a test file's. Pure. */
export function scanText(text, words = [], { test = false, names = null } = {}) {
    const wordRes = words.map((w) => new RegExp(`(?<![A-Za-z0-9])${escapeRe(w)}(?![A-Za-z0-9])`, 'gi'));
    const out = [];
    text.split(/\r?\n/).forEach((line, i) => {
        const add = (category, match) => out.push({ line: i + 1, category, match });
        for (const m of line.matchAll(IPV4)) {
            const c = classifyIp(+m[1], +m[2], +m[3], +m[4]);
            if (c) add(c, m[0]);
        }
        for (const m of line.matchAll(TAILNET)) if (!/(^|\.)example\.ts\.net$/i.test(m[0])) add('tailnet name', m[0]);
        for (const re of [WIN_USER_PATH, NIX_USER_PATH]) {
            for (const m of line.matchAll(re)) if (!isPlaceholderUser(m[1].trim().toLowerCase())) add('user path', m[0]);
        }
        for (const m of line.matchAll(ONEDRIVE_ORG)) add('user path', m[0]);
        for (const m of line.matchAll(OWN_FOLDER)) add('own folder', m[0]);
        for (const m of line.matchAll(RUN_AS)) add('account name', m[1]);
        for (const re of SECRETS) for (const m of line.matchAll(re)) if (!PLACEHOLDER_SECRET.test(m[0])) add('secret or key', m[0]);
        const env = line.match(ENV_SECRET);
        if (env && /[A-Za-z]/.test(env[1]) && /\d/.test(env[1]) && !PLACEHOLDER_SECRET.test(env[1])) add('secret or key', env[1]);
        for (const m of line.matchAll(EMAIL)) {
            const domain = m[0].split('@')[1];
            if (!EXAMPLE_EMAIL_DOMAIN.test(domain) && !NOREPLY_EMAIL.test(m[0])) add('email address', m[0]);
        }
        for (const m of line.matchAll(URL_MACHINE)) if (!isAllowedMachine(m[1], { test })) add('machine name', m[1]);
        for (const m of line.matchAll(FIELD_MACHINE)) if (!isAllowedMachine(m[3], { test, field: m[1] })) add('machine name', m[3]);
        if (names) {
            for (const m of line.matchAll(AGENT_FIELD)) if (!isApprovedName('agent', m[3], names)) add('example name', m[3]);
            for (const m of line.matchAll(COMMAND_FIELD)) if (!isApprovedName('command', m[3], names)) add('example name', m[3]);
            for (const m of line.matchAll(PROJECT_FIELD)) if (!isApprovedName('project', m[3], names)) add('example name', m[3]);
        }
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

/** Scans the files under root that git tracks or would commit: new files too, so one not yet added is never skipped. */
export function scanRepo({ root = REPO, words = loadPrivateWords(), names = loadExampleNames(), allow = JSON.parse(fs.readFileSync(ALLOW_FILE, 'utf8')).allow } = {}) {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean);
    const findings = [];
    for (const file of files) {
        const full = path.join(root, file);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
        const buf = fs.readFileSync(full);
        if (buf.subarray(0, 8000).includes(0)) continue;          // binary
        for (const f of scanText(buf.toString('utf8'), words, { test: isTestFile(file), names })) {
            if (!isAllowed(file, f, allow)) findings.push({ file, ...f });
        }
    }
    return { files: files.length, findings, words: words.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const check = process.argv.includes('--check');
    try {
        const { files, findings, words } = scanRepo();
        for (const f of findings) console.log(`${f.file}:${f.line}  ${f.category}  ${mask(f.match)}`);
        const source = words ? `${words} private words from CLARITY_PRIVATE_WORDS_FILE` : 'patterns only (CLARITY_PRIVATE_WORDS_FILE not set)';
        console.log(`Private-details guard: ${findings.length} finding(s) in ${files} files, ${source}.`);
        if (check && findings.length) process.exit(1);
    } catch (e) {
        console.error(`[ERROR] ${e.message}`);
        process.exit(1);
    }
}
