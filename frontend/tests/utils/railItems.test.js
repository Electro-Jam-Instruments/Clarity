/**
 * agent groups in the session rail. buildRailItems turns the projects
 * and their live states into the rail's ordered rows, each with its parent.
 * These pin where a group's rows go, and in what order, through a stop, a
 * start and a reload.
 */

import { buildRailItems } from '../../src/utils/railItems.js'

const URL = 'http://workstation'
const proj = (id, name, extra = {}) => ({
  project_id: id, name, composite_key: `workstation:${id}`, server_id: 'workstation', server_name: 'WORKSTATION', server_url: URL, ...extra
})
// Crash Lab leads Alpha and Beta.
const PROJECTS = [proj('lead', 'Crash Lab'), proj('a', 'Alpha', { group_with: 'lead' }), proj('b', 'Beta', { group_with: 'lead' })]
const states = (lead, a, b) => ({
  'workstation:lead': { sessionStatus: lead ? 'active' : 'idle' },
  'workstation:a': { sessionStatus: a ? 'active' : 'idle' },
  'workstation:b': { sessionStatus: b ? 'active' : 'idle' }
})
const displayStatusOf = (all) => (k) => (all[k]?.sessionStatus === 'active' ? 'connected' : all[k] ? 'idle' : 'unknown')

// One page: what it has seen live, and last time's top list, kept across builds.
const page = (snapshot = []) => ({ seenLive: new Set(), railSnapshot: snapshot, railTop: [] })
const build = (pg, { projects = PROJECTS, all, loaded = true, hasLoaded } = {}) => {
  const { items, railTop } = buildRailItems({
    projects, allProjectStates: all,
    serverStatuses: { [URL]: { status: 'connected' } },
    serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION' } },
    enabledServers: [{ url: URL }], activeSort: 'newest', railLoaded: loaded,
    seenLive: pg.seenLive, railSnapshot: pg.railSnapshot, rememberedReply: {}, railNames: {},
    displayStatusOf: displayStatusOf(all), appVersion: 'test', hasLoaded
  })
  pg.railTop = railTop
  return items
}
// Each row as "label <- parent" (parent null = the top list, Active sessions).
const shape = (items) => items.map(i => `${i.label} <- ${i.parent_id ?? 'active'}`)

describe('buildRailItems: a group in Active sessions', () => {
  test('keeps every member, running ones first, each part in name order', () => {
    // Beta runs, Alpha does not: Beta comes first although Alpha sorts first by name.
    const items = build(page(), { all: states(true, false, true) })
    expect(shape(items)).toEqual([
      'Crash Lab <- active',
      'Beta <- workstation:lead',
      'Alpha <- workstation:lead',
      'WORKSTATION <- active'
    ])
  })

  test('with no member or every member running, the order is by name', () => {
    expect(shape(build(page(), { all: states(true, false, false) })).slice(1, 3)).toEqual(['Alpha <- workstation:lead', 'Beta <- workstation:lead'])
    expect(shape(build(page(), { all: states(true, true, true) })).slice(1, 3)).toEqual(['Alpha <- workstation:lead', 'Beta <- workstation:lead'])
  })

  test("the lead's summary still counts the whole group", () => {
    const lead = build(page(), { all: states(false, false, true) })[0]
    expect(lead.groupSummary).toBe('group, 1 of 3 running')
    expect(lead.groupAgents.filter(a => a.running).map(a => a.key)).toEqual(['workstation:b'])
  })

  test('a stopped lead with a running member stands for the group in Active sessions', () => {
    const items = build(page(), { all: states(false, true, false) })
    expect(shape(items)).toEqual(['Crash Lab <- active', 'Alpha <- workstation:lead', 'Beta <- workstation:lead', 'WORKSTATION <- active'])
  })

  test('the whole group goes to its server when nothing in it runs', () => {
    const items = build(page(), { all: states(false, false, false) })
    expect(shape(items)).toEqual(['WORKSTATION <- active', 'Crash Lab <- server-workstation', 'Alpha <- workstation:lead', 'Beta <- workstation:lead'])
  })
})

