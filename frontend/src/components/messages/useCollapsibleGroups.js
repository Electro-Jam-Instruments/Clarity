import { useState } from 'react'

/**
 * ONE expansion mechanism for the collapsible message groups
 * (subagent groups, tool-progress groups, tool-result bursts).
 *
 * A single Map holds every group's expansion flag, namespaced per kind so the
 * kinds stay independent. Each kind exposes { isExpanded, toggle, setExpanded }.
 * Semantics match the original per-kind Maps exactly: unset keys are collapsed
 * (strict `=== true` check) and toggle flips from the latest committed state.
 *
 * @param {string[]} kinds - group kinds, e.g. ['subagent', 'progress', 'burst']
 * @returns {Object} kind → { isExpanded(key), toggle(key), setExpanded(key, value) }
 */
export function useCollapsibleGroups(kinds) {
  const [expansion, setExpansion] = useState(new Map())

  const api = {}
  for (const kind of kinds) {
    const nsKey = (key) => `${kind}:${key}`
    api[kind] = {
      isExpanded: (key) => expansion.get(nsKey(key)) === true,
      toggle: (key) => setExpansion(prev => {
        const next = new Map(prev)
        next.set(nsKey(key), !(next.get(nsKey(key)) === true))
        return next
      }),
      setExpanded: (key, value) => setExpansion(prev => new Map(prev).set(nsKey(key), value))
    }
  }
  return api
}
