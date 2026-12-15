// clarity-server/lib/routes/health.js
// Health check and update status endpoints

import express from 'express';
import { getUpdateInfo, getCurrentVersion } from '../update-checker.js';
import { getServerRole, getServerLabel } from '../../src/serverRole.js';
import { isLocked } from '../access.js';
import { listInstances } from '../instances.js';
import { currentUpdateState, canUpdateAgents } from './update.js';
import { serverIdentity } from '../serverIdentity.js';
import { sessionCounts } from './projects.js';
import { wireVersion } from '../config.js';
import { peerCalls } from '../peerTransport.js';
import { selfProbeAnswer } from '../fleet.js';
import os from 'os';

const router = express.Router();

// Did THIS boot find sessions to resume? Set once at start (server.js).
// A page that lost the server reads it with boot_id: a server that restarted
// and resumes sessions says its own "is back (restarted at ...)" line, so the
// page says nothing more for its return; any other return is "connected again".
let resumesSessions = false;
export function noteResumesSessions(yes) { resumesSessions = !!yes; }

// WHAT THIS SERVER IS, not just that it is alive (2026-10-18). Tooling used to
// decide whether a server was production by recognising its port number, which
// is how a test came to kill the live one; an install that never said gets
// 'prod' - the careful answer.
function fullHealth(req) {
    return {
        status: 'ok',
        service: 'clarity-server',
        // WHICH server this is - the same identity /api/projects reports - and
        // its machine name, so a client can tell one server reached under two
        // addresses (localhost and its Tailscale name) is ONE server (2026-10-18).
        server_id: serverIdentity().server_id,
        server_name: serverIdentity().server_name,
        // New on every start: one id answering from two machines with two
        // boot ids is a copied configuration - to be flagged, never merged.
        boot_id: serverIdentity().boot_id,
        resumes_sessions: resumesSessions,
        host: os.hostname().toLowerCase(),
        version: getCurrentVersion() || 'unknown',
        // Which wire it speaks (shared/config/wireVersion.js): a page of another
        // build leaves it alone and says to open its own page.
        wire_version: wireVersion(),
        // It claims each folder it runs machine-wide (lib/folderClaims.js), so the
        // other servers here need not ask it what is running (lib/siblingGuard.js).
        folder_claims: true,
        role: getServerRole(),
        label: getServerLabel(),
        // Which of the two states it is in: locked (pairing) or unlocked (open).
        locked: isLocked(),
        // Every Clarity instance on this machine, so ONE request to a machine's
        // front door finds them all (docs/features/016-SERVER_DISCOVERY.md).
        instances: listInstances(),
        // An update in progress ({ phase, from, to, started_at }) or null, so a
        // client that connects mid-update shows it too.
        update: currentUpdateState(),
        // The app offers "Update agents" only to a server that can (0.7.47+):
        // an older one would ignore the request and run a plain update.
        can_update_agents: canUpdateAgents(),
        // { total, running }: what GET /api/fleet/status on another server reports for this one.
        sessions: sessionCounts(),
        // This server's calls to other servers (lib/peerTransport.js): made, in
        // flight now, the most in flight at once, and failed - ONLY TO A CALLER
        // WITH A KEY. An unlocked server gives the rest of this answer to
        // anyone, and how busy it is with its peers is not for anyone.
        ...(keyed(req) ? { peer_calls: peerCalls() } : {}),
        timestamp: new Date().toISOString()
    };
}

// Did the caller present a key this server knows, or is it a member whose
// signed request the middleware checked? Never, on an unlocked server.
const keyed = (req) => !!(req.auth_key_name || req.auth_member);

// WHAT AN UNPAIRED CALLER LEARNS FROM A LOCKED SERVER (TODO 023, D1): its name
// and the public fields - nothing else: no sessions, projects, role, peers,
// update state or addresses.
function lockedPublicHealth() {
    return {
        status: 'ok',
        service: 'clarity-server',
        version: getCurrentVersion() || 'unknown',
        wire_version: wireVersion(),
        folder_claims: true,
        locked: true,
        server_name: serverIdentity().server_name
    };
}

// Unlocked, the full answer to anyone. Locked, the full answer only to a key
// holder or a member (its signed request; the answer is signed). Either way, a request that
// carries a self-probe challenge gets this process's answer to it as self_probe
// (lib/fleet.js restateSelf): how this very process knows an address
// listed for it reaches itself, and of no use to anyone else.
function health(req, res) {
    const answer = !isLocked() || keyed(req) ? fullHealth(req) : lockedPublicHealth();
    const self_probe = selfProbeAnswer(req);
    res.json(self_probe ? { ...answer, self_probe } : answer);
}

router.get('/health', health);
router.get('/api/health', health);

// Update check endpoint
router.get('/api/updates', async (req, res) => {
    try {
        // ?force=1 when a person asked, rather than the background poll.
        const force = req.query.force === '1' || req.query.force === 'true';
        const updateInfo = await getUpdateInfo(force);
        // Say WHICH server answered. A fleet of servers all reporting "update
        // available" is only actionable if each answer names its own machine.
        res.json({ ...updateInfo, role: getServerRole(), label: getServerLabel(), checked_at: new Date().toISOString() });
    } catch (error) {
        // checked:false - this is "we do not know", never "you are up to date".
        res.json({
            available: false,
            checked: false,
            current: getCurrentVersion() || 'unknown',
            error: `Failed to check for updates: ${error.message}`,
            role: getServerRole(),
            label: getServerLabel()
        });
    }
});

export default router;
