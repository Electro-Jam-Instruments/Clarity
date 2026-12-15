/**
 * The model catalog service — the frontend half of docs/TODOs/017 Phase 1.
 *
 * WHY THIS IS FENCED: the picker now depends on a NETWORK CALL that is
 * deliberately not awaited. Every failure mode here is silent by construction —
 * a stale list, an empty list, or a list that never arrives all render as a
 * perfectly functional menu. Nothing on screen distinguishes them, and a screen
 * reader announces the wrong model name just as confidently as the right one.
 *
 * So the two properties that make that trade safe are pinned directly:
 *   1. NOTHING IS BUILT IN (2026-11-21): a server that has not answered, or an
 *      agent it could not ask, offers no models and no default - never a list
 *      from this build - and nothing throws
 *   2. when a real catalog arrives, subscribers are told, so what already
 *      rendered gets corrected instead of being wrong for the whole session
 */

import {
  getModelsForSessionType,
  getDefaultModelForSessionType,
  getModelShortName,
  offeredModel,
  loadModelCatalog,
  refreshModelCatalog,
  revalidateModelCatalog,
  takeModelCatalog,
  subscribeToModelCatalog,
  getModelCatalogVersion,
  __resetModelCatalogForTests
} from '../../src/services/modelCatalog.js'

import { catalogOffering } from '../fixtures/agentModelLists.js'

// A catalog of made-up models, so any assertion that passes proves the server's
// list was actually used.
const SERVER_CATALOG = {
  agents: {
    claude: {
      models: [{ id: 'model-from-server', name: 'Server Model', short_name: 'SrvM', tier: 'maximum' }],
      default_model: 'model-from-server',
      source: 'live-query'
    },
    copilot: {
      models: [{ id: 'copilot-server-model', name: 'Copilot Server Model', short_name: 'CopSrv', tier: 'auto' }],
      default_model: 'copilot-server-model',
      source: 'local-file'
    },
    grok: {
      models: [{ id: 'grok-server-model', name: 'Grok Server Model', short_name: 'GrokSrv', tier: 'maximum' }],
      default_model: 'grok-server-model',
      source: 'live-query'
    }
  }
}

function mockFetchOnce({ ok = true, status = 200, json = SERVER_CATALOG, reject = null } = {}) {
  global.fetch = jest.fn(() => (
    reject ? Promise.reject(reject) : Promise.resolve({ ok, status, json: () => Promise.resolve(json) })
  ))
}

beforeEach(() => {
  __resetModelCatalogForTests()
})

afterEach(() => {
  delete global.fetch
})

describe('before the server answers, no agent offers any model', () => {
  test.each(['claude', 'copilot', 'grok', 'codex'])('%s: no models, no default - nothing comes from this build', (sessionType) => {
    expect(getModelsForSessionType(sessionType)).toEqual([])
    expect(getDefaultModelForSessionType(sessionType)).toBeNull()
    // Nothing to check it against: shown as saved, as the server starts it.
    expect(offeredModel(sessionType, 'a-saved-model')).toBe('a-saved-model')
    expect(offeredModel(sessionType, null)).toBeNull()
  })

  test('a project that names no agent is a Claude Code project (the projects.json format)', async () => {
    mockFetchOnce()
    await loadModelCatalog()

    expect(getModelsForSessionType(undefined)).toEqual(SERVER_CATALOG.agents.claude.models)
  })
})

