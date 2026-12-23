/**
 * The agent-availability service — the frontend half of 017 Phase 6.
 *
 * WHY THIS IS FENCED: this decides what the agent submenu OFFERS, and every way
 * it can be wrong is quiet. Offer too little and an agent the machine can run
 * simply is not there, with nothing on screen to say why — for a menu navigated
 * by ear that is indistinguishable from the feature not existing. Offer too much
 * and the cost is one clear error at session start, which is recoverable.
 *
 * So the asymmetry is the thing being pinned: WHEN IN DOUBT, OFFER IT. Unknown,
 * unreachable, malformed and not-yet-loaded must all fail OPEN.
 */

import {
  getAgentAvailability,
  isAgentOfferable,
  offerableAgents,
  agentNeedsAttention,
  loadAgents,
  revalidateAgents,
  refreshAgents,
  saveProjectSettings,
  subscribeToAgents,
  getAgentsVersion,
  __resetAgentsForTests
} from '../../src/services/agents.js'

const SERVER = 'http://workstation:3001'

const AGENTS = {
  claude: { state: 'ready', detail: 'signed in (max)', account: 'user@example.com' },
  copilot: { state: 'ready', detail: 'signed in' },
  grok: { state: 'missing', detail: 'Grok CLI is not installed' },
  codex: { state: 'unauthenticated', detail: 'Run `codex login`, or copy ~/.codex/auth.json from a signed-in machine' }
}

function mockFetchOnce({ ok = true, status = 200, json = { agents: AGENTS }, reject = null } = {}) {
  global.fetch = jest.fn(() => (
    reject ? Promise.reject(reject) : Promise.resolve({ ok, status, json: () => Promise.resolve(json) })
  ))
}

beforeEach(() => {
  __resetAgentsForTests()
})

afterEach(() => {
  delete global.fetch
})

describe('before any server has answered', () => {
  test('every agent is offerable', () => {
    // The state before the fetch lands, on every page load. If this were false
    // the submenu would be empty for the first moments of every session.
    expect(isAgentOfferable('codex', SERVER)).toBe(true)
    expect(isAgentOfferable('grok', SERVER)).toBe(true)
    expect(getAgentAvailability(SERVER)).toBeNull()
  })

  test('nothing needs attention, because nothing is known', () => {
    // Not "everything is fine" — "we have not been told". Both render the same
    // way, and inventing a remedy for an agent we know nothing about would be
    // worse than saying nothing.
    expect(agentNeedsAttention('codex', SERVER)).toBeNull()
  })
})

describe('once a server answers', () => {
  test('a missing agent stops being offered', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)

    expect(isAgentOfferable('grok', SERVER)).toBe(false)
  })

  test('an installed-but-signed-out agent IS still offered, with the remedy', async () => {
    // The whole reason there are three states rather than a boolean. Hiding a
    // signed-out agent means never discovering it is installed.
    mockFetchOnce()
    await loadAgents(SERVER)

    expect(isAgentOfferable('codex', SERVER)).toBe(true)
    expect(agentNeedsAttention('codex', SERVER)).toMatch(/codex login/)
  })

  test('the remedy for Codex never suggests an API key', async () => {
    // Brett, 2026-09-07: an API key bills per token, the subscription does not.
    // This string is what the user is told to DO, so it is pinned on the client
    // side too — the server test pins the other end.
    mockFetchOnce()
    await loadAgents(SERVER)

    expect(agentNeedsAttention('codex', SERVER)).not.toMatch(/api[- ]?key/i)
  })

  test('a ready agent needs no attention', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)

    expect(agentNeedsAttention('copilot', SERVER)).toBeNull()
    expect(isAgentOfferable('copilot', SERVER)).toBe(true)
  })

  test('an agent the server never mentioned is not offered (#71)', async () => {
    // The answer names every agent the server knows, plugins included. One it
    // leaves out - a plugin agent another server added to this page - cannot
    // run there, so offering it only makes a project that will not start.
    mockFetchOnce({ json: { agents: { claude: { state: 'ready', detail: 'signed in' } } } })
    await loadAgents(SERVER)

    expect(isAgentOfferable('codex', SERVER)).toBe(false)
    expect(offerableAgents(SERVER)).toEqual(['claude'])
  })
})

describe('availability is PER SERVER', () => {
  test('one server saying an agent is missing does not hide it on another', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)
    expect(isAgentOfferable('grok', SERVER)).toBe(false)

    // The laptop has never answered. Its menu must not inherit the work box's.
    expect(isAgentOfferable('grok', 'http://laptop:3001')).toBe(true)
  })

  test('a trailing slash is the same server, not a second one', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)

    expect(isAgentOfferable('grok', `${SERVER}/`)).toBe(false)
  })
})

