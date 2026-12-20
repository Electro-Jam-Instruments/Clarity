/**
 * THE APPROVE DIALOG (TODO 023, 5.6, D11): every paired page, when a device
 * asks to pair with a locked server.
 *
 * What this protects, for a screen-reader user above all:
 *   - it opens AT ONCE, as a modal dialog, with focus inside - on DENY, never
 *     the text and never Approve (Brett, 2026-12-20: "yes, deny"), so a stray
 *     key can deny but never approve - and says nothing else: the dialog is
 *     the one signal, its title and text read as it opens;
 *   - the title "Pairing request 1 of 2, for HOME-SERVER" and the text, its
 *     accessible description, in the plan's words; the code read in pairs;
 *   - Escape denies; Approve and Deny ask the server; with more waiting, the
 *     next shows ("2 of 2") with focus on its Deny; the last closes, focus goes
 *     back where it was - the text typed in a box stays - and one sentence;
 *   - decided elsewhere, expired or withdrawn while shown: the text says so,
 *     focus on Close;
 *   - a request this page's own device made is never shown (rc12).
 */
import React from 'react'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-dialog'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster'),
  ...jest.requireActual('@fluentui/react-utilities')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { announce } = require('../../src/services/liveRegion')
const { ApproveRequestDialog } = require('../../src/components/pairing/ApproveRequestDialog.jsx')

const HOME_SERVER = 'http://home-server:3001'
const EXPIRES = '2026-11-20T15:44:00'
const request = (over = {}) => ({ server_id: 'home-server', request_id: 'pr-1', kind: 'device', name: 'Pixel 8', address: '192.168.1.20', code_spoken: '48 17 93', expires_at: EXPIRES, waiting: 1, ...over })
const tell = (event, data, serverUrl = HOME_SERVER) => act(() => {
  window.dispatchEvent(new CustomEvent('clarity-pair-request', { detail: { serverUrl, event, data } }))
})

