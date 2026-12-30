/**
 * PINNED SESSIONS IN THE LIST (#169): their own rows at the very top, above the
 * Active sessions heading, with a pin at the end of the row and "pinned" in its words.
 */
import React from 'react'
import { render, act, fireEvent } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })
beforeEach(() => localStorage.clear())

const row = (id, extra = {}) => ({ id, label: id, parent_id: null, type: 'session', connectionStatus: 'connected', ...extra })
const SERVER = { id: 'server-home', label: 'home-server', type: 'server-header', status: 'connected', serverUrl: 'http://home-server' }
const ITEMS = [
  row('recipe-book', { pinned: true, background_agents: 1 }),
  row('photo-sorter', { pinned: true, connectionStatus: 'offline' }),
  row('garden-app'),
  SERVER,
  row('song-sketch', { parent_id: 'server-home', connectionStatus: 'idle' })
]
const draw = (props = {}) => render(<FluentProvider theme={webLightTheme}><TreeView items={ITEMS} {...props} /></FluentProvider>).container
const rows = (c) => [...c.querySelectorAll('[role="treeitem"]')]
const words = (c) => rows(c).map(el => `${el.getAttribute('aria-level')}: ${el.getAttribute('aria-label')}`)
const find = (c, id) => c.querySelector(`[data-fui-tree-item-value="${id}"]`)
const PINNED = ['1: Ready, recipe-book, pinned, 1 sub-agent running', '1: Offline, photo-sorter, pinned']

test('are above the Active sessions heading, which does not count them', () => {
  expect(words(draw({ showActive: true }))).toEqual([
    ...PINNED, '1: Active sessions, 1 session', '2: Ready, garden-app', '1: Server home-server, connected, 1 session', '2: song-sketch'
  ])
})

test('are first without the heading too', () => {
  expect(words(draw({ showActive: false }))).toEqual([
    ...PINNED, '1: Ready, garden-app', '1: Server home-server, connected, 1 session', '2: song-sketch'
  ])
})

test('only they have a pin, at the end of the row and hidden from a screen reader', () => {
  const c = draw()
  const pins = [...c.querySelectorAll('.tree-item-content .tree-item-server-icon')]
  expect(pins.map(p => p.closest('[role="treeitem"]').getAttribute('data-fui-tree-item-value'))).toEqual(['recipe-book', 'photo-sorter'])
  for (const p of pins) {
    expect(p.getAttribute('aria-hidden')).toBe('true')
    expect(p.nextElementSibling).toBeNull()
  }
})

test("stopped while its server's section is closed, it gets focus where it is", async () => {
  localStorage.setItem('treeview-collapsed-servers', JSON.stringify(['url:http://home-server']))
  const ref = React.createRef()
  const c = draw({ ref })
  await act(async () => {
    ref.current.focusItemWithPeek('recipe-book', 'server-home')
    await new Promise(r => requestAnimationFrame(r))
  })
  expect(document.activeElement).toBe(find(c, 'recipe-book'))
  expect(rows(c).filter(r => r.getAttribute('data-fui-tree-item-value') === 'recipe-book')).toHaveLength(1)
})

test('a lead whose only member is pinned still says its group, and Right goes into the lead', () => {
  const onFocusLatestMessage = jest.fn()
  const items = [
    row('recipe-book', { pinned: true, lead_id: 'garden-app' }),
    row('garden-app', { isGroupLead: true, groupSummary: 'group, 2 of 2 running', groupAgents: [] }),
    SERVER
  ]
  const c = draw({ items, showActive: false, onFocusLatestMessage })
  expect(words(c).slice(0, 2)).toEqual(['1: Ready, recipe-book, pinned', '1: Ready, garden-app group, 2 of 2 running'])
  const lead = find(c, 'garden-app')
  expect(lead.getAttribute('aria-expanded')).toBeNull()
  act(() => lead.focus())
  fireEvent.keyDown(lead, { key: 'ArrowRight' })
  expect(onFocusLatestMessage).toHaveBeenCalledWith('garden-app')
})
