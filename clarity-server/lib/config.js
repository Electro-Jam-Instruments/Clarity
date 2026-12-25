// clarity-server/lib/config.js
// Configuration loader with priority: CLI > ENV > file > defaults

// FIRST: the machine's settings file, before this server's own .env (lib/machineEnv.js).
import { machineEnv } from './machineEnv.js';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync } from 'child_process';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { accessFilePath, readAccessFile } from './keyStore.js';
import { setEnvVar } from './envFile.js';
import { renameEnvFile } from './configNames.js';
import { WIRE_VERSION } from '../../shared/config/wireVersion.js';
import { installLayout } from './installLayout.js';

// Load .env, then .env.local for local overrides (not committed to git). In an
// install they are this machine's settings at the install root, shared by every
// version (lib/installLayout.js: <root>\.env); in a repo checkout, at its top.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = installLayout()?.root || path.resolve(__dirname, '../..');

// Env-file resolution. By default the base config is <root>/.env (above).
// CLARITY_ENV_FILE lets a launcher point ONE shared Clarity install at a per-instance
// env file (multi-instance / multi-user setups — see docs/CONFIGURATION.md),
// since a custom-named file is not auto-discovered otherwise. When it is set, that file
// is the base config AND the shared <install>/.env.local is skipped — an explicit
// per-instance file must never be silently overridden by a shared local file. Either
// way dotenv loads WITHOUT override, so real environment variables a launcher already
// exported always win.
const explicitEnvFile = process.env.CLARITY_ENV_FILE ? process.env.CLARITY_ENV_FILE.trim() : '';
const envPath = explicitEnvFile ? path.resolve(explicitEnvFile) : path.join(rootDir, '.env');
const envLocalPath = path.join(rootDir, '.env.local');

// CLARITY_ACCESS IS READ FROM THIS SERVER'S OWN ENV FILE ONLY (H3, 2026-11-21).
// dotenv never overrides a variable already set, so one inherited from whatever
// started this process - an agent session under another Clarity server - would
// beat this server's own .env: a locked server started from an unlocked one's
// session came up unlocked. Dropped before the env file is read, as
// CLARITY_SERVER_ID is below; and a starting server drops it again once read
// (forgetStartSettings), so nothing it starts inherits it.
if (process.env.CLARITY_ACCESS !== undefined) {
    console.log('[CONFIG] Ignoring CLARITY_ACCESS inherited from the environment; a server reads its access from its own .env');
    delete process.env.CLARITY_ACCESS;
}
// BIND_HOST AS THE LAUNCHER SET IT (TODO 023, 4.8): on a locked server it wins
// over the access file's `listen`, and Settings says so. One in .env does not.
const bindHostFromLauncher = process.env.BIND_HOST !== undefined && process.env.BIND_HOST.trim() ? process.env.BIND_HOST.trim() : null;
/** BIND_HOST set by the way this server is started (a service definition), or null. */
export function launcherBindHost() { return bindHostFromLauncher; }
// A PERSON STARTED IT (decision 21): start-servers.bat's own run asks for
// the page to open (lib/startup.js). Only from the launcher - read before any
// env file - and never passed on to what this server starts.
const openPageFromLauncher = process.env.CLARITY_OPEN_PAGE === '1';
/** Did the launcher ask for the page to open once the server is up? */
export function launcherOpensPage() { return openPageFromLauncher; }

// THE AGENTS' SETTINGS, AS THE LAUNCHER SET THEM (2026-10-29). On Server-C the
// service definition set CLAUDE_CMD_PATH to the copy every session runs, while
// .env still named an old one - and the agents' updater, reading .env, left the
// copy in use on an old version. The launcher's value wins (dotenv does not
// override it); a .env value that differs is said once at startup and reported
// (GET /api/agents/in-use), so nothing reads the wrong one unawares.
const AGENT_SETTINGS = ['CLAUDE_CMD_PATH'];
const launcherAgentValues = Object.fromEntries(AGENT_SETTINGS.filter(n => process.env[n] !== undefined).map(n => [n, process.env[n]]));
const settingConflictList = [];
/** [{ name, used, used_from, ignored, ignored_from }] - settings .env names differently than the launcher. */
export function settingConflicts() { return settingConflictList.map(c => ({ ...c })); }

