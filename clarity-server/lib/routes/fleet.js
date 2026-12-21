// clarity-server/lib/routes/fleet.js
//
// THE FLEET LIST API (lib/fleet.js; docs/REST-API.md, "Fleet").
//
//   GET    /api/fleet                         the servers, one per identity
//   GET    /api/fleet/status                  each one's state as this server sees it
//   GET    /api/fleet/probe?server_id=        one listed server's /health, for a page CORS stops
//   POST   /api/fleet/servers   {address, link?}   add a server by ANY of its addresses; `link`
//                                             (a person's Add server) also asks an unlocked one to link
//   GET    /api/fleet/servers/:server_id/removal   what removing it would do: the dialog's lists
//   DELETE /api/fleet/servers/:server_id  {how, drop, also, expect}   remove it everywhere - a MEMBER
//                                             by a fresh set (identity step 2), started here, its
//                                             progress told to every page (set-progress); a server
//                                             that needs to rejoin by a forget; anything else from the list
//   POST   /api/fleet/removal/finish          "Finish without the others"
//   POST   /api/fleet/servers/:server_id/approve   Approve on a "needs to rejoin" row
//   POST   /api/fleet/leave                   this server leaves its set
//   POST   /api/fleet/sync      {entries, set}   a server's signed exchange of the set and the list
//   POST   /api/fleet/set       {type, ...}      every other message of the set (lib/serverSet.js)
//   POST   /api/fleet/link-requests   {server_id, server_name, addresses}   an unlocked server asks
//                                             this unlocked one to link (issue #64); its pages decide
//   POST   /api/fleet/link-requests/:request_id/collect  {request_secret}   the asking server waits for the decision
//   POST   /api/fleet/link-requests/:request_id/cancel   {request_secret}
//   POST   /api/fleet/share     {server_id, server_name, addresses, servers}   a linked server shares (issue #64)
//
// On a locked server, changing the fleet needs a device key - not a session
// pass or a member's signed request: otherwise anyone who could reach a server
// could put their own machine in everyone's list. There is no local trust
// (docs/features/018): a setup script presents its own key. An unlocked
// server checks nothing, and shares its list with no other server.
// A MEMBER signs its request (lib/auth.js MEMBER_REQUESTS): on these routes
// that opens only the exchange itself, and changes nothing a person did not.

import express from 'express';
import { requireKey, takesPartInSet } from '../auth.js';
import { listFleet, removedFleet, fleetSyncProblems, addServerByAddress, removeServer, FleetError, fleetStatus, probeServer, checkAddress, fleetEntries, takeEntries, listChanged, checkLinkAsk, takeShare } from '../fleet.js';
import { askToLink, collectJoin, cancelJoin } from '../pairRequests.js';
import { memberById, awayServers, removalPreview, startRemoval, finishRemoval, approveServer, forgetServer, leaveSet, setStanding, setNode } from '../authKeys.js';
import { isLocked } from '../access.js';
import { getCurrentVersion } from '../update-checker.js';
import { currentUpdateState } from './update.js';
import { sessionCounts } from './projects.js';
import { serverIdentity } from '../serverIdentity.js';
import { requestDiscovery, discoveryState } from '../tailnetDiscovery.js';

const router = express.Router();

function keyed(req, res, next) {
    if (requireKey(req, res, { ok: false, error: 'Changing the fleet needs a valid key' })) next();
}

function fail(res, e) {
    // FleetError and AuthKeyError both carry the status they mean.
    const status = Number.isInteger(e.status) ? e.status : 500;
    if (status === 500) console.error(`[FLEET] ${e.message}`);
    res.status(status).json({ ok: false, error: e.message });
}

router.get('/api/fleet', (req, res) => {
    // A READ, AND NOTHING MORE (the flood of 2026-11-21): it used to start a
    // sync and a look on Tailscale, and every page reads every server's list
    // on every change - so each change started a sync on every server.
    // `removed` lets an app that combines several servers' lists honour a
    // removal one of them has not heard of; `sync_problems` says which servers
    // this one cannot exchange the list with, and why.
    // `discovery`: whether this server can find servers through Tailscale, and why not.
    // `standing`: where this server stands in its set (identity step 2) - a member, waiting, or alone - so its pages say so.
    res.json({ ok: true, server_id: serverIdentity().server_id, servers: listFleet(), removed: removedFleet(), sync_problems: fleetSyncProblems(), discovery: discoveryState(),
        standing: isLocked() ? setStanding() : null });
});

