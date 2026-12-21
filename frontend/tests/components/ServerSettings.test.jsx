/**
 * Settings > Servers: a COMPACT table (Brett, 2026-10-30: "narrow columns where
 * it makes sense, and if need be let the table go off screen"). Workstation lists
 * about twenty addresses; its row filled the screen. Two other addresses show,
 * names first and IPv6 last; "Show all" opens the rest; nothing wraps.
 *
 * ONE STATE PER SERVER (2026-11-21): the Status column says what the rail's row
 * says - the rail read "Key not accepted" while this table read "Not checked
 * yet" - and every listed server is asked how it stands when the table opens.
 */
import React from 'react'
import { render, screen, fireEvent, cleanup, act, within, waitFor } from '@testing-library/react'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-checkbox'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-table'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster'),
  ...jest.requireActual('@fluentui/react-dialog'),
  ...jest.requireActual('@fluentui/react-spinner')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/components/Settings/JoinServer.jsx', () => ({ JoinServer: () => <button>Join a server</button>, MakeJoinLink: () => <button>Make a join link</button> }))
jest.mock('../../src/services/serverKeysApi.js', () => ({ getKeyRecords: jest.fn(async () => ({ ok: false })) }))
jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn() }))
jest.mock('../../src/services/fleet.js', () => ({
  addServer: jest.fn(), removeServer: jest.fn(), removalPreview: jest.fn(), setShown: jest.fn(), loadFleet: jest.fn(), lookForServers: jest.fn(), readFleetCache: jest.fn(() => null),
  approveServer: jest.fn(), leaveSet: jest.fn(), finishRemoval: jest.fn()
}))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { useServerContext } = require('../../src/contexts/ServerContext')
const { ServerSettings } = require('../../src/components/Settings/ServerSettings.jsx')

const SERVER_B = 'http://localhost:3001'
const addresses = [SERVER_B, 'http://[fd7a:115c:a1e0::1]:3001', 'http://192.168.1.33:3001', 'http://workstation:3001', 'https://workstation:3401', 'http://192.168.1.161:3001', 'http://[2001:db8::1]:3001']

beforeEach(() => {
  useServerContext.mockReturnValue({
    servers: [{ url: SERVER_B, server_id: 'workstation', name: 'workstation', self: true, enabled: true, addresses }],
    serverStatus: { [SERVER_B]: { status: 'connected', server_name: 'workstation' } }
  })
})
afterEach(cleanup)
const renderIt = () => render(<FluentProvider theme={webLightTheme}><ServerSettings onServerTest={jest.fn()} onServerRemove={jest.fn()} /></FluentProvider>)

