/**
 * WHAT IS THIS INSTALL? prod, dev or test - declared, not inferred.
 *
 * WHY (2026-10-18): an install had no identity. Which environment a server
 * belonged to was answered by recognising a port number - 3001 meant
 * production, 3002 meant dev - knowledge that lived in people's heads and in
 * one hardcoded list. On the day that assumption was wrong, a test killed the
 * production server. Nothing in the system had ever been told which server
 * mattered, so nothing could refuse.
 *
 * Now the install says what it is, and everything downstream reads it: the
 * launcher sets it, the server reports it on /health, the updater refuses to
 * touch a prod install unless told explicitly, and test tooling targets a role
 * rather than a port.
 *
 * THE DEFAULT IS 'prod' ON PURPOSE. An unlabelled install is treated as the
 * most dangerous thing it could be. Defaulting to permissive would mean every
 * existing install - all of which predate this - silently became fair game.
 */

const SERVER_ROLES = ['prod', 'dev', 'test'];

/** An install that has not said what it is gets the careful answer. */
export const DEFAULT_SERVER_ROLE = 'prod';

/**
 * @param {string|undefined} raw
 * @returns {string} one of SERVER_ROLES
 */
export function normalizeRole(raw) {
    if (typeof raw !== 'string') return DEFAULT_SERVER_ROLE;
    const name = raw.trim().toLowerCase();
    if (SERVER_ROLES.includes(name)) return name;

    // Common spellings people actually type, mapped rather than rejected: a
    // typo must not quietly promote a dev box to prod's protections, nor
    // demote prod out of them.
    if (name === 'production' || name === 'live') return 'prod';
    if (name === 'development' || name === 'devel') return 'dev';
    if (name === 'testing' || name === 'staging') return 'test';

    return DEFAULT_SERVER_ROLE;
}

/**
 * The role this process is running as, from CLARITY_ROLE.
 * @returns {string}
 */
export function getServerRole() {
    return normalizeRole(process.env.CLARITY_ROLE);
}

/**
 * A human label for this install, for the rail and for logs. Free text, so a
 * machine can say "Server-A prod" rather than just "prod".
 * @returns {string|null}
 */
export function getServerLabel() {
    const raw = process.env.CLARITY_LABEL;
    if (typeof raw !== 'string') return null;
    const label = raw.trim();
    return label.length > 0 ? label.slice(0, 60) : null;
}

/** True when this install is the one nobody may experiment on. */
export function isProduction() {
    return getServerRole() === 'prod';
}

export default { SERVER_ROLES, DEFAULT_SERVER_ROLE, normalizeRole, getServerRole, getServerLabel, isProduction };