// WHAT THE RAIL WOULD SAY, without a browser: every server's state, version,
// sessions and when it last answered, as this server sees them. It names the
// fleet's machines, so on a locked server it needs a device key.
router.get('/api/fleet/status', async (req, res) => {
    if (!requireKey(req, res, { ok: false, error: 'Reading the status of the fleet needs a valid key' })) return;
    const servers = await fleetStatus({ version: getCurrentVersion() || null, updating: currentUpdateState(), sessions: sessionCounts() });
    res.json({ ok: true, server_id: serverIdentity().server_id, servers });
});

// A PAGE'S HEALTH CHECK THAT CORS STOPPED (an older build answers without the
// header): this server asks that server's /health for it. A listed server only.
router.get('/api/fleet/probe', async (req, res) => {
    if (!requireKey(req, res, { ok: false, error: 'Asking a fleet server through this one needs a valid key' })) return;
    try { res.json({ ok: true, ...(await probeServer(req.query.server_id)) }); } catch (e) { fail(res, e); }
});

// A PAGE FOUND ANOTHER SERVER AT A MEMBER'S ADDRESS: this server asks that
// listed address itself, and lists it by its own answer (lib/fleet.js checkAddress).
router.post('/api/fleet/servers/:server_id/check-address', async (req, res) => {
    if (!requireKey(req, res, { ok: false, error: 'Asking a fleet server through this one needs a valid key' })) return;
    try { res.json({ ok: true, ...(await checkAddress(req.params.server_id, req.body?.address)) }); } catch (e) { fail(res, e); }
});

router.post('/api/fleet/servers', keyed, async (req, res) => {
    // `link`: a person's Add server - two unlocked servers are also asked to link (issue #64).
    try { res.json({ ok: true, ...(await addServerByAddress((req.body || {}).address, { link: (req.body || {}).link === true })) }); } catch (e) { fail(res, e); }
});

// WHAT REMOVING A SERVER WOULD DO, for the dialog (identity step 2): a member,
// with each device that belongs to it (ticked), where another server also holds
// one, whether the device asking is one of them, and the servers it let in; a
// server that needs to rejoin, with its devices; any other server: its name.
router.get('/api/fleet/servers/:server_id/removal', keyed, async (req, res) => {
    const id = req.params.server_id;
    try {
        if (isLocked() && (memberById(id) || awayServers().some(a => a.server_id === id))) {
            return res.json({ ok: true, member: true, ...removalPreview(id, { by_key_id: req.auth_key_id }) });
        }
        const listed = listFleet().find(s => s.server_id === id);
        if (!listed || listed.self) throw new FleetError(404, `No server "${String(id).slice(0, 60)}" in the fleet`);
        res.json({ ok: true, member: false, server: { server_id: id, server_name: listed.name }, devices: [], let_in: [] });
    } catch (e) { fail(res, e); }
});

const list = (v) => (Array.isArray(v) ? v.filter(x => typeof x === 'string').slice(0, 400) : []);

// REMOVE A SERVER. A member: a fresh set without it (and the let-in servers the
// person ticked), started now; the answer says it started, and every page hears
// how it goes (set-progress) until it is done or "Finish without the others" is
// pressed. A server that needs to rejoin: a forget record, with its ticked
// devices. Any other server: out of the list.
router.delete('/api/fleet/servers/:server_id', keyed, async (req, res) => {
    const id = req.params.server_id;
    const body = req.body || {};
    try {
        if (isLocked() && awayServers().some(a => a.server_id === id)) {
            const out = forgetServer(id, { drop_key_ids: list(body.drop) });
            listChanged();
            return res.json({ ok: true, server_id: id, forgotten: true, ...out });
        }
        if (!(isLocked() && memberById(id))) return res.json({ ok: true, ...removeServer(id) });
        const server_ids = [id, ...list(body.also).filter(x => x !== id)];
        startRemoval({ server_ids, how: body.how === 'lost' ? 'lost' : 'removed', drop_key_ids: list(body.drop), by_key_id: req.auth_key_id, expect: typeof body.expect === 'string' ? body.expect : null })
            .then(() => listChanged(), (e) => console.warn(`[FLEET] Removing ${server_ids.join(', ')} failed: ${e.message}`));
        res.json({ ok: true, server_id: id, started: true });
    } catch (e) { fail(res, e); }
});

// "FINISH WITHOUT THE OTHERS": the person ends the wait; servers that have not signed need to rejoin.
router.post('/api/fleet/removal/finish', keyed, (req, res) => {
    res.json({ ok: true, ...finishRemoval() });
});

