/**
 * A rail row's tooltip shows while the row has KEYBOARD focus, not only on
 * hover. Focus is on the treeitem; the tooltip used to answer only to the
 * pointer over the row's label. It is visual only: focusing a row says what it
 * said before (its aria-label), and the tooltip is not its description.
 */

import React from 'react'
import { render, act, screen } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const SERVER = { id: 'server-workstation', label: 'WORKSTATION', type: 'server-header', status: 'connected', serverUrl: 'http://workstation' }
const SESSION = { id: 'workstation:a', label: 'Alpha', parent_id: 'server-workstation', type: 'cli-session', connectionStatus: 'idle', server_name: 'WORKSTATION', gitBranch: 'main' }

function renderRail() {
  localStorage.clear()
  const { container } = render(
    <FluentProvider theme={webLightTheme}><TreeView items={[SERVER, SESSION]} /></FluentProvider>
  )
  const rowNamed = (start) => [...container.querySelectorAll('[role="treeitem"]')]
    .find(el => el.getAttribute('aria-label').startsWith(start))
  return { rowNamed }
}

describe('TreeView: a row tooltip follows keyboard focus', () => {
  test('focusing a server row shows its tooltip with the server state; its name is unchanged', () => {
    const { rowNamed } = renderRail()
    const server = rowNamed('Server WORKSTATION')
    const name = server.getAttribute('aria-label')
    expect(screen.queryByRole('tooltip')).toBeNull()

    act(() => { server.focus() })
    const tip = screen.getByRole('tooltip')
    expect(tip.textContent).toContain('Server: WORKSTATION')
    expect(tip.textContent).toContain('State: connected')
    expect(server.getAttribute('aria-label')).toBe(name)
    expect(server.getAttribute('aria-describedby')).toBeNull()
    expect(document.querySelector(`[aria-describedby="${tip.id}"]`)).toBeNull()

    act(() => { server.blur() })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  test('focusing a session row shows its tooltip; its name and description are unchanged', () => {
    const { rowNamed } = renderRail()
    const session = rowNamed('Alpha')
    const name = session.getAttribute('aria-label')
    const described = session.getAttribute('aria-describedby')

    act(() => { session.focus() })
    const tips = screen.getAllByRole('tooltip')
    expect(tips).toHaveLength(1)
    expect(tips[0].textContent).toContain('Branch: main')
    expect(session.getAttribute('aria-label')).toBe(name)
    expect(session.getAttribute('aria-describedby')).toBe(described)
    expect(document.querySelector(`[aria-describedby="${tips[0].id}"]`)).toBeNull()
  })

  test('arrowing from the server row to its session moves the tooltip with it', () => {
    const { rowNamed } = renderRail()
    act(() => { rowNamed('Server WORKSTATION').focus() })
    act(() => { rowNamed('Alpha').focus() })
    const tips = screen.getAllByRole('tooltip')
    expect(tips).toHaveLength(1)
    expect(tips[0].textContent).toContain('Branch: main')
  })
})
