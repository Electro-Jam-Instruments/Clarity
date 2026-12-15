/**
 * Rail keys (Brett, 2026-11-21):
 *   - with no Active sessions heading, the running sessions at the top are a
 *     section all the same: Page Up from a server lands on the first of them;
 *   - Ctrl+Down / Ctrl+Up go to the next / previous UNREAD session, skipping
 *     the read ones, and stay put past the last one.
 */
import React from 'react'
import { render, fireEvent, cleanup } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'
import { buildRailItems } from '../../src/utils/railItems.js'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })
afterEach(() => { cleanup(); localStorage.clear() })

const URL = 'http://workstation'
const proj = (id, name) => ({ project_id: id, name, composite_key: `workstation:${id}`, server_id: 'workstation', server_name: 'WORKSTATION', server_url: URL })

function renderRail(states) {
  const { items } = buildRailItems({
    projects: [proj('a', 'Alpha'), proj('b', 'Beta'), proj('c', 'Gamma'), proj('d', 'Delta')],
    allProjectStates: states,
    serverStatuses: { [URL]: { status: 'connected' } },
    serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION' } },
    enabledServers: [{ url: URL }], activeSort: 'newest', loadStates: {}, railLoaded: true,
    seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
    displayStatusOf: (k) => (states[k]?.sessionStatus === 'active' ? 'connected' : 'idle'), appVersion: 'test'
  })
  const { container } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} showActive={false} /></FluentProvider>)
  // A row by a part of its name: a session's state comes before its name.
  const row = (part) => [...container.querySelectorAll('[role="treeitem"]')].find(e => (e.getAttribute('aria-label') || '').split(', ').includes(part))
  const press = (el, key, opts = {}) => { el.focus(); fireEvent.keyDown(el, { key, ...opts }) }
  return { row, press }
}

test('Page Up from a server lands on the first running session at the top', () => {
  const { row, press } = renderRail({
    'workstation:a': { sessionStatus: 'active', status_known: true },
    'workstation:b': { sessionStatus: 'idle' }, 'workstation:c': { sessionStatus: 'idle' }, 'workstation:d': { sessionStatus: 'idle' }
  })
  press(row('Server WORKSTATION'), 'PageUp')
  expect(document.activeElement).toBe(row('Alpha'))
  // From a session under the server: its server first, then the top.
  press(row('Gamma'), 'PageUp')
  expect(document.activeElement).toBe(row('Server WORKSTATION'))
})

test('Ctrl+Down and Ctrl+Up go to the next and previous unread session', () => {
  const { row, press } = renderRail({
    'workstation:a': { sessionStatus: 'active', status_known: true, hasUnreadResponse: true },
    'workstation:b': { sessionStatus: 'idle' },
    'workstation:c': { sessionStatus: 'idle', hasUnreadResponse: true },
    'workstation:d': { sessionStatus: 'idle' }
  })
  press(row('Alpha'), 'ArrowDown', { ctrlKey: true })
  expect(document.activeElement).toBe(row('Gamma'))
  press(row('Gamma'), 'ArrowDown', { ctrlKey: true })
  expect(document.activeElement).toBe(row('Gamma'))   // the last unread: stays
  press(row('Delta'), 'ArrowUp', { ctrlKey: true })
  expect(document.activeElement).toBe(row('Gamma'))
  press(row('Server WORKSTATION'), 'ArrowUp', { ctrlKey: true })
  expect(document.activeElement).toBe(row('Alpha'))
})
