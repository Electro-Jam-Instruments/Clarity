// Effort Configuration — reasoning effort levels for Claude sessions.
//
// Single source of truth shared by the EffortSwitcher UI, session storage, and the
// JS backend.
//
// 'default' is a SENTINEL meaning "send no --effort flag" — the model then uses its
// own default (e.g. Opus 4.8 defaults to high). low..max map directly to `claude
// --effort <level>`.
//
// 'ultracode' is SPECIAL: it is a Claude Code *setting*, NOT a --effort level. It sends
// xhigh to the model AND has Claude orchestrate dynamic workflows for substantive tasks
// (session-only). It is enabled via `--settings {"ultracode":true}`, NOT --effort, and is
// only offered on xhigh-capable models: the server lists it on each model Claude Code says
// takes xhigh (clarity-server lib/modelCatalog/liveQuery.js). See code.claude.com/docs/en/model-config.

const ULTRACODE = 'ultracode'

// Module-INTERNAL catalog (accessed only via the helpers below — isValidEffort,
// getEffortLabel, effortLevelsForModel). Verified zero external importers
// (frontend + clarity-server), 2026-07-17.
const EFFORT_LEVELS = [
  { id: 'default', label: 'Default' },
  { id: 'low',     label: 'Low' },
  { id: 'medium',  label: 'Medium' },
  { id: 'high',    label: 'High' },
  { id: 'xhigh',   label: 'Xhigh' },
  { id: 'max',     label: 'Max' },
  { id: 'ultracode', label: 'Ultracode' },
]

// The selection used when nothing is stored — let the model decide.
export const DEFAULT_EFFORT = 'default'

/** True if `effort` is a selectable id (including 'default' and 'ultracode'). */
export function isValidEffort(effort) {
  return EFFORT_LEVELS.some(e => e.id === effort)
}

/**
 * THE MODEL AND ITS EFFORT, AS ONE PHRASE (Brett, 2026-10-29): "Opus 5.5 at
 * high", "GPT-5.2 Codex at low" - the same words wherever a session starts or
 * its model or effort changes. The model's own default effort says nothing
 * extra: "Opus 5.5".
 */
const SPOKEN_EFFORT = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'max', ultracode: 'ultracode' }
export function describeModelEffort(modelName, effort) {
  const name = modelName || 'the default model'
  const spoken = effort && effort !== DEFAULT_EFFORT ? (SPOKEN_EFFORT[effort] || String(effort).toLowerCase()) : null
  return spoken ? `${name} at ${spoken}` : name
}

/**
 * THE SAME PHRASE IN THE SESSION STATUS (#165): the effort goes before the
 * context size a name ends in (sizedModelName): "Fable 5.2 at high, 1M context".
 */
export function statusModelWords(modelName, effort) {
  const [, name, size] = /^(.*?)(, \S+ context)?$/.exec(modelName)
  return describeModelEffort(name, effort) + (size || '')
}

/** Human-friendly label for an effort id. */
export function getEffortLabel(effort) {
  const e = EFFORT_LEVELS.find(x => x.id === effort)
  return e ? e.label : effort
}

/**
 * The effort options valid for a given model.
 *
 * TAKES THE MODEL'S OWN LEVELS. Effort is a property of the MODEL, not of the
 * agent: on Codex, gpt-6-astra offers six levels up to `ultra` while
 * gpt-5.6-luna offers five and gpt-5.5 only four (measured 2026-09-07). Grok has
 * three, and used to be shown five — picking Max silently ran High.
 *
 * `levels` comes from the catalog: what the agent itself reported for the model.
 * Where it said nothing, the plain levels are offered (everything except
 * Ultracode, which needs a model known to take xhigh) so the menu still works.
 *
 * `default` is always offered and always first — it is the sentinel for "send
 * nothing and let the model decide", so it is valid for every agent.
 *
 * @param {string[]} [levels] - the model's own level ids, from the catalog
 */
export function effortLevelsForModel(levels) {
  if (!Array.isArray(levels) || levels.length === 0) {
    return EFFORT_LEVELS.filter(e => e.id !== ULTRACODE)
  }

  const allowed = new Set(levels)
  // Unknown ids are DROPPED rather than rendered raw: an agent naming a level
  // this build has no label for would otherwise show up as an unreadable id in
  // a menu that is navigated by ear.
  return EFFORT_LEVELS.filter(e => e.id === DEFAULT_EFFORT || allowed.has(e.id))
}
