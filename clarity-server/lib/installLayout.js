// clarity-server/lib/installLayout.js
//
// THE INSTALL LAYOUT. An install is one ROOT folder:
//
//   <root>\versions\<version>   the code, one folder per version
//   <root>\current              a junction to the version in use: the only thing that runs
//   <root>\update               the updater's work folder (scripts/update-swap.ps1)
//   <root>\logs                 the server's and the service's logs; kept across updates
//   <root>\.env, .env.local, <service>.exe, <service>.xml   this machine's settings
//
// The server finds its root from its own real folder: node resolves the
// junction, so it runs from <root>\versions\<version>, and the root is two
// levels up - only when the parent is named "versions". Anything else (a repo
// checkout) is not an install, and installLayout() is null.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const OWN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The folder this server's code is in. CLARITY_CODE_DIR points tests at a scratch one. */
export function codeDir() {
    return process.env.CLARITY_CODE_DIR ? path.resolve(process.env.CLARITY_CODE_DIR) : OWN;
}

/**
 * Where everything of this install is, or null when the code is not in
 * <root>\versions\<version>.
 * @param {string} [code]
 * @returns {{ root: string, code: string, current: string, work: string, logs: string } | null}
 */
export function installLayout(code = codeDir()) {
    const versions = path.dirname(code);
    if (path.basename(versions).toLowerCase() !== 'versions' || path.dirname(versions) === versions) return null;
    const root = path.dirname(versions);
    return {
        root,
        code,
        current: path.join(root, 'current'),
        work: path.join(root, 'update'),
        logs: path.join(root, 'logs')
    };
}

/** The one line said by the updater, the installer and the in-app update to an install that is not in this layout. */
export function oldLayoutLine(p) {
    return `${p} is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.`;
}

const PROBE = path.join('clarity-server', 'package.json');

/**
 * THE CURRENT LINK MUST READ (Server-B, 2026-10-31). The link named the right
 * folder, and existed - but reading through it returned an empty folder, so the
 * updater saw no install there. No root cause is proven; removing the link and
 * making an identical one fixed it. So at start the server reads one known file
 * THROUGH <root>\current; if that fails while its own folder (which the link
 * names) is whole, it rebuilds the link. Node runs the server from its real
 * folder, so it starts even when the link is bad.
 * Returns 'none' (not an install, or current names another version), 'ok',
 * 'rebuilt', or 'failed' (with the reason).
 * @param {object} [o]
 * @param {ReturnType<typeof installLayout>} [o.layout]
 * @param {(p: string) => boolean} [o.readable] reads PROBE under p (tests)
 * @param {(msg: string) => void} [o.log]
 */
export function checkCurrentLink({ layout = installLayout(), readable = (p) => fs.existsSync(path.join(p, PROBE)), log = console.log } = {}) {
    if (!layout) return { state: 'none' };
    const { current: link, code } = layout;
    let target;
    try {
        if (!fs.lstatSync(link).isSymbolicLink()) return { state: 'none' };
        target = path.resolve(fs.readlinkSync(link));
    } catch { return { state: 'none' }; }
    // Only the link that names THIS folder is ours to mend.
    if (target.toLowerCase() !== path.resolve(code).toLowerCase()) return { state: 'none' };
    if (readable(link)) return { state: 'ok' };
    if (!readable(code)) return { state: 'failed', reason: `${code} has no ${PROBE}` };
    log(`[INSTALL] ${link} names ${code}, which is whole, but reads empty through the link - rebuilding the link`);
    try {
        fs.unlinkSync(link);   // the link itself, never what it names
        fs.symlinkSync(code, link, 'junction');
    } catch (e) {
        return { state: 'failed', reason: e.message };
    }
    if (!readable(link)) return { state: 'failed', reason: `rebuilt ${link}, and it still reads empty` };
    log(`[INSTALL] Rebuilt ${link} -> ${code}; it reads correctly`);
    return { state: 'rebuilt' };
}
