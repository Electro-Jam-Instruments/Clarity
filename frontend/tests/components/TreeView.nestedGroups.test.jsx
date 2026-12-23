/**
 * #111 (Brett, 2026-12-23): groups inside groups. A member that leads its own
 * group is drawn inside its lead's group, one level deeper, with its own
 * members one level deeper again. Each lead says its own group's summary.
 */

import React from 'react'
import { render } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const row = (id, label, parentId, extra = {}) => ({ id, label, parent_id: parentId, type: 'session', connectionStatus: 'idle', ...extra })
const SERVER = { id: 'server-workstation', label: 'WORKSTATION', type: 'server-header', status: 'connected', serverUrl: 'http://workstation' }
const ITEMS = [
  SERVER,
  row('workstation:lead', 'Crash Lab', 'server-workstation', { isGroupLead: true, groupSummary: 'group, 1 of 4 running', groupAgents: [] }),
  row('workstation:a', 'Alpha', 'workstation:lead', { isGroupLead: true, groupSummary: 'group, 1 of 2 running', groupAgents: [] }),
  row('workstation:g', 'Gamma', 'workstation:a'),
  row('workstation:b', 'Beta', 'workstation:lead')
]

test('the inner group sits one level below its lead, and its member one below that', () => {
  localStorage.clear()
  localStorage.setItem('treeview-open-groups', JSON.stringify(['workstation:lead', 'workstation:a']))
  const { container } = render(<FluentProvider theme={webLightTheme}><TreeView items={ITEMS} /></FluentProvider>)
  const rows = [...container.querySelectorAll('[role="treeitem"]')].map(el => [el.getAttribute('aria-label'), el.getAttribute('aria-level')])
  const find = (name) => rows.find(([label]) => label.startsWith(name))
  expect(find('Crash Lab')).toEqual([expect.stringContaining('Crash Lab group, 1 of 4 running'), '2'])
  expect(find('Alpha')).toEqual([expect.stringContaining('Alpha group, 1 of 2 running'), '3'])
  expect(find('Gamma')?.[1]).toBe('4')
  expect(find('Beta')?.[1]).toBe('3')
})
