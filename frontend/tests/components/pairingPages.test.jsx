/**
 * THE PAGES A BROWSER MEETS BEFORE IT IS PAIRED (TODO 023, 5.5 and 5.7):
 * "Pair this browser with HOME-SERVER?", "This server needs pairing", the paste box,
 * and the rail's "Pair this browser with HOME-SERVER" dialog.
 *
 * What this protects, for a screen-reader user above all:
 *   - each screen's words, exactly as the plan has them;
 *   - OPENING A LINK USES NOTHING: nothing is redeemed until Pair is pressed,
 *     and Not now takes the code out of the address bar, unused;
 *   - the paste box takes pairing links only - a key is refused;
 *   - on a localhost page of its own server the first visit pairs by itself,
 *     said once, no reload; after a removal "Use this browser" is first and
 *     focused, one press pairs (Design 1, rc20);
 *   - ONE SIGNAL per result: said with focus staying, or focus moved to the
 *     words - never both.
 */
import React from 'react'
import { render, screen, cleanup, waitFor, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

jest.mock('@fluentui/react-components', () => ({
  ...jest.requireActual('@fluentui/react-button'),
  ...jest.requireActual('@fluentui/react-input'),
  ...jest.requireActual('@fluentui/react-text'),
  ...jest.requireActual('@fluentui/react-field'),
  ...jest.requireActual('@fluentui/react-dialog'),
  ...jest.requireActual('@fluentui/react-provider'),
  ...jest.requireActual('@fluentui/react-theme'),
  ...jest.requireActual('@fluentui/react-tabster'),
  ...jest.requireActual('@fluentui/react-utilities')
}))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/services/fleet.js', () => ({ addPairedServers: jest.fn(async () => []), fleetServers: jest.fn(() => []) }))

const { webcrypto } = require('crypto')
if (!global.crypto || !global.crypto.getRandomValues) global.crypto = webcrypto

const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')
const { announce } = require('../../src/services/liveRegion')
const { LinkPage, LINK_FAILED } = require('../../src/components/pairing/LinkPage.jsx')
const { readLinkFromUrl } = require('../../src/services/pairing.js')
const { NeedsPairingPage } = require('../../src/components/pairing/NeedsPairingPage.jsx')
const { PastePairingLink } = require('../../src/components/pairing/PastePairingLink.jsx')
const { PairBrowserDialog } = require('../../src/components/pairing/PairBrowserDialog.jsx')
const { getServerKey, getDevice, setDeviceName, setServerKey, markRefused } = require('../../src/config/serverKeys.js')
const { fleetServers } = require('../../src/services/fleet.js')
const { getApiBase } = require('../../src/config/api.js')

const HOME_SERVER = 'http://home-server:3001'
const PAIR = { server: HOME_SERVER, id: 'home-server', code: 'c'.repeat(43) }
const linkText = (pair = PAIR) => `${HOME_SERVER}#pair=${Buffer.from(JSON.stringify(pair)).toString('base64url')}`
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body })
const EDGE_ON_WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
/** The device name a pairing request sent. */
const sentName = (path) => JSON.parse(global.fetch.mock.calls.find(([u]) => new URL(String(u)).pathname === path)[1].body).device_name

let calls
/** The servers: HOME-SERVER's public /health names it; redeem answers as `redeem` says; whoami refuses. */
function serve({ redeem = reply(200, { ok: true, key_id: 'k-1', key_name: 'Brett laptop', key: 'n'.repeat(43), server_id: 'home-server', members: [] }) } = {}) {
  calls = []
  global.fetch = jest.fn(async (url, init = {}) => {
    const u = new URL(String(url))
    calls.push(`${init.method || 'GET'} ${u.pathname}`)
    if (u.pathname === '/health') return reply(200, { status: 'ok', service: 'clarity-server', locked: true, server_name: 'HOME-SERVER' })
    if (u.pathname === '/api/auth/pair/redeem') return redeem
    if (u.pathname === '/api/auth/whoami') return reply(401, { ok: false, error: 'This server needs pairing' })
    return reply(404, {})
  })
}

const wrap = (ui) => render(<FluentProvider theme={webLightTheme}>{ui}</FluentProvider>)

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  jest.clearAllMocks()
  window.history.replaceState(null, '', `/#pair=${linkText().split('#pair=')[1]}`)
  serve()
})
afterEach(cleanup)

