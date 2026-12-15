// frontend/src/services/updatePhases.js
//
// WHAT AN UPDATE IS DOING, in words - one home for the rail, the server menu and
// the announcements (2026-10-23). The updater reports each real step
// (scripts/update-swap.ps1 -> POST /api/update/progress -> 'server-update-state'):
//   starting -> downloading -> installing -> building -> verifying -> switching
// 'staging' is what updaters before 0.7.40 report for download + install + build
// together; a fleet mixes versions while it updates, so it is still understood.

export const UPDATE_PHASE_WORDS = {
  starting: 'starting',
  downloading: 'downloading',
  installing: 'installing packages',
  building: 'building',
  staging: 'building the new version',
  verifying: 'checking the new version',
  switching: 'restarting to switch over',
  agents: 'restarting to update the agents'
}

/**
 * WHAT HAPPENED TO EACH AGENT, from the updater's result (scripts/update-agents.ps1):
 * every one updated or installed named with its versions, every one that was not
 * named with why, and the rest counted. Null when no agents were part of it.
 *   "Agents: Claude Code 2.1.302 to 2.1.312, Grok 1.0.50 to 1.0.70. Not updated:
 *    Azure CLI (needs admin). 3 already current."
 */
export function describeAgents(agents) {
  if (!Array.isArray(agents) || !agents.length) return null
  const changed = agents.filter(a => a.state === 'updated' || a.state === 'installed')
    .map(a => a.state === 'installed' ? `${a.label} installed (${a.to})` : `${a.label} ${a.from} to ${a.to}`)
  const missed = agents.filter(a => a.ok === false).map(a => `${a.label} (${a.error || a.state})`)
  const current = agents.filter(a => a.state === 'current').length
  const parts = []
  if (changed.length) parts.push(`Agents: ${changed.join(', ')}.`)
  if (missed.length) parts.push(`Not updated: ${missed.join('; ')}.`)
  if (current) parts.push(changed.length || missed.length ? `${current} already current.` : `All ${current} agents already current.`)
  return parts.join(' ') || null
}

/** The words for a phase, or the phase itself if it is new to this app. */
export function updatePhaseWords(phase) {
  return UPDATE_PHASE_WORDS[phase] || phase || 'updating'
}

/**
 * What to SAY when an update moves to a phase - once per phase - or null.
 * Downloading names the version; restarting says what it means for sessions.
 */
export function updatePhaseAnnouncement(name, phase, update = {}) {
  const to = update.to ? ` ${update.to}` : ''
  switch (phase) {
    case 'starting': return `${name} is updating`
    case 'downloading': return `${name}: downloading${to}`
    case 'installing': return `${name}: installing packages`
    case 'building': return `${name}: building`
    case 'staging': return `${name}: building the new version`
    case 'verifying': return `${name}: checking the new version`
    case 'switching': return `${name} is restarting to finish the update${update.to ? ` to ${update.to}` : ''}`
    case 'agents': return `${name} is restarting to update its agents`
    case 'failed': return `${name}: the update failed before switching, nothing changed${update.message ? `. ${update.message}` : ''}`
    default: return null
  }
}