// CLARITY_SERVER_ID IS A SAVED VALUE, read from THIS server's own env file only.
// One inherited from whatever started this process must never make it claim
// that identity: an agent session runs under the production server, so a dev
// server it starts inherited "server-a" - and two servers with one identity share
// one fleet file (2026-10-21; that is how a dev test wrote into production's).
// A launcher that wants to name a server sets SERVER_ID, which is never saved.
if (process.env.CLARITY_SERVER_ID !== undefined) {
    console.log('[CONFIG] Ignoring CLARITY_SERVER_ID inherited from the environment; a server reads its identity from its own .env');
    delete process.env.CLARITY_SERVER_ID;
}

// Load base .env first (or the explicit CLARITY_ENV_FILE), its old names renamed
// first (lib/configNames.js).
renameEnvFile(envPath, { temporary: isTemporaryRun() });
console.log('[CONFIG] Loading .env from:', envPath);
const result = dotenv.config({ path: envPath });
for (const [name, used] of Object.entries(launcherAgentValues)) {
    const inFile = result.parsed ? result.parsed[name] : undefined;
    if (inFile !== undefined && inFile !== used) {
        const from = machineEnv.applied.includes(name) ? `the machine settings (${machineEnv.file})` : 'the service definition (environment)';
        settingConflictList.push({ name, used, used_from: from, ignored: inFile, ignored_from: envPath });
        console.warn(`[CONFIG] ${name} in ${envPath} (${inFile}) is NOT used: ${from} sets ${used}, and that is what runs`);
    }
}
if (result.error) {
    console.log('[CONFIG] Error loading', envPath, result.error.message);
} else {
    console.log('[CONFIG] Loaded .env');
}

// Load .env.local overrides ONLY for the default single-instance config. An explicit
// CLARITY_ENV_FILE instance is self-contained and must not inherit a shared .env.local.
let localParsed = null;
if (!explicitEnvFile && fs.existsSync(envLocalPath)) {
    console.log('[CONFIG] Loading .env.local from:', envLocalPath);
    const localResult = dotenv.config({ path: envLocalPath, override: true });
    if (localResult.error) {
        console.log('[CONFIG] Error loading .env.local:', localResult.error.message);
    } else {
        localParsed = localResult.parsed || null;
        console.log('[CONFIG] Loaded .env.local overrides');
    }
}

/**
 * A TEMPORARY RUN: a server started only to be checked - the
 * updater's staged test run on port 39001, a test harness - sets
 * CLARITY_VERIFY_ONLY=1. It then writes nothing that outlives it and shares
 * nothing: no fleet file or sync, no identity saved, no key file moved or
 * written. Without this, the updater's test run took the machine's identity
 * from the carried-over .env and added its own :39001 address to the real
 * server list, which every server then shared.
 */
export function isTemporaryRun() {
    return process.env.CLARITY_VERIFY_ONLY === '1';
}

/**
 * A HARNESS RUN (CLARITY_TEST_RUN=1, set by scripts/headless-devtest.mjs): a
 * dev server that must work like a real one - sessions recorded and resumed,
 * keys, a list shared with the harness's other servers - but must never meet
 * the owner's real servers: the harness's browsers would list them and load
 * their live sessions. The harness gives each run a scratch identity, so its
 * fleet file is new and lists only the run's own servers; and a test run never
 * looks for servers on Tailscale, which would bring the real ones back. A
 * temporary run (above) is a test run too.
 */
export function isTestRun() {
    return isTemporaryRun() || (process.env.CLARITY_TEST_RUN === '1' && !onProductionPort());
}

// A harness never runs on the production port: CLARITY_TEST_RUN there is
// ignored, so no test switch (a slow answer, a refused page, another wire)
// can reach a real server (go-public review M1, 2026-11-21).
function onProductionPort() {
    return String(process.env.SERVER_PORT || '3001').trim() === '3001';
}

/**
 * STOP WHEN IDLE (#108): minutes a quiet session waits before it stops, for a
 * project with no stop_after_idle_minutes of its own.
 * CLARITY_STOP_AFTER_IDLE_MINUTES; unset or 0 = never. Decimals allowed.
 */
export function idleStopMinutesDefault() {
    const n = Number(process.env.CLARITY_STOP_AFTER_IDLE_MINUTES);
    return Number.isFinite(n) && n > 0 ? n : null;
}

/** Does each agent write alt text for pictures that come without any (#140)? CLARITY_DESCRIBE_PICTURES=1. */
export const describesPictures = () => String(process.env.CLARITY_DESCRIBE_PICTURES || '').trim() === '1';

