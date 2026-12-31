/**
 * THE PROMPT BOX GROWS WHILE YOU WRITE IN IT (Brett, 2026-12-25): with focus in it
 * it may take the room; with focus anywhere else it is its normal size, so the
 * messages get the room. The sizes themselves are measured in a real browser
 * (headless-devtest.mjs actionrow).
 */
import React from 'react'
import { render, act } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'

jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('../../src/components/PromptEditor', () => {
  const R = require('react')
  return { __esModule: true, default: R.forwardRef((p, ref) => <div role="textbox" tabIndex={0} aria-label="prompt" />) }
})
jest.mock('../../src/components/messages/UnifiedMessageDisplay', () => {
  const R = require('react')
  return { UnifiedMessageDisplay: R.forwardRef((p, ref) => <div role="listbox" tabIndex={0} aria-label="messages" />) }
})
jest.mock('../../src/components/toolbar/ModelSwitcher', () => ({ ModelSwitcher: () => null }))
jest.mock('../../src/components/toolbar/EffortSwitcher', () => ({ EffortSwitcher: () => null }))
jest.mock('../../src/components/SessionStatusBar.jsx', () => ({ SessionStatusBar: () => null }))
const { SessionUI } = require('../../src/components/SessionUI.jsx')

const focus = (el) => act(() => el.focus())

test('the box has the room only while focus is in it', () => {
  const { container, getByRole } = render(<FluentProvider theme={webLightTheme}><SessionUI projectId="p" messages={[]} isConnected /></FluentProvider>)
  const writing = () => !!container.querySelector('.prompt-area-writing')
  const box = getByRole('textbox'), list = getByRole('listbox'), send = getByRole('button', { name: 'Send' })
  expect(writing()).toBe(false)
  focus(box)
  expect(writing()).toBe(true)
  focus(list)
  expect(writing()).toBe(false)
  focus(box)
  expect(writing()).toBe(true)
  focus(send)
  expect(writing()).toBe(false)
})

test('going to another window is not leaving the box', () => {
  const { container, getByRole } = render(<FluentProvider theme={webLightTheme}><SessionUI projectId="p" messages={[]} isConnected /></FluentProvider>)
  const box = getByRole('textbox')
  focus(box)
  // The window goes behind: the box is told it lost focus, and is still the page's focused control.
  act(() => { box.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null })) })
  expect(document.activeElement).toBe(box)
  expect(container.querySelector('.prompt-area-writing')).not.toBeNull()
})
