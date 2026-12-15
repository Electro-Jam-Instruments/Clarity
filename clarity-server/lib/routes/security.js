// clarity-server/lib/routes/security.js
//
// A LOCKED SERVER'S SETTINGS (TODO 023, 7.10). An unlocked server has none:
// each answers 409 there.
//
//   GET  /api/security                   a locked server's settings (7.10); any key
//   PUT  /api/security/listen  {listen: "network" | "this-computer"}
//                                        where it listens, at once (4.8, 7.7); any
//                                        key, or clarity-access open-network /
//                                        close-network as a direct local script
//
// Each change is a control action: recorded, with the caller, before it runs.

import express from 'express';
import { isLocked, setListen, listenState } from '../access.js';
import { isTrueLoopbackRequest } from '../localTrust.js';
import { firewallRule, endConnectionsFromOtherMachines } from '../listen.js';
import { serverIdentity } from '../serverIdentity.js';
import { sessionControlState } from '../sessionControl.js';
import { recordControl, callerFromRequest } from '../controlLog.js';

const audited = (action) => (req, res, next) => { recordControl(action, callerFromRequest(req)); next(); };

function answer(fn) {
    return async (req, res) => {
        try {
            res.json({ ok: true, ...(await fn(req)) });
        } catch (e) {
            const status = Number.isInteger(e.status) ? e.status : 500;
            if (status === 500) console.error(`[AUTH] ${req.method} ${req.path} failed: ${e.message}`);
            res.status(status).json({ ok: false, error: e.message });
        }
    };
}

/** Locked, and the caller holds a key it accepts. */
function lockedKey(req, res, next) {
    if (!isLocked()) return res.status(409).json({ ok: false, error: 'This server is not locked' });
    if (!req.auth_key_id) return res.status(401).json({ ok: false, error: 'This server needs pairing' });
    next();
}

/** @param {{ port: number }} o  this server's port: its firewall rule is named by it */
export function createSecurityRouter({ port }) {
    const router = express.Router();

    // A LOCKED SERVER'S SETTINGS (7.10): where it listens, and Clarity to
    // Clarity control with the passes it has handed out (stage 6).
    router.get('/api/security', lockedKey, answer(() => {
        const me = serverIdentity();
        const control = sessionControlState();
        return { server_id: me.server_id, server_name: me.server_name, ...listenState(), session_control: control.session_control, available: control.available, passes: control.passes, restarts_waiting: control.restarts_waiting };
    }));

    // WHERE IT LISTENS (4.8). The answer is sent before connections from other
    // machines are ended, so a page there that asked hears how it went.
    router.put('/api/security/listen', audited('listen-change'), (req, res, next) => {
        if (!isLocked()) return res.status(409).json({ ok: false, error: 'This server is not locked; it listens where its BIND_HOST says' });
        if (req.auth_key_id || isTrueLoopbackRequest(req, { browser: false })) return next();
        res.status(401).json({ ok: false, error: 'This server needs pairing' });
    }, async (req, res) => {
        try {
            const { listen } = await setListen((req.body || {}).listen);
            if (listen === 'this-computer') res.once('finish', () => endConnectionsFromOtherMachines());
            res.json({ ok: true, listen, firewall_rule: await firewallRule(port) });
        } catch (e) {
            const status = Number.isInteger(e.status) ? e.status : 500;
            if (status === 500) console.error(`[AUTH] ${req.method} ${req.path} failed: ${e.message}`);
            res.status(status).json({ ok: false, error: e.message });
        }
    });

    return router;
}
