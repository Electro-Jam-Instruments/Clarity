/**
 * A SERVER THAT REFUSES THIS PAGE IS NOT SHOWN AS DOWN (2026-11-22).
 *
 * An unlocked server whose list lacks the server this page came from answers
 * HTTP 403 "Refused: a page at <origin> may not use this server", and refuses
 * the socket handshake with the same words. The rail said "not answering" and
 * its sessions "Offline", Send was greyed out as if the machine were dead. What
 * this protects:
 *   - the health check's 403, the project list's 403 and the refused socket all
 *     turn the row to "Refuses this page" - said once - not a failure to retry;
 *   - a health check that answers again puts it right, with no reload;
 *   - its sessions read "Refuses this page" (and a server that needs pairing,
 *     "Needs pairing"), never "Offline";
 *   - Send stays pressable, and a press says why nothing was sent.
 */
import React from 'react'
import { WIRE_VERSION } from '@shared/config/wireVersion.js'
import { renderHook, render, act, waitFor, fireEvent, screen } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'

jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('../../src/config/api.js', () => ({ getApiBase: () => 'http://localhost:3001', isServedByServer: () => false }))
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
jest.mock('../../src/components/PromptEditor', () => {
  const R = require('react')
  return { __esModule: true, default: R.forwardRef(() => null) }
})
jest.mock('../../src/components/messages/UnifiedMessageDisplay', () => {
  const R = require('react')
  return { UnifiedMessageDisplay: R.forwardRef(() => null) }
})
jest.mock('../../src/components/toolbar/ModelSwitcher', () => ({ ModelSwitcher: () => null }))
jest.mock('../../src/components/toolbar/EffortSwitcher', () => ({ EffortSwitcher: () => null }))
let mockStatusBar = null
jest.mock('../../src/components/SessionStatusBar.jsx', () => ({ SessionStatusBar: (p) => { mockStatusBar = p; return null } }))

const { announce } = require('../../src/services/liveRegion')
const { ServerProvider, useServerContext } = require('../../src/contexts/ServerContext.jsx')
const { SERVER_SOCKET_REFUSED, SERVER_SOCKET_CONNECTED, pageRefusal } = require('../../src/services/socketConnection.js')
const { useMultiServerManager } = require('../../src/hooks/useMultiServerManager.js')
const { buildRailItems } = require('../../src/utils/railItems.js')
const { SessionUI } = require('../../src/components/SessionUI.jsx')
const { serverStateWord, serverStateOf, liveServerStatus, serverRefusal, isPageRefusal, SERVER_STATES } = require('@shared/config/serverState.js')

const LOCAL = 'http://localhost:3001'
const B = 'http://office-server:3003'
const REFUSED = 'Refused: a page at http://localhost:3001 may not use this server'
const wrapper = ({ children }) => <ServerProvider>{children}</ServerProvider>
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

let bRefuses, bUnreadable
beforeEach(() => {
  jest.clearAllMocks()
  localStorage.clear()
  bRefuses = true
  bUnreadable = false
  global.fetch = jest.fn(async (url) => {
    const u = new URL(String(url))
    if (u.origin === LOCAL && u.pathname === '/api/fleet') {
      return reply({ ok: true, server_id: 'workstation', servers: [
        { server_id: 'workstation', name: 'workstation', addresses: [LOCAL], self: true },
        { server_id: 'office-server', name: 'office-server', addresses: [B] }
      ] })
    }
    // CORS does not answer this page: the browser throws the 403 away.
    if (u.origin === B && bUnreadable) throw new TypeError('Failed to fetch')
    if (u.origin === B && bRefuses) return reply({ ok: false, error: REFUSED }, 403)
    if (u.pathname === '/api/health') return reply({ status: 'ok', locked: false, wire_version: WIRE_VERSION, server_id: u.origin === B ? 'office-server' : 'workstation' })
    if (u.pathname === '/api/projects') return reply({ server_id: u.origin === B ? 'office-server' : 'workstation', server_name: 'server-4', projects: [], wire_version: WIRE_VERSION })
    return reply({}, 404)
  })
})

const statusOf = (result, url) => result.current.serverStatus[url]

it('the words: "Refuses this page", its own state, never a failure', () => {
  expect(SERVER_STATES).toContain('refused')
  expect(serverStateWord('refused')).toBe('Refuses this page')
  for (const socket of ['error', 'disconnected', 'reconnecting', 'connecting', undefined]) expect(serverStateOf(liveServerStatus(socket, 'refused'))).toBe('refused')
  expect(isPageRefusal(REFUSED)).toBe(true)
  expect(isPageRefusal('HTTP 403')).toBe(false)
  expect(serverRefusal('error', { status: 'refused' })).toEqual({ word: 'Refuses this page', said: 'refuses this page' })
  expect(serverRefusal('error', { status: 'needs-key', key_status: 'missing' })).toEqual({ word: 'Needs pairing', said: 'needs pairing' })
  expect(serverRefusal('error', { status: 'stopped' })).toBeNull()
})

it('pageRefusal reads a 403 refusal, and nothing else', async () => {
  expect(await pageRefusal(reply({ error: REFUSED }, 403))).toBe(REFUSED)
  expect(await pageRefusal(reply({ error: 'Forbidden' }, 403))).toBeNull()
  expect(await pageRefusal(reply({ error: REFUSED }, 500))).toBeNull()
})

