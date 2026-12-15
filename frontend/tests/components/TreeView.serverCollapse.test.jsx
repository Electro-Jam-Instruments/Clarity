/**
 * A server you closed in the rail stays closed (Brett, 2026-11-29): when it
 * drops and comes back, when the page reloads, when it arrives late, and when
 * its row id changes from its address to its server id as it first answers.
 * A server you never closed shows open.
 */
import React from 'react'
import { render, fireEvent, cleanup } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'
import { buildRailItems } from '../../src/utils/railItems.js'

beforeAll(() => { Element.prototype.scrollIntoView = function () {} })

// Time moves on past any start-up period: a reconnect happens minutes later.
let now
beforeEach(() => { now = 1_000_000; jest.spyOn(Date, 'now').mockImplementation(() => now) })
afterEach(() => { cleanup(); localStorage.clear(); jest.restoreAllMocks() })
const later = () => { now += 60_000 }

// servers: [{ url, id, name }] - id null = not answered yet (its row is keyed by address).
function rail(servers) {
  const { items } = buildRailItems({
    projects: servers.map(s => ({ project_id: 'p', name: `${s.name} chat`, composite_key: `${s.name}:p`, server_id: s.id, server_name: s.name, server_url: s.url })),
    allProjectStates: {},
    serverStatuses: Object.fromEntries(servers.map(s => [s.url, { status: s.id ? 'connected' : 'connecting' }])),
    serverStatus: Object.fromEntries(servers.map(s => [s.url, s.id ? { status: 'connected', server_id: s.id, server_name: s.name } : {}])),
    enabledServers: servers.map(s => ({ url: s.url, name: s.name })), activeSort: 'newest', loadStates: {}, railLoaded: true,
    seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
    displayStatusOf: () => 'idle', appVersion: 'test'
  })
  return items
}

const A = { url: 'http://workstation', id: 'sa', name: 'Alpha' }
const B = { url: 'http://office-server', id: 'sb', name: 'Bravo' }

function mount(items) {
  const view = (its) => <FluentProvider theme={webLightTheme}><TreeView items={its} /></FluentProvider>
  const r = render(view(items))
  const header = (name) => [...r.container.querySelectorAll('[role="treeitem"]')].find(e => (e.getAttribute('aria-label') || '').startsWith(`Server ${name},`))
  return {
    update: (its) => r.rerender(view(its)),
    unmount: r.unmount,
    isOpen: (name) => header(name).getAttribute('aria-expanded') === 'true',
    toggle: (name) => fireEvent.click(header(name))
  }
}

test('a server never closed shows open', () => {
  const rl = mount(rail([A]))
  later()
  rl.update(rail([A, B]))
  expect(rl.isOpen('Alpha')).toBe(true)
  expect(rl.isOpen('Bravo')).toBe(true)
})

test('closed, it stays closed when its row goes away and comes back', () => {
  const rl = mount(rail([A, B]))
  later()
  rl.toggle('Bravo')
  expect(rl.isOpen('Bravo')).toBe(false)
  later()
  rl.update(rail([A]))
  later()
  rl.update(rail([A, B]))
  expect(rl.isOpen('Bravo')).toBe(false)
  expect(rl.isOpen('Alpha')).toBe(true)
})

test('closed, it stays closed after a reload', () => {
  const first = mount(rail([A, B]))
  later()
  first.toggle('Bravo')
  first.unmount()
  const rl = mount(rail([A, B]))
  later()
  rl.update(rail([A, B]))
  expect(rl.isOpen('Bravo')).toBe(false)
})

test('closed, it stays closed when it arrives late after a reload', () => {
  const first = mount(rail([A, B]))
  later()
  first.toggle('Bravo')
  first.unmount()
  const rl = mount(rail([A]))
  later()
  rl.update(rail([A]))
  later()
  rl.update(rail([A, B]))
  expect(rl.isOpen('Bravo')).toBe(false)
})

test('closed before it answered, it stays closed once its row is keyed by its server id', () => {
  const rl = mount(rail([A, { ...B, id: null }]))
  later()
  rl.toggle('Bravo')
  expect(rl.isOpen('Bravo')).toBe(false)
  later()
  rl.update(rail([A, B]))
  expect(rl.isOpen('Bravo')).toBe(false)
})

test('closed once it answered, it stays closed after a reload while it has not answered yet', () => {
  const first = mount(rail([A, B]))
  later()
  first.toggle('Bravo')
  first.unmount()
  const rl = mount(rail([A, { ...B, id: null }]))
  later()
  rl.update(rail([A, { ...B, id: null }]))
  expect(rl.isOpen('Bravo')).toBe(false)
  later()
  rl.update(rail([A, B]))
  expect(rl.isOpen('Bravo')).toBe(false)
})

test('opened again, it stays open', () => {
  const rl = mount(rail([A, { ...B, id: null }]))
  later()
  rl.toggle('Bravo')
  later()
  rl.update(rail([A, B]))
  rl.toggle('Bravo')
  expect(rl.isOpen('Bravo')).toBe(true)
  later()
  rl.update(rail([A, { ...B, id: null }]))
  expect(rl.isOpen('Bravo')).toBe(true)
})
