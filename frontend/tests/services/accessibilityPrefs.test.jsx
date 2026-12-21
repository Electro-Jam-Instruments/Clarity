/**
 * The Accessibility page's switches: what each one stops, and what is always said.
 */
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { NOTICES, isSaid, setAccessibilityPrefs } from '../../src/services/accessibilityPrefs.js'
import { AccessibilitySettings } from '../../src/components/Settings/AccessibilitySettings.jsx'
import { sessionsRestoredWords } from '../../src/services/sessionsRestored.js'

const all = (on) => Object.fromEntries(NOTICES.map(n => [n.id, on]))

afterEach(() => { localStorage.clear(); setAccessibilityPrefs(Object.fromEntries(NOTICES.map(n => [n.id, n.on]))) })

it('"Still waiting" starts off; every other notice starts on', () => {
  expect(isSaid('still_waiting')).toBe(false)
  for (const n of NOTICES.filter(n => n.id !== 'still_waiting')) expect(isSaid(n.id)).toBe(true)
})

it('a choice is kept for this browser', () => {
  setAccessibilityPrefs({ server_offline: false })
  expect(isSaid('server_offline')).toBe(false)
  expect(JSON.parse(localStorage.getItem('clarity_accessibility')).server_offline).toBe(false)
})

it('the page has one checkbox per notice, and ticking one turns it on', () => {
  render(<AccessibilitySettings />)
  for (const n of NOTICES) expect(screen.getByRole('checkbox', { name: n.name })).toBeInTheDocument()
  const slow = screen.getByRole('checkbox', { name: 'Say when a server is slow to answer' })
  expect(slow).not.toBeChecked()
  fireEvent.click(slow)
  expect(isSaid('still_waiting')).toBe(true)
  expect(screen.getByRole('checkbox', { name: 'Say when a server is slow to answer' })).toBeChecked()
})

it('with "sessions resumed" off, a session that could not resume is still said', () => {
  setAccessibilityPrefs(all(false))
  const data = { server_name: 'home-server', restored: [{ name: 'notes' }], failed: [{ name: 'Site', error: 'gh not found' }] }
  expect(sessionsRestoredWords(data, { resumed: false })).toBe('home-server is back. Could not resume Site (gh not found).')
  expect(sessionsRestoredWords({ server_name: 'home-server', restored: [{ name: 'notes' }] }, { resumed: false })).toBe('')
})
