/**
 * SETTINGS > SERVERS, JOINING (TODO 023, 5.3, 5.6, 6(c), 7.6; stage 5).
 *
 * What this protects, for a screen-reader user above all:
 *   - "Join a server": the plan's words; the warning that this server's paired
 *     devices are replaced, by name; Enter joins; focus moves to the code the
 *     OTHER server made, with how long it lasts;
 *   - approved: focus moves to "Joined HOME-SERVER. The members are ..., and this
 *     browser is paired with them." - and the key handed to this browser is
 *     kept for this server and for every member;
 *   - denied, expired, already a member: the Field's error, focus on it;
 *     not found: "HOME-SERVER's address" appears with focus; only this computer: the
 *     sentence and "Let other devices reach this server", then focus on Join;
 *   - Escape withdraws a waiting request;
 *   - "Make a join link": focus on the link, its words, Copy link;
 *   - the approve dialog for a server: "Join request 1 of 1, for HOME-SERVER" and
 *     "A server named WORKSTATION, from ..., wants to join. ...";
 *   - every page hears a join by link once: "WORKSTATION joined HOME-SERVER."; one approved
 *     in the dialog is the dialog's; the Joined column.
 */
import React from 'react'
const { SET_WORDS } = require('../../../shared/config/setWords.js')
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-field'),
  ...jest.requireActual('@fluentui/react-dialog'),
  ...jest.requireActual('@fluentui/react-spinner'),
  ...jest.requireActual('@fluentui/react-message-bar'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/services/fleet.js', () => ({ addPairedServers: jest.fn(async () => []), fleetServers: () => [] }))
jest.mock('../../src/utils/copyText.js', () => ({ copyText: jest.fn(async () => {}) }))
jest.mock('../../src/services/serverKeysApi.js', () => ({
  joinServer: jest.fn(),
  cancelJoin: jest.fn(async () => ({ ok: true })),
  makeJoinLink: jest.fn(),
  listDevices: jest.fn(),
  whoami: jest.fn(),
  setListen: jest.fn(),
  getKeyRecords: jest.fn(),
  collectJoinResult: jest.fn()
}))

const { webcrypto } = require('crypto')
if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { announce } = require('../../src/services/liveRegion')
const api = require('../../src/services/serverKeysApi.js')
const { getServerKey } = require('../../src/config/serverKeys.js')
const { JoinServer, MakeJoinLink } = require('../../src/components/Settings/JoinServer.jsx')
const { joinedWords, watchJoinResults } = require('../../src/services/joins.js')
const { describeAccessNotice } = require('../../src/services/accessNotice.js')
const { requestTitle, requestText } = require('../../src/services/pairRequests.js')

const STUDIO_PC = { url: 'http://workstation:3001', name: 'WORKSTATION' }
const wrap = (ui) => render(<FluentProvider theme={webLightTheme}>{ui}</FluentProvider>)
// The decision: join-decided to every page (no key in it); the page that asked collects its result, key and all.
const decided = async (data) => {
  api.collectJoinResult.mockResolvedValueOnce({ ok: true, status: 200, server_id: 'workstation', server_name: 'WORKSTATION', ...data })
  const { browser_key, ...told } = data
  await act(async () => {
    window.dispatchEvent(new CustomEvent('clarity-access-notice', { detail: { serverUrl: STUDIO_PC.url, event: 'join-decided', data: { server_id: 'workstation', server_name: 'WORKSTATION', ...told } } }))
  })
}
const dialogRegion = () => screen.getByRole('dialog').querySelector('[data-dialog-live]')
const dialogSaid = () => [...dialogRegion().children].map(line => line.textContent)
const described = (el) => el.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id)?.textContent).join(' ')

let stopWatching
beforeEach(() => {
  localStorage.clear()
  jest.clearAllMocks()
  stopWatching = watchJoinResults()   // as the app does (contexts/ServerContext.jsx)
  api.collectJoinResult.mockResolvedValue({ ok: false, status: 404 })
  api.listDevices.mockResolvedValue({ ok: true, keys: [{ key_id: 'k-me', key_name: 'Brett laptop Edge' }, { key_id: 'k-s', key_name: 'Surface Edge' }] })
  api.whoami.mockResolvedValue({ ok: true, key_id: 'k-me' })
  api.getKeyRecords.mockResolvedValue({ ok: true, records: [], members: [] })   // in no set yet: nothing to leave
})
afterEach(() => { stopWatching(); cleanup() })

