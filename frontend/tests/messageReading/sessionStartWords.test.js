/**
 * THE TURN'S START ROW NAMES THE MODEL AT ITS EFFORT (Brett, 2026-10-29):
 * "Opus 5.5 1M at high". The server adds the model's own name and the session's
 * effort to Claude's init event; the model's own default effort adds nothing.
 * Live it is still spoken as "sent" - init comes at the start of every turn.
 */
const { MESSAGE_TYPE_CONFIG } = require('../../../shared/config/messageTypeConfig.js')
const { normalizeMessage } = require('../../../shared/utils/messageNormalizer.js')

const init = (extra) => ({ type: 'system', subtype: 'init', model: 'claude-opus-5-5[1m]', tools: ['a', 'b'], ...extra })
const summary = (event) => [normalizeMessage(event)].flat().find(Boolean).metadata.short_summary

test('the model by its name, at its effort', () => {
  expect(summary(init({ clarity_model_name: 'Opus 5.5 1M', clarity_effort: 'high' }))).toBe('Opus 5.5 1M at high • 2 tools')
  expect(summary(init({ clarity_model_name: 'Opus 5.5 1M', clarity_effort: 'xhigh' }))).toBe('Opus 5.5 1M at extra high • 2 tools')
})

test('no effort set: the model alone; no name: the id', () => {
  expect(summary(init({ clarity_model_name: 'Opus 5.5 1M' }))).toBe('Opus 5.5 1M • 2 tools')
  expect(summary(init({}))).toBe('claude-opus-5-5[1m] • 2 tools')
})

test('the row reads the model at its effort; live it still says only "sent"', () => {
  const msg = [normalizeMessage(init({ clarity_model_name: 'Opus 5.5 1M', clarity_effort: 'high' }))].flat().find(Boolean)
  const cfg = MESSAGE_TYPE_CONFIG['SYSTEM:session_init']
  expect(cfg.getShortSummary(msg, '⚙️')).toBe('⚙️ Opus 5.5 1M at high')
  expect(cfg.aria.getAnnouncementText(msg, 'x')).toBe('sent')
})
