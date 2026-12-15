/**
 * Settings > Security, "Let sessions control other sessions" (TODO 023, 5.4).
 *
 * What this protects, for a screen-reader user:
 *   - the switch's name and description are the plan's words, with the server;
 *   - turning it on asks the server and says nothing itself: every page hears
 *     the server's one sentence (one signal); a refusal is said here;
 *   - "Sessions with a pass" lists each by name, since when and its last
 *     action - or says none has one;
 *   - a server whose system cannot give passes says so, and the switch is off.
 */
import React from 'react'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-switch'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-list'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/services/serverKeysApi.js', () => ({ getSessionControl: jest.fn(), setSessionControl: jest.fn() }))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { announce } = require('../../src/services/liveRegion')
const api = require('../../src/services/serverKeysApi.js')
const { SessionControlSettings, describePass } = require('../../src/components/Settings/SessionControlSettings.jsx')

const server = { url: 'http://home-server:3001', name: 'HOME-SERVER' }
const show = () => render(<FluentProvider theme={webLightTheme}><SessionControlSettings server={server} /></FluentProvider>)

afterEach(() => { cleanup(); jest.clearAllMocks() })

it('is named and described in the plan\'s words, off by default, with no session holding a pass', async () => {
  api.getSessionControl.mockResolvedValue({ ok: true, available: true, session_control: false, passes: [], restarts_waiting: [] })
  show()
  const sw = await screen.findByRole('switch', { name: 'Let sessions control other sessions' })
  expect(sw.checked).toBe(false)
  expect(sw).toHaveAccessibleDescription('Each session gets a private pass. It can start, stop, restart or send to sessions on HOME-SERVER and on joined servers that also allow it. Turning it on restarts running sessions, between turns, so they resume with a pass. Every action is logged and announced. Off by default.')
  expect(screen.getByText('No session has a pass.')).toBeTruthy()
})

it('is its own section, "Session control", with "Sessions with a pass" under it (separate from Network)', async () => {
  api.getSessionControl.mockResolvedValue({ ok: true, available: true, session_control: false, passes: [], restarts_waiting: [] })
  show()
  const section = await screen.findByRole('region', { name: 'Session control' })
  expect(section.contains(screen.getByRole('switch', { name: 'Let sessions control other sessions' }))).toBe(true)
  expect(screen.getByRole('heading', { level: 3, name: 'Session control' })).toBeTruthy()
  expect(screen.getByRole('heading', { level: 4, name: 'Sessions with a pass' })).toBeTruthy()
})

it('turning it on asks the server, says nothing itself, and keeps focus on the switch', async () => {
  api.getSessionControl.mockResolvedValue({ ok: true, available: true, session_control: false, passes: [], restarts_waiting: [] })
  api.setSessionControl.mockResolvedValue({ ok: true, session_control: true, passes_cancelled: 0, restarts_waiting: ['PhotoSorter'] })
  show()
  const sw = await screen.findByRole('switch', { name: 'Let sessions control other sessions' })
  await userEvent.click(sw)
  expect(api.setSessionControl).toHaveBeenCalledWith('http://home-server:3001', true)
  await waitFor(() => expect(sw.checked).toBe(true))
  expect(document.activeElement).toBe(sw)
  expect(announce).not.toHaveBeenCalled()
})

it('a refusal is said here', async () => {
  api.getSessionControl.mockResolvedValue({ ok: true, available: true, session_control: false, passes: [], restarts_waiting: [] })
  api.setSessionControl.mockResolvedValue({ ok: false, error: 'This server needs pairing' })
  show()
  await userEvent.click(await screen.findByRole('switch'))
  expect(announce).toHaveBeenCalledWith('HOME-SERVER: This server needs pairing')
})

it('lists the sessions with a pass, by name, since when, and their last action', async () => {
  const p = { session_name: 'GardenApp', project_id: 'gardenapp', issued_at: '2026-11-20T22:10:00.000Z', last_action: { words: 'stopped PhotoSorter', at: '2026-11-20T23:02:00.000Z' } }
  api.getSessionControl.mockResolvedValue({ ok: true, available: true, session_control: true, passes: [p], restarts_waiting: [] })
  show()
  expect(await screen.findByText(describePass(p))).toBeTruthy()
  expect(describePass(p)).toMatch(/^GardenApp, since \d{1,2}:\d{2} [ap]m, last action: stopped PhotoSorter at \d{1,2}:\d{2} [ap]m$/)
})

it('a server that cannot give passes says so, and the switch cannot be turned on', async () => {
  api.getSessionControl.mockResolvedValue({ ok: true, available: false, session_control: false, passes: [], restarts_waiting: [] })
  show()
  const sw = await screen.findByRole('switch')
  expect(sw.disabled).toBe(true)
  expect(sw).toHaveAccessibleDescription('Not available on HOME-SERVER: sessions can read a pass only on Windows.')
})
