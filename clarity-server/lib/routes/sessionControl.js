// clarity-server/lib/routes/sessionControl.js
//
// CLARITY TO CLARITY CONTROL (TODO 023, 4.5, 7.3 and 7.10), on a locked server:
//
//   GET  /api/security/session-control   the switch, whether this system can
//                                        give passes, the sessions with a pass,
//                                        and those waiting for their turn to end
//   PUT  /api/security/session-control  {session_control: true | false}
//                                        any device key - never a session pass
//   POST /api/fleet/check-pass  {pass_hash}   a joined server asks, signed, by
//                                        the pass's hash - never the pass:
//                                        { valid, session_name, server_id } or { valid: false }
//
// On a server that is not locked none of these answer (404).

import express from 'express';
import { isLocked } from '../access.js';
import { setSwitch, sessionControlState, checkPassForMember } from '../sessionControl.js';
import { recordControl, callerFromRequest } from '../controlLog.js';

function answer(fn) {
    return (req, res) => {
        try {
            res.json({ ok: true, ...fn(req) });
        } catch (e) {
            const status = Number.isInteger(e.status) ? e.status : 500;
            if (status === 500) console.error(`[PASS] ${req.method} ${req.path} failed: ${e.message}`);
            res.status(status).json({ ok: false, error: e.message });
        }
    };
}

/** Locked, and a device key (a pass never gets here: lib/auth.js refuses it first). */
function deviceKey(req, res, next) {
    if (!isLocked()) return next('route');
    if (!req.auth_key_id) return res.status(401).json({ ok: false, error: 'This server needs pairing' });
    next();
}

export function createSessionControlRouter() {
    const router = express.Router();

    router.get('/api/security/session-control', deviceKey, answer(() => sessionControlState()));

    router.put('/api/security/session-control', deviceKey,
        (req, res, next) => { recordControl('session-control-change', callerFromRequest(req), { session_control: (req.body || {}).session_control }); next(); },
        answer((req) => setSwitch((req.body || {}).session_control)));

    router.post('/api/fleet/check-pass', (req, res, next) => {
        if (!isLocked()) return next('route');
        if (!req.auth_member) return res.status(401).json({ ok: false, error: 'Only a joined server asks this' });
        next();
    }, answer((req) => checkPassForMember((req.body || {}).pass_hash)));

    return router;
}
