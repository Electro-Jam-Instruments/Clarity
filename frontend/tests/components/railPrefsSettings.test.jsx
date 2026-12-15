/**
 * Settings > Appearance: the Active sessions section can be turned off, and the
 * running sessions' order chosen (Brett, 2026-11-19). Saved for this browser.
 */
import React from 'react'
import { render, fireEvent, screen } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'

jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const { AppearanceSettings } = require('../../src/components/Settings/AppearanceSettings.jsx')
const { getRailPrefs, setRailPrefs } = require('../../src/services/railPrefs.js')

beforeEach(() => { localStorage.clear(); setRailPrefs({ show_active: true, active_sort: 'newest' }); announce.mockClear() })

it('the switch turns the Active sessions heading off, says so, and remembers it', () => {
  render(<FluentProvider theme={webLightTheme}><AppearanceSettings /></FluentProvider>)
  const sw = screen.getByRole('switch', { name: 'Show the Active sessions heading' })
  expect(sw.checked).toBe(true)
  // Its hint is its description, read with the switch.
  expect(document.getElementById(sw.getAttribute('aria-describedby')).textContent)
    .toBe('Running sessions always stay at the top of the session list. Turn this on to group them under an Active sessions heading.')
  fireEvent.click(sw)
  expect(getRailPrefs().show_active).toBe(false)
  expect(JSON.parse(localStorage.getItem('clarity_rail')).show_active).toBe(false)
  expect(announce).toHaveBeenCalledWith('Active sessions heading hidden')
})

it('Active sessions is off by default (Brett, 2026-11-20)', () => {
  jest.isolateModules(() => {
    localStorage.clear()
    const { getRailPrefs: fresh } = require('../../src/services/railPrefs.js')
    expect(fresh().show_active).toBe(false)
  })
})
