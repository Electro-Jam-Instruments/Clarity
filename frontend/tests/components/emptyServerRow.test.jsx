/**
 * Brett, 2026-11-19: a server with nothing under it could be expanded and said
 * "expanded" with nothing there. A server - and Active sessions - with no rows
 * under it is not expandable (no aria-expanded); one with rows is.
 */
import React from 'react'
import { render } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { buildRailItems } from '../../src/utils/railItems.js'
import { TreeView } from '../../src/components/TreeView.jsx'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const URL = 'http://workstation'
const rows = (projects) => buildRailItems({
  projects, allProjectStates: {},
  serverStatuses: { [URL]: { status: 'connected' } },
  serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION' } },
  enabledServers: [{ url: URL }], activeSort: 'newest', railLoaded: true,
  seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
  displayStatusOf: () => 'idle', appVersion: 'test'
}).items
const treeItems = (items) => {
  const { container } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} /></FluentProvider>)
  return [...container.querySelectorAll('[role="treeitem"]')]
}
const byLabel = (els, start) => els.find(el => (el.getAttribute('aria-label') || '').startsWith(start))

it('a connected server with no sessions, and an empty Active sessions, cannot be expanded', () => {
  const els = treeItems(rows([]))
  const server = byLabel(els, 'Server WORKSTATION')
  expect(server.hasAttribute('aria-expanded')).toBe(false)
  expect(server.getAttribute('aria-label')).toMatch(/, 0 sessions$/)   // says why there is nothing to open
  expect(byLabel(els, 'Active sessions').getAttribute('aria-label')).toBe('Active sessions, 0 sessions')
  expect(byLabel(els, 'Active sessions').hasAttribute('aria-expanded')).toBe(false)
})

it('a server with sessions under it can be expanded', () => {
  const els = treeItems(rows([{ project_id: 'a', name: 'Alpha', composite_key: 'workstation:a', server_id: 'workstation', server_name: 'WORKSTATION', server_url: URL }]))
  expect(byLabel(els, 'Server WORKSTATION').hasAttribute('aria-expanded')).toBe(true)
})
