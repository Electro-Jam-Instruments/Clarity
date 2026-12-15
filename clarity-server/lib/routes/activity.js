// clarity-server/lib/routes/activity.js
//
// GET /api/activity - IS IT QUIET? (lib/activity.js). Read-only. It names
// projects and the commands sessions are running, so like updating it needs a
// device key on a locked server (not a session pass or the server-to-server
// key); an unlocked server checks nothing.

import express from 'express';
import { requireKey } from '../auth.js';
import { readActivity } from '../activity.js';

const router = express.Router();

router.get('/api/activity', async (req, res) => {
    if (!requireKey(req, res, { ok: false, error: 'Reading what this server is doing needs a valid key' })) return;
    try {
        res.json({ ok: true, ...(await readActivity()) });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

export default router;
