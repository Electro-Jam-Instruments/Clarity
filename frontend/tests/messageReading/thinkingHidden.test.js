/**
 * SHOW THINKING (Brett, 2026-10-31: "I don't want thinking text scrolling by").
 * The toolbar toggle hides thinking from the ear as well as the eye: a hidden
 * thinking message is not read; shown, it is read as before; other messages are
 * untouched. (Streamed thinking is held back by CopilotSessionUI's streaming
 * announcer; the list drops the rows - UnifiedMessageDisplay.)
 */
import { describe, it, expect } from '@jest/globals'
import { decideAnnouncement, ROUTE_NONE } from '../../src/reading/announceDecision.js'
import { normalizeMessage } from '../../../shared/utils/messageNormalizer.js'
import { isShownKind } from '../../../shared/utils/rowKinds.js'

const ctx = (overrides = {}) => ({
  voiceSettings: { voiceMode: 'screenReader' },
  isVisible: true, browserHasFocus: true,
  lastAssistantNormalized: null, lastAssistantRoute: null,
  streamingDedupPending: false, isIOS: false, allowedToAppend: false,
  ...overrides
})
// Read only when shown: the list's own rule (messageVisibility.js), with thinking on or off.
const decide = (message, showThinking) => decideAnnouncement(message, ctx({ shown: isShownKind(message, { showThinking }) }))
const thinking = (id) => ({ id, type: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'thinking', message_type: 'ASSISTANT:thinking', text_content: 'Let me look at the file first.' })
const answer = (id) => ({ id, type: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'assistant_text', message_type: 'ASSISTANT:assistant_text', text_content: 'The file is fine.' })

describe('the show thinking toggle', () => {
  it('hidden: a thinking message is not read', () => {
    const d = decide(thinking('t1'), false)
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.announcement).toBeNull()
    expect(d.trace.map(t => t.name)).toContain('a11y_announce.not_shown')
  })

  it('a Claude session’s thinking lands in the same shape as the others, and is hidden', () => {
    const [msg] = normalizeMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'I will fetch the page.' }] } })
    expect(msg.secondary_type).toBe('thinking')
    expect(msg.message_type).toBe('ASSISTANT:thinking')
    const d = decide(msg, false)
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.trace.map(t => t.name)).toContain('a11y_announce.not_shown')
  })

  it('isThinking is the one shape, nothing else', () => {
    const { isThinking } = require('../../../shared/utils/rowKinds.js')
    expect(isThinking({ secondary_type: 'thinking', message_type: 'ASSISTANT:thinking' })).toBe(true)
    expect(isThinking({ type: 'assistant', secondary_type: 'assistant_text' })).toBe(false)
  })

  it('shown (the default): it is decided as before, not stopped by the toggle', () => {
    for (const d of [decide(thinking('t2'), true), decideAnnouncement(thinking('t2'), ctx())]) {
      expect(d.trace.map(t => t.name)).not.toContain('a11y_announce.not_shown')
    }
  })

  it('hiding thinking never silences an answer', () => {
    const d = decide(answer('a1'), false)
    expect(d.trace.map(t => t.name)).not.toContain('a11y_announce.not_shown')
    expect(d.announcement).toBeTruthy()
  })
})