describe('failure always fails OPEN', () => {
  test('an HTTP error leaves every agent offerable', async () => {
    mockFetchOnce({ ok: false, status: 500 })
    const result = await loadAgents(SERVER)

    expect(result).toBeNull()
    expect(isAgentOfferable('grok', SERVER)).toBe(true)
  })

  test('an unreachable server leaves every agent offerable', async () => {
    mockFetchOnce({ reject: new Error('ECONNREFUSED') })
    await loadAgents(SERVER)

    expect(isAgentOfferable('grok', SERVER)).toBe(true)
  })

  test('a 200 that is not an agent map is rejected rather than adopted', async () => {
    // A captive portal or proxy answering with HTML. Adopting it would install
    // an empty map and hide every agent forever with no explanation anywhere.
    mockFetchOnce({ json: { notAgents: true } })
    await loadAgents(SERVER)

    expect(getAgentAvailability(SERVER)).toBeNull()
    expect(isAgentOfferable('codex', SERVER)).toBe(true)
  })
})

describe('loadAgents ENSURES rather than re-fetches', () => {
  test('a second call for an already-answered server does not ask again', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)
    await loadAgents(SERVER)

    // AppWithSidebar drives this from an effect that re-runs on every render,
    // and that component re-renders per streamed token. Without this, typing
    // would produce a request per token per server.
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  test('concurrent calls share ONE request', async () => {
    mockFetchOnce()
    await Promise.all([loadAgents(SERVER), loadAgents(SERVER), loadAgents(SERVER)])

    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  test('a failed load can be retried — failure is not cached as an answer', async () => {
    mockFetchOnce({ reject: new Error('offline') })
    await loadAgents(SERVER)

    mockFetchOnce()
    await loadAgents(SERVER)

    expect(isAgentOfferable('grok', SERVER)).toBe(false)
  })
})

describe('refreshAgents — sign in, then see it', () => {
  test('POSTs the re-probe and adopts the new answer', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)
    expect(agentNeedsAttention('codex', SERVER)).toMatch(/codex login/)

    mockFetchOnce({
      json: { agents: { ...AGENTS, codex: { state: 'ready', detail: 'signed in' } } }
    })
    const result = await refreshAgents(SERVER)

    expect(global.fetch).toHaveBeenCalledWith(`${SERVER}/api/reload-agents`, { method: 'POST' })
    expect(result.ok).toBe(true)
    expect(agentNeedsAttention('codex', SERVER)).toBeNull()
  })

  test('a failed refresh KEEPS the previous answer AND says it failed', async () => {
    // FENCE UPDATED DELIBERATELY (2026-09-07): refreshAgents returned the cached
    // map on failure, which is the right thing to KEEP but the wrong thing to
    // RETURN — the caller could not tell "I re-probed" from "I failed and this
    // is what I already had", so the menu announced a confident
    // "agents checked, 3 ready" for a probe that never ran. Whether the check
    // HAPPENED is the entire question the user asked by pressing refresh.
    mockFetchOnce()
    await loadAgents(SERVER)

    mockFetchOnce({ reject: new Error('offline') })
    const result = await refreshAgents(SERVER)

    expect(result.ok).toBe(false)
    // Still keeps what it knew — a failed re-probe must not be a downgrade
    // triggered by the user asking for an upgrade.
    expect(result.agents).toEqual(AGENTS)
    expect(isAgentOfferable('grok', SERVER)).toBe(false)
  })

  test('reports failure even when nothing was cached to fall back on', async () => {
    mockFetchOnce({ ok: false, status: 502 })
    const result = await refreshAgents(SERVER)

    expect(result.ok).toBe(false)
    expect(result.agents).toBeNull()
  })
})

describe('subscribers are told when availability changes', () => {
  test('the version changes and listeners fire when an answer lands', async () => {
    const listener = jest.fn()
    const unsubscribe = subscribeToAgents(listener)
    const before = getAgentsVersion()

    mockFetchOnce()
    await loadAgents(SERVER)

    // Without this the submenu would render once from "offer everything" and
    // never correct itself for the rest of the session.
    expect(listener).toHaveBeenCalled()
    expect(getAgentsVersion()).not.toBe(before)

    unsubscribe()
  })

  test('unsubscribing stops the notifications', async () => {
    const listener = jest.fn()
    subscribeToAgents(listener)()

    mockFetchOnce()
    await loadAgents(SERVER)

    expect(listener).not.toHaveBeenCalled()
  })
})