describe('the link page: "Pair this browser with HOME-SERVER?"', () => {
  it('says the plan\'s words, starts focus on Pair inside a group named by the heading, and has used nothing', async () => {
    wrap(<LinkPage pair={PAIR} onDone={jest.fn()} />)
    const pair = await screen.findByRole('button', { name: 'Pair' })
    expect(screen.getByRole('heading', { level: 1, name: 'Pair this browser with HOME-SERVER?' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Pair this browser with HOME-SERVER?' })).toBeTruthy()
    expect(screen.getByText("This uses the link. It works once. If this isn't the browser you'll use, open the link in that browser instead.")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(pair))
    expect(calls).toEqual(['GET /health'])
    expect(announce).not.toHaveBeenCalled()
  })

  it('Pair redeems the link once: "Paired with HOME-SERVER." is said, the key kept, the code gone from the address bar', async () => {
    const onDone = jest.fn()
    wrap(<LinkPage pair={PAIR} onDone={onDone} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ server: HOME_SERVER }))
    expect(calls.filter(c => c === 'POST /api/auth/pair/redeem')).toHaveLength(1)
    expect(announce.mock.calls).toEqual([['Paired with HOME-SERVER.']])
    expect(getServerKey(HOME_SERVER)).toMatchObject({ key_name: 'Brett laptop' })
    expect(window.location.hash).toBe('')
  })

  it('a link opened at localhost on the server\'s own computer (clarity-pair --open) names the device after it: "Edge on HOME-SERVER"', async () => {
    const ua = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(EDGE_ON_WINDOWS)
    const LOCAL = window.location.origin   // jsdom's page: http://localhost
    const onDone = jest.fn()
    wrap(<LinkPage pair={{ ...PAIR, server: LOCAL }} onDone={onDone} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ server: LOCAL }))
    expect(sentName('/api/auth/pair/redeem')).toBe('Edge on HOME-SERVER')
    expect(getDevice().device_name).toBe('Edge on HOME-SERVER')
    ua.mockRestore()
  })

  it('a link opened on another device names it by its browser, its system and its own code: its machine is not known here', async () => {
    const ua = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(EDGE_ON_WINDOWS)
    const onDone = jest.fn()
    wrap(<LinkPage pair={PAIR} onDone={onDone} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(sentName('/api/auth/pair/redeem')).toMatch(/^Edge on Windows \([a-z2-9]{4}\)$/)
    ua.mockRestore()
  })

  it('a used or expired link moves focus to the words that say so - and says nothing as well', async () => {
    serve({ redeem: reply(410, { ok: false, reason: 'link-unknown', error: 'gone' }) })
    const onDone = jest.fn()
    wrap(<LinkPage pair={PAIR} onDone={onDone} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    const words = await screen.findByText(LINK_FAILED)
    expect(LINK_FAILED).toBe("That link didn't work. It may have been used already, or be more than 10 minutes old. Ask for a new one, or ask to pair.")
    await waitFor(() => expect(document.activeElement).toBe(words))
    expect(announce).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    // "...or ask to pair." - with the "Ask to pair" button after the words (5.5).
    const ask = screen.getByRole('button', { name: 'Ask to pair' })
    expect(words.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('Not now takes the code out of the address bar, unused', async () => {
    const onDone = jest.fn()
    wrap(<LinkPage pair={PAIR} onDone={onDone} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    expect(onDone).toHaveBeenCalledWith(null)
    expect(window.location.hash).toBe('')
    expect(calls).not.toContain('POST /api/auth/pair/redeem')
  })
})

describe('a link is redeemed at most once per page (Office-Server, rc12)', () => {
  // Office-Server: "Paired with office-server." was said, and 18 seconds later the same
  // page sent the same link again (refused: used). The code stayed in the
  // address bar until the redeem answered, so a reload already under way (a new
  // app taking over an untouched page, serviceWorker.js) drew the link page again.
  const pressPairAndRead = async ({ redeem } = {}) => {
    if (redeem) serve({ redeem })
    const opened = window.location.href
    const answer = global.fetch
    let addressWhenSent = null
    global.fetch = jest.fn(async (url, init) => {
      if (String(url).endsWith('/api/auth/pair/redeem')) addressWhenSent = window.location.href
      return answer(url, init)
    })
    const onDone = jest.fn()
    wrap(<LinkPage pair={readLinkFromUrl()} onDone={onDone} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(calls).toContain('POST /api/auth/pair/redeem'))
    return { opened, addressWhenSent, onDone }
  }

  it('paired: the code is out of the address bar as it is sent, and the page never reads it again', async () => {
    const { opened, addressWhenSent, onDone } = await pressPairAndRead()
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ server: HOME_SERVER }))
    expect(addressWhenSent).toBe(opened.split('#')[0])
    // A fresh draw of the gate, a fragment change, or a reload that still carries the old address:
    window.history.replaceState(null, '', opened)
    expect(readLinkFromUrl()).toBeNull()
    expect(window.location.hash).toBe('')
    expect(calls.filter(c => c === 'POST /api/auth/pair/redeem')).toHaveLength(1)
  })

  it('refused: the same - a used or expired code is never offered again', async () => {
    const { opened, addressWhenSent } = await pressPairAndRead({ redeem: reply(410, { ok: false, reason: 'link-unknown', error: 'gone' }) })
    await screen.findByText(LINK_FAILED)
    expect(addressWhenSent).toBe(opened.split('#')[0])
    window.history.replaceState(null, '', opened)
    expect(readLinkFromUrl()).toBeNull()
    expect(window.location.hash).toBe('')
  })
})

describe('a link for this page\'s own server, opened on its own computer', () => {
  // WORKSTATION's case: the link names http://workstation:3009; on WORKSTATION the server sent the page
  // to localhost (frontendStatic.js localhostAddressFor). The server list this page
  // holds lists WORKSTATION under its Tailscale address, not as its own. A locked server's
  // public /health gives an unpaired page no id. A page may use only its own server
  // at its own origin (requestGuard.js): anywhere else the redeem is refused.
  const OWN = getApiBase()
  const WORKSTATION = { server: 'http://workstation:3009', id: 'workstation-3009', code: 'b'.repeat(43) }
  const TAILSCALE = 'http://100.64.0.34:3009'
  const served = document.createElement('meta')
  served.setAttribute('name', 'clarity-served-by'); served.setAttribute('content', 'server')
  const linkInAddressBar = () => {
    window.history.replaceState(null, '', `/#pair=${Buffer.from(JSON.stringify(WORKSTATION)).toString('base64url')}`)
    return readLinkFromUrl()
  }
  /** Every server answers /health as a locked one does (no id); only the page's own origin takes the redeem. */
  const serveLocked = ({ redeem } = {}) => {
    calls = []
    global.fetch = jest.fn(async (url, init = {}) => {
      const u = new URL(String(url))
      calls.push(`${init.method || 'GET'} ${u.origin}${u.pathname}`)
      if (u.pathname === '/health') return reply(200, { status: 'ok', service: 'clarity-server', locked: true, server_name: 'WORKSTATION' })
      if (u.pathname === '/api/auth/pair/redeem') {
        if (redeem) return redeem()
        return u.origin === OWN
          ? reply(200, { ok: true, key_id: 'k-1', key_name: 'Browser on Windows', key: 'n'.repeat(43), server_id: 'workstation-3009', members: [] })
          : reply(403, { ok: false, error: `Refused: a page at ${OWN} may not use this server` })
      }
      return reply(404, {})
    })
  }
  beforeEach(() => { document.head.appendChild(served); fleetServers.mockReturnValue([{ url: TAILSCALE, server_id: 'workstation-3009', self: false }]); serveLocked() })
  afterEach(() => { served.remove(); fleetServers.mockReturnValue([]) })

  it('the link page Pair redeems at the page\'s own origin: "Paired with WORKSTATION." is said, the key kept there, and the page carries on with no reload', async () => {
    const pair = linkInAddressBar()
    expect(pair).toEqual({ ...WORKSTATION, server: OWN })
    const onDone = jest.fn()
    const href = window.location.href.split('#')[0]
    wrap(<LinkPage pair={pair} onDone={onDone} />)
    await screen.findByRole('heading', { level: 1, name: 'Pair this browser with WORKSTATION?' })
    await userEvent.click(screen.getByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ server: OWN }))
    expect(calls.filter(c => c.startsWith('POST'))).toEqual([`POST ${OWN}/api/auth/pair/redeem`])
    expect(announce.mock.calls).toEqual([['Paired with WORKSTATION.']])
    expect(getServerKey(OWN)).toMatchObject({ key_name: 'Browser on Windows' })
    expect(window.location.href).toBe(href)
  })

  it('refused: the page says the server\'s reason and moves focus to it, nothing said as well', async () => {
    serveLocked({ redeem: () => reply(410, { ok: false, reason: 'link-maker-removed', error: 'That link no longer works: the device that made it was removed.' }) })
    const onDone = jest.fn()
    wrap(<LinkPage pair={linkInAddressBar()} onDone={onDone} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    const words = await screen.findByText('That link no longer works: the device that made it was removed.')
    await waitFor(() => expect(document.activeElement).toBe(words))
    expect(announce).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('a server that does not answer the redeem: "Couldn\'t reach WORKSTATION..."', async () => {
    serveLocked({ redeem: () => Promise.reject(new TypeError('Failed to fetch')) })
    wrap(<LinkPage pair={linkInAddressBar()} onDone={jest.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pair' }))
    expect(await screen.findByText("Couldn't reach WORKSTATION. Check this device's connection.")).toBeTruthy()
  })

  it('a page no server served (the Vite dev page) keeps the link\'s address', () => {
    served.remove()
    expect(linkInAddressBar()).toEqual(WORKSTATION)
  })
})

describe('"This server needs pairing"', () => {
  it('says the plan\'s words in reading order, titles the page, and starts focus on "Ask to pair"', async () => {
    wrap(<NeedsPairingPage url={HOME_SERVER} recheck={jest.fn()} />)
    const heading = await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
    expect(heading).toBeTruthy()
    expect(screen.getByText('HOME-SERVER is locked. Only paired devices can use it.')).toBeTruthy()
    const order = [screen.getByRole('heading', { level: 2, name: 'Ask to pair' }), screen.getByText('A paired device approves it.'),
      screen.getByRole('button', { name: 'Ask to pair' }), screen.getByRole('heading', { level: 2, name: 'Paste a pairing link' }),
      screen.getByRole('button', { name: 'Check again' })]
    for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await waitFor(() => expect(document.title).toBe('Needs pairing - HOME-SERVER - Clarity'))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ask to pair' })))
    expect(announce).not.toHaveBeenCalled()
  })

  it('holding a key for another server, it says where this browser IS paired; holding none, it says nothing of it (Part B 5)', async () => {
    const { setServerKey } = require('../../src/config/serverKeys.js')
    wrap(<NeedsPairingPage url={HOME_SERVER} recheck={jest.fn()} />)
    await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
    expect(screen.queryByText(/This browser is paired with your group/)).toBeNull()
    cleanup()
    setServerKey('http://laptop:3101', { key_name: 'mine', key: 'k'.repeat(43) })
    setServerKey(HOME_SERVER, { key_name: 'refused', key: 'r'.repeat(43) })   // this server's own refused key is not "elsewhere"
    // Refused there too: no pairing to speak of.
    const before = global.fetch
    global.fetch = jest.fn(async (u, init) => (String(u).startsWith('http://laptop:3101/api/auth/whoami') ? { ok: false, status: 401, json: async () => ({}) } : before(u, init)))
    wrap(<NeedsPairingPage url={HOME_SERVER} recheck={jest.fn()} />)
    await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
    await new Promise(r => setTimeout(r, 50))
    expect(screen.queryByText(/This browser is paired with your group/)).toBeNull()
    cleanup()
    // Taken there: said.
    global.fetch = jest.fn(async (u, init) => (String(u).startsWith('http://laptop:3101/api/auth/whoami') ? { ok: true, status: 200, json: async () => ({ ok: true, key_id: 'k-me' }) } : before(u, init)))
    wrap(<NeedsPairingPage url={HOME_SERVER} recheck={jest.fn()} />)
    expect(await screen.findByText('This browser is paired with your group at http://laptop:3101.')).toBeTruthy()
    global.fetch = before
  })

  it('Check again: "Still needs pairing." is said once, and focus stays', async () => {
    const recheck = jest.fn(async () => {})
    wrap(<NeedsPairingPage url={HOME_SERVER} recheck={recheck} />)
    const again = await screen.findByRole('button', { name: 'Check again' })
    again.focus()
    await userEvent.click(again)
    await waitFor(() => expect(announce).toHaveBeenCalledWith('Still needs pairing.'))
    expect(announce).toHaveBeenCalledTimes(1)
    expect(recheck).toHaveBeenCalledWith(HOME_SERVER)
    expect(document.activeElement).toBe(again)
  })

  it('a pasted link pairs: "Paired with HOME-SERVER." is said and the server is asked again (the app loads)', async () => {
    const recheck = jest.fn(async () => {})
    wrap(<NeedsPairingPage url={HOME_SERVER} recheck={recheck} />)
    await userEvent.type(await screen.findByRole('textbox', { name: 'Pairing link' }), linkText())
    await userEvent.click(screen.getByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(recheck).toHaveBeenCalledWith(HOME_SERVER))
    expect(announce.mock.calls).toEqual([['Paired with HOME-SERVER.']])
  })
})

describe('the server\'s own computer: the first visit pairs by itself; after a removal, "Use this browser" (Design 1, rc20)', () => {
  // jsdom's page is at http://localhost: this page's own server, opened at localhost.
  const LOCAL = window.location.origin
  const PAIR_THIS = '/api/auth/pair/this-browser'
  const REFUSAL = "A browser pairs without a link only on the server's own computer, at localhost"
  const QUESTION = "This is HOME-SERVER's own computer. Use this browser?"
  const PAIRED = { ok: true, key_id: 'k-2', key_name: 'Browser on Win32', key: 'u'.repeat(43), server_id: 'home-server', members: [] }
  /** The server answers "Use this browser"'s request with `answer` (a body, or (init) => a reply). */
  const pairsHere = (answer = PAIRED) => {
    const before = global.fetch
    global.fetch = jest.fn(async (u, init = {}) => (new URL(String(u)).pathname === PAIR_THIS
      ? (typeof answer === 'function' ? answer(init) : reply(answer.ok ? 200 : 403, answer))
      : before(u, init)))
    return () => { global.fetch = before }
  }
  const thisBrowserCalls = () => global.fetch.mock.calls.filter(([u]) => String(u) === `${LOCAL}${PAIR_THIS}`)
  /** This browser was paired here and the server refused its key on this load: it was removed from the devices. */
  const pairedBefore = () => {
    setServerKey(LOCAL, { key_name: 'old', key: 'o'.repeat(43) })
    markRefused(LOCAL)
  }

  it('the first visit pairs with no question: the same request, the key kept, "This browser is now paired with HOME-SERVER." said once, no button, no reload', async () => {
    const restore = pairsHere()
    const recheck = jest.fn(() => new Promise(() => {}))   // the app takes over from here
    const href = window.location.href
    wrap(<NeedsPairingPage url={LOCAL} recheck={recheck} />)
    await waitFor(() => expect(recheck).toHaveBeenCalledWith(LOCAL))
    expect(thisBrowserCalls()).toHaveLength(1)
    expect(thisBrowserCalls()[0][1]).toMatchObject({ method: 'POST' })
    expect(JSON.parse(thisBrowserCalls()[0][1].body)).toMatchObject({ device_id: expect.any(String), first: true })
    expect(getServerKey(LOCAL)).toMatchObject({ key: 'u'.repeat(43) })
    expect(announce.mock.calls).toEqual([['This browser is now paired with HOME-SERVER.']])
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('heading', { name: QUESTION })).toBeNull()
    expect(window.location.href).toBe(href)
    restore()
  })

  it('the device is named after the server\'s computer, "Edge on HOME-SERVER" - or keeps the name the person gave it', async () => {
    const ua = jest.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(EDGE_ON_WINDOWS)
    const restore = pairsHere((init) => reply(200, { ...PAIRED, key_name: JSON.parse(init.body).device_name }))
    const recheck = jest.fn(async () => {})
    wrap(<NeedsPairingPage url={LOCAL} recheck={recheck} />)
    await waitFor(() => expect(recheck).toHaveBeenCalled())
    expect(sentName(PAIR_THIS)).toBe('Edge on HOME-SERVER')
    expect(getDevice().device_name).toBe('Edge on HOME-SERVER')
    cleanup()
    global.fetch.mockClear()
    setDeviceName('Studio laptop')
    wrap(<NeedsPairingPage url={LOCAL} recheck={recheck} />)
    await waitFor(() => expect(thisBrowserCalls()).toHaveLength(1))
    expect(sentName(PAIR_THIS)).toBe('Studio laptop')
    restore()
    ua.mockRestore()
  })

  it('refused by the server: its reason is said once, nothing is kept, and the page offers the other ways (ask, paste, check again)', async () => {
    const restore = pairsHere({ ok: false, error: REFUSAL })
    const recheck = jest.fn(async () => {})
    wrap(<NeedsPairingPage url={LOCAL} recheck={recheck} />)
    await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
    expect(announce.mock.calls).toEqual([[REFUSAL]])
    expect(screen.queryByRole('button', { name: 'Use this browser' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask to pair' })).toBeTruthy()
    expect(thisBrowserCalls()).toHaveLength(1)
    expect(recheck).not.toHaveBeenCalled()
    expect(getServerKey(LOCAL)).toBeFalsy()
    restore()
  })

  it('reloaded after its key was removed here (no key held, nothing refused this load): the server refuses the first-visit pairing, so the question shows - no pairing by itself; the press pairs (Brett, rc26 B)', async () => {
    const restore = pairsHere((init) => (JSON.parse(init.body).first
      ? reply(409, { ok: false, reason: 'removed', error: "This browser's key was removed from this server: it pairs again only by Use this browser" })
      : reply(200, PAIRED)))
    const recheck = jest.fn(async () => {})
    wrap(<NeedsPairingPage url={LOCAL} recheck={recheck} />)
    const use = await screen.findByRole('button', { name: 'Use this browser' })
    expect(screen.getByRole('heading', { level: 1, name: QUESTION })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(use))
    expect(thisBrowserCalls()).toHaveLength(1)
    expect(JSON.parse(thisBrowserCalls()[0][1].body).first).toBe(true)
    expect(announce).not.toHaveBeenCalled()
    expect(getServerKey(LOCAL)).toBeFalsy()
    expect(recheck).not.toHaveBeenCalled()
    fireEvent.click(use)
    await waitFor(() => expect(recheck).toHaveBeenCalledWith(LOCAL))
    expect(JSON.parse(thisBrowserCalls()[1][1].body).first).toBeUndefined()
    expect(getServerKey(LOCAL)).toMatchObject({ key: 'u'.repeat(43) })
    restore()
  })

  it('a browser paired here before and refused now (removed): only the question and "Use this browser", focused; nothing is sent until it is pressed', async () => {
    const restore = pairsHere()
    pairedBefore()
    wrap(<NeedsPairingPage url={LOCAL} recheck={jest.fn()} />)
    const heading = await screen.findByRole('heading', { level: 1, name: QUESTION })
    const group = screen.getByRole('group', { name: QUESTION })
    const use = screen.getByRole('button', { name: 'Use this browser' })
    expect(heading.compareDocumentPosition(use) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getAllByRole('button')).toEqual([use])
    expect(screen.queryAllByRole('heading')).toEqual([heading])
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(group.textContent).toBe(`${QUESTION}Use this browser`)
    await waitFor(() => expect(document.activeElement).toBe(use))
    expect(thisBrowserCalls()).toHaveLength(0)
    expect(announce).not.toHaveBeenCalled()
    restore()
  })

  it('Not now to a link on this page: the question, not a pairing by itself', async () => {
    const restore = pairsHere()
    wrap(<NeedsPairingPage url={LOCAL} recheck={jest.fn()} declined />)
    await screen.findByRole('heading', { level: 1, name: QUESTION })
    expect(thisBrowserCalls()).toHaveLength(0)
    restore()
  })

  it('anywhere else - another server, or this server at another address - nothing pairs by itself and the button is not offered', async () => {
    wrap(<NeedsPairingPage url={HOME_SERVER} recheck={jest.fn()} />)
    await screen.findByRole('heading', { level: 1, name: 'This server needs pairing' })
    expect(screen.queryByRole('button', { name: 'Use this browser' })).toBeNull()
    expect(calls).not.toContain(`POST ${PAIR_THIS}`)
    expect(screen.getByRole('heading', { level: 2, name: 'Ask to pair' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Paste a pairing link' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy()
  })

  it('one press pairs: the key is kept, "This browser is now paired with HOME-SERVER." is said once, and the page carries on with no reload', async () => {
    const restore = pairsHere()
    pairedBefore()
    const recheck = jest.fn(async () => {})
    const href = window.location.href
    wrap(<NeedsPairingPage url={LOCAL} recheck={recheck} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Use this browser' }))
    await waitFor(() => expect(recheck).toHaveBeenCalledWith(LOCAL))
    expect(thisBrowserCalls()).toHaveLength(1)
    expect(getServerKey(LOCAL)).toMatchObject({ key: 'u'.repeat(43) })
    expect(announce.mock.calls).toEqual([['This browser is now paired with HOME-SERVER.']])
    expect(window.location.href).toBe(href)
    restore()
  })

  it('a refused press: the reason is said once, focus stays, and nothing is kept', async () => {
    const restore = pairsHere({ ok: false, error: REFUSAL })
    pairedBefore()
    const recheck = jest.fn(async () => {})
    wrap(<NeedsPairingPage url={LOCAL} recheck={recheck} />)
    const use = await screen.findByRole('button', { name: 'Use this browser' })
    await userEvent.click(use)
    await waitFor(() => expect(announce).toHaveBeenCalledTimes(1))
    expect(announce).toHaveBeenCalledWith(REFUSAL)
    expect(document.activeElement).toBe(use)
    expect(recheck).not.toHaveBeenCalled()
    expect(getServerKey(LOCAL)).toMatchObject({ key: 'o'.repeat(43) })   // nothing new kept; the refused key stays
    restore()
  })
})

describe('the paste box takes pairing links only (D15)', () => {
  it('a key is not a link: the error is shown and said, focus stays, nothing is sent', async () => {
    const onPaired = jest.fn()
    wrap(<PastePairingLink onPaired={onPaired} />)
    expect(screen.getByText('Paste a pairing link made on a paired device. Only links work here, not keys.')).toBeTruthy()
    await userEvent.type(screen.getByRole('textbox', { name: 'Pairing link' }), 'k'.repeat(43))
    const pair = screen.getByRole('button', { name: 'Pair' })
    await userEvent.click(pair)
    const err = "That isn't a pairing link. Copy the link again from Pair a new device."
    expect(announce.mock.calls).toEqual([[err]])
    expect(screen.getByText(err)).toBeTruthy()
    expect(document.activeElement).toBe(pair)
    expect(calls).toEqual([])
    expect(onPaired).not.toHaveBeenCalled()
  })

  it('a used or expired link: "That link didn\'t work..."', async () => {
    serve({ redeem: reply(410, { ok: false, reason: 'link-unknown' }) })
    wrap(<PastePairingLink onPaired={jest.fn()} />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Pairing link' }), linkText())
    await userEvent.click(screen.getByRole('button', { name: 'Pair' }))
    await waitFor(() => expect(announce).toHaveBeenCalledWith("That link didn't work. It may have been used, or be more than 10 minutes old."))
  })
})

describe('the rail\'s "Pair this browser with HOME-SERVER" (5.7)', () => {
  it('a dialog with the ask and paste sections; paired, it hands back with nothing said (focus goes to the row)', async () => {
    const onPaired = jest.fn()
    wrap(<PairBrowserDialog url={HOME_SERVER} serverName="HOME-SERVER" onClose={jest.fn()} onPaired={onPaired} />)
    expect(await screen.findByRole('dialog', { name: 'Pair this browser with HOME-SERVER' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Ask to pair' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask to pair' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Paste a pairing link' })).toBeTruthy()
    await userEvent.type(screen.getByRole('textbox', { name: 'Pairing link' }), linkText())
    await act(async () => { await userEvent.click(screen.getByRole('button', { name: 'Pair' })) })
    await waitFor(() => expect(onPaired).toHaveBeenCalled())
    expect(announce).not.toHaveBeenCalled()
  })
})