it('shows two other addresses - names first - and a Show all for the rest', () => {
  renderIt()
  expect(screen.getByText('http://workstation:3001')).toBeTruthy()
  expect(screen.getByText('https://workstation:3401')).toBeTruthy()
  expect(screen.queryByText('http://[2001:db8::1]:3001')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show all 6 other addresses for workstation' }))
  expect(screen.getByText('http://[2001:db8::1]:3001')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer addresses for workstation' }))
  expect(screen.queryByText('http://[2001:db8::1]:3001')).toBeNull()
})

it('nothing wraps: the address in use and the addresses are one line each', () => {
  renderIt()
  const inUse = screen.getByText(SERVER_B)
  expect(inUse.closest('td').style.whiteSpace).toBe('nowrap')
})

describe('the Status column says what the rail says', () => {
  const LAPTOP = 'http://laptop:3001'
  const withLaptop = (health, extra = {}) => {
    const checkServerHealth = jest.fn()
    useServerContext.mockReturnValue({
      servers: [{ url: SERVER_B, server_id: 'workstation', name: 'workstation', self: true, enabled: true, addresses: [SERVER_B] },
        { url: LAPTOP, server_id: 'laptop', name: 'laptop', enabled: false, addresses: [LAPTOP] }],
      serverStatus: { [SERVER_B]: { status: 'connected' }, ...(health ? { [LAPTOP]: health } : {}) },
      checkServerHealth
    })
    render(<FluentProvider theme={webLightTheme}><ServerSettings onServerTest={jest.fn()} onServerRemove={jest.fn()} {...extra} /></FluentProvider>)
    return { checkServerHealth, cell: () => screen.getByText('laptop').closest('tr').children[2].textContent }
  }

  it.each([
    ['needs pairing', { status: 'needs-key', key_status: 'missing' }, 'Needs pairing'],
    ['a refused key', { status: 'needs-key', key_status: 'rejected' }, 'Key not accepted'],
    ['connected', { status: 'connected' }, 'Connected'],
    ['given up', { status: 'stopped' }, 'Offline'],
    ['a failed attempt, still trying', { status: 'error' }, 'Not answering'],
    ['another build, older', { status: 'different_version', wire_version: 1 }, 'Needs update'],
    ['updating', { status: 'connecting', updating: { phase: 'installing' } }, 'Updating'],
    ['not checked yet: it is being tried', null, 'Connecting']
  ])('%s', (_what, health, words) => {
    expect(withLaptop(health).cell()).toBe(words)
  })

  it('a dropped socket shows at once, as it does in the rail', () => {
    expect(withLaptop({ status: 'connected' }, { serverStatuses: { [LAPTOP]: { status: 'reconnecting' } } }).cell()).toBe('Connecting')
  })

  it('every listed server is asked how it stands when the table opens - one hidden from the rail too', () => {
    const { checkServerHealth } = withLaptop(null)
    expect(checkServerHealth.mock.calls).toEqual([[SERVER_B, { fresh: true }], [LAPTOP, { fresh: true }]])
  })
})

// "JOIN A SERVER" COMES FIRST ON A LOCKED SERVER (2026-11-21): a screen reader
// user met "Add server" first and tried it to join - the wrong button, and one
// that does nothing useful on a locked server.
describe('under the table', () => {
  const buttons = () => screen.getAllByRole('button').map(b => b.textContent).filter(t => !/^Show|^Remove/.test(t))
  it('a locked server offers Join a server, then Make a join link - and no Add server or Look for servers now', () => {
    render(<FluentProvider theme={webLightTheme}><ServerSettings onServerTest={jest.fn()} onServerRemove={jest.fn()} locked={{ url: SERVER_B, name: 'workstation' }} /></FluentProvider>)
    expect(buttons()).toEqual(['Join a server', 'Make a join link', 'Copy server info'])   // last, for every server
    expect(screen.queryByLabelText('Add a server by any of its addresses')).toBeNull()
  })
  it('an unlocked server keeps Add server and Look for servers now', () => {
    renderIt()
    expect(buttons()).toEqual(['Add server', 'Look for servers now', 'Copy server info'])
  })
  it('adding an unlocked server that was asked to link says where to approve it (issue #64); a plain add says what it always did', async () => {
    const { addServer } = require('../../src/services/fleet.js')
    const { announce } = require('../../src/services/liveRegion')
    const add = async (typed, answer) => {
      addServer.mockResolvedValueOnce({ ok: true, ...answer })
      fireEvent.change(screen.getByLabelText('Add a server by any of its addresses'), { target: { value: typed } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add server' })) })
    }
    renderIt()
    await add('laptop:3001', { server_id: 'laptop', name: 'laptop', link: 'asked' })
    expect(announce).toHaveBeenLastCalledWith("Added laptop. Asked laptop to link; approve it on laptop's page.")
    await add('http://192.168.1.60:3001', { server_id: 'laptop', name: 'laptop', already_listed: true, link: 'asked' })
    expect(announce).toHaveBeenLastCalledWith("http://192.168.1.60:3001 is laptop, already listed. Address added to it; no second entry. Asked laptop to link; approve it on laptop's page.")
    await add('home-server:3001', { server_id: 'home-server', name: 'home-server' })
    expect(announce).toHaveBeenLastCalledWith('Added home-server')
  })
})

describe('removing a member starts a fresh set (identity step 2)', () => {
  const fleet = require('../../src/services/fleet.js')
  const keysApi = require('../../src/services/serverKeysApi.js')
  const { announce } = require('../../src/services/liveRegion')
  const { SET_WORDS } = require('../../../shared/config/setWords.js')
  const LAPTOP = 'http://laptop:3001'
  const STUDIO = 'http://server-4:3001'
  const PREVIEW = {
    ok: true, member: true, away: false, set_id: 's-one', server: { server_id: 'laptop', server_name: 'LAPTOP' },
    devices: [{ key_id: 'k-1', key_name: 'Phone', key_hash: 'h1', how: 'paired-on', from_name: 'LAPTOP', also_held_by: ['OFFICE-SERVER'] },
      { key_id: 'k-2', key_name: 'Laptop Edge', key_hash: 'h2', how: 'joined-with', from_name: 'LAPTOP', also_held_by: [] },
      { key_id: 'k-4', key_name: 'Spare tablet', key_hash: 'h4', how: 'paired-from', from_name: 'Laptop Edge', also_held_by: [] }],
    this_device: { key_id: 'k-3', key_name: 'Tablet' },
    let_in: [{ server_id: 'server-5', server_name: 'SERVER-5', devices: [{ key_id: 'k-9', key_name: 'Ghost phone' }] }]
  }
  beforeEach(() => {
    useServerContext.mockReturnValue({
      servers: [{ url: SERVER_B, server_id: 'home-server', name: 'HOME-SERVER', self: true, enabled: true, addresses: [SERVER_B] },
        { url: LAPTOP, server_id: 'laptop', name: 'LAPTOP', self: false, enabled: true, addresses: [LAPTOP] },
        { url: STUDIO, server_id: 'server-4', name: 'SERVER-4', self: false, enabled: true, addresses: [STUDIO], rejoin: true }],
      serverStatus: {}
    })
    keysApi.getKeyRecords.mockResolvedValue({ ok: true, records: [], members: [{ server_id: 'home-server', server_name: 'HOME-SERVER' }, { server_id: 'laptop', server_name: 'LAPTOP' }],
      away: [{ server_id: 'server-4', server_name: 'SERVER-4' }], standing: { mode: 'member', set_id: 's-one' } })
    fleet.removalPreview.mockResolvedValue(PREVIEW)
    fleet.removeServer.mockResolvedValue({ ok: true, started: true })
    fleet.finishRemoval.mockResolvedValue({ ok: true, finished: true })
    announce.mockClear()
  })
  afterEach(() => { keysApi.getKeyRecords.mockResolvedValue({ ok: false }); fleet.readFleetCache.mockReturnValue(null) })
  const renderLocked = () => render(<FluentProvider theme={webLightTheme}><ServerSettings onServerTest={jest.fn()} onServerRemove={jest.fn()} locked={{ url: SERVER_B, name: 'HOME-SERVER' }} /></FluentProvider>)
  const open = async () => {
    renderLocked()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove LAPTOP from this group' }))
    return screen.findByRole('dialog')
  }
  const tell = (data) => act(() => { window.dispatchEvent(new CustomEvent('clarity-access-notice', { detail: { serverUrl: SERVER_B, event: 'set-progress', data } })) })
  const box = (name) => screen.getByRole('checkbox', { name })
  // What the dialog says from its own region (the page-wide one is not heard while it is open).
  const dialogSaid = () => [...(screen.queryByRole('dialog')?.querySelector('[data-dialog-live]')?.children || [])].map(l => l.textContent)

  it('names the server and the fresh set, lost or stolen, each device ticked with who else holds it, this device, the servers it let in, sessions; focus opens on Cancel', async () => {
    const dialog = await open()
    for (const words of [SET_WORDS.removeTitle('LAPTOP'), SET_WORDS.removeFirstLine('HOME-SERVER', 'LAPTOP'), SET_WORDS.devicesLabel('LAPTOP'), SET_WORDS.alsoHeldBy('OFFICE-SERVER'),
      SET_WORDS.lastDeviceDropped('LAPTOP'), SET_WORDS.thisDeviceStays('HOME-SERVER'), SET_WORDS.letInLabel('LAPTOP'), SET_WORDS.sessionsLeave('LAPTOP')]) expect(dialog.textContent).toContain(words)
    for (const name of [SET_WORDS.devicePairedOn('Phone', 'LAPTOP'), SET_WORDS.deviceJoinedWith('LAPTOP'), SET_WORDS.devicePairedFrom('Spare tablet', 'Laptop Edge')]) expect(box(name).checked).toBe(true)
    expect(box(SET_WORDS.lostCheckbox('LAPTOP', 'HOME-SERVER')).checked).toBe(false)
    expect(box(SET_WORDS.letInCheckbox('SERVER-5')).checked).toBe(false)   // unticked unless lost or stolen
    await new Promise(r => setTimeout(r, 0))
    expect(document.activeElement.textContent).toBe('Cancel')
    expect(fleet.removeServer).not.toHaveBeenCalled()
  })

  it('lost or stolen ticks the servers it let in; Remove sends the ticks, the let-in servers and the set it was opened on', async () => {
    await open()
    fireEvent.click(box(SET_WORDS.lostCheckbox('LAPTOP', 'HOME-SERVER')))
    expect(box(SET_WORDS.letInCheckbox('SERVER-5')).checked).toBe(true)
    fireEvent.click(box(SET_WORDS.devicePairedFrom('Spare tablet', 'Laptop Edge')))   // the person keeps one
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await new Promise(r => setTimeout(r, 0))
    expect(fleet.removeServer).toHaveBeenCalledWith('laptop', { how: 'lost', drop: ['k-1', 'k-2', 'k-9'], also: ['server-5'], expect: 's-one' })
    expect(dialogSaid()).toContain(SET_WORDS.removing('LAPTOP'))
  })

  it('rc16 item 8: pressed, the progress is shown and said AT ONCE - from the dialog, before the server has answered - with focus on "Finish without the others"', async () => {
    let answer
    fleet.removeServer.mockImplementationOnce(() => new Promise(r => { answer = r }))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.getByRole('dialog').textContent).toContain(SET_WORDS.removing('LAPTOP'))
    expect(dialogSaid()).toEqual([SET_WORDS.removing('LAPTOP')])
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: SET_WORDS.finishButton })))
    expect(announce).not.toHaveBeenCalledWith(SET_WORDS.removing('LAPTOP'))   // the page-wide region is not heard under the dialog
    await act(async () => { answer({ ok: true, started: true }) })
  })

  it('while it works: each server as it answers and moves, and "Finish without the others"; when done the dialog closes - its one sentence is the notice of the server (rc15)', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await new Promise(r => setTimeout(r, 0))
    tell({ step: 'answered', server_id: 'office-server', server_name: 'OFFICE-SERVER', removing: ['LAPTOP'] })
    tell({ step: 'moved', server_id: 'office-server', server_name: 'OFFICE-SERVER', removing: ['LAPTOP'] })
    expect(screen.getByRole('dialog').textContent).toContain(SET_WORDS.moved('OFFICE-SERVER'))
    expect(dialogSaid()).toEqual(expect.arrayContaining([SET_WORDS.answered('OFFICE-SERVER'), SET_WORDS.moved('OFFICE-SERVER')]))
    fireEvent.click(screen.getByRole('button', { name: SET_WORDS.finishButton }))
    expect(fleet.finishRemoval).toHaveBeenCalled()
    tell({ step: 'done', removing: ['LAPTOP'], away: ['SERVER-4'], members: ['HOME-SERVER', 'OFFICE-SERVER'] })
    expect(announce.mock.calls.map(c => c[0])).not.toContain(SET_WORDS.doneSomeOff('LAPTOP', ['SERVER-4']))   // said once, by services/accessNotice.js
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the set changed while deciding: it says so and shows the list again (wording 27)', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await new Promise(r => setTimeout(r, 0))
    tell({ step: 'failed', removing: ['LAPTOP'], reason: 'set-changed', error: 'changed' })
    await new Promise(r => setTimeout(r, 0))
    expect(dialogSaid()).toContain(SET_WORDS.changedWhileDeciding)
    expect(fleet.removalPreview).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy()
  })

  it('a server that needs to rejoin: its row says so, Approve says what came of it (18, 25), and Remove asks first (19)', async () => {
    renderLocked()
    expect(await screen.findByText('Needs to rejoin')).toBeTruthy()
    fleet.approveServer.mockResolvedValueOnce({ ok: true, state: 'back' })
    fireEvent.click(screen.getByRole('button', { name: `${SET_WORDS.rejoinRow('SERVER-4')} ${SET_WORDS.approveButton}` }))
    await new Promise(r => setTimeout(r, 0))
    expect(announce).toHaveBeenCalledWith(SET_WORDS.backIn('SERVER-4'))
    fleet.approveServer.mockResolvedValueOnce({ ok: true, state: 'captured', made_by_name: 'LAPTOP' })
    fireEvent.click(screen.getByRole('button', { name: `${SET_WORDS.rejoinRow('SERVER-4')} ${SET_WORDS.approveButton}` }))
    await new Promise(r => setTimeout(r, 0))
    expect(announce).toHaveBeenCalledWith(SET_WORDS.approveCaptured('SERVER-4', 'LAPTOP', 'HOME-SERVER'))
    fleet.removalPreview.mockResolvedValueOnce({ ok: true, member: true, away: true, server: { server_id: 'server-4', server_name: 'SERVER-4' }, devices: [{ key_id: 'k-7', key_name: 'Studio phone', how: 'paired-on', also_held_by: [] }] })
    fleet.removeServer.mockResolvedValueOnce({ ok: true, forgotten: true })
    fireEvent.click(screen.getByRole('button', { name: `${SET_WORDS.rejoinRow('SERVER-4')} ${SET_WORDS.removeButton}` }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain(SET_WORDS.forgetTitle('SERVER-4'))
    fireEvent.click(within(dialog).getByRole('button', { name: SET_WORDS.removeButton }))
    await new Promise(r => setTimeout(r, 0))
    expect(fleet.removeServer).toHaveBeenCalledWith('server-4', { drop: ['k-7'] })
    expect(announce).toHaveBeenCalledWith(SET_WORDS.forgotten('SERVER-4'))
  })

  it('Leave this group asks first (wording 30), then leaves', async () => {
    fleet.leaveSet.mockResolvedValueOnce({ ok: true })
    renderLocked()
    fireEvent.click(await screen.findByRole('button', { name: SET_WORDS.leaveButton }))
    const dialog = await screen.findByRole('dialog')
    for (const w of [SET_WORDS.leaveTitle, SET_WORDS.leaveAlone('HOME-SERVER'), SET_WORDS.leaveDevicesStop('HOME-SERVER'), SET_WORDS.leaveThisDevice('HOME-SERVER')]) expect(dialog.textContent).toContain(w)
    // read as it opens - named by its question, described by its lines - with focus on Cancel.
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')).textContent).toBe(SET_WORDS.leaveTitle)
    const described = document.getElementById(dialog.getAttribute('aria-describedby')).textContent
    for (const w of [SET_WORDS.leaveAlone('HOME-SERVER'), SET_WORDS.leaveDevicesStop('HOME-SERVER'), SET_WORDS.leaveThisDevice('HOME-SERVER')]) expect(described).toContain(w)
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: SET_WORDS.leaveCancel })))
    fireEvent.click(within(dialog).getByRole('button', { name: SET_WORDS.leaveConfirm }))
    await new Promise(r => setTimeout(r, 0))
    expect(fleet.leaveSet).toHaveBeenCalled()
    expect(announce).toHaveBeenCalledWith(SET_WORDS.left('HOME-SERVER'))
  })

  it('a page whose server waits says why, above the table (wording 20, 24, 28; a removal as before)', async () => {
    const cases = [
      [{ mode: 'waiting', waiting: { why: 'removed', made_by_name: 'HOME-SERVER' } }, 'This server was removed from the group on HOME-SERVER. It works alone, with its own devices.'],
      [{ mode: 'waiting', waiting: { why: 'changed', made_by_name: 'HOME-SERVER', removed: ['LAPTOP'], approvers: ['HOME-SERVER', 'OFFICE-SERVER'] } }, SET_WORDS.waitingHere('SERVER-4', 'LAPTOP', 'HOME-SERVER', ['HOME-SERVER', 'OFFICE-SERVER'])],
      [{ mode: 'waiting', waiting: { why: 'tie', tie: ['HOME-SERVER', 'LAPTOP'] } }, SET_WORDS.tie('HOME-SERVER', 'LAPTOP', 'SERVER-4')],
      [{ mode: 'alone', upgraded: true }, SET_WORDS.upgraded]
    ]
    for (const [standing, words] of cases) {
      keysApi.getKeyRecords.mockResolvedValue({ ok: true, records: [], members: [], away: [], standing })
      render(<FluentProvider theme={webLightTheme}><ServerSettings onServerTest={jest.fn()} onServerRemove={jest.fn()} locked={{ url: STUDIO, name: 'SERVER-4' }} /></FluentProvider>)
      expect(await screen.findByText(words)).toBeTruthy()
      cleanup()
    }
  })
})
