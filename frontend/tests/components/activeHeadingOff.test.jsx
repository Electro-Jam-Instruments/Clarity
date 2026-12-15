/**
 * Brett, 2026-11-20: running sessions are always at the top of the rail, sorted
 * newest reply first (or by name); the "Active sessions" heading over them is
 * optional, off by default.
 */
import React from 'react'
import { render } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { buildRailItems } from '../../src/utils/railItems.js'
import { TreeView } from '../../src/components/TreeView.jsx'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const URL = 'http://workstation'
const proj = (id, name) => ({ project_id: id, name, composite_key: `workstation:${id}`, server_id: 'workstation', server_name: 'WORKSTATION', server_url: URL })
const all = { 'workstation:x': { sessionStatus: 'idle' }, 'workstation:y': { sessionStatus: 'active' }, 'workstation:z': { sessionStatus: 'active' } }
const items = buildRailItems({
  projects: [proj('x', 'Xray'), proj('y', 'Yankee'), proj('z', 'Zulu')], allProjectStates: all,
  serverStatuses: { [URL]: { status: 'connected' } },
  serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION' } },
  enabledServers: [{ url: URL }], activeSort: 'name', railLoaded: true,
  seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
  displayStatusOf: (k) => (all[k]?.sessionStatus === 'active' ? 'connected' : 'idle'), appVersion: 'test'
}).items
const rows = (showActive) => {
  const { container } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} showActive={showActive} /></FluentProvider>)
  // A session row says its state before its name: its drawn name; a server or heading row its label's first part.
  return [...container.querySelectorAll('[role="treeitem"]')].map(el => `${el.getAttribute('aria-level')}:${el.querySelector(':scope > .tree-item-layout .tree-item-label')?.textContent || (el.getAttribute('aria-label') || '').split(',')[0]}`)
}

it('heading off: running sessions first at the top level, then the servers; no heading', () => {
  const r = rows(false)
  expect(r.some(x => x.includes('Active sessions'))).toBe(false)
  expect(r.slice(0, 3)).toEqual(['1:Yankee', '1:Zulu', '1:Server WORKSTATION'])
})

it('heading on: the same running sessions under "Active sessions"', () => {
  const r = rows(true)
  expect(r[0]).toBe('1:Active sessions')
  expect(r.slice(1, 3)).toEqual(['2:Yankee', '2:Zulu'])
})
