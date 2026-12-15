/**
 * WHAT HAPPENED TO EACH AGENT, in words (services/updatePhases.js describeAgents),
 * from the updater's result. Every agent that changed is named with its versions,
 * every one that did not is named with why, the rest are counted - so a person
 * who is not at the machine hears the whole outcome once.
 */
const { describeAgents, updatePhaseWords, updatePhaseAnnouncement } = require('../../src/services/updatePhases.js')

const a = (name, label, state, from, to, ok = true, error = null) => ({ name, label, state, from, to, ok, error })

test('updated and installed agents with their versions; those not updated with why; the rest counted', () => {
  expect(describeAgents([
    a('claude', 'Claude Code', 'updated', '2.1.302', '2.1.312'),
    a('grok', 'Grok', 'installed', null, '1.0.70'),
    a('az', 'Azure CLI', 'skipped', '2.90.0', '2.91.0', false, 'needs admin (installed for all users)'),
    a('codex', 'Codex CLI', 'current', '0.165.0', '0.165.0'),
    a('copilot', 'GitHub Copilot CLI', 'current', '1.0.105', '1.0.105'),
    a('gh', 'GitHub CLI', 'not-installed', null, null)
  ])).toBe('Agents: Claude Code 2.1.302 to 2.1.312, Grok installed (1.0.70). Not updated: Azure CLI (needs admin (installed for all users)). 2 already current.')
})

test('everything current is said plainly', () => {
  expect(describeAgents([a('claude', 'Claude Code', 'current', '2.1.312', '2.1.312'), a('codex', 'Codex CLI', 'current', '0.165.0', '0.165.0')]))
    .toBe('All 2 agents already current.')
})

test('nothing when the agents were not part of the update', () => {
  expect(describeAgents(undefined)).toBeNull()
  expect(describeAgents([])).toBeNull()
})

test('the agents phase has its own words', () => {
  expect(updatePhaseWords('agents')).toBe('restarting to update the agents')
  expect(updatePhaseAnnouncement('server-a', 'agents')).toBe('server-a is restarting to update its agents')
})
