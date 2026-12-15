// clarity-server/lib/startup.js
//
// WHAT A PERSON SEES WHEN CLARITY STARTS (decisions 19-21).
//
// - ONE LINE ON SCREEN once it is listening: its version, its port, and whether
//   it is locked. Everything else goes to the log file (lib/logger.js).
// - THE PAGE OPENS BY ITSELF only when a person started it: start-servers.bat
//   run from a desktop asks for it (CLARITY_OPEN_PAGE=1, read once by
//   lib/config.js and never passed on). Never as a service, from the updater
//   (CLARITY_VERIFY_ONLY), in a test or harness run (CLARITY_TEST_RUN,
//   BROWSER=none), or with no signed-in desktop to open it on.

import { spawn } from 'child_process';

/** The one start-up line. */
export function readyLine({ version, port, locked }) {
    const access = locked
        ? 'locked: only paired devices can use it.'
        : 'unlocked: anyone who can reach it can use it.';
    return `Clarity ${version} is running on port ${port}, ${access}`;
}

/**
 * Should this start open the page? Pure, so the rule is tested without opening
 * anything. "A signed-in desktop": the output is a console (not a service's or a
 * harness's redirected log) and, on Windows, the process is in a logon session
 * (SESSIONNAME is set: "Console", or "RDP-Tcp#n"; a service has none).
 */
export function shouldOpenPage({ asked, env = process.env, interactive = !!process.stdout.isTTY, platform = process.platform }) {
    if (!asked || !interactive) return false;
    if (env.CLARITY_VERIFY_ONLY === '1' || env.CLARITY_TEST_RUN === '1') return false;
    if (String(env.BROWSER || '').trim().toLowerCase() === 'none') return false;
    if (platform !== 'win32' || !String(env.SESSIONNAME || '').trim()) return false;
    return true;
}

/** Open a page in the default browser. Never fails the server. */
export function openPage(url) {
    try {
        const child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${url}"`], { windowsVerbatimArguments: true, windowsHide: true, detached: true, stdio: 'ignore' });
        child.on('error', () => {});
        child.unref();
    } catch { /* a page that does not open is not a server that does not start */ }
}