let calls
beforeEach(() => {
  jest.clearAllMocks()
  calls = []
  global.fetch = jest.fn(async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${new URL(String(url)).pathname}`)
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  })
  global.requestAnimationFrame = (fn) => setTimeout(fn, 0)
})
afterEach(cleanup)

function setup() {
  const onOpenChange = jest.fn()
  render(
    <FluentProvider theme={webLightTheme}>
      <textarea aria-label="Message" defaultValue="half a sentence" />
      <ApproveRequestDialog nameOf={() => 'HOME-SERVER'} onOpenChange={onOpenChange} />
    </FluentProvider>
  )
  const editor = screen.getByRole('textbox', { name: 'Message' })
  editor.focus()
  return { editor, onOpenChange }
}

const TEXT = "Pixel 8, from 192.168.1.20, wants to pair. Code 48 17 93. Check that the new device shows the same code. If you didn't just ask, deny it. It expires at 3:44 pm."

it('opens at once mid-typing: a modal, the title and text as its description, focus on Deny (never the text or Approve), nothing said', async () => {
  const { onOpenChange } = setup()
  tell('pair-request', request())
  const dialog = await screen.findByRole('dialog', { name: 'Pairing request 1 of 1, for HOME-SERVER' })
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  expect(document.getElementById(dialog.getAttribute('aria-describedby')).textContent).toBe(TEXT)
  const deny = screen.getByRole('button', { name: 'Deny' })
  await waitFor(() => expect(document.activeElement).toBe(deny))
  // Nothing is decided by opening; Deny, then Approve.
  expect(calls).toEqual([])
  expect(deny.compareDocumentPosition(screen.getByRole('button', { name: 'Approve' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(announce).not.toHaveBeenCalled()
  expect(onOpenChange).toHaveBeenLastCalledWith(true)
})

it('a server asking to join: focus on Deny too; a stray Enter can only deny it, never approve', async () => {
  setup()
  tell('pair-request', request({ kind: 'server', name: 'WORKSTATION' }))
  const dialog = await screen.findByRole('dialog', { name: 'Join request 1 of 1, for HOME-SERVER' })
  const text = document.getElementById(dialog.getAttribute('aria-describedby'))
  expect(text.textContent).toMatch(/^A server named WORKSTATION, /)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deny' })))
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(calls).toEqual(['POST /api/auth/pair-requests/pr-1/deny'])
})

it('a server whose id was away under another key (a reinstall): its text says the join replaces the old key; a plain join, or one with the same key, does not (L1)', async () => {
  setup()
  const REPLACES = 'LAPTOP was in this group before with a different key, for example before a reinstall. Joining replaces the old key.'
  const textOf = async (title) => {
    const dialog = await screen.findByRole('dialog', { name: title })
    return document.getElementById(dialog.getAttribute('aria-describedby')).textContent
  }
  tell('pair-request', request({ kind: 'server', name: 'LAPTOP', server_id: 'laptop', replaces_key: true }))
  expect(await textOf('Join request 1 of 1, for HOME-SERVER')).toBe(`A server named LAPTOP, from 192.168.1.20, wants to join. ${REPLACES} Code 48 17 93. Approving also pairs the browser that asked. It expires at 3:44 pm.`)
  tell('pair-request', request({ kind: 'server', name: 'LAPTOP', server_id: 'laptop', request_id: 'jr-2', replaces_key: false }))
  await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
  expect(await textOf('Join request 2 of 2, for HOME-SERVER')).toBe('A server named LAPTOP, from 192.168.1.20, wants to join. Code 48 17 93. Approving also pairs the browser that asked. It expires at 3:44 pm.')
})

it("a server's join approved here: \"WORKSTATION joined the group. You approved it on HOME-SERVER.\" - that join's one sentence on this page (rc16 items 4, 5)", async () => {
  const { firstOfJoin, forgetJoin } = require('../../src/services/recordCopy.js')
  forgetJoin('workstation')
  setup()
  tell('pair-request', request({ kind: 'server', name: 'WORKSTATION', server_id: 'workstation' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(announce).toHaveBeenCalledWith('WORKSTATION joined the group. You approved it on HOME-SERVER.'))
  expect(announce).toHaveBeenCalledTimes(1)
  expect(firstOfJoin('workstation')).toBe(false)   // member-merged from the other members says nothing more
})

it("a server's join approved elsewhere: \"WORKSTATION joined the group, approved on HOME-SERVER.\", never a device's name; it is that join's sentence here (rc16 item 5)", async () => {
  const { firstOfJoin, forgetJoin } = require('../../src/services/recordCopy.js')
  forgetJoin('workstation')
  setup()
  tell('pair-request', request({ kind: 'server', name: 'WORKSTATION', server_id: 'workstation' }))
  await screen.findByRole('dialog', { name: 'Join request 1 of 1, for HOME-SERVER' })
  tell('pair-request-decided', { request_id: 'pr-1', decision: 'approved', name: 'WORKSTATION', server_id: 'workstation', by: { key_id: 'k-2', key_name: 'Browser on Win32' } })
  const close = await screen.findByRole('button', { name: 'Close' })
  expect(document.getElementById(close.getAttribute('aria-describedby')).textContent).toBe('WORKSTATION joined the group, approved on HOME-SERVER.')
  expect(firstOfJoin('workstation')).toBe(false)
})

/** Resolves at the first call of `mock` whose arguments pass `test`: the real signal, not a polled guess. */
const calledWith = (mock, test = () => true) => new Promise((resolve) => {
  mock.mockImplementation((...args) => { if (test(...args)) resolve(args) })
})

it('Approve: the server is asked; the dialog closes, focus back in the box with its text, one sentence', async () => {
  const { editor, onOpenChange } = setup()
  // Two real signals, in whichever order React and the frame give them: the
  // dialog reports itself closed (after its commit, so the app's own Escape is
  // back), and the one sentence is said (after focus went back).
  let wasOpen = false
  const closed = calledWith(onOpenChange, (open) => { wasOpen = wasOpen || open; return wasOpen && !open })
  const said = calledWith(announce)
  tell('pair-request', request())
  await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
  await closed
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(calls).toEqual(['POST /api/auth/pair-requests/pr-1/approve'])
  expect(await said).toEqual(['Approved Pixel 8.'])
  expect(document.activeElement).toBe(editor)
  expect(editor.value).toBe('half a sentence')
  expect(announce).toHaveBeenCalledTimes(1)
  expect(onOpenChange).toHaveBeenLastCalledWith(false)
})

it('an approval made here is said once, "Approved Pixel 8.", and the browser copies nothing: the servers give the record to every member (7.8)', async () => {
  global.fetch = jest.fn(async (url, init = {}) => {
    const u = new URL(String(url))
    calls.push(`${init.method || 'GET'} ${u.origin}${u.pathname}`)
    const body = u.pathname.endsWith('/approve') ? { ok: true, record: { key_id: 'k-pixel', key_name: 'Pixel 8' } } : { ok: true }
    return { ok: true, status: 200, json: async () => body }
  })
  setup()
  tell('pair-request', request())
  await userEvent.click(await screen.findByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(announce).toHaveBeenCalledTimes(1))
  await new Promise(r => setTimeout(r, 50))
  expect(announce.mock.calls.map(c => c[0])).toEqual(['Approved Pixel 8.'])
  expect(calls).toEqual([`POST ${HOME_SERVER}/api/auth/pair-requests/pr-1/approve`])
})

it('Escape denies', async () => {
  setup()
  tell('pair-request', request())
  await screen.findByRole('dialog')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deny' })))
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(calls).toEqual(['POST /api/auth/pair-requests/pr-1/deny'])
  await waitFor(() => expect(announce).toHaveBeenCalledWith('Denied Pixel 8.'))
})

it('two waiting: "1 of 2"; after Deny the next shows as "2 of 2" with focus on its Deny, nothing said until the last', async () => {
  setup()
  tell('pair-request', request())
  tell('pair-request', request({ request_id: 'pr-2', name: 'Spare laptop', code_spoken: '61 04 28', waiting: 2 }))
  expect(await screen.findByRole('dialog', { name: 'Pairing request 1 of 2, for HOME-SERVER' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Deny' }))
  const second = await screen.findByRole('dialog', { name: 'Pairing request 2 of 2, for HOME-SERVER' })
  expect(document.getElementById(second.getAttribute('aria-describedby')).textContent).toMatch(/^Spare laptop, from .* Code 61 04 28\./)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deny' })))
  expect(announce).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(announce).toHaveBeenCalledWith('Approved Spare laptop.'))
  expect(calls).toEqual(['POST /api/auth/pair-requests/pr-1/deny', 'POST /api/auth/pair-requests/pr-2/approve'])
})

it('decided elsewhere while shown: the text says where, focus on Close (described by it); Close gives focus back, nothing said', async () => {
  const { editor } = setup()
  tell('pair-request', request())
  await screen.findByRole('dialog')
  tell('pair-request-decided', { request_id: 'pr-1', decision: 'approved', by: { key_id: 'k-2', key_name: "Brett's laptop Edge" } })
  const close = await screen.findByRole('button', { name: 'Close' })
  await waitFor(() => expect(document.activeElement).toBe(close))
  expect(document.getElementById(close.getAttribute('aria-describedby')).textContent).toBe("Pixel 8 was approved on Brett's laptop Edge.")
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
  await userEvent.click(close)
  await waitFor(() => expect(document.activeElement).toBe(editor))
  expect(announce).not.toHaveBeenCalled()
  expect(calls).toEqual([])
})

it('expired while shown: "This request expired."; one not yet shown that ends just goes', async () => {
  setup()
  tell('pair-request', request())
  tell('pair-request', request({ request_id: 'pr-2', name: 'Spare laptop' }))
  expect(await screen.findByRole('dialog', { name: 'Pairing request 1 of 2, for HOME-SERVER' })).toBeTruthy()
  tell('pair-request-decided', { request_id: 'pr-2', decision: 'cancelled', by: null })
  expect(await screen.findByRole('dialog', { name: 'Pairing request 1 of 1, for HOME-SERVER' })).toBeTruthy()
  tell('pair-request-decided', { request_id: 'pr-1', decision: 'expired', by: null })
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' })))
  expect(screen.getByText('This request expired.')).toBeTruthy()
})

it('a request this page decided is not "decided elsewhere": its own event, even before the answer, changes nothing', async () => {
  setup()
  tell('pair-request', request())
  tell('pair-request', request({ request_id: 'pr-2', name: 'Spare laptop' }))
  // The server tells every page - this one too - before it answers this page.
  global.fetch = jest.fn(async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${new URL(String(url)).pathname}`)
    window.dispatchEvent(new CustomEvent('clarity-pair-request', { detail: { serverUrl: HOME_SERVER, event: 'pair-request-decided', data: { request_id: 'pr-1', decision: 'denied', by: { key_id: 'k-1', key_name: 'This one' } } } }))
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  })
  await userEvent.click(await screen.findByRole('button', { name: 'Deny' }))
  expect(await screen.findByRole('dialog', { name: 'Pairing request 2 of 2, for HOME-SERVER' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
})

// rc12: a page paired by a link while its own "Ask to pair" waited was shown that
// request, and Approve could only fail ("a device can't approve its own request").
it("a request this page's own device made is never shown; another device's request is", async () => {
  setup()
  const { getDevice } = require('../../src/config/serverKeys.js')
  const own = getDevice().device_id
  tell('pair-request', request({ device_id: own, name: 'Browser on Win32' }))
  tell('pair-request', request({ request_id: 'pr-2', device_id: 'dev-other', name: 'Spare laptop' }))
  const dialog = await screen.findByRole('dialog', { name: 'Pairing request 1 of 1, for HOME-SERVER' })
  expect(document.getElementById(dialog.getAttribute('aria-describedby')).textContent).toMatch(/^Spare laptop, from/)
})

it('withdrawn because that device paired another way, while shown: "Pixel 8 is paired now.", focus on Close', async () => {
  setup()
  tell('pair-request', request({ device_id: 'dev-pixel' }))
  await screen.findByRole('dialog')
  tell('pair-request-decided', { request_id: 'pr-1', decision: 'paired', by: null })
  const close = await screen.findByRole('button', { name: 'Close' })
  await waitFor(() => expect(document.activeElement).toBe(close))
  expect(document.getElementById(close.getAttribute('aria-describedby')).textContent).toBe('Pixel 8 is paired now.')
})

it('an unlocked server asking to link (issue #64): its own title and text; approved, one sentence, and never the join sentence', async () => {
  const { firstOfJoin, forgetJoin } = require('../../src/services/recordCopy.js')
  forgetJoin('laptop')
  setup()
  tell('pair-request', request({ kind: 'link', name: 'LAPTOP', server_id: 'laptop', request_id: 'lr-1' }))
  const dialog = await screen.findByRole('dialog', { name: 'Link request 1 of 1, for HOME-SERVER' })
  const text = document.getElementById(dialog.getAttribute('aria-describedby'))
  expect(text.textContent).toBe("A server named LAPTOP, from 192.168.1.20, wants to link with this server. Linked servers keep each other's addresses up to date. If you didn't just add it, deny it. It expires at 3:44 pm.")
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deny' })))
  await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
  await waitFor(() => expect(announce).toHaveBeenCalledWith('Approved LAPTOP.'))
  expect(announce).toHaveBeenCalledTimes(1)
  expect(firstOfJoin('laptop')).toBe(true)   // a link is no join: the join's sentence is still to come, were it ever to join
})
