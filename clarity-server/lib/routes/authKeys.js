// clarity-server/lib/routes/authKeys.js
//
// A LOCKED SERVER'S KEY ROUTES (TODO 023, 7.4, 7.9, 7.10). lib/server.js
// mounts them on a locked server only: an unlocked one has no keys (404).
//
//   GET    /api/auth/whoami                 which key THIS caller used (any key)
//   GET    /api/auth/keys                   the paired devices and programs (any key)
//   DELETE /api/auth/keys/:key_id           remove one; the last device key cannot go this way
//   POST   /api/auth/pair    {label?, address?}   a one-time pairing link (any key)
//   POST   /api/auth/pair/redeem  {code, device_id, device_name}   a NEW key of the
//                                           device's own, once (public, request guard)
//   POST   /api/auth/pair/local   {first?, address?, label?, account?}   the clarity-pair
//                                           command on this machine (a direct local script only)
//   POST   /api/auth/pair/this-browser  {device_id, device_name, first?}   "Use this browser": a NEW
//                                           key for a page at localhost on this computer (public,
//                                           request guard, then lib/localTrust.js isThisComputerPage)
//   POST   /api/auth/pair-requests  {device_id, device_name}   "Ask to pair": a code
//                                           and a request secret (public, request guard,
//                                           rate limits; lib/pairRequests.js)
//   GET    /api/auth/pair-requests          the requests waiting (any key)
//   POST   /api/auth/pair-requests/:request_id/approve   (any key; never the requester)
//   POST   /api/auth/pair-requests/:request_id/deny      (any key)
//   GET    /api/auth/key-records            the records (active and removed, with hashes)
//                                           and the members (any key). The members copy
//                                           them among themselves at each sync, in their
//                                           one signed exchange (POST /api/fleet/sync)
//
// No raw keys (D15): a key is made only by pairing. No mode: a locked server
// has none. No response contains a key - except redeem, once, to its device.

import express from 'express';
import { machineName } from '../serverIdentity.js';
import { whoami, listRecords, removeKey, issueLink, redeemLink, pairThisBrowser, hasDeviceKey, originOf, sayCommandLink, keyRecords } from '../authKeys.js';
import { AuthKeyError } from '../keyStore.js';
import { isTrueLoopbackRequest, isThisComputerPageRequest } from '../localTrust.js';
import { isLoopbackHost } from '../config.js';
import { recordControl, callerFromRequest } from '../controlLog.js';
import { askToPair, waitingRequests, approveRequest, denyRequest } from '../pairRequests.js';
import { headerDevice } from '../keyUsage.js';
import { listeningHost } from '../listen.js';
import { isLocked } from '../access.js';

/**
 * Every change to who holds a key is a control action: recorded - with
 * the caller - before anything else runs, so a refused attempt is recorded too.
 */
function audited(action, target = () => ({})) {
    return (req, res, next) => {
        const caller = callerFromRequest(req);
        if (!caller.device_id && typeof req.body?.device_id === 'string') caller.device_id = req.body.device_id;
        recordControl(action, caller, target(req));
        next();
    };
}

function keyed(req, res, next) {
    if (req.auth_key_id) return next();
    res.status(401).json({ ok: false, error: 'This server needs pairing' });
}

function handle(fn) {
    return (req, res) => {
        try {
            res.json({ ok: true, ...fn(req) });
        } catch (e) {
            const status = Number.isInteger(e.status) ? e.status : 500;
            if (status === 500) console.error(`[AUTH] ${req.method} ${req.path} failed: ${e.message}`);
            res.status(status).json({ ok: false, error: e.message, ...(e.reason ? { reason: e.reason } : {}), ...(e.retry_after ? { retry_after: e.retry_after } : {}) });
        }
    };
}

/**
 * DECIDING A WAITING REQUEST, on every server (issue #64): a locked server's
 * pairing and join requests, by a page with a key; an UNLOCKED server's link
 * requests - the only kind it takes - by any of its pages, which is who may
 * use it at all.
 *
 *   GET    /api/auth/pair-requests          the requests waiting
 *   POST   /api/auth/pair-requests/:request_id/approve   (never the requester)
 *   POST   /api/auth/pair-requests/:request_id/deny
 */
export function createRequestDecisionRouter() {
    const router = express.Router();
    const mayDecide = (req, res, next) => (!isLocked() || req.auth_key_id ? next() : res.status(401).json({ ok: false, error: 'This server needs pairing' }));
    const approver = (req) => ({ key_id: req.auth_key_id || null, key_name: req.auth_key_name || null, device_id: headerDevice(req.headers).device_id });
    router.get('/api/auth/pair-requests', mayDecide, handle(() => ({ requests: waitingRequests() })));
    router.post('/api/auth/pair-requests/:request_id/approve', audited('pair-request-approved', (req) => ({ request_id: req.params.request_id })), mayDecide,
        handle((req) => approveRequest(req.params.request_id, approver(req))));
    router.post('/api/auth/pair-requests/:request_id/deny', audited('pair-request-denied', (req) => ({ request_id: req.params.request_id })), mayDecide,
        handle((req) => denyRequest(req.params.request_id, approver(req))));
    return router;
}

