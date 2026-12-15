/**
 * modelTree — turn a flat model list into a shallow menu tree.
 *
 * WHY (2026-09-08, from a work machine): Copilot enumerated far more models than
 * a personal machine, and the picker is a FLAT list navigated by ear. Thirty-plus
 * radio items in one menu is a long arrow-key journey with no landmarks, and the
 * list is only going to grow as agents report more.
 *
 * Grouping turns one long list into a few short ones: GPT -> 5.6 -> Sol. Three
 * short, countable steps instead of one long scan.
 *
 * TWO RULES GOVERN EVERYTHING HERE:
 *
 *   1. NEVER LOSE A MODEL. This parses id strings, and it will meet ids nobody
 *      has seen. Anything it cannot group stays reachable at the top level
 *      rather than being dropped into a branch that does not fit. The test suite
 *      asserts leaf ids === input ids for every case, including nonsense input.
 *
 *   2. NEVER BUILD A DOOR WITH NOTHING BEHIND IT. Every list is grouped the same
 *      way — the picker should not navigate differently depending on which agent
 *      you happen to be on — but a level offering no choice is not a level. A
 *      group of one IS that model rather than a submenu holding it, and a tree
 *      that comes out as a SINGLE top branch is unwrapped so its children become
 *      the top. Without the unwrap every non-Copilot list would sit behind one
 *      pointless 'Claude' or 'GPT' door, since those lists are all one family.
 */

// Only acronyms need a spelling. Everything else title-cases correctly
// (claude -> Claude, gemini -> Gemini, grok -> Grok), and an id family nobody
// has seen yet still gets a sane label rather than a crash.
const ACRONYM_FAMILIES = { gpt: 'GPT', mai: 'MAI', ibm: 'IBM', ai21: 'AI21' }

const titleCase = (token) =>
  ACRONYM_FAMILIES[token] || (token ? token.charAt(0).toUpperCase() + token.slice(1) : token)

// Split on hyphens only. Dots stay INSIDE a token so a version survives whole:
// 'gpt-5.6-sol' -> ['gpt', '5.6', 'sol'], not ['gpt', '5', '6', 'sol'].
const idTokens = (id) => String(id || '').split('-').filter(Boolean)

/**
 * The longest shared leading run of WHOLE WORDS across a set of labels.
 * 'GPT-5.6 Sol' + 'GPT-5.6 Terra' -> 'GPT-5.6'. Word-boundaried on purpose:
 * a character-wise prefix of 'Opus 5' and 'Opus 4.8' would be 'Opus ' plus a
 * dangling fragment, which is not a thing you can say out loud.
 */
function commonWordPrefix(labels) {
  if (labels.length === 0) return ''
  const wordLists = labels.map(l => String(l || '').split(' '))
  const shortest = Math.min(...wordLists.map(w => w.length))
  const shared = []
  for (let i = 0; i < shortest; i++) {
    const word = wordLists[0][i]
    if (!wordLists.every(w => w[i] === word)) break
    shared.push(word)
  }
  // A branch MAY end up sharing its label with one of its children, and that is
  // correct: 'GPT-5.4' contains the plain GPT-5.4 and GPT-5.4 mini, so the branch
  // is called GPT-5.4 and the plain model sits inside it. Trimming the prefix to
  // avoid the repeat produced 'GPT 5.4' holding 'GPT-5.4' — two labels differing
  // by one hyphen, which is exactly nothing when read aloud. A branch is only
  // built from two or more models, so the other children still distinguish it.
  return shared.join(' ')
}

const branch = (key, label, children) => ({
  kind: 'branch',
  key,
  label,
  children,
  ids: children.flatMap(c => (c.kind === 'branch' ? c.ids : [c.model.id]))
})

const leaf = (model) => ({ kind: 'model', key: model.id, model })

// Group items by a key function, preserving first-seen order — the incoming list
// is already ordered newest/best first and that order is meaningful.
function groupBy(items, keyOf) {
  const out = new Map()
  for (const item of items) {
    const k = keyOf(item)
    if (!out.has(k)) out.set(k, [])
    out.get(k).push(item)
  }
  return out
}

/**
 * @param {Array<{id: string, shortName: string}>} models
 * @returns {{grouped: boolean, nodes: Array}} nodes are leaves and/or branches.
 */
export function buildModelTree(models) {
  const list = Array.isArray(models) ? models.filter(m => m && m.id) : []

  const byFamily = groupBy(list, m => idTokens(m.id)[0] || '')
  const nodes = []

  for (const [family, familyModels] of byFamily) {
    // A family with one model is that model. No door, no room behind it.
    if (familyModels.length === 1) {
      nodes.push(leaf(familyModels[0]))
      continue
    }

    const bySecond = groupBy(familyModels, m => idTokens(m.id)[1] || '')
    const children = []

    for (const [second, groupModels] of bySecond) {
      if (groupModels.length === 1) {
        children.push(leaf(groupModels[0]))
        continue
      }
      const label =
        commonWordPrefix(groupModels.map(m => m.short_name || m.id)) ||
        `${titleCase(family)} ${second}`
      children.push(branch(`${family}:${second}`, label, groupModels.map(leaf)))
    }

    // A family whose models all share one second token is that one group: no
    // 'Claude' door whose only content is a 'Claude Sonnet' door (a Copilot plan
    // that offers three Sonnets and no other Claude).
    nodes.push(children.length === 1 ? children[0] : branch(family, titleCase(family), children))
  }

  // UNWRAP A LONE TOP BRANCH. Every list except Copilot's is a single family, so
  // without this the whole of Claude sits behind one 'Claude' door and the whole
  // of Codex behind one 'GPT' door — a level you must open to reach anything and
  // that never offers a choice. Repeated, because unwrapping can expose another
  // lone branch beneath it.
  let top = nodes
  while (top.length === 1 && top[0].kind === 'branch') {
    top = top[0].children
  }

  return { nodes: top }
}

/** Does this node hold the given model id? Used to mark the branch that contains
 *  the current selection, so the checked item is findable without opening
 *  every branch to hunt for it. */
export const nodeContains = (node, id) =>
  node.kind === 'branch' ? node.ids.includes(id) : node.model.id === id