async function openJoin() {
  wrap(<JoinServer server={STUDIO_PC} />)
  expect(screen.getByText('Asks another server to let this server join it. A paired device of that server approves.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Join a server' }))
  const field = await screen.findByRole('textbox', { name: 'Server name, or a join link' })
  await waitFor(() => expect(document.activeElement).toBe(field))
  return field
}

const ASKED = { ok: true, request_id: 'jr-1', collect_secret: 's'.repeat(43), code_spoken: '61 04 28', expires_at: '2026-11-20T15:44:00', target: { server_id: 'home-server', server_name: 'HOME-SERVER' } }

it('Join a server: the warning by name; Enter joins; focus on the code the other server made', async () => {
  api.joinServer.mockResolvedValue(ASKED)
  const field = await openJoin()
  expect(described(field)).toContain("Type the other server's name, such as home-server, or paste a join link made on it.")
  expect(await screen.findByText(SET_WORDS.joinOwnDevicesCome('WORKSTATION', 1))).toBeTruthy()   // wording 34: its devices come in
  await userEvent.type(field, 'home-server{Enter}')
  expect(api.joinServer).toHaveBeenCalledWith(STUDIO_PC.url, { name: 'home-server' })
  const code = await screen.findByRole('textbox', { name: 'Join code' })
  await waitFor(() => expect(document.activeElement).toBe(code))
  expect(code.value).toBe('61 04 28')
  expect(code.readOnly).toBe(true)
  expect(described(code)).toContain("Asked HOME-SERVER. Any device paired with HOME-SERVER's group can approve it. Code: 61 04 28. The request lasts 5 minutes, until 3:44 pm.")
  expect(announce).not.toHaveBeenCalled()
})

it('approved: focus on "Joined HOME-SERVER. The members are ...", and the key is kept for this server and every member', async () => {
  api.joinServer.mockResolvedValue(ASKED)
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await screen.findByRole('textbox', { name: 'Join code' })
  decided({ decision: 'approved', target: { server_id: 'home-server', server_name: 'HOME-SERVER' },
    members: [{ server_id: 'home-server', server_name: 'HOME-SERVER', addresses: ['http://home-server:3001'] }, { server_id: 'laptop', server_name: 'Laptop', addresses: ['http://laptop:3001'] }],
    browser_key: { key_id: 'k-new', key_name: 'Brett laptop Edge', key: 'n'.repeat(43) } })
  const said = await screen.findByText('Joined HOME-SERVER. The members are HOME-SERVER, Laptop and WORKSTATION, and this browser is paired with them.')
  await waitFor(() => expect(document.activeElement).toBe(said))
  for (const u of [STUDIO_PC.url, 'http://home-server:3001', 'http://laptop:3001']) expect([u, getServerKey(u)?.key]).toEqual([u, 'n'.repeat(43)])
  expect(announce).not.toHaveBeenCalled()
})

it.each([
  ['denied', 'HOME-SERVER denied the request.'],
  ['expired', 'The request to HOME-SERVER expired after 5 minutes. Ask again.']
])('%s: the Field says so, focus on it', async (decision, words) => {
  api.joinServer.mockResolvedValue(ASKED)
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await screen.findByRole('textbox', { name: 'Join code' })
  decided({ decision, target: { server_name: 'HOME-SERVER' } })
  await waitFor(() => expect(document.activeElement).toBe(field))
  expect(described(field)).toContain(words)
})

it('a join link where nothing answers: said plainly, never "at undefined"', async () => {
  api.joinServer.mockResolvedValue({ ok: false, reason: 'not-found' })
  const field = await openJoin()
  await userEvent.type(field, 'clarity-join:abc{Enter}')
  await waitFor(() => expect(described(field)).toContain('Nothing answered at the addresses in that join link.'))
  expect(described(field)).not.toContain('undefined')
})

it('already a member: "This server is already joined with HOME-SERVER."', async () => {
  api.joinServer.mockResolvedValue({ ok: false, reason: 'already-member', target: { server_name: 'HOME-SERVER' } })
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await waitFor(() => expect(described(field)).toContain('This server is already joined with HOME-SERVER.'))
})

it('not found: "home-server\'s address" appears with focus; the address is asked next', async () => {
  api.joinServer.mockResolvedValueOnce({ ok: false, reason: 'not-found' }).mockResolvedValueOnce(ASKED)
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  const address = await screen.findByRole('textbox', { name: "home-server's address" })
  await waitFor(() => expect(document.activeElement).toBe(address))
  expect(described(address)).toContain("Type the server's address and port, such as http://home-server:3001. A computer name, a home-network address such as 192.168.1.20, or a Tailscale address all work.")
  await userEvent.type(address, 'http://192.168.1.21:3001{Enter}')
  expect(api.joinServer).toHaveBeenLastCalledWith(STUDIO_PC.url, { address: 'http://192.168.1.21:3001' })
})

