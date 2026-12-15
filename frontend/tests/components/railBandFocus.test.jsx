/**
 * A SERVER SECTION THAT MOVES DOWN KEEPS FOCUS (Brett, 2026-11-18).
 *
 * A server that settles as not usable (Offline, another version, needs a key)
 * goes below the working ones (railItems.js settledBand). Someone may be on
 * that server's row, or on a row in another section, when it moves: focus must
 * stay on the same row - not drop to the page, not jump to a neighbour.
 */
import React from 'react'
import { render, act } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { buildRailItems } from '../../src/utils/railItems.js'
import { TreeView } from '../../src/components/TreeView.jsx'

jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn(() => ({})) }))

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })
beforeEach(() => localStorage.clear())

const NAMES = ['Alpha', 'Bravo', 'Charlie']
const url = (n) => `http://${n.toLowerCase()}:3001`
const itemsWith = (alpha) => buildRailItems({
  projects: [], allProjectStates: {}, serverStatuses: {},
  serverStatus: Object.fromEntries(NAMES.map(n => [url(n), { status: n === 'Alpha' ? alpha : 'connected', server_id: n.toLowerCase(), server_name: n }])),
  enabledServers: NAMES.map(n => ({ url: url(n), name: n })), activeSort: 'newest', railLoaded: true,
  seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
  displayStatusOf: () => 'unknown', appVersion: 'test'
}).items

const ui = (items) => <FluentProvider theme={webLightTheme}><TreeView items={items} /></FluentProvider>
const serverRows = (container) => [...container.querySelectorAll('[role="treeitem"]')]
  .map(el => el.getAttribute('aria-label') || '').filter(l => l.startsWith('Server ')).map(l => l.split(',')[0])

it.each([['the row of the server that moves', 'Alpha'], ['a row in another section', 'Charlie']])('focus stays on %s', (_, name) => {
  const { container, rerender } = render(ui(itemsWith('connected')))
  expect(serverRows(container)).toEqual(['Server Alpha', 'Server Bravo', 'Server Charlie'])
  const row = () => [...container.querySelectorAll('[role="treeitem"]')].find(el => (el.getAttribute('aria-label') || '').startsWith(`Server ${name},`))
  const held = row()
  act(() => { held.focus() })
  act(() => { rerender(ui(itemsWith('stopped'))) })
  expect(serverRows(container)).toEqual(['Server Bravo', 'Server Charlie', 'Server Alpha'])
  expect(document.activeElement).toBe(row())
})
