/**
 * SETTINGS' TABS, IN D9'S ORDER (TODO 023, 5.1): Appearance, Projects, Devices,
 * Servers, Security, Voice, About - the old Network tab is gone: its server
 * list is on Servers. Devices shows the sections of a locked server this page
 * is paired with; with no locked server, one line says there is nothing to pair.
 */
import React from 'react'
import { render, screen, cleanup, within } from '@testing-library/react'

jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-card'),
  ...jest.requireActual('@fluentui/react-tabs'),
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster')
}))
jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://home-server:3001' }))
jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn() }))
jest.mock('../../src/components/Settings/ServerSettings', () => ({ ServerSettings: () => <div>the server list</div> }))
jest.mock('../../src/components/Settings/DevicesSettings', () => ({ DevicesSettings: ({ server }) => <div>{`devices of ${server.name}`}</div> }))
jest.mock('../../src/components/Settings/SecuritySettings', () => ({ SecuritySettings: ({ servers }) => <div>{`security of ${servers.map(s => s.name).join(', ')}`}</div> }))
jest.mock('../../src/components/Settings/AppearanceSettings', () => ({ AppearanceSettings: () => null }))
jest.mock('../../src/components/Settings/KeyboardSettings', () => ({ KeyboardSettings: () => null }))
jest.mock('../../src/components/Settings/AccessibilitySettings', () => ({ AccessibilitySettings: () => null }))
jest.mock('../../src/components/Settings/AddProjectForm', () => ({ AddProjectForm: () => null }))
jest.mock('../../src/components/Settings/AboutSettings', () => ({ AboutSettings: () => null }))
jest.mock('../../src/components/Settings/ProjectsTree', () => ({ ProjectsTree: () => null }))
jest.mock('../../src/components/VoiceSettingsPanel', () => () => null)
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { useServerContext } = require('../../src/contexts/ServerContext')
const { SettingsUI } = require('../../src/components/SettingsUI.jsx')

const SERVERS = [{ url: 'http://home-server:3001', name: 'HOME-SERVER', enabled: true }, { url: 'http://workstation:3001', name: 'WORKSTATION', enabled: true }]
const renderIt = (status) => {
  useServerContext.mockReturnValue({ getEnabledServers: () => SERVERS, serverStatus: status })
  return render(<FluentProvider theme={webLightTheme}><SettingsUI isVisible onBack={() => {}} /></FluentProvider>)
}
const tabNames = () => screen.getAllByRole('tab').map(t => t.getAttribute('id').replace('settings-tab-', ''))

beforeEach(() => localStorage.clear())
afterEach(cleanup)

it('the tabs are in D9\'s order, and there is no Network tab', () => {
  renderIt({})
  expect(tabNames()).toEqual(['appearance', 'accessibility', 'projects', 'devices', 'servers', 'security', 'voice', 'about'])
  expect(screen.getAllByRole('tab').map(t => t.textContent)).not.toContain(expect.stringMatching(/Network/))
})

it('Devices: a locked server\'s sections, and nothing for an unlocked one; Servers has the list', () => {
  localStorage.setItem('clarity_settings_tab', 'devices')
  renderIt({ 'http://home-server:3001': { status: 'connected', locked: true, server_name: 'HOME-SERVER' }, 'http://workstation:3001': { status: 'connected', locked: false } })
  const panel = screen.getByRole('tabpanel')
  expect(within(panel).getByText('devices of HOME-SERVER')).toBeTruthy()
  expect(within(panel).queryByText(/no device needs pairing/)).toBeNull()
  expect(panel.textContent).not.toMatch(/warn-only|Access keys|converted/)
  cleanup()
  localStorage.setItem('clarity_settings_tab', 'servers')
  renderIt({})
  expect(within(screen.getByRole('tabpanel')).getByText('the server list')).toBeTruthy()
})

it('only unlocked servers: Devices says there is nothing to pair, in one line', () => {
  localStorage.setItem('clarity_settings_tab', 'devices')
  renderIt({ 'http://home-server:3001': { status: 'connected', locked: false }, 'http://workstation:3001': { status: 'connected', locked: false } })
  const panel = screen.getByRole('tabpanel')
  expect(screen.queryByText(/^devices of/)).toBeNull()
  expect(within(panel).getByText('None of these servers is locked, so no device needs pairing.')).toBeTruthy()
  expect(panel.textContent).not.toMatch(/warn-only|Access keys|converted/)
})

it('a locked server that does not take this browser: Devices says so, not "none is locked" (review M4)', () => {
  localStorage.setItem('clarity_settings_tab', 'devices')
  renderIt({ 'http://home-server:3001': { status: 'needs-key', locked: true, server_name: 'HOME-SERVER' }, 'http://workstation:3001': { status: 'connected', locked: false } })
  const panel = screen.getByRole('tabpanel')
  expect(within(panel).getByText("This browser is not paired with a locked server yet. Pair it from that server's row in the session list.")).toBeTruthy()
  expect(within(panel).queryByText(/None of these servers is locked/)).toBeNull()
})

it('no tab says its name twice: a section named like its tab is not a second group (Brett, 2026-12-21)', () => {
  const ids = ['appearance', 'accessibility', 'projects', 'devices', 'servers', 'security', 'voice', 'about']
  for (const id of ids) {
    localStorage.setItem('clarity_settings_tab', id)
    renderIt({})
    const panel = screen.getByRole('tabpanel')
    // Named groups only: Fluent's Card is an unnamed group, and an unnamed group is not read.
    const names = within(panel).getAllByRole('group').map(g => {
      const by = g.getAttribute('aria-labelledby')
      return by ? document.getElementById(by)?.textContent.trim() : g.getAttribute('aria-label')
    }).filter(Boolean)
    expect({ id, names }).toEqual({ id, names: [...new Set(names)] })
    cleanup()
  }
  // A tab with sections of its own names keeps them.
  localStorage.setItem('clarity_settings_tab', 'appearance')
  renderIt({})
  expect(screen.getByRole('group', { name: 'Keyboard' })).toBeInTheDocument()
})