/**
 * A SLOW PROJECT LIST, for a test run only: CLARITY_TEST_PROJECTS_DELAY_MS
 * holds every answer to GET /api/projects back that long, as a server on a
 * slow or recovering link answers - so a harness can check that the page stays
 * still while servers answer one by one. Any other server never waits.
 */
export function testProjectsDelayMs() {
    return testNumber('CLARITY_TEST_PROJECTS_DELAY_MS');
}

/**
 * SLOW ANSWERS ON THE SOCKET, for a test run only: CLARITY_TEST_ACK_DELAY_MS
 * holds every socket answer (ack) back that long, as a slow link delivers it
 * - so a harness can check that the page waits for a late answer instead of
 * calling the server unresponsive. Any other server never waits.
 */
export function testAckDelayMs() {
    return testNumber('CLARITY_TEST_ACK_DELAY_MS');
}

/**
 * A SMALLER RETRY BUDGET FOR THE PAGE, for a test run only:
 * CLARITY_TEST_RECONNECT_ATTEMPTS marks the page this server serves with it
 * (frontendStatic.js), and the page's sockets give up after that many attempts
 * instead of 20 (about ten minutes) - so a harness can keep a server down, or
 * the page offline, past the budget in seconds. Any other server marks nothing.
 */
export function testReconnectAttempts() {
    return testNumber('CLARITY_TEST_RECONNECT_ATTEMPTS');
}

/**
 * THE WIRE THIS SERVER SAYS IT SPEAKS (shared/config/wireVersion.js). A test
 * run may say another - CLARITY_TEST_WIRE_VERSION - so a harness can show a
 * page meeting a server of another build. Any other server says its own.
 */
export function wireVersion() {
    const v = Number(process.env.CLARITY_TEST_WIRE_VERSION);
    return isTestRun() && Number.isInteger(v) && v > 0 ? v : WIRE_VERSION;
}

/**
 * A SERVER THAT SENDS NO CORS HEADER, for a test run only:
 * CLARITY_TEST_REFUSE_CORS=1 answers every page's request without
 * Access-Control-Allow-Origin, as a 0.8.21 server answers a newer server's
 * page - so a harness can show that page's health check failing as a dead
 * server's does, and the page finding the server through its own (GET
 * /api/fleet/probe). Any other server answers the pages it allows.
 */
export function testRefusesCors() {
    return isTestRun() && process.env.CLARITY_TEST_REFUSE_CORS === '1';
}

