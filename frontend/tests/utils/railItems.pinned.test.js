/**
 * PINNED SESSIONS (#169): the first rows of the session list, in the order they
 * were given, whatever state they are in. Here: where buildRailItems puts them,
 * and what services/railPrefs.js keeps of them.
 */

import { buildRailItems } from '../../src/utils/railItems.js'
import { getRailPrefs, setRailPrefs, setPinned, movePinned } from '../../src/services/railPrefs.js'

const HOME = 'http://home-server', LAPTOP = 'http://laptop'
const on = (server) => (id, extra = {}) => ({
  project_id: id, name: id, composite_key: `${server}:${id}`, server_id: server, server_name: server, server_url: `http://${server}`, ...extra
})
const home = on('home-server'), laptop = on('laptop')
const PROJECTS = [home('garden-app'), home('photo-sorter'), home('recipe-book'), laptop('song-sketch')]
const [GARDEN, PHOTO, RECIPE, SONG] = PROJECTS.map(p => p.composite_key)
const running = (...keys) => Object.fromEntries(keys.map(k => [k, { sessionStatus: 'active' }]))

// The list, built once. What one page keeps between builds is passed in `pg`.
const newPage = (railSnapshot = []) => ({ seenLive: new Set(), railSnapshot, rememberedReply: {}, railNames: {} })
const build = ({ pg = newPage(), projects = PROJECTS, all = {}, pinned = [], health = {}, socket = {}, ...rest } = {}) => {
  const { items, railTop } = buildRailItems({
    projects, allProjectStates: all, pinned,
    serverStatuses: { [HOME]: { status: 'connected' }, [LAPTOP]: { status: 'connected' }, ...socket },
    serverStatus: {
      [HOME]: { status: 'connected', server_id: 'home-server', server_name: 'home-server' },
      [LAPTOP]: { status: 'connected', server_id: 'laptop', server_name: 'laptop' }, ...health
    },
    enabledServers: [{ url: HOME }, { url: LAPTOP }], activeSort: 'newest', railLoaded: true,
    displayStatusOf: (k) => (all[k]?.sessionStatus === 'active' ? 'connected' : 'idle'), appVersion: 'test',
    ...pg, ...rest
  })
  pg.railTop = railTop
  return items
}
// Each row as "label", "pin label", or "label <- the row it is under".
const shape = (items) => items.map(i => `${i.pinned ? 'pin ' : ''}${i.label}${i.parent_id ? ` <- ${i.parent_id}` : ''}`)
const pins = (items) => items.filter(i => i.pinned).map(i => i.id)

describe('buildRailItems: pinned sessions', () => {
  test('come first, in their own order, running or stopped, each once', () => {
    const items = build({ all: running(GARDEN, PHOTO), pinned: [RECIPE, PHOTO] })
    expect(shape(items)).toEqual([
      'pin recipe-book',   // stopped
      'pin photo-sorter',  // running
      'garden-app',        // running, not pinned
      'home-server',
      'laptop',
      'song-sketch <- server-laptop'
    ])
  })

  test('an error, a stop and a start leave them where they are', () => {
    const pg = newPage()
    const pinned = [PHOTO, RECIPE]
    for (const all of [running(PHOTO), { ...running(RECIPE), [PHOTO]: { sessionStatus: 'error' } }, {}, running(PHOTO, RECIPE)]) {
      expect(pins(build({ pg, all, pinned }))).toEqual(pinned)
    }
  })

  test('a new reply moves nothing, and neither does the order of the running sessions', () => {
    const reply = (key, at) => ({ [key]: { sessionStatus: 'active', lastReplyTimestamp: at } })
    const pinned = [RECIPE, GARDEN]
    const before = build({ all: { ...reply(GARDEN, '2026-01-01T10:00:00Z'), ...reply(RECIPE, '2026-01-01T11:00:00Z') }, pinned })
    const after = build({ all: { ...reply(GARDEN, '2026-01-01T12:00:00Z'), ...reply(RECIPE, '2026-01-01T11:00:00Z') }, pinned })
    expect(shape(after)).toEqual(shape(before))
    expect(pins(build({ all: running(GARDEN, RECIPE), pinned, activeSort: 'name' }))).toEqual(pinned)
  })

  test('unpinned, a session goes back to where it would be without the pin', () => {
    const all = running(GARDEN)
    const without = shape(build({ all }))
    expect(shape(build({ all, pinned: [GARDEN, RECIPE] }))).not.toEqual(without)
    expect(shape(build({ all, pinned: [] }))).toEqual(without)
  })

  test("a running one still counts as running on its server's row, a stopped one does not", () => {
    const server = build({ all: running(GARDEN), pinned: [GARDEN, RECIPE] }).find(i => i.id === 'server-home-server')
    expect(server.running).toBe(1)
  })
})