describe('buildRailItems: stop, start and reload keep every row under the same parent', () => {
  test('run two, stop one, start it again, reload', () => {
    const pg = page()
    const steps = [
      build(pg, { all: states(true, true, false) }),   // Crash Lab and Alpha run
      build(pg, { all: states(true, false, false) }),  // Alpha stopped
      build(pg, { all: states(true, true, false) })    // Alpha started again
    ]
    for (const items of steps) {
      const parents = Object.fromEntries(items.map(i => [i.id, i.parent_id ?? 'active']))
      expect(parents).toEqual({ 'workstation:lead': 'active', 'workstation:a': 'workstation:lead', 'workstation:b': 'workstation:lead', 'server-workstation': 'active' })
    }

    // RELOAD: last time's top list holds the group's lead only - never a member
    // on its own - so until the server answers, the lead alone is drawn.
    expect(pg.railTop.map(r => r.composite_key)).toEqual(['workstation:lead'])
    const next = page(pg.railTop)
    expect(shape(build(next, { projects: [], all: {}, loaded: false }))).toEqual(['Crash Lab <- active'])
    const running = PROJECTS.map(p => ({ ...p, running: p.project_id !== 'b' }))
    expect(shape(build(next, { projects: running, all: {} })))
      .toEqual(['Crash Lab <- active', 'Alpha <- workstation:lead', 'Beta <- workstation:lead', 'WORKSTATION <- active'])
    expect(shape(build(next, { projects: running, all: states(true, true, false) })))
      .toEqual(['Crash Lab <- active', 'Alpha <- workstation:lead', 'Beta <- workstation:lead', 'WORKSTATION <- active'])
  })
})

// A DROPPED CONNECTION MOVES NO ROW (#170): held_status is what a session was
// before the drop, until its server answers. The whole path: railStillOnReconnect.test.jsx.
describe('buildRailItems: a session whose connection dropped', () => {
  const dropped = (was, now = 'idle') => ({ sessionStatus: now, held_status: was })

  test('a group keeps its place, its order and its count of running agents', () => {
    const pg = page()
    const before = build(pg, { all: states(true, false, true) })
    const after = build(pg, { all: { 'workstation:lead': dropped('active', 'error'), 'workstation:a': dropped('idle'), 'workstation:b': dropped('active') } })
    expect(shape(after)).toEqual(shape(before))
    expect(after[0].groupSummary).toBe('group, 2 of 3 running')
  })

  test('one that was stopped stays with its server, though the lost connection reads as an error', () => {
    const items = build(page(), { projects: [proj('x', 'Xray')], all: { 'workstation:x': dropped('idle', 'error') } })
    expect(shape(items)).toEqual(['WORKSTATION <- active', 'Xray <- server-workstation'])
  })
})

describe('buildRailItems: the server row while its first socket is dialled', () => {
  const serverRow = (socket, health) => buildRailItems({
    projects: PROJECTS, allProjectStates: states(true, false, false),
    serverStatuses: socket ? { [URL]: { status: socket } } : {},
    serverStatus: health ? { [URL]: { status: health, server_id: 'workstation', server_name: 'WORKSTATION' } } : {},
    enabledServers: [{ url: URL }], activeSort: 'newest', railLoaded: true,
    seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
    displayStatusOf: displayStatusOf(states(true, false, false)), appVersion: 'test'
  }).items.find(i => i.type === 'server-header').status

  test('a server its health check found up stays connected while the socket dials', () => {
    expect(serverRow('connecting', 'connected')).toBe('connected')
  })

  test('with no health answer yet, a dialling socket reads connecting', () => {
    expect(serverRow('connecting', null)).toBe('connecting')
    expect(serverRow('disconnected', null)).toBe('connecting')
  })

  test('a socket that dropped or is redialling still shows at once', () => {
    expect(serverRow('disconnected', 'connected')).toBe('disconnected')
    expect(serverRow('reconnecting', 'connected')).toBe('reconnecting')
    expect(serverRow('connected', 'connecting')).toBe('connected')
  })
})

