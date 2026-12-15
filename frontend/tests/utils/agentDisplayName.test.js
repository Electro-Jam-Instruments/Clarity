/**
 * The names agents are CALLED by. These are spoken: the toolbar label, the
 * "Ask <agent>" placeholder and the status sentence all reach a screen reader,
 * so a renamed session type must never change what is heard.
 */
import { SESSION_TYPES, getAgentDisplayName } from '@shared/config/sessionTypes.js'

describe('getAgentDisplayName', () => {
  test('Claude Code is session type claude, and is called "Claude Code"', () => {
    expect(SESSION_TYPES).toContain('claude')
    expect(SESSION_TYPES).not.toContain('cli')
    expect(getAgentDisplayName('claude')).toBe('Claude Code')
  })

  test('every ACP agent keeps its spoken name', () => {
    expect(getAgentDisplayName('copilot')).toBe('Copilot')
    expect(getAgentDisplayName('grok')).toBe('Grok')
    expect(getAgentDisplayName('codex')).toBe('Codex')
  })

  test('every session type has a name of its own, not its raw value', () => {
    for (const type of SESSION_TYPES) {
      expect(getAgentDisplayName(type)).not.toBe(type)
    }
  })
})
