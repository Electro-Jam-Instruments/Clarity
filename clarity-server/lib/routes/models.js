/**
 * /api/models — THE model catalog, served by the server.
 *
 * WHY THIS EXISTS (docs/TODOs/017): the catalog used to be compiled into the
 * FRONTEND BUNDLE, so adding a model meant a rebuild, a release and a redeploy —
 * for what is only data. Releases v0.6.17 through v0.6.21 were largely that.
 *
 * It also could not be CORRECT. What is available depends on the machine and the
 * account: Copilot Free exposes 12 models where a paid tier exposes ~29, and Grok
 * access is tied to subscription tier. One list compiled into the app is wrong
 * for somebody by definition. Sessions run on the SERVER, so the server is the
 * thing that knows.
 *
 * The layers and how they resolve live in ../modelCatalog/. This file is only
 * the two endpoints.
 */

import express from 'express';
import {
    buildCatalog,
    refreshCatalogSources,
    whenLiveQueriesSettled
} from '../modelCatalog/index.js';

const router = express.Router();

router.get('/api/models', async (req, res) => {
    try {
        // Wait for the FIRST round of live queries, and only that round — it is
        // already settled by the time any normal request arrives. Without this, a
        // client connecting while the server is still starting would be told no
        // agent offers any model, and keep that until it next asked.
        await whenLiveQueriesSettled();
        res.json(buildCatalog());
    } catch (error) {
        // A catalog failure must never take the app down: the page then offers
        // no models for this server, and sessions run their agent's default.
        console.error('[API] Failed to build the model catalog:', error.message);
        res.status(500).json({ error: 'Failed to build the model catalog' });
    }
});

// Re-read every source — models.json AND the live queries — without restarting.
// Mirrors /api/reload-projects: edit the file (or sign in to an agent), hit
// reload, the picker updates. A restart would drop every running session.
router.post('/api/reload-models', async (req, res) => {
    console.log('[API] Reloading the model catalog...');

    try {
        await refreshCatalogSources();
        const catalog = buildCatalog();

        console.log(`[API] Model catalog reloaded (${Object.entries(catalog.agents).map(([t, a]) => `${t}:${a.source}`).join(' ')})`);

        res.json({
            success: true,
            message: 'Reloaded the model catalog',
            catalog,
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error('[API] Failed to reload the model catalog:', error);
        res.status(500).json({
            success: false,
            error: error.message,
            timestamp: new Date().toISOString()
        });
    }
});

export default router;