describe('the model a project is shown on is the one its server starts it on', () => {
  beforeEach(async () => {
    mockFetchOnce({ json: catalogOffering('claude', 'grok') })
    await loadModelCatalog()
  })

  test('a saved model the agent lists is kept', () => {
    expect(offeredModel('claude', 'claude-opus-5')).toBe('claude-opus-5')
  })

  test('a saved full id is shown as the entry that runs it', () => {
    expect(offeredModel('claude', 'claude-sonnet-5-5')).toBe('sonnet')
    // The named entry, not `default`, though both run it today.
    expect(offeredModel('claude', 'claude-opus-5-5')).toBe('opus')
  })

  test('a saved model the agent no longer lists is shown as the agent\'s default', () => {
    expect(offeredModel('claude', 'claude-opus-4-1')).toBe('default')
    expect(offeredModel('grok', 'grok-3')).toBe('grok-4.6')
  })

  test('a saved [1m] model the agent lists is that model, not the default (review H1)', () => {
    // This list says nothing of size, so it is the model at its own size.
    expect(offeredModel('claude', 'claude-opus-5[1m]')).toBe('claude-opus-5')
  })

  test('nothing saved is the agent\'s default', () => {
    expect(offeredModel('claude', null)).toBe('default')
  })

  test('an agent that is not installed there offers nothing', () => {
    expect(getModelsForSessionType('codex')).toEqual([])
    // Started on the saved model as it is (the agent accepts or refuses it).
    expect(offeredModel('codex', 'gpt-6-astra')).toBe('gpt-6-astra')
    expect(offeredModel('codex', null)).toBeNull()
  })
})

describe('once the catalog loads, the server list wins', () => {
  test('models, default and short name all come from the server', async () => {
    mockFetchOnce()
    await loadModelCatalog()

    expect(getModelsForSessionType('claude')).toEqual(SERVER_CATALOG.agents.claude.models)
    expect(getDefaultModelForSessionType('grok')).toBe('grok-server-model')
    expect(getModelShortName('copilot-server-model')).toBe('CopSrv')
  })

  test('THE POINT OF THE WHOLE PHASE: a model no build has heard of is offered', async () => {
    // Change a model server-side only and the picker changes with NO frontend
    // rebuild. If this ever fails, model updates need a release again and 017
    // has regressed to where it started.
    mockFetchOnce()
    await loadModelCatalog()

    expect(getModelsForSessionType('claude').map(m => m.id)).toEqual(['model-from-server'])
  })

  test('it asks the server exactly once, at /api/models', async () => {
    mockFetchOnce()
    await loadModelCatalog()

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(global.fetch.mock.calls[0][0]).toMatch(/\/api\/models$/)
  })

  test('an id in no list still yields something speakable rather than undefined', async () => {
    // The short name is read aloud on a model switch and rendered into the
    // toolbar aria-label, so it can never be empty.
    mockFetchOnce()
    await loadModelCatalog()

    expect(getModelShortName('never-heard-of-this')).toBe('never-heard-of-this')
  })
})

describe('every server failure leaves a working app, offering no models', () => {
  test.each([
    ['the request rejects outright', { reject: new Error('network down') }],
    ['a non-2xx status', { ok: false, status: 500 }],
    ['a body that is not a catalog (a proxy answering 200 with HTML)', { json: '<html></html>' }],
    ['a body with no agents key', { json: { catalog: 'wrong shape' } }],
    ['a null body', { json: null }]
  ])('%s → no models, no throw', async (_label, fetchOpts) => {
    mockFetchOnce(fetchOpts)

    await expect(loadModelCatalog()).resolves.toBeNull()

    expect(getModelsForSessionType('copilot')).toEqual([])
    expect(getDefaultModelForSessionType('copilot')).toBeNull()
  })

  test('an agent the server could not ask offers no models - no list is invented for it', async () => {
    mockFetchOnce({ json: { agents: { grok: { models: [], default_model: null, source: 'none', reason: 'Grok is not installed' } } } })
    await loadModelCatalog()

    expect(getModelsForSessionType('grok')).toEqual([])
    expect(getDefaultModelForSessionType('grok')).toBeNull()
  })

  test('an agent MISSING from the server catalog offers nothing, and the others are untouched', async () => {
    mockFetchOnce({ json: { agents: { grok: SERVER_CATALOG.agents.grok } } })
    await loadModelCatalog()

    expect(getModelsForSessionType('grok')).toEqual(SERVER_CATALOG.agents.grok.models)
    expect(getModelsForSessionType('claude')).toEqual([])
    expect(getModelsForSessionType('copilot')).toEqual([])
  })
})