describe('buildRailItems: pinned sessions and a server that drops', () => {
  const pinned = [SONG, RECIPE]
  const rowOf = (items, id) => items.find(i => i.id === id)

  test('it drops, is given up on, and comes back: no pinned row moves, and it says Offline meanwhile', () => {
    const pg = newPage()
    const live = running(SONG, RECIPE)
    const steps = [
      { all: live },
      // The drop: the session's own state reads as an error, held_status is what it was.
      { all: { ...live, [SONG]: { sessionStatus: 'error', held_status: 'active' } }, socket: { [LAPTOP]: { status: 'reconnecting' } } },
      // Given up on: the server's own row goes to the bottom.
      { all: { ...live, [SONG]: { sessionStatus: 'idle' } }, socket: { [LAPTOP]: { status: 'disconnected' } }, health: { [LAPTOP]: { status: 'stopped', server_id: 'laptop', server_name: 'laptop' } } },
      { all: live }
    ].map(s => build({ pg, pinned, ...s }))
    for (const items of steps) expect(items.slice(0, 2).map(i => i.id)).toEqual(pinned)
    expect(steps.map(items => rowOf(items, SONG).connectionStatus)).toEqual(['connected', 'offline', 'offline', 'connected'])
  })

  test('a reload draws them at once, stopped ones too, and nothing moves as the servers answer', () => {
    const first = newPage()
    build({ pg: first, all: running(RECIPE, GARDEN), pinned })
    const pg = newPage(first.railTop)
    const top = [SONG, RECIPE, GARDEN]   // song-sketch is stopped
    const early = build({ pg, projects: [], pinned, railLoaded: false, health: { [HOME]: undefined, [LAPTOP]: undefined }, socket: { [HOME]: undefined, [LAPTOP]: undefined } })
    expect(early.map(i => i.id)).toEqual(top)
    expect(early.map(i => i.connectionStatus)).toEqual(['connecting', 'connecting', 'connecting'])
    const homeIn = PROJECTS.filter(p => p.server_url === HOME).map(p => ({ ...p, running: p.name !== 'photo-sorter' }))
    const half = build({ pg, projects: homeIn, pinned, railLoaded: false, listedServers: new Set([HOME]) })
    expect(half.map(i => i.id)).toEqual(top)
    const all = build({ pg, pinned, all: running(RECIPE, GARDEN), listedServers: new Set([HOME, LAPTOP]) })
    expect(all.slice(0, 3).map(i => i.id)).toEqual(top)
  })

  test('its server off since before the page loaded: it keeps its place and says Offline', () => {
    const first = newPage()
    build({ pg: first, all: running(SONG), pinned })
    const items = build({
      pg: newPage(first.railTop), pinned, projects: PROJECTS.filter(p => p.server_url === HOME), listedServers: new Set([HOME]),
      health: { [LAPTOP]: { status: 'stopped', server_id: 'laptop' } }, socket: { [LAPTOP]: undefined }
    })
    expect(items[0]).toMatchObject({ id: SONG, label: 'song-sketch', pinned: true, connectionStatus: 'offline' })
  })

  test('one stopped and no longer pinned is not taken for a running session at the next load', () => {
    const first = newPage()
    build({ pg: first, pinned: [SONG] })
    expect(build({ pg: newPage(first.railTop), projects: [], pinned: [], railLoaded: false })).toEqual([])
  })

  test('one removed from its server is gone from the list, pin or not', () => {
    const first = newPage()
    build({ pg: first, pinned })
    const items = build({ pg: newPage(first.railTop), pinned, projects: PROJECTS.filter(p => p.composite_key !== SONG), listedServers: new Set([HOME, LAPTOP]) })
    expect(pins(items)).toEqual([RECIPE])
  })
})