/**
 * @param {object} o
 * @param {number|string} o.port     this server's port, for a link's default address
 * @param {string}        o.bindHost where it listens at start: a link made here opens it at an address it answers
 */
export function createLockedAuthRouter({ port, bindHost }) {
    const router = express.Router();
    // A link uses the machine's name by default (D19) - or localhost when this
    // server listens only on this computer, where the name would not answer.
    // Where it listens NOW: a locked server can change that (lib/listen.js).
    const defaultAddress = () => `http://${isLoopbackHost(listeningHost() || bindHost) ? 'localhost' : machineName()}:${port}`;
    // A LINK IS FOR A NAME, NEVER FOR localhost (Design 1): one made on a page at
    // localhost would open only on this computer. It carries the address
    // clarity-pair uses - the machine's name, or localhost when nothing else answers.
    const linkAddress = (asked) => {
        const at = originOf(asked);
        return at && isLoopbackHost(new URL(at).hostname.replace(/^\[|\]$/g, '')) ? defaultAddress() : asked;
    };

    router.get('/api/auth/whoami', keyed, handle((req) => whoami(req.auth_key_id)));

    router.get('/api/auth/keys', keyed, handle(() => listRecords()));

    router.delete('/api/auth/keys/:key_id', audited('key-retire', (req) => ({ key_id: req.params.key_id })), keyed,
        handle((req) => removeKey(req.params.key_id)));

    router.post('/api/auth/pair', audited('pair-code-issued'), keyed, handle((req) => {
        const { label = null, address = null } = req.body || {};
        return issueLink({ address: linkAddress(address || `${req.protocol}://${req.headers.host}`), issued_by: req.auth_key_id, label });
    }));

    router.post('/api/auth/pair/redeem', audited('pair-code-redeemed'), handle((req) => {
        const { code, device_id, device_name } = req.body || {};
        return redeemLink(code, { device_id, device_name }, req.ip);
    }));

    // THE RECORDS EVERY MEMBER HOLDS (7.8): read by a page (Settings > Devices,
    // the members it gives its key to). The members exchange them themselves,
    // signed, at each fleet sync (lib/fleet.js); every device a member adds is
    // said and logged (lib/serverSet.js take).
    router.get('/api/auth/key-records', keyed, handle(() => keyRecords()));

    // "ASK TO PAIR" (7.5). The approver is the key that calls - never the requester.
    router.post('/api/auth/pair-requests', audited('pair-request-made'), handle((req) => {
        const { device_id, device_name } = req.body || {};
        return askToPair({ device_id, device_name }, req.ip);
    }));
    // Deciding them: the one set of decision routes, which an unlocked server mounts alone.
    router.use(createRequestDecisionRouter());

    // THE CLARITY-PAIR COMMAND (4.7): it trusts the local machine - anything that
    // can run a program here can run it - and it is LOUD: every page hears it.
    router.post('/api/auth/pair/local', (req, res, next) => {
        if (isTrueLoopbackRequest(req, { browser: false })) return next();
        res.status(403).json({ ok: false, error: 'clarity-pair works only on the server\'s own machine, as a command' });
    }, audited('pair-link-by-command', (req) => ({ account: String(req.body?.account || '').slice(0, 64) || null })), handle((req) => {
        const { first = false, address = null, label = null, account = null } = req.body || {};
        if (first && hasDeviceKey()) throw new AuthKeyError(409, 'This server already has a paired device; run clarity-pair without --first to make another link');
        if (address && !originOf(address)) throw new AuthKeyError(400, 'Type the address as http://name:port, such as http://home-server:3001.');
        const made = issueLink({ address: address || defaultAddress(), by_command: true, label });
        sayCommandLink(String(account || '').slice(0, 64) || null);
        return made;
    }));

    // "USE THIS BROWSER" (Design 1) - and, since rc20, a first visit that pairs by
    // itself, with the same request: the same power as clarity-pair, for a page at
    // localhost on this computer, and as loud - recorded, and every page hears it.
    router.post('/api/auth/pair/this-browser', (req, res, next) => {
        if (isThisComputerPageRequest(req)) return next();
        res.status(403).json({ ok: false, error: "A browser pairs without a link only on the server's own computer, at localhost" });
    }, audited('pair-this-browser'), handle((req) => {
        const { device_id, device_name, first } = req.body || {};
        return pairThisBrowser({ device_id, device_name }, req.ip, { first: first === true });
    }));

    return router;
}
