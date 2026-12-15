// clarity-server/lib/projectCreate.js
//
// "CREATE A PROJECT HERE" - the parts of POST /api/projects that reach outside
// the server: which repos it may clone, whether GitHub lets it read one, the
// clone itself, and the per-key limits.
//
// Why each rule exists:
//   - REPOS FROM AN ALLOWLIST OF OWNERS (CLARITY_REPO_OWNERS in .env; unset =
//     no clones at all). Opening a project runs that repo's own agent settings
//     (CLAUDE.md, .claude/settings.json hooks), and sessions skip permission
//     prompts - so cloning a hostile repo and opening it would run its code as
//     the service account.
//   - HTTPS ONLY, git's other transports switched off for the clone, so a
//     crafted address cannot make git read local files or run a command.
//   - THE SERVER'S OWN GITHUB SIGN-IN (GH_TOKEN), passed to git through its
//     environment - never on a command line, never in the request. The caller
//     (another tool calling this server) carries no GitHub token.
//   - A TIME LIMIT on the clone, and a cap on how many projects one key may
//     create per hour, so a stuck retry loop cannot fill a disk.
//   - A RETRY WITH THE SAME request_id returns the first answer instead of
//     failing on "already exists", so a caller can safely retry after a blip.

import { execFile } from 'child_process';

const CLONE_TIMEOUT_MS = 10 * 60 * 1000;
const READ_CHECK_TIMEOUT_MS = 30 * 1000;
const CREATES_PER_KEY_PER_HOUR = 20;
const REQUEST_MEMORY_MS = 60 * 60 * 1000;
const MAX_REMEMBERED_REQUESTS = 200;

const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

/** "owner/name", "https://github.com/owner/name(.git)" -> { owner, name }, or null. */
export function parseRepo(input) {
    if (typeof input !== 'string') return null;
    let s = input.trim();
    const m = /^https:\/\/github\.com\/([^/]+)\/([^/?#]+?)(?:\.git)?\/?$/i.exec(s);
    if (m) s = `${m[1]}/${m[2]}`;
    else if (/[:\\]/.test(s) || /^[a-z]+:\/\//i.test(s)) return null;   // any other scheme or path: no
    const parts = s.split('/');
    if (parts.length !== 2) return null;
    const [owner, name] = parts.map(p => p.replace(/\.git$/i, ''));
    if (!NAME_RE.test(owner) || !NAME_RE.test(name) || /^\.+$/.test(owner) || /^\.+$/.test(name)) return null;
    return { owner, name };
}

/** The owners this server may clone from (CLARITY_REPO_OWNERS=owner1,owner2). */
export function allowedOwners() {
    return String(process.env.CLARITY_REPO_OWNERS || '')
        .split(',').map(s => s.trim()).filter(Boolean);
}

export function ownerAllowed(owner) {
    const lower = String(owner).toLowerCase();
    return allowedOwners().some(o => o.toLowerCase() === lower);
}

// git's environment: the server's GitHub token as an HTTP header for github.com
// only (the way actions/checkout does it), no prompts, https only.
function gitEnv() {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '' };
    const token = String(process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
    if (token) {
        env.GIT_CONFIG_COUNT = '1';
        env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
        env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
    }
    return env;
}

const SAFE_TRANSPORTS = ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always'];

let runGit = (args, { timeout }) => new Promise((resolve) => {
    execFile('git', [...SAFE_TRANSPORTS, ...args], { env: gitEnv(), timeout, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout, stderr) => resolve({ ok: !err, code: err?.code ?? 0, killed: !!err?.killed, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

/** Tests only: replace the git runner. */
export function __setGitRunnerForTests(fn) { runGit = fn; }

const repoUrl = ({ owner, name }) => `https://github.com/${owner}/${name}.git`;

/** Does GitHub let this server read the repo? { ok, reason? } */
export async function canRead(repo) {
    const r = await runGit(['ls-remote', '--heads', repoUrl(repo)], { timeout: READ_CHECK_TIMEOUT_MS });
    if (r.ok) return { ok: true };
    return { ok: false, reason: r.killed ? 'GitHub did not answer in time' : 'GitHub did not let this server read it (private, missing, or no access for this server\'s GitHub sign-in)' };
}

/** Clone into dest (which must not exist). { ok, reason? } */
export async function cloneRepo(repo, dest) {
    const r = await runGit(['clone', '--', repoUrl(repo), dest], { timeout: CLONE_TIMEOUT_MS });
    if (r.ok) return { ok: true };
    return { ok: false, reason: r.killed ? 'The clone took longer than 10 minutes and was stopped' : `The clone failed: ${r.stderr.split('\n').filter(Boolean).slice(-1)[0] || 'git error'}` };
}

// --- per-key limits and retries (memory only; a restart forgets them) ----------

const createsByKey = new Map();   // key_name -> [timestamps]
const answered = new Map();       // request_id -> { at, status, body }

/** True if this key may create another project now (and counts it). */
export function takeCreateSlot(keyName) {
    const k = keyName || '(no key)';
    const now = Date.now();
    const recent = (createsByKey.get(k) || []).filter(t => now - t < 60 * 60 * 1000);
    if (recent.length >= CREATES_PER_KEY_PER_HOUR) { createsByKey.set(k, recent); return false; }
    recent.push(now);
    createsByKey.set(k, recent);
    return true;
}

export function rememberedAnswer(requestId) {
    if (!requestId) return null;
    const a = answered.get(requestId);
    if (!a) return null;
    if (Date.now() - a.at > REQUEST_MEMORY_MS) { answered.delete(requestId); return null; }
    return a;
}

export function rememberAnswer(requestId, status, body) {
    if (!requestId) return;
    answered.set(requestId, { at: Date.now(), status, body });
    while (answered.size > MAX_REMEMBERED_REQUESTS) answered.delete(answered.keys().next().value);
}

/** Tests only. */
export function __resetProjectCreateForTests() { createsByKey.clear(); answered.clear(); }