describe('buildRailItems: pinned sessions and groups', () => {
  // photo-sorter leads garden-app, which leads recipe-book.
  const GROUPED = [home('photo-sorter'), home('garden-app', { group_with: 'photo-sorter' }), home('recipe-book', { group_with: 'garden-app' })]
  const rows = (pinned, all = running(RECIPE)) => build({ projects: GROUPED, all, pinned }).filter(i => i.type === 'session')

  test('a pinned lead brings its whole group', () => {
    expect(shape(rows([PHOTO], {}))).toEqual(['pin photo-sorter', `garden-app <- ${PHOTO}`, `recipe-book <- ${GARDEN}`])
  })

  test("a pinned member comes alone, and its lead's words still count it", () => {
    const [recipe, photo, garden] = rows([RECIPE])
    expect([recipe, photo, garden].map(i => i.id)).toEqual([RECIPE, PHOTO, GARDEN])
    expect(recipe).toMatchObject({ pinned: true, parent_id: null, lead_id: GARDEN })
    expect(photo.groupSummary).toBe('group, 1 of 3 running')
    expect(garden.groupSummary).toBe('group, 1 of 2 running')
  })

  test('a pinned member that leads a group brings that group', () => {
    const items = rows([GARDEN])
    expect(shape(items)).toEqual(['pin garden-app', `recipe-book <- ${GARDEN}`, 'photo-sorter'])
    expect(items[2].groupSummary).toBe('group, 1 of 3 running')
  })

  test('a lead and its member, both pinned, are each shown once, in the pinned order', () => {
    expect(shape(rows([RECIPE, PHOTO]))).toEqual(['pin recipe-book', 'pin photo-sorter', `garden-app <- ${PHOTO}`])
  })
})

describe('railPrefs: the pinned sessions', () => {
  beforeEach(() => setRailPrefs({ pinned: [] }))
  const stored = () => JSON.parse(localStorage.getItem('clarity_rail')).pinned

  test('a newly pinned one goes to the end; unpinning takes it out; both are saved', () => {
    for (const k of [GARDEN, PHOTO, RECIPE]) setPinned(k, true)
    expect(stored()).toEqual([GARDEN, PHOTO, RECIPE])
    setPinned(PHOTO, false)
    expect(stored()).toEqual([GARDEN, RECIPE])
  })

  test('up and down say where it is now, and stop at the ends', () => {
    const shown = [GARDEN, PHOTO, RECIPE]
    setRailPrefs({ pinned: shown })
    expect(movePinned(RECIPE, -1, shown)).toEqual({ place: 2, of: 3 })
    expect(getRailPrefs().pinned).toEqual([GARDEN, RECIPE, PHOTO])
    expect(movePinned(GARDEN, -1, getRailPrefs().pinned)).toBeNull()
    expect(movePinned(PHOTO, 1, getRailPrefs().pinned)).toBeNull()
    expect(movePinned(GARDEN, 1, getRailPrefs().pinned)).toEqual({ place: 2, of: 3 })
    expect(stored()).toEqual([RECIPE, GARDEN, PHOTO])
  })

  test('a pin whose session is not in the list now is stepped over and kept', () => {
    setRailPrefs({ pinned: [GARDEN, SONG, RECIPE] })
    expect(movePinned(RECIPE, -1, [GARDEN, RECIPE])).toEqual({ place: 1, of: 2 })
    expect(getRailPrefs().pinned).toEqual([RECIPE, SONG, GARDEN])
  })

  test('nothing saved, or something else saved there, is no pins', () => {
    setRailPrefs({ pinned: 'garden-app' })
    expect(getRailPrefs().pinned).toEqual([])
    setRailPrefs({ pinned: [GARDEN, null, GARDEN] })
    expect(getRailPrefs().pinned).toEqual([GARDEN])
  })
})
