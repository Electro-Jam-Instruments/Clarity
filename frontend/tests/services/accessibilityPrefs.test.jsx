/**
 * The Accessibility page's switches: what each one stops, and what is always said.
 */
import React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
const page = () => render(<FluentProvider theme={webLightTheme}><AccessibilitySettings /></FluentProvider>)
import { NOTICES, isSaid, setAccessibilityPrefs } from '../../src/services/accessibilityPrefs.js'
import { AccessibilitySettings } from '../../src/components/Settings/AccessibilitySettings.jsx'
import { sessionsRestoredWords } from '../../src/services/sessionsRestored.js'

jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)

const all = (on) => Object.fromEntries(NOTICES.map(n => [n.id, on]))

afterEach(() => { localStorage.clear(); setAccessibilityPrefs(Object.fromEntries(NOTICES.map(n => [n.id, n.on]))) })

it('"Still waiting" and what programs do start off; every other notice starts on', () => {
  const off = ['still_waiting', 'program_actions']
  for (const id of off) expect(isSaid(id)).toBe(false)
  for (const n of NOTICES.filter(n => !off.includes(n.id))) expect(isSaid(n.id)).toBe(true)
})

it('a choice is kept for this browser', () => {
  setAccessibilityPrefs({ server_offline: false })
  expect(isSaid('server_offline')).toBe(false)
  expect(JSON.parse(localStorage.getItem('clarity_accessibility')).server_offline).toBe(false)
})

it('the page is one list: one item per notice, named by it, its example as the description', () => {
  page()
  const list = screen.getByRole('listbox', { name: 'Notices to say' })
  expect(list).toHaveAttribute('aria-multiselectable', 'true')
  const items = within(list).getAllByRole('option')
  expect(items.map(i => i.getAttribute('aria-label'))).toEqual(NOTICES.map(n => n.name))
  for (const [i, n] of NOTICES.entries()) {
    expect(items[i]).toHaveAccessibleDescription(n.hint)
    expect(items[i]).toHaveAttribute('aria-selected', String(n.on))
  }
})

it('Space and Enter tick and untick a notice', async () => {
  const user = userEvent.setup()
  page()
  const option = (name) => screen.getByRole('option', { name })
  // Tab into the list and out again is Fluent's tabster, which jsdom can't
  // run: the browser check covers it. Here, from the first item:
  option('Say when a server is slow to answer').focus()
  await user.keyboard(' ')
  expect(isSaid('still_waiting')).toBe(true)
  expect(option('Say when a server is slow to answer')).toHaveAttribute('aria-selected', 'true')
  // (Arrow keys are tabster too: the browser check covers them.)
  option('Say when a server goes offline').focus()
  await user.keyboard('{Enter}')
  expect(isSaid('server_offline')).toBe(false)
  expect(option('Say when a server goes offline')).toHaveAttribute('aria-selected', 'false')
  expect(JSON.parse(localStorage.getItem('clarity_accessibility'))).toMatchObject({ still_waiting: true, server_offline: false })
})

it('with "sessions resumed" off, a session that could not resume is still said', () => {
  setAccessibilityPrefs(all(false))
  const data = { server_name: 'home-server', restored: [{ name: 'notes' }], failed: [{ name: 'Site', error: 'gh not found' }] }
  expect(sessionsRestoredWords(data, { resumed: false })).toBe('home-server is back. Could not resume Site (gh not found).')
  expect(sessionsRestoredWords({ server_name: 'home-server', restored: [{ name: 'notes' }] }, { resumed: false })).toBe('')
})
