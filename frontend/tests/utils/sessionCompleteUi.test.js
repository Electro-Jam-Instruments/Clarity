/**
 * Claude CLI session-complete contract (RootSessionUI) — pure helpers
 * used by CopilotSessionUI for Copilot + Grok ACP sessions.
 */

import {
  normalizeForSessionCompleteComparison,
  buildSessionCompleteAnnouncement,
  shouldCopySessionCompleteToPrompt,
  getSessionCompletePromptBody
} from '../../src/utils/sessionCompleteUi.js'

describe('sessionCompleteUi (Claude CLI RootSessionUI parity)', () => {
  describe('buildSessionCompleteAnnouncement', () => {
    it('speaks short summary + Completed for new content', () => {
      const body =
        'Fixed the auth null check and added a test.\n\n' +
        'Details: updated middleware.js and added regression coverage in auth.test.js.\n' +
        'Please review the PR when ready.'
      const spoken = buildSessionCompleteAnnouncement(body, null)
      expect(spoken).toMatch(/Completed$/)
      // Summary mode should not dump the entire body
      expect(spoken.length).toBeLessThan(body.length + 30)
      expect(spoken.toLowerCase()).toContain('auth')
    })

    it('only says Completed when assistant_text already covered the body', () => {
      const body = 'All tests passed for the login flow.'
      const prior = normalizeForSessionCompleteComparison(body)
      expect(buildSessionCompleteAnnouncement(body, prior)).toBe('Completed')
    })

    it('falls back to Completed for empty body', () => {
      expect(buildSessionCompleteAnnouncement('', null)).toBe('Completed')
    })
  })

  describe('shouldCopySessionCompleteToPrompt', () => {
    const sessionResult = {
      id: 'r1',
      type: 'session_result',
      primary_category: 'SESSION',
      secondary_type: 'session_result',
      text_content: 'Summary line.\n\nPlease confirm ports 3003 and 5175.',
      is_history: false
    }

    it('copies session_result when allowed (desktop)', () => {
      expect(shouldCopySessionCompleteToPrompt(sessionResult, { allowed: true, isIOS: false })).toBe(true)
    })

    it('does NOT copy a cancelled turn ("Stopped") into the prompt box', () => {
      // The stop confirmation reuses session_result but carries stopReason 'cancelled'
      // — it's an acknowledgement, not content, so it must never auto-copy.
      expect(shouldCopySessionCompleteToPrompt(
        { ...sessionResult, text_content: 'Stopped', metadata: { stop_reason: 'cancelled' } },
        { allowed: true, isIOS: false }
      )).toBe(false)
    })

    it('does not copy session_result on iOS', () => {
      expect(shouldCopySessionCompleteToPrompt(sessionResult, { allowed: true, isIOS: true })).toBe(false)
    })

    it('copies requiresUserInput even on iOS', () => {
      expect(shouldCopySessionCompleteToPrompt(
        { ...sessionResult, type: 'text', primary_category: 'ASSISTANT', secondary_type: 'assistant_text', requires_user_input: true },
        { allowed: true, isIOS: true }
      )).toBe(true)
    })

    it('skips history and synthetic compact summaries', () => {
      expect(shouldCopySessionCompleteToPrompt(
        { ...sessionResult, is_history: true },
        { allowed: true, isIOS: false }
      )).toBe(false)
      expect(shouldCopySessionCompleteToPrompt(
        { ...sessionResult, isSynthetic: true },
        { allowed: true, isIOS: false }
      )).toBe(false)
    })

    it('requires allowed flag (real-time gate)', () => {
      expect(shouldCopySessionCompleteToPrompt(sessionResult, { allowed: false, isIOS: false })).toBe(false)
    })
  })

  describe('getSessionCompletePromptBody', () => {
    it('prefers textContent for full prompt insert', () => {
      expect(getSessionCompletePromptBody({
        text_content: 'Full wrap-up with questions.',
        content: 'short'
      })).toBe('Full wrap-up with questions.')
    })
  })
})

describe('a turn with no reply text (a Codex /compact)', () => {
  it('says "Completed" once, not twice', () => {
    const { buildSessionCompleteAnnouncement } = require('../../src/utils/sessionCompleteUi.js')
    expect(buildSessionCompleteAnnouncement('Completed')).toBe('Completed')
    expect(buildSessionCompleteAnnouncement('Done. Ready.')).toMatch(/Completed$/)
  })
})