it('the health check\'s 403 reads "Refuses this page", said once; when the server takes the page again it is connected, with no reload', async () => {
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(statusOf(result, B)?.status).toBe('refused'))
  expect(statusOf(result, B).error).toBe(REFUSED)
  await act(async () => { await result.current.checkServerHealth(B) })
  expect(statusOf(result, B).status).toBe('refused')   // not counted toward giving up
  expect(announce.mock.calls.filter(([m]) => /office-server refuses this page/.test(m))).toHaveLength(1)
  bRefuses = false
  await act(async () => { await result.current.checkServerHealth(B) })
  expect(statusOf(result, B).status).toBe('connected')
  unmount()
})

it('a socket refused for this page, and the project list\'s 403, read "Refuses this page" - not offline', async () => {
  const { result, unmount } = renderHook(() => ({ ctx: useServerContext(), mgr: useMultiServerManager() }), { wrapper })
  await waitFor(() => expect(result.current.ctx.serverStatus[LOCAL]?.status).toBe('connected'))
  await act(async () => { window.dispatchEvent(new CustomEvent(SERVER_SOCKET_REFUSED, { detail: { serverUrl: B, error: REFUSED } })) })
  expect(result.current.ctx.serverStatus[B].status).toBe('refused')
  result.current.ctx.updateServerStatus(B, { status: 'connecting' })
  await act(async () => { await result.current.mgr.fetchServerProjects(B) })
  expect(result.current.ctx.serverStatus[B].status).toBe('refused')
  unmount()
})

// The commit's own case (review M3): B's list lacks this page's server, so its
// CORS does not answer this page either - the health check's 403 cannot be read
// and fails as a dead server's would. Only the socket's refusal is readable.
it('a refusal the page cannot read keeps "Refuses this page" - never "not answering" or Offline - until B answers', async () => {
  bUnreadable = true
  const { result, unmount } = renderHook(() => useServerContext(), { wrapper })
  await waitFor(() => expect(statusOf(result, LOCAL)?.status).toBe('connected'))
  await act(async () => { window.dispatchEvent(new CustomEvent(SERVER_SOCKET_REFUSED, { detail: { serverUrl: B, error: REFUSED } })) })
  expect(statusOf(result, B).status).toBe('refused')
  for (let i = 0; i < 4; i++) await act(async () => { await result.current.checkServerHealth(B) })
  expect(statusOf(result, B)).toMatchObject({ status: 'refused', error: REFUSED })
  expect(announce.mock.calls.filter(([m]) => /reached/.test(m))).toHaveLength(0)
  // B takes the page: a socket to it connects, B is asked at once, and its
  // answer - readable again - puts the row right.
  bUnreadable = false
  bRefuses = false
  await act(async () => { window.dispatchEvent(new CustomEvent(SERVER_SOCKET_CONNECTED, { detail: { serverUrl: B } })) })
  await waitFor(() => expect(statusOf(result, B).status).toBe('connected'))
  unmount()
})

describe('the rail and the session view', () => {
  const proj = { project_id: 'b-lab', name: 'B Lab', composite_key: 'office-server:b-lab', server_id: 'office-server', server_name: 'office-server', server_url: B, server_offline: true }
  const rail = (health) => buildRailItems({
    projects: [proj], allProjectStates: {},
    serverStatuses: { [B]: { status: 'error', error: REFUSED } },
    serverStatus: { [B]: { server_id: 'office-server', server_name: 'office-server', ...health } },
    enabledServers: [{ url: B, name: 'office-server' }], activeSort: 'newest', railLoaded: true,
    seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
    displayStatusOf: () => 'unknown', appVersion: 'test'
  }).items

  it('a refusing server\'s sessions say its words, never "Offline"', () => {
    const refused = rail({ status: 'refused', error: REFUSED })
    expect(refused.find(i => i.type === 'server-header').status).toBe('refused')
    expect(refused.find(i => i.label === 'B Lab')).toMatchObject({ connectionStatus: 'server-refuses', serverRefusal: 'Refuses this page', server_offline: false })
    expect(rail({ status: 'needs-key', key_status: 'missing' }).find(i => i.label === 'B Lab')).toMatchObject({ connectionStatus: 'server-refuses', serverRefusal: 'Needs pairing' })
    expect(rail({ status: 'stopped' }).find(i => i.label === 'B Lab').connectionStatus).toBe('offline')
  })

  it('Send stays pressable and says why nothing was sent; the status says the server\'s word', () => {
    Element.prototype.scrollIntoView = function () {}
    const onSend = jest.fn()
    const said = jest.fn()
    const view = (refusal) => (
      <FluentProvider theme={webLightTheme}>
        <SessionUI projectId="office-server:b-lab" sessionName="B Lab" sessionType="claude" messages={[]} serverUrl={B}
          promptRef={{ current: null }} messageListRef={{ current: null }} isConnected={false}
          connectionError="Connection lost to office-server: the server cannot be reached"
          serverRefusal={refusal} announceToScreenReader={said} onSend={onSend} />
      </FluentProvider>
    )
    const { rerender } = render(view(serverRefusal('error', { status: 'refused' })))
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send.disabled).toBe(false)
    expect(mockStatusBar.state).toBe('Refuses this page')
    expect(screen.queryByText(/Connection lost/)).toBeNull()
    fireEvent.click(send)
    expect(onSend).not.toHaveBeenCalled()
    expect(said).toHaveBeenCalledWith('Not sent: office-server refuses this page. Your text is still there to send again.')
    // A server that is down: greyed out, as before.
    rerender(view(null))
    expect(screen.getByRole('button', { name: 'Send' }).disabled).toBe(true)
  })
})
