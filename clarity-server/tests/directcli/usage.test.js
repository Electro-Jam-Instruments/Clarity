/**
 * CONTEXT USED, from Claude's own stream. Each main-agent reply carries its
 * request size (input + cache tokens); each turn's result carries the model's
 * context window. The manager keeps the last known pair on the session and emits
 * 'session-usage' { sessionId, project_id, used, size, at } - the shape the ACP
 * agents send. Sub-agent replies (parent_tool_use_id) do not count: their context
 * is their own.
 */
import { jest } from '@jest/globals'
import DirectCliSessionManager from '../../src/DirectCliSessionManager.js'

const reply = (input, cacheCreate, cacheRead, extra = {}) => ({
  type: 'assistant', message: { usage: { input_tokens: input, cache_creation_input_tokens: cacheCreate, cache_read_input_tokens: cacheRead, output_tokens: 3 } }, ...extra
})

test('a reply sets the context used; the turn result sets the window of the live model', () => {
  const m = new DirectCliSessionManager()
  const seen = []
  m.on('session-usage', (u) => seen.push(u))
  const session = { id: 's1', project_id: 'p1' }

  m._noteUsage(session, { type: 'system', subtype: 'init', model: 'claude-opus-4' })
  m._noteUsage(session, reply(10, 12609, 18620))
  expect(seen.at(-1)).toMatchObject({ session_id: 's1', project_id: 'p1', used: 31239, size: null })

  m._noteUsage(session, { type: 'result', modelUsage: { 'claude-haiku-4-5': { contextWindow: 200000 }, 'claude-opus-4': { contextWindow: 1000000 } } })
  expect(seen.at(-1)).toMatchObject({ used: 31239, size: 1000000 })
  expect(typeof seen.at(-1).at).toBe('string')
  expect(session.usage).toMatchObject({ used: 31239, size: 1000000 })
})

test("a sub-agent's reply does not count, and an unchanged value is not sent again", () => {
  const m = new DirectCliSessionManager()
  const seen = []
  m.on('session-usage', (u) => seen.push(u))
  const session = { id: 's1', project_id: 'p1' }
  m._noteUsage(session, reply(5, 0, 1000))
  m._noteUsage(session, reply(5, 0, 900000, { parent_tool_use_id: 'toolu_1' }))
  m._noteUsage(session, reply(5, 0, 1000))
  expect(seen).toHaveLength(1)
  expect(seen[0].used).toBe(1005)
})

test('a model launched with the 1M window has its size from the first reply; the result can still correct it', () => {
  const m = new DirectCliSessionManager()
  const seen = []
  m.on('session-usage', (u) => seen.push(u))
  const session = { id: 's1', project_id: 'p1', model: 'claude-opus-5-5[1m]' }
  m._noteUsage(session, reply(10, 0, 845990))
  expect(seen.at(-1)).toMatchObject({ used: 846000, size: 1000000 })
  m._noteUsage(session, { type: 'result', modelUsage: { 'claude-opus-5-5': { contextWindow: 900000 } } })
  expect(seen.at(-1)).toMatchObject({ used: 846000, size: 900000 })
})
