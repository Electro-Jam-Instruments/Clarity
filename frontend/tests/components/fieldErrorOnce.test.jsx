/**
 * A FIELD'S ERROR IS SAID ONCE (the screen reader pass, 2026-11-21). Fluent
 * gives an error message role="alert": a second way of speaking beside the
 * app's one live region, so "That isn't a pairing link..." was read by the
 * alert and again by the announcement. The message stays the field's
 * description; only the announcement says it.
 */
import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/services/fleet.js', () => ({ addPairedServers: jest.fn(async () => []), fleetServers: () => [] }))
const { announce } = require('../../src/services/liveRegion')
const { FluentProvider, webLightTheme } = require('@fluentui/react-components')
const { PastePairingLink, NOT_A_LINK } = require('../../src/components/pairing/PastePairingLink.jsx')

afterEach(cleanup)

it('Paste a pairing link: not a link is announced once, described on the field, and no alert', async () => {
  render(<FluentProvider theme={webLightTheme}><PastePairingLink onPaired={jest.fn()} /></FluentProvider>)
  const field = screen.getByRole('textbox', { name: 'Pairing link' })
  await userEvent.type(field, 'hello{Enter}')
  expect(announce.mock.calls.map(c => c[0])).toEqual([NOT_A_LINK])
  expect(field.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id)?.textContent).join(' ')).toContain(NOT_A_LINK)
  expect(screen.queryByRole('alert')).toBeNull()
})
