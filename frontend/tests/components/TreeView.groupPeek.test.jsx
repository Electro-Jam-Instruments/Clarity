/**
 * a group's rows at the wrong depth after a stop. Stopping a session
 * whose server section is closed "peeks" it: the row is drawn on its own under
 * the closed section. A group's lead brought its members with it, and the
 * peek sat at the top of the tree - the lead said level 1, its members level
 * 2, where in their section they are 2 and 3. A peeked group keeps its depth.
 */

import React from 'react'
import { render, act } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'

// jsdom has no scrollIntoView; TreeView's filter scrolls its matches into view.
beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const row = (id, label, parentId, extra = {}) => ({ id, label, parent_id: parentId, type: 'cli-session', connectionStatus: 'idle', ...extra })
const SERVER = { id: 'server-workstation', label: 'WORKSTATION', type: 'server-header', status: 'connected', serverUrl: 'http://workstation' }
// Everything stopped: the group, and Solo on its own, sit in their server's section.
const ITEMS = [
  SERVER,
  row('workstation:lead', 'Crash Lab', 'server-workstation', { isGroupLead: true, groupSummary: 'group, 0 of 3 running', groupAgents: [] }),
  row('workstation:a', 'Alpha', 'workstation:lead'),
  row('workstation:b', 'Beta', 'workstation:lead'),
  row('workstation:solo', 'Solo', 'server-workstation')
]

const levels = (container) => Object.fromEntries([...container.querySelectorAll('[role="treeitem"]')]
  .map(el => [el.getAttribute('aria-label').split(',')[0], el.getAttribute('aria-level')]))

async function peek(id, { serverOpen }) {
  localStorage.clear()
  localStorage.setItem('treeview-collapsed-servers', JSON.stringify(serverOpen ? [] : ['url:http://workstation']))
  localStorage.setItem('treeview-open-groups', JSON.stringify(['workstation:lead']))
  const ref = React.createRef()
  const { container } = render(
    <FluentProvider theme={webLightTheme}><TreeView ref={ref} items={ITEMS} selectedId={id} /></FluentProvider>
  )
  // What the Stop action does once the session has stopped.
  await act(async () => { ref.current.focusItemWithPeek(id, 'server-workstation') })
  return levels(container)
}

describe('TreeView: a peeked group keeps its depth', () => {
  test('in its open section the group is at levels 2 and 3', async () => {
    expect(await peek('workstation:lead', { serverOpen: true })).toEqual({
      'Active sessions': '1', 'Server WORKSTATION': '1', 'Crash Lab group': '2', Alpha: '3', Beta: '3', Solo: '2'
    })
  })

  test('peeked under its closed section, the lead says level 2 and its members level 3', async () => {
    expect(await peek('workstation:lead', { serverOpen: false })).toEqual({
      'Active sessions': '1', 'Server WORKSTATION': '1', 'Crash Lab group': '2', Alpha: '3', Beta: '3'
    })
  })

  test('a session on its own, peeked, says its section\'s level, 2 - never level 1, as if in no section (rc16 item 9)', async () => {
    expect(await peek('workstation:solo', { serverOpen: false })).toEqual({ 'Active sessions': '1', 'Server WORKSTATION': '1', Solo: '2' })
  })

  test('focus back to the tree with no row asked for: a selected session in a closed section stays in it, and its section\'s header takes focus (rc16 item 9)', async () => {
    localStorage.clear()
    localStorage.setItem('treeview-collapsed-servers', JSON.stringify(['url:http://workstation']))
    const ref = React.createRef()
    const { container } = render(
      <FluentProvider theme={webLightTheme}><TreeView ref={ref} items={ITEMS} selectedId="workstation:solo" /></FluentProvider>
    )
    await act(async () => { ref.current.focusTree() })
    expect(levels(container)).toEqual({ 'Active sessions': '1', 'Server WORKSTATION': '1' })
    expect(document.activeElement.getAttribute('aria-label')).toMatch(/^Server WORKSTATION/)
  })
})