it('only this computer: the sentence and "Let other devices reach this server"; after it, focus on Join', async () => {
  api.joinServer.mockResolvedValue({ ok: false, reason: 'needs-network', target: { server_name: 'HOME-SERVER' } })
  api.setListen.mockResolvedValue({ ok: true, listen: 'network' })
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  expect(await screen.findByText('To join HOME-SERVER, this server must let other devices reach it. They still need pairing.')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Let other devices reach this server' }))
  expect(api.setListen).toHaveBeenCalledWith(STUDIO_PC.url, 'network')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Join' })))
  expect(announce).not.toHaveBeenCalled()   // the server's own listen-changed notice is the one sentence
})

it('Escape withdraws a waiting request; focus back on "Join a server"', async () => {
  api.joinServer.mockResolvedValue(ASKED)
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await screen.findByRole('textbox', { name: 'Join code' })
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Join a server' })))
  expect(api.cancelJoin).toHaveBeenCalledWith(STUDIO_PC.url)
})

it('Make a join link: focus on the link, its words; Copy link says "Link copied."', async () => {
  api.makeJoinLink.mockResolvedValue({ ok: true, join_link: 'clarity-join:abc', expires_at: '2026-11-20T15:42:00' })
  api.whoami.mockResolvedValue({ ok: true, key_id: 'k-me' })
  wrap(<MakeJoinLink server={STUDIO_PC} />)
  await userEvent.click(screen.getByRole('button', { name: 'Make a join link' }))
  const link = await screen.findByRole('textbox', { name: 'Join link' })
  await waitFor(() => expect(document.activeElement).toBe(link))
  expect(link.value).toBe('clarity-join:abc')
  expect(described(link)).toContain('Copy it and paste it into Join a server on the other server. It works once, until 3:42 pm.')
  await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))
  expect(dialogSaid()).toEqual(['Link copied.'])   // inside the dialog: the page-wide region is not heard while it is open
  expect(announce).not.toHaveBeenCalled()
})

it('the approve dialog for a server, the join notice, the Joined column: the plan\'s words', () => {
  expect(requestTitle(1, 1, 'HOME-SERVER', 'server')).toBe('Join request 1 of 1, for HOME-SERVER')
  expect(requestText({ kind: 'server', name: 'Office-Server', address: '192.168.1.21', code_spoken: '61 04 28', expires_at: '2026-11-20T15:44:00' }))
    .toBe('A server named Office-Server, from 192.168.1.21, wants to join. Code 61 04 28. Approving also pairs the browser that asked. It expires at 3:44 pm.')
  expect(describeAccessNotice('HOME-SERVER', 'server-joined', { joined_server_name: 'Office-Server', how: 'join-link' })).toEqual({ text: 'Office-Server joined HOME-SERVER.', assertive: false })
  expect(describeAccessNotice('HOME-SERVER', 'server-joined', { joined_server_name: 'Office-Server', how: 'request' })).toBeNull()
  expect(describeAccessNotice('HOME-SERVER', 'key-paired', { key_name: 'WORKSTATION Edge', paired_how: 'join' })).toBeNull()
  expect(describeAccessNotice('WORKSTATION', 'join-decided', { decision: 'approved' })).toBeNull()
  expect(joinedWords({ joined_at: '2026-11-20T10:00:00Z' })).toBe('Yes, joined 20 Nov')
  expect(joinedWords(undefined)).toBe('No, needs pairing')
})

// THE SCREEN READER PASS (2026-11-21).
it('the warning is read as the dialog opens: the dialog is described by it, from its first moment', async () => {
  await openJoin()
  const dialog = screen.getByRole('dialog')
  expect(described(dialog)).toContain(SET_WORDS.joinOwnDevicesCome('WORKSTATION', 1))
})

// good news is not a warning. The bar is styled as Fluent's own info bar, by its tokens.
it("the good news that this server's devices will work on the whole group is shown as info, not as a warning", async () => {
  await openJoin()
  const bar = document.getElementById('join-server-warning').closest('.fui-MessageBar')
  const { MessageBar, MessageBarBody } = jest.requireActual('@fluentui/react-message-bar')
  const look = (intent) => {
    const { container, unmount } = wrap(<MessageBar intent={intent}><MessageBarBody>x</MessageBarBody></MessageBar>)
    const el = container.querySelector('.fui-MessageBar')
    const seen = [el.className, el.querySelector('.fui-MessageBar__icon').innerHTML]
    unmount()
    return seen
  }
  const shown = [bar.className, bar.querySelector('.fui-MessageBar__icon').innerHTML]
  expect(shown).toEqual(look('info'))
  expect(shown).not.toEqual(look('warning'))
})

