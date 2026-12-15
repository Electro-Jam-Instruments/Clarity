/**
 * What the session menu says for Stop and Reconnect (Brett, 2026-11-18): the
 * server's answer, once - never "Session stopped" for a stop that failed, never
 * silence for a Reconnect that did nothing.
 */
import { stopWords, reconnectWords } from '../../src/utils/sessionMenuWords.js'

it('Stop says "Session stopped" only when the server confirmed it', () => {
  expect(stopWords({ success: true })).toBe('Session stopped')
  expect(stopWords({ success: false, error: 'Session not found: s1' })).toBe('Could not stop: Session not found: s1')
  expect(stopWords(undefined)).toBe('Could not stop: no response')
})

it('Reconnect says what it found, or why it could not', () => {
  expect(reconnectWords('CC Admin agent', { success: true, running: true })).toBe('Reconnected to CC Admin agent')
  expect(reconnectWords('CC Admin agent', { success: true, running: false })).toBe('Reconnected to CC Admin agent, session stopped')
  expect(reconnectWords('CC Admin agent', { success: false, error: 'Server not connected: http://home-server:3001' }))
    .toBe('Could not reconnect to CC Admin agent: Server not connected: http://home-server:3001')
})
