/**
 * Brett, 2026-12-05: the tab's title says which session and server the tab is
 * on, most specific first, in the rail's own names.
 */
import React from 'react'
import { render } from '@testing-library/react'
import { buildRailItems } from '../../src/utils/railItems.js'
import { useTabTitle } from '../../src/hooks/useTabTitle.js'

const HOME = 'http://home-server:3001'
const WORK = 'http://workstation:3001'
const rail = (projects, { loaded = true } = {}) => buildRailItems({
  projects, allProjectStates: {},
  serverStatuses: { [HOME]: { status: 'connected' }, [WORK]: { status: 'connected' } },
  serverStatus: {
    [HOME]: { status: 'connected', server_id: 'home-server', server_name: 'home-server' },
    [WORK]: { status: 'connected', server_id: 'workstation', server_name: 'workstation' }
  },
  enabledServers: [{ url: HOME }, { url: WORK }], activeSort: 'name', railLoaded: loaded,
  seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
  displayStatusOf: () => 'idle', appVersion: 'test'
}).items
const PROJECTS = [
  { composite_key: 'home-server:recipe-book', name: 'recipe-book', server_id: 'home-server', server_url: HOME },
  { composite_key: 'workstation:photo-sorter', name: 'photo-sorter', server_id: 'workstation', server_url: WORK }
]
function Tab({ items, sessionId }) { useTabTitle(items, sessionId, HOME); return null }

beforeEach(() => { document.title = 'Clarity' })

it('a session on screen: its name, then its server, then Clarity', () => {
  render(<Tab items={rail(PROJECTS)} sessionId="home-server:recipe-book" />)
  expect(document.title).toBe('recipe-book - home-server - Clarity')
})

it('no session on screen: the server the page is opened at', () => {
  render(<Tab items={rail(PROJECTS)} sessionId={null} />)
  expect(document.title).toBe('home-server - Clarity')
})

it('before anything is known: Clarity', () => {
  render(<Tab items={[]} sessionId="home-server:recipe-book" />)
  expect(document.title).toBe('Clarity')
})

it('switching to a session on another server names that server', () => {
  const items = rail(PROJECTS)
  const { rerender } = render(<Tab items={items} sessionId="home-server:recipe-book" />)
  rerender(<Tab items={items} sessionId="workstation:photo-sorter" />)
  expect(document.title).toBe('photo-sorter - workstation - Clarity')
  rerender(<Tab items={items} sessionId="home-server:recipe-book" />)
  expect(document.title).toBe('recipe-book - home-server - Clarity')
})

it('follows a name change', () => {
  const { rerender } = render(<Tab items={rail(PROJECTS)} sessionId="home-server:recipe-book" />)
  rerender(<Tab items={rail([{ ...PROJECTS[0], name: 'recipes' }, PROJECTS[1]])} sessionId="home-server:recipe-book" />)
  expect(document.title).toBe('recipes - home-server - Clarity')
})