// SERVERS THAT ARE NOT USABLE GO BELOW THE WORKING ONES (Brett, 2026-11-18).
// Bands: connected / still connecting / updating; then another version or
// needs a key; then Offline. By name within each band. Only a SETTLED health
// state moves a server down, so nothing jumps while the page loads.
describe('buildRailItems: server sections by band, then by name', () => {
  const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo']
  const url = (n) => `http://${n.toLowerCase()}:3001`
  // health: { name: status } (missing = not answered yet); sockets: { name: status }
  const order = (health, sockets = {}, extra = {}) => buildRailItems({
    projects: [], allProjectStates: {},
    serverStatuses: Object.fromEntries(Object.entries(sockets).map(([n, s]) => [url(n), { status: s }])),
    serverStatus: Object.fromEntries(Object.entries(health).map(([n, s]) => [url(n), { status: s, server_id: n.toLowerCase(), server_name: n, ...(extra[n] || {}) }])),
    enabledServers: NAMES.map(n => ({ url: url(n), name: n })), activeSort: 'newest', railLoaded: true,
    seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
    displayStatusOf: () => 'unknown', appVersion: 'test'
  }).items.filter(i => i.type === 'server-header').map(i => i.label)

  test('working first, then another version or needs a key, then Offline; by name within each', () => {
    expect(order({ Alpha: 'stopped', Bravo: 'different_version', Charlie: 'connected', Delta: 'needs-key', Echo: 'connecting' }))
      .toEqual(['Charlie', 'Echo', 'Bravo', 'Delta', 'Alpha'])
  })

  test('the first load does not move anything: not answered, dialling, retrying or a failed first list stay in name order', () => {
    expect(order({}, {})).toEqual(NAMES)
    expect(order({ Alpha: 'connecting', Bravo: 'error', Charlie: 'offline', Delta: 'connected' }, { Alpha: 'connecting', Echo: 'disconnected' }))
      .toEqual(NAMES)
  })

  // TWO STATES (locked, unlocked): neither adds a word to the row's name -
  // there is no in-between mode to warn about.
  test('a server row is its name alone, locked or unlocked - no warn-only word', () => {
    const labels = order({ Alpha: 'connected', Bravo: 'connected', Charlie: 'needs-key' }, {},
      { Alpha: { locked: true, key_status: 'keyed' }, Bravo: { locked: false, key_status: 'none' }, Charlie: { locked: true, key_status: 'missing' } })
    expect(labels).toEqual(['Alpha', 'Bravo', 'Delta', 'Echo', 'Charlie'])
    expect(labels.join(' ')).not.toMatch(/warn/i)
  })

  test('a server moves down only when it settles, and back up when it works again', () => {
    expect(order({ Alpha: 'error', Bravo: 'connected' })).toEqual(NAMES)
    expect(order({ Alpha: 'stopped', Bravo: 'connected' })).toEqual(['Bravo', 'Charlie', 'Delta', 'Echo', 'Alpha'])
    expect(order({ Alpha: 'connected', Bravo: 'connected' })).toEqual(NAMES)
  })

  test('a server being updated stays with the working ones', () => {
    expect(order({ Alpha: 'stopped' }, {}, { Alpha: { updating: { phase: 'switching' } } })).toEqual(NAMES)
  })
})

// A DISCONNECTED SESSION IS STILL ACTIVE (Brett, 2026-11-18: "put the disconnected
// ones at the bottom of the active sessions, because it is active but not
// connected"). It stays in Active sessions - never dropped into its server's
// list or left on its own - and sorts below every connected one.
describe('buildRailItems: a disconnected session stays in Active sessions, at the bottom', () => {
  const P = [proj('x', 'Xray'), proj('y', 'Yankee'), proj('z', 'Zulu')]
  it('sits under Active sessions, below the connected ones', () => {
    const all = {
      'workstation:x': { sessionStatus: 'active', isDisconnected: true },
      'workstation:y': { sessionStatus: 'active' },
      'workstation:z': { sessionStatus: 'active' }
    }
    const rows = shape(build(page(), { projects: P, all })).filter(r => / <- active$/.test(r) && !/^WORKSTATION /.test(r))
    expect(rows).toEqual(['Yankee <- active', 'Zulu <- active', 'Xray <- active'])
  })
})

describe('buildRailItems: an agent its server does not have', () => {
  test('is an error row that says so, not a Claude Code row', () => {
    const projects = [proj('x', 'Notes', { session_type: 'not-installed' })]
    const row = build(page(), { projects, all: {} }).find(i => i.label === 'Notes')
    expect(row.connectionStatus).toBe('error')
    expect(row.hasError).toBe(true)
    expect(row.errorMessage).toContain('this project runs "not-installed", which WORKSTATION does not have')
  })
})

