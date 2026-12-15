/**
 * SETTINGS > DEVICES AND SECURITY, FOR A LOCKED SERVER (TODO 023, 5.2 and 5.4).
 *
 * What this protects, for a screen-reader user above all:
 *   - each section's words, exactly as the plan has them;
 *   - "Pair a new device": a dialog that is a spinner while making, then puts
 *     focus on the link, says when it stops working, copies with "Link
 *     copied.", and says nothing itself when the device uses it (every page
 *     hears that from the server); a failure moves focus to its message;
 *   - the device list: Name, Kind, Last used, Servers, Remove; this browser
 *     marked; Servers says which members
 *     hold each ("HOME-SERVER, WORKSTATION." / "HOME-SERVER. Not yet on WORKSTATION.", stage 4); Remove
 *     asks first, focus on Cancel, with the plan's words for every member; it
 *     is said once, by this page, for every member; focus moves to the next
 *     row's Remove;
 *   - Security: the switch "Let other devices reach this server" asks the
 *     server, focus stays, and the server's own notice is the one sentence;
 *     a launcher's BIND_HOST disables it and says so.
 */
import React from 'react'
import { render, screen, cleanup, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-field'),
  ...jest.requireActual('@fluentui/react-dialog'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-message-bar'),
  ...jest.requireActual('@fluentui/react-switch'),
  ...jest.requireActual('@fluentui/react-combobox'),
  ...jest.requireActual('@fluentui/react-table'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/services/fleet.js', () => ({ addPairedServers: jest.fn(async () => []), fleetServers: () => [] }))
jest.mock('../../src/utils/copyText.js', () => ({ copyText: jest.fn(async () => {}) }))
jest.mock('../../src/services/serverKeysApi.js', () => ({
  makeLink: jest.fn(),
  listDevices: jest.fn(),
  removeDevice: jest.fn(),
  whoami: jest.fn(),
  getKeyRecords: jest.fn(),
  mergeKeyRecords: jest.fn(),
  getSecurity: jest.fn(),
  setListen: jest.fn(),
  // Clarity to Clarity control sits under the listen switch (stage 6); off here.
  getSessionControl: jest.fn(() => Promise.resolve({ ok: true, available: true, session_control: false, passes: [], restarts_waiting: [] })),
  setSessionControl: jest.fn()
}))

const { webcrypto } = require('crypto')
if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { announce } = require('../../src/services/liveRegion')
const { setServerKey } = require('../../src/config/serverKeys.js')
const api = require('../../src/services/serverKeysApi.js')
const { DevicesSettings, lastUsedWords } = require('../../src/components/Settings/DevicesSettings.jsx')
const { SecuritySettings } = require('../../src/components/Settings/SecuritySettings.jsx')

const HOME_SERVER = { url: 'http://home-server:3001', name: 'HOME-SERVER' }
const Section = ({ title, children }) => <section aria-label={title}>{children}</section>
const wrap = (ui) => render(<FluentProvider theme={webLightTheme}>{ui}</FluentProvider>)
const notice = (event, data) => act(() => {
  window.dispatchEvent(new CustomEvent('clarity-access-notice', { detail: { serverUrl: HOME_SERVER.url, event, data } }))
})

const RECORDS = [
  { key_id: 'k-me', key_name: "Brett's laptop Edge", key_kind: 'browser', last_used_at: new Date(Date.now() - 2 * 60000).toISOString(), last_address: '192.168.1.20' },
  { key_id: 'k-pixel', key_name: 'Pixel 8', key_kind: 'browser', last_used_at: null },
  { key_id: 'k-ha', key_name: 'Admin agent', key_kind: 'program', last_used_at: null }
]

beforeEach(() => {
  localStorage.clear()
  jest.clearAllMocks()
  api.listDevices.mockResolvedValue({ ok: true, keys: RECORDS })
  api.whoami.mockResolvedValue({ ok: true, key_id: 'k-me' })
  api.getKeyRecords.mockResolvedValue({ ok: true, records: [], members: [] })
})
afterEach(cleanup)

describe('Devices: this device', () => {
  it('names the field and its hint; Save name says the new name, focus stays', async () => {
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    const box = screen.getByRole('textbox', { name: "This device's name" })
    expect(screen.getByText('Servers show this name in their lists and announcements. Up to 32 characters.')).toBeTruthy()
    await userEvent.clear(box)
    await userEvent.type(box, "Brett's laptop")
    const save = screen.getByRole('button', { name: 'Save name' })
    await userEvent.click(save)
    expect(announce.mock.calls).toEqual([["This device is now called Brett's laptop."]])
    expect(document.activeElement).toBe(save)
  })

  it('an empty name: the field\'s error, said - "Type a name first."', async () => {
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    await userEvent.clear(screen.getByRole('textbox', { name: "This device's name" }))
    await userEvent.click(screen.getByRole('button', { name: 'Save name' }))
    expect(announce.mock.calls).toEqual([['Type a name first.']])
    expect(screen.getByText('Type a name first.')).toBeTruthy()
  })
})

describe('Devices: pair a new device', () => {
  it('a spinner while making; then focus on the link, its time, Copy link, no QR code - and the device using it changes the words, saying nothing here', async () => {
    let made
    api.makeLink.mockImplementation(() => new Promise(r => { made = r }))
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    const button = screen.getByRole('button', { name: 'Pair a new device' })
    expect(button.getAttribute('aria-describedby')).toBe('pair-new-device-description')
    expect(screen.getByText('Makes a link that pairs one new device. It works once, for 10 minutes.')).toBeTruthy()
    await userEvent.click(button)
    const dialog = await screen.findByRole('dialog', { name: 'Pair a new device' })
    expect(within(dialog).getByText('Making a link')).toBeTruthy()
    expect(within(dialog).queryAllByRole('button')).toHaveLength(0)
    // No name of its own (H5): the device that uses it is named by its own name, not "From <this device>".
    expect(api.makeLink).toHaveBeenCalledWith(HOME_SERVER.url, { address: HOME_SERVER.url })
    const until = new Date(2026, 10, 20, 15, 42).toISOString()
    await act(async () => { made({ ok: true, link: 'http://home-server:3001#pair=abc', expires_at: until }) })
    const link = await within(dialog).findByRole('textbox', { name: 'Pairing link' })
    await waitFor(() => expect(document.activeElement).toBe(link))
    expect(link.value).toBe('http://home-server:3001#pair=abc')
    expect(within(dialog).getByText('Copy it and send it to the new device however you like. There, press Pair. It works once, until 3:42 pm.')).toBeTruthy()
    expect(within(dialog).queryByRole('img')).toBeNull()   // no QR code (Brett, 2026-11-20)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy link' }))
    expect(announce.mock.calls).toEqual([['Link copied.']])
    notice('key-paired', { key_id: 'k-new', key_name: 'Pixel 8', paired_how: 'link' })
    expect(await within(dialog).findByText('Paired: Pixel 8, with HOME-SERVER.')).toBeTruthy()
    expect(announce).toHaveBeenCalledTimes(1)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('a link that could not be made: focus moves to "Couldn\'t make a link: <reason>", nothing said', async () => {
    api.makeLink.mockResolvedValue({ ok: false, error: 'Too many unused pairing links; wait a few minutes' })
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    await userEvent.click(screen.getByRole('button', { name: 'Pair a new device' }))
    const msg = await screen.findByText("Couldn't make a link: Too many unused pairing links; wait a few minutes")
    await waitFor(() => expect(document.activeElement.contains(msg)).toBe(true))
    expect(announce).not.toHaveBeenCalled()
  })
})

describe('Devices: paired devices and programs', () => {
  it('Name, Kind, Last used, Servers, Remove; this browser marked', async () => {
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    const table = await screen.findByRole('grid', { name: 'Paired devices and programs' })
    expect(within(table).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['Name', 'Kind', 'Last used', 'Servers', 'Remove'])
    const rows = within(table).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('gridcell').map(c => c.textContent))
    expect(rows).toEqual([
      ["Brett's laptop Edge (this browser)", 'Browser', '2 minutes ago, from 192.168.1.20', 'HOME-SERVER.', 'Remove'],
      ['Pixel 8', 'Browser', 'Never', 'HOME-SERVER.', 'Remove'],
      ['Admin agent', 'Program', 'Never', 'HOME-SERVER.', 'Remove']
    ])
    expect(screen.getByRole('button', { name: 'Remove', description: 'Pixel 8' })).toBeTruthy()
  })

  it("an old key a converted server kept is just a device with its name: no label of its own", async () => {
    api.listDevices.mockResolvedValue({ ok: true, keys: [{ key_id: 'k-old', key_name: 'Studio key', key_kind: 'shared-old', last_used_at: null }] })
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    const table = await screen.findByRole('grid', { name: 'Paired devices and programs' })
    const rows = within(table).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('gridcell').map(c => c.textContent))
    expect(rows).toEqual([['Studio key', 'Device', 'Never', 'HOME-SERVER.', 'Remove']])
  })

  it('Servers: which members hold each device, as each member says; one not given it yet reads "Not yet on", and a pairing notice reads them again', async () => {
    const STUDIO_PC = { server_id: 'workstation', server_name: 'WORKSTATION', addresses: ['http://workstation:3001'] }
    setServerKey('http://workstation:3001', { key_name: 'mine', key: 'k'.repeat(43) })
    let onStudioPc = [{ key_id: 'k-me', removed_at: null }, { key_id: 'k-pixel', removed_at: '2026-11-20T01:00:00.000Z' }, { key_id: 'k-ha', removed_at: null }]
    api.getKeyRecords.mockImplementation(async (url) => (url === HOME_SERVER.url
      ? { ok: true, records: [], members: [STUDIO_PC] }
      : { ok: true, records: onStudioPc, members: [] }))
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    const table = await screen.findByRole('grid', { name: 'Paired devices and programs' })
    const servers = () => within(table).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('gridcell')[3].textContent)
    await waitFor(() => expect(servers()).toEqual(['HOME-SERVER, WORKSTATION.', 'HOME-SERVER. Not yet on WORKSTATION.', 'HOME-SERVER, WORKSTATION.']))
    onStudioPc = onStudioPc.map(r => ({ ...r, removed_at: null }))
    act(() => { window.dispatchEvent(new CustomEvent('clarity-access-notice', { detail: { serverUrl: HOME_SERVER.url, event: 'key-paired', data: { key_id: 'k-x', key_name: 'X' } } })) })
    await waitFor(() => expect(servers()).toEqual(['HOME-SERVER, WORKSTATION.', 'HOME-SERVER, WORKSTATION.', 'HOME-SERVER, WORKSTATION.']))
  })

  it('Remove asks first - title, words for every member, focus on Cancel; then focus moves to the next row\'s Remove; the server\'s own notice is the one sentence, so nothing is said here', async () => {
    api.removeDevice.mockResolvedValue({ ok: true, key_id: 'k-pixel', key_name: 'Pixel 8' })
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Remove', description: 'Pixel 8' }))
    const dialog = await screen.findByRole('dialog', { name: 'Remove Pixel 8?' })
    expect(within(dialog).getByText("Pixel 8 stops working on every member. A member that is offline now stops it when it is back.")).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel', hidden: true })))
    api.listDevices.mockResolvedValue({ ok: true, keys: RECORDS.filter(r => r.key_id !== 'k-pixel') })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove', description: 'Admin agent' })), { timeout: 5000 })
    expect(api.removeDevice).toHaveBeenCalledWith(HOME_SERVER.url, 'k-pixel')
    expect(announce).not.toHaveBeenCalled()
  })

  it('removing this browser warns first, and like any removal says nothing here', async () => {
    api.removeDevice.mockResolvedValue({ ok: true })
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Remove', description: "Brett's laptop Edge (this browser)" }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText("Brett's laptop Edge stops working on every member. A member that is offline now stops it when it is back. This is the browser you're using.")).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(api.removeDevice).toHaveBeenCalled())
    expect(announce).not.toHaveBeenCalled()
  })

  it('the last paired device: the server\'s refusal is said, focus back on its Remove', async () => {
    api.removeDevice.mockResolvedValue({ ok: false, error: "Can't remove the last paired device. Pair another first, or use clarity-pair on the server." })
    wrap(<DevicesSettings server={HOME_SERVER} Section={Section} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Remove', description: 'Admin agent' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(announce.mock.calls).toEqual([["Can't remove the last paired device. Pair another first, or use clarity-pair on the server."]]))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove', description: 'Admin agent' })), { timeout: 5000 })
  })

  it('"Last used" in words', () => {
    const now = Date.parse('2026-11-20T15:00:00Z')
    expect(lastUsedWords({ last_used_at: '2026-11-20T14:58:00Z', last_address: '192.168.1.20' }, now)).toBe('2 minutes ago, from 192.168.1.20')
    expect(lastUsedWords({ last_used_at: '2026-11-20T12:00:00Z' }, now)).toBe('3 hours ago')
    expect(lastUsedWords({ last_used_at: null }, now)).toBe('Never')
  })
})

describe('Security: let other devices reach this server', () => {
  it('says the server is locked, names the switch and what it does; a change asks the server, focus stays, nothing said here', async () => {
    api.getSecurity.mockResolvedValue({ ok: true, listen: 'this-computer', listen_by_launcher: false })
    api.setListen.mockResolvedValue({ ok: true, listen: 'network', firewall_rule: 'missing' })
    wrap(<SecuritySettings servers={[HOME_SERVER]} />)
    expect(screen.getByText('HOME-SERVER is locked. Only paired devices and programs can use it, even on its own computer.')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Server' })).toBeTruthy()
    const sw = await screen.findByRole('switch', { name: 'Let other devices reach this server' })
    expect(sw.getAttribute('aria-describedby')).toBe('listen-description')
    expect(screen.getByText("Off: only this computer can reach HOME-SERVER. On: other devices can reach it, but still need pairing. If they can't, the Windows firewall may need a rule: run clarity-access open-network in an administrator terminal on HOME-SERVER.")).toBeTruthy()
    await userEvent.click(sw)
    expect(api.setListen).toHaveBeenCalledWith(HOME_SERVER.url, 'network')
    await waitFor(() => expect(sw.checked).toBe(true))
    expect(document.activeElement).toBe(sw)
    expect(announce).not.toHaveBeenCalled()
  })

  it('a refusal is said; a BIND_HOST the launcher set disables the switch and says so', async () => {
    api.getSecurity.mockResolvedValue({ ok: true, listen: 'network', listen_by_launcher: true })
    wrap(<SecuritySettings servers={[HOME_SERVER]} />)
    const sw = await screen.findByRole('switch', { name: 'Let other devices reach this server' })
    expect(sw.disabled).toBe(true)
    expect(screen.getByText('Set by the way this server is started.')).toBeTruthy()
    cleanup()
    api.getSecurity.mockResolvedValue({ ok: true, listen: 'this-computer', listen_by_launcher: false })
    api.setListen.mockResolvedValue({ ok: false, error: 'Could not listen on 0.0.0.0: in use' })
    wrap(<SecuritySettings servers={[HOME_SERVER]} />)
    await userEvent.click(await screen.findByRole('switch', { name: 'Let other devices reach this server' }))
    await waitFor(() => expect(announce.mock.calls).toEqual([['HOME-SERVER: Could not listen on 0.0.0.0: in use']]))
  })
})