it("a failed join typed with Enter is said once, assertively, from inside the dialog, and kept as the field's description - never an alert", async () => {
  api.joinServer.mockResolvedValue({ ok: false, reason: 'already-member', target: { server_name: 'HOME-SERVER' } })
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await waitFor(() => expect(described(field)).toContain('This server is already joined with HOME-SERVER.'))
  expect(document.activeElement).toBe(field)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(dialogSaid()).toEqual(['This server is already joined with HOME-SERVER.'])
  expect(dialogRegion().getAttribute('aria-live')).toBe('assertive')
  expect(announce).not.toHaveBeenCalled()   // the page-wide region is not heard while the dialog is open
})

const WARNING = /^WORKSTATION's 1 paired device will work on the whole group/
it.each([
  ['already a member', { ok: false, reason: 'already-member', target: { server_name: 'HOME-SERVER' } }],
  ['rate-limited', { ok: false, reason: 'rate-limited', target: { server_name: 'HOME-SERVER' }, retry_after: '2026-11-20T15:44:00' }],
  ['not found', { ok: false, reason: 'not-found' }]
])('%s: the warning is hidden, so only why is shown and said; editing the field brings it back', async (_, refusal) => {
  api.joinServer.mockResolvedValue(refusal)
  const field = await openJoin()
  expect(screen.getByText(WARNING)).toBeTruthy()
  await userEvent.type(field, 'home-server{Enter}')
  await waitFor(() => expect(screen.queryByText(WARNING)).toBeNull())
  expect(screen.getByRole('dialog').getAttribute('aria-describedby') || '').not.toContain('join-server-warning')
  await userEvent.type(field, 'x')
  expect(screen.getByText(WARNING)).toBeTruthy()
})

it.each(['home-server:3008', 'http://home-server:3008', 'https://192.168.1.20:3401'])('"%s" typed in the name box is an address, asked at once', async (typed) => {
  api.joinServer.mockResolvedValue({ ok: false, reason: 'not-found' })
  const field = await openJoin()
  await userEvent.type(field, typed + '{Enter}')
  expect(api.joinServer).toHaveBeenCalledWith(STUDIO_PC.url, { address: typed })
  await waitFor(() => expect(described(field)).toContain(`Nothing answered as a locked Clarity server at ${typed}.`))
  expect(screen.queryByRole('textbox', { name: `${typed}'s address` })).toBeNull()
})

it('a failed join from the Join button moves focus to the field, which reads it - not announced as well', async () => {
  api.joinServer.mockResolvedValue({ ok: false, reason: 'already-member', target: { server_name: 'HOME-SERVER' } })
  const field = await openJoin()
  await userEvent.type(field, 'home-server')
  await userEvent.click(screen.getByRole('button', { name: 'Join' }))
  await waitFor(() => expect(document.activeElement).toBe(field))
  expect(described(field)).toContain('This server is already joined with HOME-SERVER.')
  expect(announce).not.toHaveBeenCalled()
})

// Review M4: the key is collected, not only handed to an open dialog by socket.
const APPROVED = { decision: 'approved', target: { server_id: 'home-server', server_name: 'HOME-SERVER' }, server_id: 'workstation', server_name: 'WORKSTATION',
  members: [{ server_id: 'home-server', server_name: 'HOME-SERVER', addresses: ['http://home-server:3001'] }],
  browser_key: { key_id: 'k-new', key_name: 'Brett laptop Edge', key: 'n'.repeat(43) } }

it("the join request's secret is kept; join-decided collects the result with it, once", async () => {
  api.joinServer.mockResolvedValue(ASKED)
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await screen.findByRole('textbox', { name: 'Join code' })
  await decided(APPROVED)
  await screen.findByText(/^Joined HOME-SERVER\./)
  expect(api.collectJoinResult).toHaveBeenCalledWith(STUDIO_PC.url, 's'.repeat(43))
  expect(JSON.parse(localStorage.getItem('clarity_join_pickup'))).toEqual({})
})

// rc16 item 3: every tab shares the secret and the server hands the result out once.
it('another tab of this browser collected the result: the Join dialog open in this tab moves on from the code to "Joined ..." with Done, and says nothing', async () => {
  api.joinServer.mockResolvedValue(ASKED)
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await screen.findByRole('textbox', { name: 'Join code' })
  localStorage.setItem('clarity_join_pickup', '{}')   // the other tab collected: the secret is gone
  const { browser_key, ...told } = APPROVED
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'clarity_join_done', newValue: JSON.stringify({ serverUrl: STUDIO_PC.url, result: told }) })) })
  const said = await screen.findByText('Joined HOME-SERVER. The members are HOME-SERVER and WORKSTATION, and this browser is paired with them.')
  await waitFor(() => expect(document.activeElement).toBe(said))
  expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  expect(announce).not.toHaveBeenCalled()
})

