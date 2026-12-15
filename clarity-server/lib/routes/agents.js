/**
 * /api/agents — which agents can THIS machine actually run (017 Phase 6).
 *
 * The sibling of /api/models: that one says which models an agent offers, this
 * one says whether the agent is there and signed in at all. Both are per-server
 * because both are properties of the machine the session runs on.
 *
 * Shape:
 *   { agents: { claude|copilot|grok|codex: { state, detail, account? } } }
 * where state is 'ready' | 'unauthenticated' | 'missing'.
 *
 * THREE STATES, not a boolean, because they need different words in the UI:
 * "not installed" is a different problem from "installed but signed out", and
 * telling someone to install software they already have is worse than useless.
 */

import express from 'express';
import { getAgents, refreshAgents } from '../agents/index.js';
import { agentsInUse } from '../agents/inUse.js';
import { settingConflicts } from '../config.js';

const router = express.Router();

router.get('/api/agents', async (req, res) => {
    try {
        res.json({ agents: await getAgents() });
    } catch (error) {
        // Never fatal. A client that cannot learn what is available should fall
        // back to offering everything — the old behaviour — rather than offering
        // nothing and looking broken.
        console.error('[API] Failed to detect agents:', error.message);
        res.status(500).json({ error: 'Failed to detect agents' });
    }
});

// WHAT RUNS (2026-10-29): each agent's program as a session launches it, and its
// version - and any setting .env names differently than the service does.
router.get('/api/agents/in-use', async (req, res) => {
    try {
        res.json({ ok: true, agents: await agentsInUse(), conflicts: settingConflicts() });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

// Re-probe without a restart: sign in to an agent, hit reload, it becomes
// offerable. Mirrors /api/reload-models.
router.post('/api/reload-agents', async (req, res) => {
    console.log('[API] Re-detecting agents...');

    try {
        const agents = await refreshAgents();
        console.log(`[API] Agents: ${Object.entries(agents).map(([t, a]) => `${t}:${a.state}`).join(' ')}`);
        res.json({ success: true, agents, timestamp: new Date().toISOString() });
    } catch (error) {
        console.error('[API] Failed to re-detect agents:', error);
        res.status(500).json({ success: false, error: error.message, timestamp: new Date().toISOString() });
    }
});

export default router;