describe('subscription — what already rendered gets corrected', () => {
  test('a successful load notifies subscribers and bumps the snapshot', async () => {
    // The picker renders before the fetch resolves. Without this the built-in
    // fallback would stay on screen for the entire session even though the real
    // list arrived milliseconds later.
    const listener = jest.fn()
    subscribeToModelCatalog(listener)
    const before = getModelCatalogVersion()

    mockFetchOnce()
    await loadModelCatalog()

    expect(listener).toHaveBeenCalledTimes(1)
    expect(getModelCatalogVersion()).not.toBe(before)
  })

  test('a FAILED load notifies nobody and leaves the snapshot alone', async () => {
    // Nothing changed, so nothing should re-render — and useSyncExternalStore
    // would loop if the snapshot moved without the data moving.
    const listener = jest.fn()
    subscribeToModelCatalog(listener)
    const before = getModelCatalogVersion()

    mockFetchOnce({ ok: false, status: 503 })
    await loadModelCatalog()

    expect(listener).not.toHaveBeenCalled()
    expect(getModelCatalogVersion()).toBe(before)
  })

  test('the snapshot is stable between loads (useSyncExternalStore requires it)', async () => {
    mockFetchOnce()
    await loadModelCatalog()

    expect(getModelCatalogVersion()).toBe(getModelCatalogVersion())
  })

  test('unsubscribing stops the notifications', async () => {
    const listener = jest.fn()
    const unsubscribe = subscribeToModelCatalog(listener)
    unsubscribe()

    mockFetchOnce()
    await loadModelCatalog()

    expect(listener).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// refreshModelCatalog — the "go and look now" path (017 Phase 3)
// ---------------------------------------------------------------------------
//
// A poll interval is not a substitute for being able to say "go and look now".
// This is what the toolbar's "Refresh model list" runs.

// ---------------------------------------------------------------------------
// One catalog PER SERVER (017 task)
// ---------------------------------------------------------------------------
//
// Phase 4 is what makes this matter. Before a machine could have its own
// models.json, every box had the identical compiled-in list, so caching one
// catalog was harmless. Now that lists legitimately DIVERGE, showing the local
// box's models for a session running on the work box would offer that server a
// model it does not have — and nothing on screen would say so.

describe('catalogs are kept per server', () => {
  const WORK = 'http://server-4:3001'
  const HOME = 'http://office-server:3001'

  function catalogWith(id) {
    return { agents: { copilot: { models: [{ id, name: id, short_name: id }], default_model: id, source: 'local-file' } } }
  }

  function mockPerServer(byUrl) {
    global.fetch = jest.fn((url) => {
      const match = Object.entries(byUrl).find(([base]) => String(url).startsWith(base))
      if (!match) return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(match[1]) })
    })
  }

  test('two servers hold two different lists at the same time', async () => {
    mockPerServer({ [WORK]: catalogWith('work-model'), [HOME]: catalogWith('home-model') })

    await loadModelCatalog(WORK)
    await loadModelCatalog(HOME)

    expect(getModelsForSessionType('copilot', WORK).map(m => m.id)).toEqual(['work-model'])
    expect(getModelsForSessionType('copilot', HOME).map(m => m.id)).toEqual(['home-model'])
    expect(getDefaultModelForSessionType('copilot', WORK)).toBe('work-model')
    expect(getModelShortName('work-model', WORK)).toBe('work-model')
  })

  test('a server that never answered offers nothing — it does not borrow another one\'s list', async () => {
    // The actual bug this prevents: silently offering the work box's models for
    // a session running somewhere that has never been asked.
    mockPerServer({ [WORK]: catalogWith('work-model') })
    await loadModelCatalog(WORK)

    expect(getModelsForSessionType('copilot', HOME)).toEqual([])
    expect(getModelShortName('work-model', HOME)).toBe('work-model')
  })

  test('a trailing slash is the same server, not a second one', async () => {
    // Otherwise the same box reached two ways would be fetched twice and could
    // end up holding two answers that disagree.
    mockPerServer({ [WORK]: catalogWith('work-model') })
    await loadModelCatalog(`${WORK}/`)

    expect(getModelsForSessionType('copilot', WORK).map(m => m.id)).toEqual(['work-model'])
    expect(global.fetch.mock.calls[0][0]).toBe(`${WORK}/api/models`)
  })

  test('refreshing one server leaves the other alone', async () => {
    mockPerServer({ [WORK]: catalogWith('work-model'), [HOME]: catalogWith('home-model') })
    await loadModelCatalog(WORK)
    await loadModelCatalog(HOME)

    global.fetch = jest.fn((url, init) => (
      init?.method === 'POST' && String(url).startsWith(WORK)
        ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ catalog: catalogWith('work-refreshed') }) })
        : Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) })
    ))
    await refreshModelCatalog(WORK)

    expect(getModelsForSessionType('copilot', WORK).map(m => m.id)).toEqual(['work-refreshed'])
    expect(getModelsForSessionType('copilot', HOME).map(m => m.id)).toEqual(['home-model'])
  })

  test('a server that already answered is NOT asked again', async () => {
    // loadModelCatalog means ENSURE, not re-fetch. AppWithSidebar drives it from
    // an effect, and that component re-renders on every streamed token — without
    // this it fired one request per server per render, which is a request storm
    // dressed up as a cache warm. `refreshModelCatalog` is the deliberate reask.
    mockPerServer({ [WORK]: catalogWith('work-model') })
    await loadModelCatalog(WORK)
    expect(global.fetch).toHaveBeenCalledTimes(1)

    await loadModelCatalog(WORK)
    await loadModelCatalog(`${WORK}/`)   // …and the trailing-slash spelling too
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  test('a cached server returns its catalog rather than null', async () => {
    // The second call is a no-op, but it must still ANSWER — a caller that
    // treats null as "unavailable" would otherwise be misled by a cache hit.
    mockPerServer({ [WORK]: catalogWith('work-model') })
    await loadModelCatalog(WORK)

    await expect(loadModelCatalog(WORK)).resolves.toEqual(catalogWith('work-model'))
  })

  test('refreshModelCatalog still re-asks a cached server', async () => {
    // The escape hatch has to keep working, or "Refresh model list" would do
    // nothing once a catalog had been fetched.
    mockPerServer({ [WORK]: catalogWith('work-model') })
    await loadModelCatalog(WORK)

    global.fetch = jest.fn(() => Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve({ catalog: catalogWith('after-refresh') })
    }))
    await refreshModelCatalog(WORK)

    expect(getModelsForSessionType('copilot', WORK).map(m => m.id)).toEqual(['after-refresh'])
  })

  test('concurrent loads of the SAME server make one request', async () => {
    // AppWithSidebar re-runs its load effect whenever the server list changes,
    // and main.jsx loads the primary too. Without the in-flight guard a render
    // storm becomes a request storm against every server at once.
    mockPerServer({ [WORK]: catalogWith('work-model') })

    await Promise.all([loadModelCatalog(WORK), loadModelCatalog(WORK), loadModelCatalog(WORK)])

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(getModelsForSessionType('copilot', WORK).map(m => m.id)).toEqual(['work-model'])
  })
})