// NO ROW WITHOUT A STATE BEFORE IT LOADS (browser check orderedload): a row
// drawn before its session has answered says Connecting - not "Ready" from the
// project list, and not nothing.
describe('buildRailItems: a row before its session has answered', () => {
  const all = { 'workstation:lead': undefined }
  const solo = [proj('lead', 'Crash Lab', { running: true }), proj('a', 'Alpha')]
  const stateOf = (items, label) => items.find(i => i.label === label)?.connectionStatus

  test('says Connecting, running or not, until it has loaded', () => {
    const items = build(page(), { projects: solo, all, hasLoaded: () => false })
    expect(stateOf(items, 'Crash Lab')).toBe('connecting')
    expect(stateOf(items, 'Alpha')).toBe('connecting')
  })

  test('once loaded, says what the session says', () => {
    const items = build(page(), { projects: solo, all: {}, hasLoaded: () => true })
    expect(stateOf(items, 'Alpha')).toBe('unknown')
  })
})

// COMPACTING IS SAID (Brett, 2026-12-22): the lead compacting while a member
// worked read "Working, ... 2 working" - the compaction was nowhere.
describe('buildRailItems: a group with its lead compacting', () => {
  const run = (lead, a) => {
    const all = states(true, true, false)
    const status = { 'workstation:lead': lead, 'workstation:a': a, 'workstation:b': 'idle' }
    const { items } = buildRailItems({
      projects: PROJECTS, allProjectStates: all,
      serverStatuses: { [URL]: { status: 'connected' } },
      serverStatus: { [URL]: { status: 'connected', server_id: 'workstation', server_name: 'WORKSTATION' } },
      enabledServers: [{ url: URL }], activeSort: 'newest', railLoaded: true,
      seenLive: new Set(), railSnapshot: [], rememberedReply: {}, railNames: {},
      displayStatusOf: (k) => status[k], appVersion: 'test'
    })
    return items.find(i => i.isGroupLead)
  }

  test('says how many compact and how many work, apart; the lead compacting leads the row', () => {
    const lead = run('compacting', 'working')
    expect(lead.groupSummary).toBe('group, 2 of 3 running, 1 working, 1 compacting')
    expect(lead.groupStatus).toBe('compacting')
  })

  test('a member working, the lead not compacting: the row says working', () => {
    const lead = run('connected', 'working')
    expect(lead.groupSummary).toBe('group, 2 of 3 running, 1 working')
    expect(lead.groupStatus).toBe('working')
  })
})

// #111 (Brett, 2026-12-23): groups inside groups. Alpha leads its own group
// (Gamma) inside Crash Lab's; each lead counts everyone below it.
describe('buildRailItems: groups inside groups (#111)', () => {
  const NESTED = [...PROJECTS, proj('g', 'Gamma', { group_with: 'a' })]
  const all = { ...states(false, false, false), 'workstation:g': { sessionStatus: 'active' } }

  test('a member that leads a group brings its own members, one level deeper', () => {
    expect(shape(build(page(), { projects: NESTED, all }))).toEqual([
      'Crash Lab <- active',
      'Alpha <- workstation:lead',
      'Gamma <- workstation:a',
      'Beta <- workstation:lead',
      'WORKSTATION <- active'
    ])
  })

  test('the top lead counts everyone below it; the inner lead counts its own', () => {
    const items = build(page(), { projects: NESTED, all })
    expect(items[0].groupSummary).toBe('group, 1 of 4 running')
    expect(items[1].groupSummary).toBe('group, 1 of 2 running')
    expect(items[0].groupAgents.filter(a => a.running).map(a => a.key)).toEqual(['workstation:g'])
  })

  test('a loop (a hand-edited file) is drawn at the top, not lost', () => {
    const loop = [proj('x', 'Alpha', { group_with: 'y' }), proj('y', 'Beta', { group_with: 'x' })]
    const labels = build(page(), { projects: loop, all: {} }).map(i => i.label)
    expect(labels).toEqual(expect.arrayContaining(['Alpha', 'Beta']))
  })
});