function testNumber(name) {
    const n = Number(process.env[name]);
    return isTestRun() && Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * WHICH OF THE TWO STATES THIS SERVER STARTS IN (lib/access.js), fail closed:
 *   1. CLARITY_ACCESS=unlocked: unlocked. The access file, if any, is kept
 *      and not read, so setting "locked" again brings its keys back.
 *   2. CLARITY_ACCESS with any other value (the installer writes "locked"):
 *      locked. A typo must not open a server. The access file missing,
 *      damaged or unreadable: locked with NO keys.
 *   3. No CLARITY_ACCESS, but the access file exists: locked, and the marker
 *      written back.
 *   4. Neither: unlocked.
 * A TEMPORARY RUN (isTemporaryRun: the updater's trial start on 39001) reads no
 * access file: it is locked by its marker alone, with no keys, in memory only.
 * Its port's file is not the real server's, and the carried-over .env's marker
 * once made it say the real server's access file was missing.
 * Always read - never skipped for a "test" environment, which would let a locked
 * server start unlocked. Tests run in an empty scratch profile
 * (tests/fixtures/jestScratchProfile.js).
 * @returns {{ locked: boolean, access: object|null, problem: string|null, file: string }}
 */
export function resolveAccessState(port) {
    const file = accessFilePath(getConfigDir(), port);
    const marker = String(process.env.CLARITY_ACCESS ?? '').trim();
    if (marker === 'unlocked') return { locked: false, access: null, problem: null, file };
    if (isTemporaryRun()) return { locked: !!marker, access: null, problem: null, file };
    let access = null, problem = null;
    try { access = readAccessFile(file); } catch (e) { problem = e.message || 'unreadable'; }
    if (marker) {
        if (marker !== 'locked') console.warn(`[AUTH] CLARITY_ACCESS=${marker.slice(0, 20)} is neither "locked" nor "unlocked"; this server is locked (fail closed)`);
        return { locked: true, access, problem: access ? null : (problem || 'missing'), file };
    }
    if (access || problem) {
        const target = envFileFor('CLARITY_ACCESS');
        try {
            setEnvVar(target.file, 'CLARITY_ACCESS', 'locked');
            console.log(`[AUTH] ${file} exists, so this server is locked; CLARITY_ACCESS=locked written back to ${target.file}`);
        } catch (e) {
            console.warn(`[AUTH] ${file} exists, so this server is locked; CLARITY_ACCESS=locked could not be written back to ${target.file}: ${e.message}`);
        }
        return { locked: true, access, problem, file };
    }
    return { locked: false, access: null, problem: null, file };
}

/**
 * NOTHING THIS SERVER STARTS INHERITS HOW IT WAS STARTED (H3, 2026-11-21).
 * Its agent sessions run under it with its environment, and a session can
 * start another Clarity server: that one must decide its access and where it
 * listens from its OWN env file. So once this server has read them, it drops
 * its env file's name, its access marker, its bind host and its insecure-bind
 * opt-in from its environment - as lib/serverIdentity.js drops its identity.
 * Called once by startServer, after loadConfig.
 */
export function forgetStartSettings() {
    for (const name of ['CLARITY_ENV_FILE', 'CLARITY_ACCESS', 'BIND_HOST', 'CLARITY_ALLOW_INSECURE_BIND', 'CLARITY_OPEN_PAGE']) delete process.env[name];
}

/**
 * WHERE A SETTING THE SERVER SAVES MUST GO so the next start reads it back
 * (CLARITY_ACCESS, CLARITY_SERVER_ID): .env.local if that is where it is set
 * (it overrides .env), otherwise the base env file. Both are read from the
 * server's own env files only: one in the environment is dropped at load.
 * @returns {{ file: string }}
 */
export function envFileFor(name) {
    if (localParsed && Object.prototype.hasOwnProperty.call(localParsed, name)) return { file: envLocalPath };
    return { file: envPath };
}

if (process.env.CORS_ORIGINS) {
    console.log('[CONFIG] CORS_ORIGINS:', process.env.CORS_ORIGINS.substring(0, 100) + '...');
}

// Default configuration values
// Port scheme: Prod=3001/3401/5001, Dev=3002/3402/5002, Test=3003/3403/5003
//
// Standard port variable names (used everywhere):
//   serverPort   - Clarity server HTTP port (env: SERVER_PORT)
//   httpsPort    - Clarity server HTTPS port (env: HTTPS_PORT) - pattern: 30xx -> 34xx
//   frontendPort - Vite dev server port (env: FRONTEND_PORT, Vite uses VITE_SERVER_PORT to know which backend)
const DEFAULTS = {
    serverPort: 3001,
    httpsPort: 3401,  // 3001 + 400 = 3401
    // Network interface to bind. Loopback by default so a fresh install is not
    // exposed to the LAN. An UNLOCKED server listens beyond loopback only with
    // CLARITY_ALLOW_INSECURE_BIND=1 (checkNetworkExposure); a locked one listens
    // where its access file's `listen` says (loadConfig).
    bindHost: '127.0.0.1',
    // Escape hatch: let an UNLOCKED server - no keys at all - listen beyond
    // loopback. Off by default. Only enable on a trusted, private network: it
    // exposes a server that can execute code on this host. Env:
    // CLARITY_ALLOW_INSECURE_BIND=1.
    allowInsecureBind: false,
    // The server's own page needs no entry. The dev launchers set CORS_ORIGINS
    // for Vite. Other pages can be added via .env or .env.local:
    // CORS_ORIGINS=http://home-server.local:5173,https://home-server.local:5173
    corsOrigins: [],
    // The origins the owner set in CORS_ORIGINS. A locked server's public
    // pairing routes trust these and its own page, nothing else (lib/requestGuard.js).
    trustedOrigins: [],
    logLevel: 'info',
    https: 'auto'  // Auto-enable HTTPS when certs exist (HTTP-only otherwise). Both ports bind side by side.
};

/**
 * The folder holding projects.json, models.json and the project folders.
 *
 * PROJECTS_ROOT is its only name, and this is the only place that reads it.
 * The .env above has been loaded by the time any importer can call this, so a
 * module that reads the root at import time still sees the file's value.
 *
 * @returns {string|undefined}
 */
export function projectsRoot() {
    return process.env.PROJECTS_ROOT;
}

/**
 * This server's own config folder: the one holding its .env (or the
 * CLARITY_ENV_FILE it was started with). Read for operator-only settings such
 * as plugins.json (lib/plugins.js).
 * @returns {string}
 */
export function serverConfigDir() {
    return path.dirname(envPath);
}

/**
 * Get the config directory path
 * Prefers USERPROFILE/HOME env vars for Windows service compatibility
 */
export function getConfigDir() {
    // Prefer explicit env vars for Windows service compatibility
    // os.homedir() ignores USERPROFILE for LocalSystem account
    // Trim whitespace to handle Windows batch variable quirks
    const homeDir = (process.env.USERPROFILE || process.env.HOME || os.homedir()).trim();
    return path.join(homeDir, '.clarity-server');
}

/**
 * Load configuration from environment variables
 *
 * Standard port env vars (set by batch file):
 *   SERVER_PORT   - Clarity server port (default: 3001)
 *
 * @returns {Object} Config object from environment
 */
function loadEnvConfig() {
    const config = {};

    // Standard port variables (set by start-servers.bat)
    if (process.env.SERVER_PORT) {
        config.serverPort = parseInt(process.env.SERVER_PORT, 10);
    }
    if (process.env.HTTPS_PORT) {
        config.httpsPort = parseInt(process.env.HTTPS_PORT, 10);
    }

    if (projectsRoot()) {
        console.log('[CONFIG] PROJECTS_ROOT:', projectsRoot());
    }
    if (process.env.CORS_ORIGINS) {
        config.corsOrigins = process.env.CORS_ORIGINS.split(',').map(s => s.trim()).filter(Boolean);
        config.trustedOrigins = config.corsOrigins;
        console.log('[CONFIG] CORS_ORIGINS from env:', process.env.CORS_ORIGINS);
        console.log('[CONFIG] Parsed corsOrigins:', config.corsOrigins);
    } else {
        console.log('[CONFIG] CORS_ORIGINS not set in environment');
    }
    if (process.env.LOG_LEVEL) {
        config.logLevel = process.env.LOG_LEVEL;
    }

    // Network binding
    if (process.env.BIND_HOST) {
        config.bindHost = process.env.BIND_HOST.trim();
    }
    if (process.env.CLARITY_ALLOW_INSECURE_BIND) {
        const v = process.env.CLARITY_ALLOW_INSECURE_BIND.trim().toLowerCase();
        config.allowInsecureBind = v === '1' || v === 'true' || v === 'yes' || v === 'on';
    }
    return config;
}

/** A bind host counts as "loopback-only" when it is the localhost interface. */
export function isLoopbackHost(host) {
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

/**
 * THE NETWORK-EXPOSURE RULE FOR AN UNLOCKED SERVER, in one place (loadConfig
 * and startServer both ask). It has no keys, and it can execute code: it may
 * listen beyond loopback only with the explicit insecure opt-in.
 * @returns {{ ok: boolean, message: string|null }}
 */
export function checkNetworkExposure({ bindHost, allowInsecureBind = false }) {
    if (isLoopbackHost(bindHost) || allowInsecureBind) return { ok: true, message: null };
    return {
        ok: false,
        message:
            `Refusing to listen on ${bindHost}: this server is unlocked, so anyone who can reach it could use it.
` +
            `This server can execute code on this machine. Either:
` +
            `  - lock it: set CLARITY_ACCESS=locked and pair your devices (recommended), or
` +
            `  - set CLARITY_ALLOW_INSECURE_BIND=1 to accept that risk on a trusted network, or
` +
            `  - leave BIND_HOST unset (127.0.0.1, this machine only).`
    };
}

/**
 * Load configuration: the environment (.env and the process) over the defaults.
 * @returns {Object} Merged configuration object
 */
export async function loadConfig() {
    const config = { ...DEFAULTS, ...loadEnvConfig() };

    // Validate port numbers
    if (isNaN(config.serverPort) || config.serverPort < 1 || config.serverPort > 65535) {
        throw new Error(`Invalid server port number: ${config.serverPort}`);
    }

    // WHICH OF THE TWO STATES THIS SERVER IS IN: locked or unlocked.
    config.accessStart = resolveAccessState(config.serverPort);
    // A locked server needs a key from every caller, wherever it listens; the
    // exposure rule and CLARITY_ALLOW_INSECURE_BIND are an unlocked server's.
    // WHERE IT LISTENS (4.8): the access file's `listen` - this computer only,
    // unless it says "network" - or a BIND_HOST the launcher set. BIND_HOST in
    // .env is not read by a locked server.
    if (config.accessStart.locked) {
        config.bindHost = launcherBindHost() || (config.accessStart.access?.listen === 'network' ? '0.0.0.0' : '127.0.0.1');
        return config;
    }

    // Security gate: an unlocked server beyond loopback would let anyone on the
    // network drive the agents (arbitrary code execution on this host).
    // startServer re-checks the same rule as defense-in-depth.
    const exposure = checkNetworkExposure(config);
    if (!exposure.ok) throw new Error(exposure.message);
    if (!isLoopbackHost(config.bindHost)) {
        console.warn(
            `
⚠️  INSECURE BIND: serving on ${config.bindHost}, UNLOCKED (no keys).
` +
            `   Anyone who can reach this host can drive the agents (arbitrary code
` +
            `   execution on this machine). Only acceptable on a trusted, private network.
` +
            `   Set CLARITY_ACCESS=locked and pair your devices to require a key.
`
        );
    }

    return config;
}

/**
 * Get path to SSL certificate file
 */
export function getCertPath() {
    return path.join(getConfigDir(), 'server.crt');
}

/**
 * Get path to SSL key file
 */
export function getKeyPath() {
    return path.join(getConfigDir(), 'server.key');
}

/**
 * Check if SSL certificates exist
 */
export function certsExist() {
    const certPath = getCertPath();
    const keyPath = getKeyPath();
    const certExists = fs.existsSync(certPath);
    const keyExists = fs.existsSync(keyPath);
    console.log(`[CONFIG] HTTPS cert check: USERPROFILE=${process.env.USERPROFILE}, certPath=${certPath}, exists=${certExists}`);
    return certExists && keyExists;
}

/**
 * Generate self-signed SSL certificate
 * @param {Object} options - Certificate options
 * @returns {Promise<{certPath: string, keyPath: string}>}
 */
export async function generateCertificate(options = {}) {
    const configDir = getConfigDir();
    const certPath = getCertPath();
    const keyPath = getKeyPath();

    // Create config directory if it doesn't exist
    if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
    }

    // Check if certs already exist
    if (certsExist() && !options.force) {
        throw new Error(`Certificates already exist at ${configDir}. Use --force to overwrite.`);
    }

    // Certificate validity (default 365 days)
    const days = options.days || 365;

    // Common Name (default: clarity-server)
    const cn = options.cn || 'clarity-server';

    // Subject Alternative Names for local network access
    // Include localhost and 127.0.0.1 (specific IPs must be added manually)
    // Note: CIDR notation doesn't work in certificates - must use specific IPs
    const sanConfig = `
[req]
default_bits = 2048
prompt = no
default_md = sha256
distinguished_name = dn
x509_extensions = v3_req

[dn]
CN = ${cn}

[v3_req]
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
DNS.1 = localhost
DNS.2 = clarity-server
DNS.3 = *.local
IP.1 = 127.0.0.1
`;

    // Write temporary config file for openssl
    const configFile = path.join(configDir, 'openssl.cnf');
    fs.writeFileSync(configFile, sanConfig);

    try {
        // Generate certificate using openssl
        const opensslCmd = `openssl req -x509 -nodes -days ${days} -newkey rsa:2048 -keyout "${keyPath}" -out "${certPath}" -config "${configFile}"`;

        console.log('Generating self-signed certificate...');
        console.log('Command:', opensslCmd);
        execSync(opensslCmd, { stdio: 'inherit' });  // Show openssl output

        // Clean up config file
        fs.unlinkSync(configFile);

        console.log(`✅ Certificate generated successfully!`);
        console.log(`   Certificate: ${certPath}`);
        console.log(`   Key: ${keyPath}`);
        console.log(`   Valid for: ${days} days`);

        return { certPath, keyPath };
    } catch (error) {
        // Clean up config file on error
        if (fs.existsSync(configFile)) {
            fs.unlinkSync(configFile);
        }

        // Get stderr if available
        const stderr = error.stderr ? error.stderr.toString() : '';
        const stdout = error.stdout ? error.stdout.toString() : '';

        // Check if openssl is available
        if (error.message.includes('not recognized') || error.message.includes('ENOENT') || error.message.includes('not found')) {
            throw new Error(
                'OpenSSL is not installed or not in PATH.\n' +
                'On Windows: Install Git Bash or OpenSSL for Windows\n' +
                'On macOS: brew install openssl\n' +
                'On Linux: sudo apt install openssl'
            );
        }

        throw new Error(`Failed to generate certificate: ${error.message}\n${stderr}\n${stdout}`);
    }
}

export default {
    loadConfig,
    getConfigDir,
    getCertPath,
    getKeyPath,
    certsExist,
    generateCertificate
};
