// Drafts only. A project's model and effort are saved on its SERVER
// (projects.json, 2026-10-29), not here: a browser's copy never reached the
// other devices.

const DRAFT_KEY_PREFIX = 'clarity-draft-'

/**
 * Get saved draft for a specific project
 * @param {string} projectId - Project identifier
 * @returns {string} Saved draft content (markdown) or empty string
 */
export function getDraft(projectId) {
  if (!projectId) return ''
  try {
    return localStorage.getItem(`${DRAFT_KEY_PREFIX}${projectId}`) || ''
  } catch (e) {
    return ''
  }
}

/**
 * Save draft content for a specific project
 * @param {string} projectId - Project identifier
 * @param {string} content - Draft content (markdown)
 */
export function saveDraft(projectId, content) {
  if (!projectId) return
  const key = `${DRAFT_KEY_PREFIX}${projectId}`
  try {
    if (content && content.trim()) {
      localStorage.setItem(key, content)
    } else {
      localStorage.removeItem(key)
    }
  } catch (e) {
    // Storage quota exceeded or unavailable - silently fail
  }
}

/**
 * Clear saved draft for a specific project
 * @param {string} projectId - Project identifier
 */
export function clearDraft(projectId) {
  if (!projectId) return
  try {
    localStorage.removeItem(`${DRAFT_KEY_PREFIX}${projectId}`)
  } catch (e) {
    // Ignore errors
  }
}