it('the tab that collects tells the other tabs, without the key, and leaves nothing behind', async () => {
  const set = jest.spyOn(Storage.prototype, 'setItem')
  api.joinServer.mockResolvedValue(ASKED)
  const field = await openJoin()
  await userEvent.type(field, 'home-server{Enter}')
  await screen.findByRole('textbox', { name: 'Join code' })
  await decided(APPROVED)
  await screen.findByText(/^Joined HOME-SERVER\./)
  const told = set.mock.calls.filter(([k]) => k === 'clarity_join_done').map(([, v]) => JSON.parse(v))
  set.mockRestore()
  expect(told).toHaveLength(1)
  expect(told[0].serverUrl).toBe(STUDIO_PC.url)
  expect(told[0].result.decision).toBe('approved')
  expect(told[0].result.browser_key).toBeUndefined()
  expect(localStorage.getItem('clarity_join_done')).toBeNull()
})

it('a page reloaded while its join was decided collects its key when it loads, and says the result once', async () => {
  localStorage.setItem('clarity_join_pickup', JSON.stringify({ [STUDIO_PC.url]: 's'.repeat(43) }))
  api.collectJoinResult.mockResolvedValueOnce({ ok: true, status: 200, ...APPROVED })
  stopWatching()
  stopWatching = watchJoinResults()
  await waitFor(() => expect(getServerKey(STUDIO_PC.url)?.key).toBe('n'.repeat(43)))
  expect(getServerKey('http://home-server:3001')?.key).toBe('n'.repeat(43))
  await waitFor(() => expect(announce).toHaveBeenCalledWith('Joined HOME-SERVER. The members are HOME-SERVER and WORKSTATION, and this browser is paired with them.'))
  expect(announce).toHaveBeenCalledTimes(1)
})

it('opening Settings > Servers collects a result still held; one still waiting keeps its secret', async () => {
  localStorage.setItem('clarity_join_pickup', JSON.stringify({ [STUDIO_PC.url]: 's'.repeat(43) }))
  api.collectJoinResult.mockResolvedValueOnce({ ok: true, status: 200, decision: 'waiting' })
  wrap(<JoinServer server={STUDIO_PC} />)
  await waitFor(() => expect(api.collectJoinResult).toHaveBeenCalledTimes(1))
  expect(JSON.parse(localStorage.getItem('clarity_join_pickup'))).toEqual({ [STUDIO_PC.url]: 's'.repeat(43) })
  cleanup()
  api.collectJoinResult.mockResolvedValueOnce({ ok: true, status: 200, decision: 'denied', target: { server_name: 'HOME-SERVER' } })
  wrap(<JoinServer server={STUDIO_PC} />)
  await waitFor(() => expect(announce).toHaveBeenCalledWith('HOME-SERVER denied the request.'))
  expect(JSON.parse(localStorage.getItem('clarity_join_pickup'))).toEqual({})
})

it('joining a second set means leaving the first: the warning names the members this server leaves (step 2; wording 34)', () => {
  const { replaceWarning } = require('../../src/services/joins.js')
  expect(replaceWarning('WORKSTATION', ['Pixel 8'], ['HOME-SERVER', 'OFFICE-SERVER'])).toBe(`${SET_WORDS.joinOwnDevicesCome('WORKSTATION', 1)} This server leaves its group first: HOME-SERVER and OFFICE-SERVER will stop using it.`)
  expect(replaceWarning('WORKSTATION', [], [])).toBeNull()
})

it('refused by the server joined, in its own words: waiting to rejoin (33), a Remove under way, a full set (36); never a word about ports', () => {
  const { refusalText } = require('../../src/services/joins.js')
  for (const [reason, error] of [['waiting-to-rejoin', SET_WORDS.waitingToRejoin('WORKSTATION', 'HOME-SERVER')], ['removing', SET_WORDS.removingNow('HOME-SERVER')], ['full', SET_WORDS.setFull(32)]]) {
    expect(refusalText({ ok: false, reason, error }, 'HOME-SERVER')).toBe(error)
  }
  expect(refusalText({ ok: false, reason: 'already-member', error: SET_WORDS.alreadyInSet('WORKSTATION') }, 'HOME-SERVER')).toBe(SET_WORDS.alreadyInSet('WORKSTATION'))
})
