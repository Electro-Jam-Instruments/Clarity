// clarity-server/lib/routes/clientLog.js
//
// A place for the BROWSER to record something the server log can keep.
//
// WHY THIS EXISTS (2026-10-09): the edit field's insertion point is reported to
// move while typing, and it cannot be reproduced here — twenty-four headless
// rounds across both agents, five content shapes, continuous real keystrokes,
// and the caret held every time. The difference between this machine and the
// one it happens on is a screen reader, which cannot be simulated.
//
// So the evidence has to come from the real session. The browser console is the
// wrong place to put it: reading a console is not reasonable for a screen-reader
// user mid-task. Posting it here means the record lands in the server's own log,
// which can be read back afterwards without the user hunting for anything.
//
// DELIBERATELY DUMB: it logs, and nothing else. It stores no state, answers no
// questions, and is bounded so a runaway client cannot fill a disk.

import express from 'express';
import { requireKey } from '../auth.js';
import { isLocked } from '../access.js';
import { isTrueLoopbackRequest } from '../localTrust.js';

const router = express.Router();

// A client with a bug in it must not be able to flood the log. Both limits are
// per-process and deliberately crude — this is a diagnostic, not a service.
const MAX_ENTRY_CHARS = 2000;
const MAX_ENTRIES_PER_MINUTE = 120;

let windowStart = Date.now();
let windowCount = 0;

function overBudget() {
    const now = Date.now();
    if (now - windowStart > 60_000) {
        windowStart = now;
        windowCount = 0;
    }
    windowCount += 1;
    return windowCount > MAX_ENTRIES_PER_MINUTE;
}

/**
 * POST /api/client-log  { tag, data }
 *
 * Always answers 204, even when it dropped the entry. A diagnostic that makes
 * the caller handle failures would change the behaviour it is trying to observe.
 */
router.post('/api/client-log', (req, res) => {
    try {
        const { tag, data } = req.body || {};
        if (!overBudget()) {
            const body = typeof data === 'string' ? data : JSON.stringify(data ?? {});
            console.log(`[CLIENT] ${String(tag || 'log').slice(0, 60)} ${body.slice(0, MAX_ENTRY_CHARS)}`);
        }
    } catch {
        // A malformed diagnostic is not worth a 500 — or a stack trace in the
        // log it is meant to be keeping readable.
    }
    res.status(204).end();
});

/**
 * WHAT DO THIS SERVER'S PAGES SEE? POST /api/client-view/request asks
 * every page connected to this server, once, to post its server list as it
 * sees it - each answers with one "[CLIENT] server-view {...}" line here
 * (frontend services/serverView.js). For the owner's agent, which reads this
 * log: no new storage and no read endpoint.
 *
 * WHO MAY ASK: locked, a caller with a key (the key middleware has already
 * refused any without one; a member's signed request is no key here); unlocked,
 * only a script on this computer (loopback, no browser Origin, no proxy).
 */
let askPages = null;
export function setViewRequester(fn) { askPages = fn; }

router.post('/api/client-view/request', (req, res) => {
    if (isLocked()) {
        if (!requireKey(req, res, { ok: false, error: 'A key is needed to ask the pages for their view' })) return;
    } else if (!isTrueLoopbackRequest(req)) {
        return res.status(403).json({ ok: false, error: 'Only a program on this computer may ask the pages for their view' });
    }
    const pages = askPages ? askPages() : 0;
    console.log(`[CLIENT] server-view asked of ${pages} page connection(s)`);
    res.json({ ok: true, pages });
});

export default router;