describe('refreshModelCatalog', () => {
  const RELOADED = {
    agents: { claude: { models: [{ id: 'reloaded-model', name: 'Reloaded', short_name: 'Reld' }], default_model: 'reloaded-model', source: 'local-file' } }
  }

  test('POSTs the reload and adopts the catalog that comes back', async () => {
    // BOTH halves matter. The server caches models.json so a GET is not a disk
    // read — a plain refetch would return the same stale answer, and "edit the
    // file, see the picker change" would quietly not work.
    global.fetch = jest.fn(() => Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve({ success: true, catalog: RELOADED })
    }))

    await expect(refreshModelCatalog()).resolves.toBe(true)

    expect(global.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = global.fetch.mock.calls[0]
    expect(url).toMatch(/\/api\/reload-models$/)
    expect(init.method).toBe('POST')
    // One round trip: the reload response carries the catalog, so no follow-up GET.
    expect(getModelsForSessionType('claude').map(m => m.id)).toEqual(['reloaded-model'])
  })

  test('notifies subscribers so an open picker updates in place', async () => {
    const listener = jest.fn()
    subscribeToModelCatalog(listener)

    global.fetch = jest.fn(() => Promise.resolve({
      ok: true, status: 200, json: () => Promise.resolve({ catalog: RELOADED })
    }))
    await refreshModelCatalog()

    expect(listener).toHaveBeenCalledTimes(1)
  })

  test('an old server with no reload endpoint still refetches', async () => {
    // Clients and servers update independently, so a 404 here is a version skew,
    // not a bug. Falling back to a plain GET means refresh still does the useful
    // half rather than appearing to do nothing.
    let call = 0
    global.fetch = jest.fn((url, init) => {
      call++
      if (init?.method === 'POST') return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(SERVER_CATALOG) })
    })

    await expect(refreshModelCatalog()).resolves.toBe(true)

    expect(call).toBe(2)
    expect(global.fetch.mock.calls[1][0]).toMatch(/\/api\/models$/)
    expect(getModelsForSessionType('claude')).toEqual(SERVER_CATALOG.agents.claude.models)
  })

  test('both halves failing leaves no models and reports it', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('offline')))

    await expect(refreshModelCatalog()).resolves.toBe(false)

    expect(getModelsForSessionType('claude')).toEqual([])
  })

  test('a reload that answers 200 with no catalog does not wipe the list', async () => {
    // Adopting `undefined` here would blank the picker on a successful-looking
    // response — the worst kind of failure, because nothing reports an error.
    mockFetchOnce()
    await loadModelCatalog()

    global.fetch = jest.fn((url, init) => (
      init?.method === 'POST'
        ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ success: true }) })
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(SERVER_CATALOG) })
    ))
    await refreshModelCatalog()

    expect(getModelsForSessionType('claude')).toEqual(SERVER_CATALOG.agents.claude.models)
  })
})

