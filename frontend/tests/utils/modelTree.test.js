/**
 * modelTree — the picker's grouping rules.
 *
 * Two rules here are load-bearing for accessibility, so they are asserted
 * against every case including deliberately malformed input:
 *   1. no model is ever lost
 *   2. no level exists that offers no choice
 */

import { buildModelTree, nodeContains } from '../../src/utils/modelTree.js'
import { AGENT_MODEL_LISTS } from '../fixtures/agentModelLists.js'

// Every model id the tree can actually be navigated to.
function reachableIds(nodes) {
  return nodes.flatMap(n => (n.kind === 'branch' ? reachableIds(n.children) : [n.model.id]))
}

const m = (id, shortName) => ({ id, short_name: shortName })

describe('buildModelTree', () => {
  describe('never builds a door with nothing behind it', () => {
    it('unwraps a lone top-level branch instead of hiding the list behind it', () => {
      // Every list except Copilot's is a single family. Grouping it would put the
      // WHOLE list behind one 'Claude' door — a level you must open to reach
      // anything, that never offers a choice.
      const models = [
        m('claude-opus-5', 'Opus 5'), m('claude-opus-4.8', 'Opus 4.8'),
        m('claude-sonnet-5', 'Sonnet 5'), m('claude-sonnet-4.6', 'Sonnet 4.6')
      ]
      const { nodes } = buildModelTree(models)
      expect(nodes.map(n => n.label)).toEqual(['Opus', 'Sonnet'])
    })

    it('unwraps repeatedly when that exposes another lone branch', () => {
      // One family, one version — so both levels are single and both must go.
      const models = [m('gpt-5.6-sol', 'GPT-5.6 Sol'), m('gpt-5.6-terra', 'GPT-5.6 Terra')]
      const { nodes } = buildModelTree(models)
      expect(nodes.every(n => n.kind === 'model')).toBe(true)
      expect(nodes.map(n => n.model.short_name)).toEqual(['GPT-5.6 Sol', 'GPT-5.6 Terra'])
    })

    it('leaves a two-model single-family list effectively flat', () => {
      const models = [m('grok-4.6', 'Grok 4.6'), m('grok-4.5', 'Grok 4.5')]
      const { nodes } = buildModelTree(models)
      expect(nodes.every(n => n.kind === 'model')).toBe(true)
      expect(reachableIds(nodes)).toEqual(['grok-4.6', 'grok-4.5'])
    })

    it('never produces a branch holding a single model', () => {
      const onlyChildBranches = (ns) => ns.flatMap(n =>
        n.kind === 'branch'
          ? [...(n.children.length < 2 ? [n.label] : []), ...onlyChildBranches(n.children)]
          : [])
      for (const t of ['copilot', 'claude', 'codex', 'grok']) {
        expect(AGENT_MODEL_LISTS[t].length).toBeGreaterThan(1)
        const { nodes } = buildModelTree(AGENT_MODEL_LISTS[t])
        expect(onlyChildBranches(nodes)).toEqual([])
      }
    })
  })

  describe('groups every agent the same way', () => {
    // The picker must not navigate differently depending on which agent you are
    // on. These are lists the agents really answered with (tests/fixtures/
    // agentModelLists.js), so a change that makes one navigate oddly shows here.
    it.each([
      // Claude Code's own short names (default, opus, fable ...) are single words,
      // so they stay at the top; its older full ids gather behind one door.
      ['claude', ['Default (Claude Code chooses)', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5', 'Claude']],
      ['codex', ['GPT 6 Astra', 'GPT 5.6', 'GPT 5.5', 'GPT 5.4 Mini', 'GPT 5.3 Codex Spark']],
      ['grok', ['Grok 4.6', 'Grok 4.5']]
    ])('%s collapses to a short, choice-bearing top level', (sessionType, expected) => {
      const { nodes } = buildModelTree(AGENT_MODEL_LISTS[sessionType])
      expect(nodes.map(n => n.label || n.model.short_name)).toEqual(expected)
    })
  })

  describe('never loses a model', () => {
    it.each(Object.keys(AGENT_MODEL_LISTS))('keeps every id reachable in the %s list', (sessionType) => {
      const models = AGENT_MODEL_LISTS[sessionType]
      expect(models.length).toBeGreaterThan(1)
      const { nodes } = buildModelTree(models)
      expect(reachableIds(nodes).sort()).toEqual(models.map(x => x.id).sort())
    })

    it('keeps ids reachable even when they do not parse into families', () => {
      // Nothing here is groupable, and every one of them must still be pickable.
      const junk = [
        m('auto', 'Auto'), m('x', 'X'), m('---', 'Dashes'),
        m('a-b-c-d-e-f', 'Deep'), m('9', 'Nine'),
        m('UPPER-CASE', 'Upper'), m('trailing-', 'Trailing'), m('-leading', 'Leading'),
        m('dot.only', 'Dot'), m('sp ace', 'Space'), m('n/a', 'Slash'),
        m('zz', 'ZZ'), m('yy', 'YY')
      ]
      const { nodes } = buildModelTree(junk)
      expect(reachableIds(nodes).sort()).toEqual(junk.map(x => x.id).sort())
    })

    it('survives null, undefined and non-array input without throwing', () => {
      for (const bad of [null, undefined, 'nope', 42, {}]) {
        expect(() => buildModelTree(bad)).not.toThrow()
        expect(buildModelTree(bad).nodes).toEqual([])
      }
      const withHoles = [null, m('gpt-5.6-sol', 'GPT-5.6 Sol'), undefined, { short_name: 'no id' }]
      expect(reachableIds(buildModelTree(withHoles).nodes)).toEqual(['gpt-5.6-sol'])
    })
  })

  describe('shape of the grouping', () => {
    // A representative slice of the real list: a family with variants under a
    // version (GPT), a family whose second token is a LINE rather than a version
    // (Claude), and a one-off family.
    const models = [
      m('auto', 'Auto'),
      m('claude-opus-5', 'Opus 5'), m('claude-opus-4.8', 'Opus 4.8'), m('claude-opus-4.7', 'Opus 4.7'),
      m('claude-sonnet-5', 'Sonnet 5'), m('claude-sonnet-4.6', 'Sonnet 4.6'),
      m('claude-haiku-4.5', 'Haiku 4.5'),
      m('gpt-5.6-sol', 'GPT-5.6 Sol'), m('gpt-5.6-terra', 'GPT-5.6 Terra'), m('gpt-5.6-luna', 'GPT-5.6 Luna'),
      m('gpt-5.5', 'GPT-5.5'), m('gpt-5.4', 'GPT-5.4'), m('gpt-5.4-mini', 'GPT-5.4 mini'),
      m('grok-4.5', 'Grok 4.5')
    ]
    const { nodes } = buildModelTree(models)
    const top = nodes.map(n => n.label || n.model.short_name)

    it('collapses the top level to families and one-offs', () => {
      // 14 models become 4 top-level rows.
      expect(top).toEqual(['Auto', 'Claude', 'GPT', 'Grok 4.5'])
    })

    it('a family with a single model is that model, not a submenu of one', () => {
      expect(nodes.find(n => n.key === 'grok-4.5').kind).toBe('model')
      expect(nodes.find(n => n.key === 'auto').kind).toBe('model')
    })

    it('labels a version branch from what its children actually share', () => {
      const gpt = nodes.find(n => n.label === 'GPT')
      expect(gpt.children.map(c => c.label || c.model.short_name))
        .toEqual(['GPT-5.6', 'GPT-5.5', 'GPT-5.4'])

      const five6 = gpt.children.find(c => c.label === 'GPT-5.6')
      expect(five6.children.map(c => c.model.short_name))
        .toEqual(['GPT-5.6 Sol', 'GPT-5.6 Terra', 'GPT-5.6 Luna'])
    })

    it('groups Claude by LINE, because that is what its second token is', () => {
      const claude = nodes.find(n => n.label === 'Claude')
      expect(claude.children.map(c => c.label || c.model.short_name))
        .toEqual(['Opus', 'Sonnet', 'Haiku 4.5'])
    })

    it('keeps a plain model alongside its own variants', () => {
      // gpt-5.4 and gpt-5.4-mini share a version. The plain one must not be
      // swallowed by the branch it names.
      const gpt = nodes.find(n => n.label === 'GPT')
      const five4 = gpt.children.find(c => c.label === 'GPT-5.4')
      expect(five4.children.map(c => c.model.id)).toEqual(['gpt-5.4', 'gpt-5.4-mini'])
    })

    it('preserves the incoming order, which is best-first', () => {
      expect(reachableIds(nodes)).toEqual(models.map(x => x.id))
    })

    it('a branch always distinguishes itself from at least one child', () => {
      // A branch MAY share its label with one child — 'GPT-5.4' holds the plain
      // GPT-5.4 next to GPT-5.4 mini, which is the natural reading. What must
      // never happen is a branch whose children are ALL indistinguishable from it.
      const walk = (ns) => {
        for (const n of ns) {
          if (n.kind !== 'branch') continue
          const childLabels = n.children.map(c => c.label || c.model.short_name)
          expect(childLabels.some(l => l !== n.label)).toBe(true)
          walk(n.children)
        }
      }
      walk(nodes)
    })
  })

  describe('nodeContains', () => {
    const models = AGENT_MODEL_LISTS.copilot
    const { nodes } = buildModelTree(models)

    it('finds the current model however deeply it is nested', () => {
      for (const id of models.map(x => x.id)) {
        expect(nodes.some(n => nodeContains(n, id))).toBe(true)
      }
    })

    it('is false for a model that is not in the list', () => {
      expect(nodes.some(n => nodeContains(n, 'not-a-real-model'))).toBe(false)
    })
  })
})
