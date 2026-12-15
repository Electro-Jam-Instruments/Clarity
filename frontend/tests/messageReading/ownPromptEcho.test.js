/**
 * THE SENDER NEVER HEARS ITS OWN PROMPT. A Claude prompt is shown at once on the
 * page that sends it, and the server sends every device its own copy. The
 * sender knows that copy by the id it put on the send (client_message_id),
 * never by its text; and neither copy is read aloud.
 */

import { describe, it, expect } from '@jest/globals'
import { newClientMessageId, isOwnPromptEcho } from '../../src/utils/ownMessage.js'
import { normalizeMessage } from '../../../shared/utils/messageNormalizer.js'
import { decideAnnouncement, ROUTE_NONE } from '../../src/reading/announceDecision.js'

// The server's copy of a prompt, as send-input broadcasts it.
const serverCopy = (text, client_message_id) => ({
  type: 'user',
  content: text,
  message: { role: 'user', content: text },
  has_images: false,
  image_count: 0,
  timestamp: '2026-11-17T14:00:00.000Z',
  project_id: 'p1',
  ...(client_message_id ? { client_message_id } : {})
})

// The copy the sending page shows at once (useClaudeCodeSession sendInput).
const shownAtSend = (text, client_message_id) => ({
  id: 'user-optimistic-1',
  role: 'user',
  type: 'user',
  content: text,
  timestamp: 1,
  primary_category: 'USER',
  secondary_type: 'user_text',
  metadata: { client_message_id }
})

describe('own prompt echo', () => {
  it('a new id each time', () => {
    const a = newClientMessageId()
    const b = newClientMessageId()
    expect(a).toMatch(/^c-/)
    expect(a).not.toBe(b)
  })

  it('the server copy carries the id back through the normalizer', () => {
    const [msg] = normalizeMessage(serverCopy('ZEBRA-ECHO-91', 'c-1'))
    expect(msg.type).toBe('user')
    expect(msg.metadata.client_message_id).toBe('c-1')
  })

  it('a prompt from another device has no id of this page', () => {
    const [msg] = normalizeMessage(serverCopy('ZEBRA-ECHO-91'))
    expect(msg.metadata).not.toHaveProperty('client_message_id')
    expect(isOwnPromptEcho(msg, [shownAtSend('ZEBRA-ECHO-91', 'c-1')])).toBe(false)
  })

  it("the server's copy of this page's prompt is known by its id", () => {
    const [msg] = normalizeMessage(serverCopy('ZEBRA-ECHO-91', 'c-1'))
    expect(isOwnPromptEcho(msg, [shownAtSend('ZEBRA-ECHO-91', 'c-1')])).toBe(true)
  })

  it('the same words sent again are a new prompt, not an echo', () => {
    const [msg] = normalizeMessage(serverCopy('yes', 'c-2'))
    expect(isOwnPromptEcho(msg, [shownAtSend('yes', 'c-1')])).toBe(false)
  })

  it('only a user message can be an echo', () => {
    expect(isOwnPromptEcho({ type: 'text', metadata: { client_message_id: 'c-1' } }, [shownAtSend('x', 'c-1')])).toBe(false)
    expect(isOwnPromptEcho(null, [])).toBe(false)
  })

  it('the copy shown at the send is not read aloud', () => {
    const d = decideAnnouncement(shownAtSend('ZEBRA-ECHO-91', 'c-1'), {
      voiceSettings: { voiceMode: 'screenReader' }, isVisible: true, browserHasFocus: true
    })
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.announcement).toBeNull()
  })

  it("the server's copy is not read aloud either", () => {
    const [msg] = normalizeMessage(serverCopy('ZEBRA-ECHO-91'))
    const d = decideAnnouncement(msg, { voiceSettings: { voiceMode: 'screenReader' }, isVisible: true, browserHasFocus: true })
    expect(d.route).toBe(ROUTE_NONE)
  })
})