// APPROVE on a "needs to rejoin" row: nothing is signed until that server answers (lib/serverSet.js approve).
router.post('/api/fleet/servers/:server_id/approve', keyed, async (req, res) => {
    try { res.json({ ok: true, ...(await approveServer(req.params.server_id, { by_key_id: req.auth_key_id })) }); } catch (e) { fail(res, e); }
});

// LEAVE THIS SET, on the server's own page: it works alone at once; one member starts the fresh set.
router.post('/api/fleet/leave', keyed, async (req, res) => {
    try { const out = await leaveSet(); listChanged(); res.json({ ok: true, ...out }); } catch (e) { fail(res, e); }
});

// A server in no set (unlocked, or locked and joined to none) takes no part
// in the shared list (Brett, 2026-10-25): 403, which the sender reports as
// "has not joined other servers".
function requireOwnKey(req, res, next) {
    if (!takesPartInSet()) {
        res.status(403).json({ ok: false, error: 'This server has not joined other servers, so it does not share the server list' });
        return;
    }
    next();
}

// "Look for servers now" (Settings): every online Tailscale machine asked again.
router.post('/api/fleet/discover', requireOwnKey, keyed, async (req, res) => {
    const { found } = await requestDiscovery({ fresh: true });
    res.json({ ok: true, found, discovery: discoveryState() });
});

// THE SET'S EXCHANGE AT A SYNC (identity step 2): a server's signed request,
// whose signature lib/auth.js checked against the key the set holds for it. The
// set answers (lib/serverSet.js handle); the server list goes both ways only
// between servers of the same set. It starts no call except the set's own few.
// A REQUEST THE SET CANNOT READ IS A 400 AND ONE LOG LINE: nothing a peer sends ever throws out of the route (H1).
async function setAnswer(req, res, msg) {
    try {
        return await setNode().handle(req.auth_peer.server_id, msg && typeof msg === 'object' && !Array.isArray(msg) ? msg : {});
    } catch (e) {
        console.warn(`[FLEET] A set message from ${req.auth_peer.server_id} could not be read: ${e.message}`);
        res.status(400).json({ ok: false, error: 'This server could not read that group message' });
        return undefined;
    }
}

router.post('/api/fleet/sync', async (req, res) => {
    if (!req.auth_peer) return res.status(401).json({ ok: false, error: "Only a server of this server's group exchanges the server list" });
    const msg = (req.body || {}).set;
    const answer = await setAnswer(req, res, msg);
    if (answer === undefined) return;
    // The server list is taken only from a member of this set, in the set's own exchange (M3).
    const exchanged = answer?.ok && msg?.type === 'exchange' && !!memberById(req.auth_peer.server_id);
    if (exchanged) takeEntries((req.body || {}).entries);
    res.json({ ok: true, server_id: serverIdentity().server_id, entries: exchanged ? fleetEntries() : [], set: answer });
});

// EVERY OTHER MESSAGE OF THE SET: asked to sign a fresh body, told of one, an offer to rejoin, its welcome, a leave.
router.post('/api/fleet/set', async (req, res) => {
    if (!req.auth_peer) return res.status(401).json({ ok: false, error: "Only a server of this server's group sends this" });
    const answer = await setAnswer(req, res, req.body);
    if (answer !== undefined) res.json({ ok: true, set: answer });
});

// UNLOCKED SERVERS LINK (issue #64). An unlocked server checks no key: these
// are open as the rest of it is. A locked server refuses them (checkLinkAsk, takeShare).
const answered = (fn) => async (req, res) => {
    try { res.json({ ok: true, ...(await fn(req)) }); } catch (e) {
        const status = Number.isInteger(e.status) ? e.status : 500;
        if (status === 500) console.error(`[FLEET] ${e.message}`);
        res.status(status).json({ ok: false, error: e.message, ...(e.reason ? { reason: e.reason } : {}), ...(e.retry_after ? { retry_after: e.retry_after } : {}) });
    }
};
const secretOf = (req) => (typeof req.body?.request_secret === 'string' ? req.body.request_secret : '');
router.post('/api/fleet/link-requests', answered((req) => askToLink(checkLinkAsk(req.body || {}), req.ip)));
router.post('/api/fleet/link-requests/:request_id/collect', answered((req) => collectJoin(req.params.request_id, secretOf(req), 'link')));
router.post('/api/fleet/link-requests/:request_id/cancel', answered((req) => cancelJoin(req.params.request_id, secretOf(req), 'link')));
router.post('/api/fleet/share', answered((req) => takeShare(req.body || {})));

export default router;
