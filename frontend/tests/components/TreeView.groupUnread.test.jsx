/**
 * UNREAD IN A GROUP (Brett, 2026-12-01). A group's lead row is bold for its
 * OWN unread only; a member's unread makes the lead's "4 of 4" bold and adds
 * "N unread in group" (members with unread, not the lead) to the row's name
 * and its tooltip. Members' own rows are unchanged.
 */

import React from 'react'
import { render, act, screen } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'
import { buildRailItems } from '../../src/utils/railItems.js'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })
afterEach(() => localStorage.clear())

const URL = 'http://workstation'
const proj = (id, name, extra = {}) => ({
  project_id: id, name, composite_key: `workstation:${id}`, server_id: 'workstation', server_name: 'WORKSTATION', server_url: URL, ...extra
})
// RecipeBook leads TrackBuilder, TrackMapper and TrackTimer; all four run.
const PROJECTS = [proj('lead', 'RecipeBook'), proj('a', 'TrackBuilder', { group_with: 'lead' }),
  proj('b', 'TrackMapper', { group_with: 'lead' }), proj('c', 'TrackTimer', { group_with: 'lead' })]

// The rail as the page builds it, with these sessions unread.
function rail(unread) {
  const all = Object.fromEntries(PROJECTS.map(p => [p.composite_key, { sessionStatus: 'active', hasUnreadResponse: unread.includes(p.project_id) }]))
  const { items } = buildRailItems({
    projects: PROJECTS, allProjectStates: all,
    serverStatuses: { [URL]: { status: 'connected' } },
    serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION' } },
    enabledServers: [{ url: URL }], activeSort: 'newest', railLoaded: true,
    seenLive: new Set(), railSnapshot: [], railTop: [], rememberedReply: {}, railNames: {},
    displayStatusOf: () => 'connected', appVersion: 'test'
  })
  localStorage.setItem('treeview-open-groups', JSON.stringify(['workstation:lead']))
  const { container, unmount } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} /></FluentProvider>)
  const row = container.querySelector('[id="treeitem-workstation:lead"]')
  const member = container.querySelector('[id="treeitem-workstation:a"]')
  const out = {
    name: row.getAttribute('aria-label'),
    nameBold: row.querySelector('.tree-item-label').classList.contains('tree-item-label-bold'),
    countBold: row.querySelector('.tree-item-group-count').classList.contains('tree-item-label-bold'),
    count: row.querySelector('.tree-item-group-count').textContent,
    memberBold: member?.querySelector('.tree-item-label').classList.contains('tree-item-label-bold')
  }
  act(() => { row.focus() })
  out.tip = screen.getByRole('tooltip').textContent.split('\n')[0]
  unmount()
  return out
}

describe('a group lead: its own unread and its members\' unread', () => {
  test('the lead unread only: name bold, count normal, "Unread", no unread in group', () => {
    const r = rail(['lead'])
    expect(r).toMatchObject({ nameBold: true, countBold: false, count: '4 of 4' })
    expect(r.name).toBe('Unread, RecipeBook group, 4 of 4 running')
    expect(r.tip).toBe(r.name)
  })

  test('one member unread only: name normal, count bold, "1 unread in group"', () => {
    const r = rail(['a'])
    expect(r).toMatchObject({ nameBold: false, countBold: true, count: '4 of 4' })
    expect(r.name).toBe('Ready, RecipeBook group, 4 of 4 running, 1 unread in group')
    expect(r.tip).toBe(r.name)
  })

  test('the lead and a member unread: both bold', () => {
    const r = rail(['lead', 'a'])
    expect(r).toMatchObject({ nameBold: true, countBold: true })
    expect(r.name).toBe('Unread, RecipeBook group, 4 of 4 running, 1 unread in group')
    expect(r.tip).toBe(r.name)
  })

  test('two members unread: "2 unread in group"', () => {
    const r = rail(['a', 'b'])
    expect(r).toMatchObject({ nameBold: false, countBold: true })
    expect(r.name).toBe('Ready, RecipeBook group, 4 of 4 running, 2 unread in group')
    expect(r.tip).toBe(r.name)
  })

  test('a member\'s own row is still bold when it is unread', () => {
    expect(rail(['a']).memberBold).toBe(true)
    expect(rail(['lead']).memberBold).toBe(false)
  })
})
