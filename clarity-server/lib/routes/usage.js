// clarity-server/lib/routes/usage.js
//
// GET /api/projects/:project_id/usage?from=&to= - the tokens a project's
// sessions used between two times (#171; lib/tokenUsage.js). Read-only. Like
// GET /api/activity it needs a device key on a locked server.

import express from 'express';
import { requireKey } from '../auth.js';
import { pluginUsage } from '../plugins.js';
import { sumUsage } from '../tokenUsage.js';
import { projectStore } from './projects.js';

const router = express.Router();

router.get('/api/projects/:project_id/usage', async (req, res) => {
    const refuse = (status, error, message) => res.status(status).json({ success: false, error, message });
    if (!requireKey(req, res, { success: false, error: 'unauthorized', message: 'Reading what a project used needs a valid key' })) return;
    const project = Object.hasOwn(projectStore, req.params.project_id) ? projectStore[req.params.project_id] : null;
    if (!project) return refuse(404, 'not_found', `Project '${req.params.project_id}' not found`);
    const from = new Date(req.query.from), to = req.query.to === undefined ? new Date() : new Date(req.query.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
        return refuse(400, 'validation_error', 'from and to must be times, such as 2026-01-31T09:00:00Z, and from must be before to');
    }
    try {
        const entries = await pluginUsage(project.session_type, { cwd: project.working_dir, from, to });
        res.json({
            success: true, project_id: project.project_id, agent: project.session_type, from: from.toISOString(), to: to.toISOString(),
            ...(entries ? sumUsage(entries) : { main: null, sub_agents: null })
        });
    } catch (e) {
        refuse(500, 'server_error', e.message);
    }
});

export default router;
