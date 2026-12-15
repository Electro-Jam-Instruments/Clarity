// clarity-server/lib/routes/kokoroVoice.js
//
// THE KOKORO VOICE ADD-ON, OVER HTTP (lib/kokoroAddon.js does the work).
//
//   GET  /addons/kokoro/*            the add-on's files, to any page: public, like
//                                    the app itself (they hold no secrets), and
//                                    readable across origins, so another
//                                    server's page and a dev page load it from
//                                    this server too.
//   GET  /api/kokoro-voice           its state (kokoroStatus)
//   POST /api/kokoro-voice/install   fetch it from this server's channel; needs a
//                                    key on a locked server, as an update does. No
//                                    path or address comes from the caller.

import express from 'express';
import { codeDir } from '../installLayout.js';
import { requireKey } from '../auth.js';
import { addonPaths, isInstalled, kokoroStatus, startInstall } from '../kokoroAddon.js';
import { getCurrentVersion } from '../update-checker.js';

/** The add-on's files, mounted BEFORE the keys (lib/server.js). */
export function createKokoroAddonStatic() {
    const router = express.Router();
    router.use('/addons/kokoro', (req, res, next) => {
        const root = codeDir();
        if (!isInstalled(root, getCurrentVersion())) return res.status(404).type('text').send('The Kokoro voice is not installed on this server');
        return express.static(addonPaths(root).dir, {
            index: false,
            setHeaders: (r) => {
                r.set('Access-Control-Allow-Origin', '*');
                r.set('Cache-Control', 'no-cache');
            }
        })(req, res, () => res.status(404).type('text').send('Not found'));
    });
    return router;
}

const router = express.Router();

router.get('/api/kokoro-voice', (req, res) => res.json(kokoroStatus()));

router.post('/api/kokoro-voice/install', (req, res) => {
    if (!requireKey(req, res, { error: 'Installing the Kokoro voice needs a valid key' })) return;
    const status = kokoroStatus();
    if (status.state === 'unavailable') return res.status(409).json(status);
    if (status.state !== 'installed') startInstall({ why: 'asked from the app' });
    res.status(202).json(kokoroStatus());
});

export default router;