describe('saveProjectSettings', () => {
  test('PATCHes the project on ITS OWN server', async () => {
    mockFetchOnce({ json: { success: true, changed: true } })

    const result = await saveProjectSettings(SERVER, 'my-project', { session_type: 'codex' })

    expect(result).toEqual({ ok: true, effort_cleared: false })
    expect(global.fetch).toHaveBeenCalledWith(
      `${SERVER}/api/projects/my-project`,
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ session_type: 'codex' })
      })
    )
  })

  test('sends a model and effort as given, and says when the server reset the effort', async () => {
    mockFetchOnce({ json: { success: true, changed: true, effort_cleared: true } })
    const result = await saveProjectSettings(SERVER, 'p', { model: 'claude-sonnet-5-5' })
    expect(result).toEqual({ ok: true, effort_cleared: true })
    expect(global.fetch.mock.calls[0][1].body).toBe(JSON.stringify({ model: 'claude-sonnet-5-5' }))
  })

  test('encodes a project id so an odd one cannot break the URL', async () => {
    mockFetchOnce({ json: { success: true } })
    await saveProjectSettings(SERVER, 'a b/c', { session_type: 'grok' })

    expect(global.fetch).toHaveBeenCalledWith(
      `${SERVER}/api/projects/a%20b%2Fc`,
      expect.any(Object)
    )
  })

  test("relays the SERVER's message on refusal, not a generic one", async () => {
    // "not an entry in projects.json" needs a different response from "server
    // unreachable", and the user is the one who has to tell them apart.
    mockFetchOnce({
      ok: false,
      status: 409,
      json: { success: false, message: "Project 'x' is not an entry in projects.json" }
    })

    const result = await saveProjectSettings(SERVER, 'x', { session_type: 'grok' })

    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/not an entry in projects.json/)
  })

  test('a 200 that does not say success is still a failure', async () => {
    mockFetchOnce({ json: { success: false, message: 'nope' } })

    const result = await saveProjectSettings(SERVER, 'x', { session_type: 'grok' })

    expect(result.ok).toBe(false)
    expect(result.error).toBe('nope')
  })

  test('an unreachable server reports the failure instead of throwing', async () => {
    mockFetchOnce({ reject: new Error('ECONNREFUSED') })

    const result = await saveProjectSettings(SERVER, 'x', { session_type: 'grok' })

    expect(result.ok).toBe(false)
    expect(result.error).toBe('ECONNREFUSED')
  })
})

/**
 * ON (RE)CONNECT, ASK AGAIN.
 *
 * The gap this closes was found in use (2026-10-02): the probe ran once per
 * server at startup and nothing ever re-ran it. Install an agent on a remote
 * machine — or update that box, so its server restarts — and the menu went on
 * offering whatever it had decided at page load for the rest of the session.
 * That is at its worst next to the failing-open rule this file's header
 * describes: a machine nobody has heard from looks exactly like a configured
 * one, and you only find out when the session will not start.
 */
describe('revalidateAgents — a server answer is not a constant', () => {
  const READY_GROK = { ...AGENTS, grok: { state: 'ready', detail: 'signed in' } }

  it('loadAgents still asks only once — it is the ENSURE, not the re-ask', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)
    await loadAgents(SERVER)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('revalidateAgents asks again even though the answer is cached', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)
    expect(agentNeedsAttention('grok', SERVER)).toBe('Grok CLI is not installed')

    // The agent gets installed on that machine and its server restarts.
    mockFetchOnce({ json: { agents: READY_GROK } })
    await revalidateAgents(SERVER)

    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(agentNeedsAttention('grok', SERVER)).toBeNull()
  })

  it('publishes, so a menu already on screen re-renders', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)
    const before = getAgentsVersion()

    mockFetchOnce({ json: { agents: READY_GROK } })
    await revalidateAgents(SERVER)

    expect(getAgentsVersion()).toBeGreaterThan(before)
  })

  it('a failed re-ask KEEPS the previous answer rather than blanking the menu', async () => {
    mockFetchOnce()
    await loadAgents(SERVER)

    // Reconnected to a server that is still coming up.
    mockFetchOnce({ reject: new Error('ECONNREFUSED') })
    await revalidateAgents(SERVER)

    // Still the last thing that machine actually said. Dropping it would mean
    // "unknown", which silently widens the menu back to offering everything.
    expect(agentNeedsAttention('grok', SERVER)).toBe('Grok CLI is not installed')
  })

  it('collapses a pile-up: several projects on one server reconnecting share ONE ask', async () => {
    mockFetchOnce()
    await Promise.all([
      revalidateAgents(SERVER),
      revalidateAgents(SERVER),
      revalidateAgents(SERVER)
    ])
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('asks each server separately — they are different machines', async () => {
    const OTHER = 'http://laptop:3001'
    mockFetchOnce()
    await revalidateAgents(SERVER)
    await revalidateAgents(OTHER)
    expect(global.fetch).toHaveBeenCalledTimes(2)
    expect(global.fetch).toHaveBeenNthCalledWith(1, `${SERVER}/api/agents`)
    expect(global.fetch).toHaveBeenNthCalledWith(2, `${OTHER}/api/agents`)
  })
})
