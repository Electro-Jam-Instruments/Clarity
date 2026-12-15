// clarity-server/lib/routes/joins.js
//
// JOINING SERVERS, ON A LOCKED SERVER (TODO 023, 7.6; lib/joins.js).
// lib/server.js mounts this router for a locked server only: an unlocked one
// joins nothing (404).
//
// On the server that joins (D), from its own page:
//   POST   /api/fleet/join   {name} | {address} | {join_link}   (any device key)
//          -> { request_id, code_spoken, expires_at, target }, or for a join link
//             { decision: "approved", target }, or { ok: false, reason: "not-found" |
//             "already-member" | "needs-network" | "rate-limited" | "link-unknown" | "not-a-join-link" }
//          Both carry collect_secret, for the page that asked alone.
//          The decision reaches D's pages as join-decided (no key in it).
//   POST   /api/fleet/join/result   {collect_secret}   (public, request guard)
//          the decision held for the page that asked - approved: with
//          browser_key, its key from the set - once; { decision: "waiting" } until then
//   DELETE /api/fleet/join                                       withdraw a waiting request (any device key)
// On the server joined (A):
//   POST   /api/fleet/join-requests   {server_id, server_name, role, addresses, boot_id, browser}
//          another server asks (public, request guard, rate limits); A makes the code
//   POST   /api/fleet/join-requests/:request_id/collect  {request_secret, asker, nonce}   (public)
//          answers when the request is decided, SIGNED by this server for the
//          asker over its nonce; approved: { server, members, records,
//          browser_key: { key_id, key_name } } - no key. "link" with
//          {link_id, server, proof, asker, nonce}: the join link's id, the joining
//          server's word on itself as a string, and its proof that it holds the
//          link's code - never the code itself (review H1): joined at once.
//   POST   /api/fleet/join-requests/:request_id/cancel   {request_secret}   (public)
//   POST   /api/fleet/join-link                             a one-time join link (any device key)
// Approve and deny are the pairing request routes (lib/routes/authKeys.js), kind "server".

import express from 'express';
import { startJoin, cancelWaiting, askedToJoin, collect, cancelled, issueJoinLink, collectResult, signedCollectAnswer } from '../joins.js';
import { recordControl, callerFromRequest } from '../controlLog.js';
import { headerDevice } from '../keyUsage.js';

function keyed(req, res, next) {
    if (req.auth_key_id) return next();
    res.status(401).json({ ok: false, error: 'This server needs pairing' });
}

function audited(action) {
    return (req, res, next) => { recordControl(action, callerFromRequest(req), { request_id: req.params?.request_id || null }); next(); };
}

function handle(fn, { signed = false } = {}) {
    return async (req, res) => {
        const send = (status, body) => res.status(status).json(signed ? signedCollectAnswer(req.body || {}, status, body) : body);
        try {
            const out = await fn(req);
            send(out?.ok === false ? 409 : 200, { ok: true, ...out });
        } catch (e) {
            const status = Number.isInteger(e.status) ? e.status : 500;
            if (status === 500) console.error(`[AUTH] ${req.method} ${req.path} failed: ${e.message}`);
            send(status, { ok: false, error: e.message, ...(e.reason ? { reason: e.reason } : {}), ...(e.retry_after ? { retry_after: e.retry_after } : {}) });
        }
    };
}

export function createJoinRouter() {
    const router = express.Router();
    router.post('/api/fleet/join', audited('join-asked'), keyed, handle((req) => {
        const device = headerDevice(req.headers);
        return startJoin(req.body || {}, { device_id: device.device_id, device_name: device.device_name || req.auth_key_name });
    }));
    router.delete('/api/fleet/join', keyed, handle(() => cancelWaiting()));
    router.post('/api/fleet/join/result', handle((req) => collectResult(req.body || {})));
    router.post('/api/fleet/join-requests', audited('join-request-made'), handle((req) => askedToJoin(req.body || {}, req.ip)));
    router.post('/api/fleet/join-requests/:request_id/collect', audited('join-collected'), handle((req) => collect(req.params.request_id, req.body || {}, req.ip), { signed: true }));
    router.post('/api/fleet/join-requests/:request_id/cancel', handle((req) => cancelled(req.params.request_id, req.body || {})));
    router.post('/api/fleet/join-link', audited('join-link-issued'), keyed, handle((req) => issueJoinLink({ issued_by: req.auth_key_id, address: `${req.protocol}://${req.headers.host}` })));
    return router;
}