describe('a server\'s new lists reach the page without a reload or a second try (2026-12-01)', () => {
  const NEW = {
    agents: { claude: { models: [{ id: 'model-after-update', name: 'After', short_name: 'After' }], default_model: 'model-after-update', source: 'live-query' } }
  }

  test('the lists the server sends when it has asked its agents are taken at once, and the picker is told', () => {
    const listener = jest.fn()
    subscribeToModelCatalog(listener)

    takeModelCatalog('http://workstation:3001', NEW)

    expect(getModelsForSessionType('claude', 'http://workstation:3001').map(m => m.id)).toEqual(['model-after-update'])
    expect(listener).toHaveBeenCalledTimes(1)
  })

  test('something that is not a catalog is ignored', () => {
    takeModelCatalog('http://workstation:3001', { nope: true })
    takeModelCatalog('http://workstation:3001', undefined)

    expect(getModelsForSessionType('claude', 'http://workstation:3001')).toEqual([])
    expect(getModelCatalogVersion()).toBe(0)
  })

  test('a refresh whose reload fails asks again - it never calls the list it already had "refreshed"', async () => {
    mockFetchOnce()
    await loadModelCatalog()

    global.fetch = jest.fn((url, init) => (
      init?.method === 'POST'
        ? Promise.reject(new Error('server restarting'))
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(NEW) })
    ))
    await expect(refreshModelCatalog()).resolves.toBe(true)

    expect(getModelsForSessionType('claude').map(m => m.id)).toEqual(['model-after-update'])
  })

  test('asking while an ask is on its way waits for that answer, not the list held before it', async () => {
    let answer
    global.fetch = jest.fn(() => new Promise((resolve) => { answer = () => resolve({ ok: true, status: 200, json: () => Promise.resolve(NEW) }) }))

    const first = loadModelCatalog()
    const second = revalidateModelCatalog()
    answer()

    await expect(second).resolves.toEqual(NEW)
    await expect(first).resolves.toEqual(NEW)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
})
