/**
 * A SERVER OF ANOTHER BUILD (shared/config/wireVersion.js). Builds rename wire
 * events and fields, so a page cannot drive a server that speaks another wire.
 * It used to show as a server that silently did not work.
 *
 * What this protects: the page compares the server's wire_version with its
 * own; one that differs, or reports none (0.8.21 and earlier), is left alone -
 * its sessions are not loaded - and its row says which side is older: "needs
 * update" (its own address in the tooltip) or "newer version, reload this
 * page" - with an info icon, never the retry arrows.
 */
import React from 'react'
import { render, act, screen, renderHook, waitFor } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { WIRE_VERSION, speaksOurWire } from '@shared/config/wireVersion.js'
import { buildRailItems } from '../../src/utils/railItems.js'
import { TreeView } from '../../src/components/TreeView.jsx'

jest.mock('../../src/contexts/ServerContext', () => ({ useServerContext: jest.fn() }))
const { useServerContext } = require('../../src/contexts/ServerContext')
const { useMultiServerManager } = require('../../src/hooks/useMultiServerManager.js')

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

const OLD = 'http://localhost:3001'
const projectsReply = (wire) => ({
  ok: true, status: 200,
  json: async () => ({ server_id: 'workstation', server_name: 'workstation', ...(wire === undefined ? {} : { wire_version: wire }),
    projects: [{ project_id: 'p1', name: 'P1', running: true }] })
})

it('speaks our wire only on the same wire_version', () => {
  expect(Number.isInteger(WIRE_VERSION)).toBe(true)
  expect(speaksOurWire(WIRE_VERSION)).toBe(true)
  expect(speaksOurWire(WIRE_VERSION + 1)).toBe(false)
  expect(speaksOurWire(WIRE_VERSION - 1)).toBe(false)
  expect(speaksOurWire(undefined)).toBe(false)   // 0.8.21: none reported
  expect(speaksOurWire(String(WIRE_VERSION))).toBe(false)
})

describe('loading a server of another build', () => {
  let updateServerStatus
  beforeEach(() => {
    localStorage.clear()
    updateServerStatus = jest.fn()
    useServerContext.mockReturnValue({ getEnabledServers: () => [{ url: OLD, enabled: true }], serverStatus: {}, updateServerStatus })
  })

  it.each([['an old server (none)', undefined], ['another wire', WIRE_VERSION + 1]])('%s: no sessions loaded, none cached', async (_, wire) => {
    global.fetch = jest.fn(async () => projectsReply(wire))
    const { result } = renderHook(() => useMultiServerManager())
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(result.current.projects).toEqual([])
    expect(updateServerStatus).toHaveBeenLastCalledWith(OLD, { status: 'different_version', wire_version: wire ?? null, error: null })
    expect(localStorage.getItem('clarity_server_cache_old-a')).toBeNull()
  })

  it('the same wire: loaded as normal', async () => {
    global.fetch = jest.fn(async () => projectsReply(WIRE_VERSION))
    const { result } = renderHook(() => useMultiServerManager())
    await waitFor(() => expect(result.current.projects.map(p => p.composite_key)).toEqual(['workstation:p1']))
  })
})

const railWith = (wire) => buildRailItems({
  projects: [], allProjectStates: {},
  serverStatuses: {},   // no socket was opened to it
  serverStatus: { [OLD]: { status: 'different_version', server_id: 'workstation', server_name: 'workstation', version: '0.8.21-beta', wire_version: wire ?? null } },
  enabledServers: [{ url: OLD }], activeSort: 'newest', railLoaded: true,
  seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
  displayStatusOf: () => 'unknown', appVersion: 'test'
})

it.each([
  ['older (none reported)', undefined, 'needs update', `Runs an older Clarity; open its own page at ${OLD}, or update it`],
  ['newer', WIRE_VERSION + 1, 'newer version, reload this page', `Runs a newer Clarity; reload this page, or open its own page at ${OLD}`]
])('the rail: a server %s says so, with no sessions under it and no retry icon', (_, wire, word, tip) => {
  const { items } = railWith(wire)
  expect(items.filter(i => i.type !== 'server-header')).toEqual([])
  expect(items[0].status).toBe('different_version')

  localStorage.clear()
  const { container } = render(<FluentProvider theme={webLightTheme}><TreeView items={items} /></FluentProvider>)
  const row = [...container.querySelectorAll('[role="treeitem"]')].find(el => el.getAttribute('aria-label').startsWith('Server '))
  expect(row.getAttribute('aria-label')).toBe(`Server workstation, ${word}, 0 sessions`)
  expect(row.textContent).toContain(word)
  expect(row.querySelector('.tree-server-retry-icon')).toBeNull()
  act(() => { row.focus() })
  expect(screen.getByRole('tooltip').textContent).toContain(tip)
})
