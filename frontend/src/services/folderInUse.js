// frontend/src/services/folderInUse.js
//
// IS THIS PROJECT IN USE ON ANOTHER CLARITY SERVER ON ITS MACHINE? (rc20)
// Asked of the project's own server BEFORE a send that would start a session
// takes the person's message (components/SessionUI.jsx): in use there, the
// text stays in the box, nothing is shown as sent, and the page says
// "<Project> is already running on Clarity production, port 3001. Stop it
// there first, or use it there." The server makes the same checks a start
// makes (GET /api/projects/:id/elsewhere). The words: shared/config/folderInUse.js.

/**
 * @param {string} serverUrl  the project's server
 * @param {string} projectId  that server's project_id (not a composite key)
 * @returns {Promise<{ project, role, port, server_name }|null>} null: not in use
 *   elsewhere, or no answer (an older server) - the start itself then says why
 */
export async function inUseElsewhere(serverUrl, projectId) {
  if (!serverUrl || !projectId) return null
  try {
    const r = await fetch(`${serverUrl}/api/projects/${encodeURIComponent(projectId)}/elsewhere`)
    if (!r.ok) return null
    return (await r.json())?.elsewhere || null
  } catch {
    return null
  }
}
