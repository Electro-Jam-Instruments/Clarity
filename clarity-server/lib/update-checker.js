// clarity-server/lib/update-checker.js
// Is there a newer version of this server on its channel?
//
// WHERE THE ANSWER COMES FROM (2026-10-18). This used to ask the GitHub
// releases API for `releases/latest`, and could never succeed: the repository
// is private, so that endpoint answers 404 to anyone without a token, and every
// beta is published as a PRERELEASE, which `releases/latest` excludes anyway.
// The failure fell back to "no update available", so "Check for update" told
// the user they were up to date no matter what had been released.
//
// It now reads the channel's VERSION file on GitHub Pages: public, the same
// file install.ps1 reads, and published from the same build as the package the
// updater actually installs - so what we announce is what gets installed.

import { readFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { PAGES_BASE as SITE_BASE, releasePage } from '../../shared/config/site.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Where it is published: shared/config/site.json, the one place.
const PAGES_BASE = `${SITE_BASE}/ClarityServer`;

/**
 * Which channel a version belongs to. The tag suffix decides, exactly as
 * release.yml decides where a build is published: "-beta" is beta, "-alpha"
 * is alpha (the test channel), anything else is stable.
 * @param {string|null|undefined} version
 * @returns {'alpha'|'beta'|'stable'}
 */
export function channelOf(version) {
    const v = String(version || '').trim();
    return /-beta$/i.test(v) ? 'beta' : /-alpha$/i.test(v) ? 'alpha' : 'stable';
}

// Cache for update check results (avoid repeated API calls)
let updateCache = null;
let lastCheckTime = 0;
const CACHE_DURATION = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Get the current version from package.json
 */
function getCurrentVersion() {
    try {
        const packagePath = path.join(__dirname, '..', 'package.json');
        if (existsSync(packagePath)) {
            const pkg = JSON.parse(readFileSync(packagePath, 'utf-8'));
            return pkg.version;
        }
    } catch (e) {
        // Ignore errors
    }
    return null;
}

/**
 * Parse version string into comparable parts
 */
function parseVersion(versionString) {
    if (!versionString) return null;

    // Remove 'v' prefix if present
    const clean = versionString.replace(/^v/, '');

    // Handle pre-release suffixes like -beta, -alpha
    const [version, prerelease] = clean.split('-');
    const parts = version.split('.').map(n => parseInt(n, 10));

    return {
        major: parts[0] || 0,
        minor: parts[1] || 0,
        patch: parts[2] || 0,
        prerelease: prerelease || null,
        raw: versionString
    };
}

/**
 * Compare two versions
 * Returns: 1 if a > b, -1 if a < b, 0 if equal
 */
function compareVersions(a, b) {
    const va = parseVersion(a);
    const vb = parseVersion(b);

    if (!va || !vb) return 0;

    // Compare major.minor.patch
    if (va.major !== vb.major) return va.major > vb.major ? 1 : -1;
    if (va.minor !== vb.minor) return va.minor > vb.minor ? 1 : -1;
    if (va.patch !== vb.patch) return va.patch > vb.patch ? 1 : -1;

    // If one has prerelease and other doesn't, non-prerelease is newer
    if (va.prerelease && !vb.prerelease) return -1;
    if (!va.prerelease && vb.prerelease) return 1;

    return 0;
}

/**
 * Read the newest version published on a channel.
 * @returns {Promise<{version: string} | {error: string}>}
 */
// GitHub Pages normally answers in well under a second. A hung request used
// to have no limit at all, so the app gave up first and said "could not
// check" while this server was still waiting (2026-10-18). Give up here, with
// a reason, well inside the time the app waits.
const CHANNEL_TIMEOUT_MS = 8000;

async function fetchChannelVersion(channel) {
    const url = `${PAGES_BASE}/${channel}/VERSION`;
    try {
        const response = await fetch(url, { headers: { 'User-Agent': 'ClarityServer' }, cache: 'no-store', signal: AbortSignal.timeout(CHANNEL_TIMEOUT_MS) });
        if (!response.ok) {
            return { error: `The ${channel} channel answered HTTP ${response.status}` };
        }
        const text = (await response.text()).trim();
        if (!/^\d+\.\d+\.\d+/.test(text)) {
            return { error: `The ${channel} channel's VERSION file is not a version: "${text.slice(0, 40)}"` };
        }
        return { version: text };
    } catch (e) {
        const why = e.name === 'TimeoutError' ? `no answer within ${CHANNEL_TIMEOUT_MS / 1000} seconds` : e.message;
        return { error: `Could not reach the ${channel} channel: ${why}` };
    }
}

/**
 * Check for updates (with caching).
 *
 * A FAILED CHECK IS REPORTED AS A FAILURE. It used to collapse into "no update
 * available", which is the one answer a check must never invent: the user is
 * told they are current when nobody actually knows. Failures carry
 * `checked: false` and an `error`, and are never cached.
 *
 * @param {boolean} force - Force a fresh check, ignoring cache
 */
async function checkForUpdates(force = false) {
    const now = Date.now();

    if (!force && updateCache && (now - lastCheckTime) < CACHE_DURATION) {
        return updateCache;
    }

    const currentVersion = getCurrentVersion();
    if (!currentVersion) {
        return { available: false, checked: false, current: 'unknown', latest: null, url: null,
                 error: 'This server cannot read its own version' };
    }

    const channel = channelOf(currentVersion);
    const latest = await fetchChannelVersion(channel);
    if (latest.error) {
        // Logged, so a failed check leaves a trace to look at afterwards.
        console.warn(`[UPDATE-CHECK] check failed: ${latest.error}`);
        return { available: false, checked: false, current: currentVersion, latest: null, url: null,
                 channel, error: latest.error };
    }

    updateCache = {
        available: compareVersions(latest.version, currentVersion) > 0,
        checked: true,
        current: currentVersion,
        latest: latest.version,
        channel,
        url: releasePage(`v${latest.version}`),
        name: `v${latest.version}`
    };
    lastCheckTime = now;
    return updateCache;
}

/**
 * Log update message to console on startup
 */
export async function logUpdateNotice() {
    try {
        const update = await checkForUpdates();

        if (update && update.available) {
            console.log('\n' + '='.repeat(60));
            console.log('UPDATE AVAILABLE');
            console.log('='.repeat(60));
            console.log(`Current version: ${update.current}`);
            console.log(`Latest version:  ${update.latest}`);
            console.log(`\nDownload: ${update.url}`);
            console.log('\nTo update, choose Update in Clarity, or run the installer again.');
            console.log('='.repeat(60) + '\n');
        }
    } catch (e) {
        // Don't let update check failures affect startup
    }
}

/**
 * Get update info for API endpoint.
 *
 * @param {boolean} [force=false] skip the 24h cache. The cache is right for the
 *   background check, but wrong the moment someone ASKS - "check for a new
 *   server" that answers from a day-old cache is indistinguishable from one
 *   that is broken, and the user has no way to tell which they got.
 */
export async function getUpdateInfo(force = false) {
    return checkForUpdates(force);
}

/** Tests only: forget the cached answer. */
export function __resetUpdateCacheForTests() {
    updateCache = null;
    lastCheckTime = 0;
}

export { getCurrentVersion, compareVersions };
