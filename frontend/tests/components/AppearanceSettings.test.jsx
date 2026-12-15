/**
 * Settings > Appearance: each choice applies, is saved, and is said once;
 * every sky theme is in the theme list at soft, normal and high contrast.
 *
 * LIGHT OR DARK IS THE FIRST CHOICE, AND THE THEMES FOLLOW IT (Brett,
 * 2026-10-30: "if someone has eye pain from light themes I don't want that
 * showing inline with dark themes"). It used to be a box that appeared only for
 * themes having both, with light-only and dark-only themes in one list.
 */
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'

jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const { AppearanceSettings } = require('../../src/components/Settings/AppearanceSettings.jsx')
const { getAppearance, setAppearance, DEFAULTS } = require('../../src/theme/appearance.js')

beforeEach(() => { jest.clearAllMocks(); localStorage.clear(); act(() => setAppearance({ ...DEFAULTS })) })

const choose = (field, option) => {
  fireEvent.click(screen.getByRole('combobox', { name: field }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

it('picking a theme applies it, saves it and says it once', () => {
  render(<AppearanceSettings />)
  choose('Theme', 'Copilot')
  expect(getAppearance()).toMatchObject({ theme: 'copilot', mode: 'dark' })
  expect(announce).toHaveBeenCalledWith('Theme Copilot, main text 16.0:1')   // the contrast you get, said with the theme
})

it('light or dark is always offered, and the theme list follows it', () => {
  render(<AppearanceSettings />)
  const themes = () => {
    fireEvent.click(screen.getByRole('combobox', { name: 'Theme' }))
    const names = screen.getAllByRole('option').map(o => o.textContent)
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Theme' }), { key: 'Escape' })
    return names
  }
  // Dark (the default): no light-only theme is even in the list.
  expect(screen.getByRole('combobox', { name: 'Light or dark' }).textContent).toContain('Dark')
  expect(themes()).toContain('Midnight')
  expect(themes()).not.toContain('Cloudy Day')

  choose('Light or dark', 'Light')
  expect(getAppearance()).toMatchObject({ mode: 'light' })
  expect(themes()).toContain('Cloudy Day')
  expect(themes()).not.toContain('Midnight')
})

it('a theme without the mode you move to is replaced, and that is said', () => {
  render(<AppearanceSettings />)
  choose('Theme', 'Midnight')                 // dark only
  choose('Light or dark', 'Light')
  expect(getAppearance()).toMatchObject({ mode: 'light', theme: 'clarity' })
  expect(announce).toHaveBeenLastCalledWith('Light. Midnight has no light version, so the theme is Clarity.')
})

it('a theme that has both modes is kept when you change mode', () => {
  render(<AppearanceSettings />)
  choose('Theme', 'Copilot')
  choose('Light or dark', 'Light')
  expect(getAppearance()).toMatchObject({ mode: 'light', theme: 'copilot' })
  expect(announce).toHaveBeenLastCalledWith('Light, Copilot')
})

it('contrast is its own choice, after light or dark and before the theme - and every theme is listed once (Brett, 2026-10-30)', () => {
  act(() => setAppearance({ mode: 'light', theme: 'clarity', contrast_level: 'normal' }))
  render(<AppearanceSettings />)
  const labels = [...document.querySelectorAll('label')].map(l => l.textContent)
  expect(labels.slice(0, 3)).toEqual(['Light or dark', 'Contrast', 'Theme'])

  choose('Contrast', 'High')
  expect(getAppearance()).toMatchObject({ contrast_level: 'high', theme: 'clarity' })
  expect(announce).toHaveBeenLastCalledWith(expect.stringMatching(/^Contrast High: Clarity, main text \d+\.\d:1$/))
  expect(screen.getByText('Main text 12:1 or more')).toBeTruthy()

  choose('Theme', 'Cloudy Day')
  expect(getAppearance()).toMatchObject({ theme: 'cloudy', contrast_level: 'high' })   // the level stays
  expect(screen.getByText(/^Soft grey-blue\. Main text 1\d\.\d:1$/)).toBeTruthy()

  // Once each - no theme repeated per contrast level any more.
  fireEvent.click(screen.getByRole('combobox', { name: 'Theme' }))
  expect(screen.getAllByRole('option', { name: 'Sea Fog' })).toHaveLength(1)
})

it('font, text size and the message-and-prompt size each apply', () => {
  render(<AppearanceSettings />)
  choose('Font', 'Consolas (fixed width)')
  choose('Text size', 'Large (115%)')
  choose('Message and prompt text size', 'Largest (150%)')
  expect(getAppearance()).toMatchObject({ font: 'consolas', size: '115', reading: '150' })
  expect(announce).toHaveBeenCalledWith('Message and prompt text Largest (150%)')
})

it('the focus outline is one setting for everything: Track the theme by default, High visibility, or Fluent standard', () => {
  render(<AppearanceSettings />)
  expect(getAppearance().focus).toBe('theme')
  choose('Focus outline', 'High visibility (white or black)')
  expect(getAppearance().focus).toBe('bold')
  choose('Focus outline', 'Fluent standard')
  expect(getAppearance().focus).toBe('standard')
  expect(announce).toHaveBeenLastCalledWith('Focus outline Fluent standard')
})
