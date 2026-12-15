// MODEL LISTS AS THE AGENTS THEMSELVES ANSWERED, for tests of what the page does
// with a list. Nothing in the app carries a list (2026-11-21): each comes from
// the agent installed on a server, so a test that needs one states it here, in
// the shape the server's catalog gives (/api/models).
//
//   claude   Claude Code 2.1.329's `initialize` answer, 2026-11-21
//   codex    codex-acp 1.10.0's model option, 2026-09-07
//   grok     `grok models`, @xai-official/grok 1.0.5, 2026-08-11
//   copilot  the Copilot Free picker, 2026-08-05

const m = (id, name, more = {}) => ({ id, name, short_name: name, ...more })
// Claude Code's entries also carry the name without its size (liveQuery.js).
const c = (id, name, more = {}) => m(id, name, { model_name: name, ...more })

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode']

export const AGENT_MODEL_LISTS = {
  claude: [
    c('default', 'Default (Claude Code chooses)', { model_name: 'Default', resolved_model: 'claude-opus-5-5', efforts: CLAUDE_EFFORTS }),
    c('opus', 'Opus 5.5', { resolved_model: 'claude-opus-5-5', efforts: CLAUDE_EFFORTS }),
    c('fable', 'Fable 5.2', { resolved_model: 'claude-fable-5-2', efforts: CLAUDE_EFFORTS }),
    c('sonnet', 'Sonnet 5.5', { resolved_model: 'claude-sonnet-5-5', efforts: CLAUDE_EFFORTS }),
    c('haiku', 'Haiku 5.5', { resolved_model: 'claude-haiku-5-5', efforts: CLAUDE_EFFORTS }),
    c('claude-fable-5-1', 'Fable 5.1', { resolved_model: 'claude-fable-5-1', efforts: CLAUDE_EFFORTS }),
    c('claude-haiku-4-5-20251001', 'Haiku 4.5', { resolved_model: 'claude-haiku-4-5-20251001' }),
    c('claude-sonnet-5', 'Sonnet 5', { resolved_model: 'claude-sonnet-5', efforts: CLAUDE_EFFORTS }),
    c('claude-opus-5', 'Opus 5', { resolved_model: 'claude-opus-5', efforts: CLAUDE_EFFORTS }),
    c('claude-fable-5', 'Fable 5', { resolved_model: 'claude-fable-5', efforts: CLAUDE_EFFORTS }),
    c('claude-opus-4-8', 'Opus 4.8', { resolved_model: 'claude-opus-4-8', efforts: CLAUDE_EFFORTS }),
    c('claude-opus-4-7', 'Opus 4.7', { resolved_model: 'claude-opus-4-7', efforts: CLAUDE_EFFORTS }),
    c('claude-opus-4-6', 'Opus 4.6', { resolved_model: 'claude-opus-4-6', efforts: ['low', 'medium', 'high', 'max'] }),
    c('claude-sonnet-4-6', 'Sonnet 4.6', { resolved_model: 'claude-sonnet-4-6', efforts: ['low', 'medium', 'high', 'max'] })
  ],
  codex: [
    m('gpt-6-astra', 'GPT 6 Astra', { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }),
    m('gpt-5.6-sol', 'GPT 5.6 Sol', { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }),
    m('gpt-5.6-terra', 'GPT 5.6 Terra', { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }),
    m('gpt-5.6-luna', 'GPT 5.6 Luna', { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }),
    m('gpt-5.5', 'GPT 5.5', { efforts: ['low', 'medium', 'high', 'xhigh'] }),
    m('gpt-5.4-mini', 'GPT 5.4 Mini', { efforts: ['low', 'medium', 'high', 'xhigh'] }),
    m('gpt-5.3-codex-spark', 'GPT 5.3 Codex Spark', { efforts: ['low', 'medium', 'high', 'xhigh'] })
  ],
  grok: [
    m('grok-4.6', 'Grok 4.6', { efforts: ['low', 'medium', 'high'] }),
    m('grok-4.5', 'Grok 4.5', { efforts: ['low', 'medium', 'high'] })
  ],
  copilot: [
    m('auto', 'Auto'),
    m('gpt-5.6-sol', 'GPT 5.6 Sol'), m('gpt-5.6-terra', 'GPT 5.6 Terra'), m('gpt-5.6-luna', 'GPT 5.6 Luna'),
    m('gpt-5.5', 'GPT 5.5'), m('gpt-5.4', 'GPT 5.4'), m('gpt-5.3-codex', 'GPT 5.3 Codex'),
    m('gpt-5.4-mini', 'GPT 5.4 Mini'), m('gpt-5-mini', 'GPT 5 Mini'),
    m('claude-sonnet-5', 'Claude Sonnet 5'), m('claude-sonnet-4.6', 'Claude Sonnet 4.6'), m('claude-sonnet-4.5', 'Claude Sonnet 4.5')
  ]
}

// What each agent calls its default.
const DEFAULTS = { claude: 'default', codex: 'gpt-6-astra', grok: 'grok-4.6', copilot: 'auto' }

/** A server's /api/models answer offering these agents (all four when none are named). */
export function catalogOffering(...sessionTypes) {
  const offered = sessionTypes.length ? sessionTypes : Object.keys(AGENT_MODEL_LISTS)
  const agents = {}
  for (const type of Object.keys(AGENT_MODEL_LISTS)) {
    agents[type] = offered.includes(type)
      ? { models: AGENT_MODEL_LISTS[type], default_model: DEFAULTS[type], source: 'live-query' }
      : { models: [], default_model: null, source: 'none', reason: `${type} is not installed` }
  }
  return { agents }
}
