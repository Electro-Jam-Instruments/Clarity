/**
 * SESSIONS LOAD ONE AT A TIME, IN RAIL ORDER (Brett, 2026-11-17). The queue
 * every join and history load waits in: rail order, the session on screen
 * first, the next only when the one before has answered, and a dropped
 * connection ending its jobs so the rest go on.
 */
import { createLoadQueue, sayViewedLoad, RAIL_LOAD_WORDS, LOAD_WORDS } from '../../src/services/loadQueue.js'

const flush = () => new Promise(r => setTimeout(r, 0))

// A queue whose jobs record when they start; each answers only when told.
function setup() {
  const q = createLoadQueue()
  const started = []
  const events = []
  q.subscribe(e => { if (e.type !== 'change') events.push(`${e.type} ${e.key}`) })
  const ask = (key, opts = {}) => q.request(key, opts, () => started.push(key))
  return { q, started, events, ask }
}

describe('loadQueue: order', () => {
  test('one at a time, in rail order, whatever order they were asked in', async () => {
    const { q, started, ask } = setup()
    q.setOrder(['a', 'b', 'c'])
    ask('c'); ask('a'); ask('b')
    await flush()
    expect(started).toEqual(['a'])          // only the first: nothing runs beside it
    q.finish('a'); await flush()
    expect(started).toEqual(['a', 'b'])
    q.finish('b'); await flush()
    expect(started).toEqual(['a', 'b', 'c'])
  })

  test('the next goes only on the running one\'s own answer', async () => {
    const { q, started, ask } = setup()
    q.setOrder(['a', 'b'])
    ask('a'); ask('b')
    await flush()
    q.finish('b')                           // not running: no effect
    await flush()
    expect(started).toEqual(['a'])
    q.finish('a'); await flush()
    expect(started).toEqual(['a', 'b'])
  })

  test('the session on screen goes first; opening another moves it to the front', async () => {
    const { q, started, ask } = setup()
    q.setOrder(['a', 'b', 'c', 'd'])
    q.setFront('c')
    ask('a'); ask('b'); ask('c'); ask('d')
    await flush()
    expect(started).toEqual(['c'])
    q.setFront('d')                         // Enter on d while c loads
    q.finish('c'); await flush()
    expect(started).toEqual(['c', 'd'])
    q.finish('d'); await flush()
    q.finish('a'); await flush()
    expect(started).toEqual(['c', 'd', 'a', 'b'])
  })

  test('everything asked for in one go is in before the first is picked', async () => {
    const { q, started, ask } = setup()
    ask('z')                                // asked before the rail order is known
    q.setOrder(['a', 'z'])
    ask('a')
    await flush()
    expect(started).toEqual(['a'])
  })
})

describe('loadQueue: asking again', () => {
  test('a waiting key asked again is one job', async () => {
    const { q, started, ask } = setup()
    q.setOrder(['a', 'b'])
    ask('a'); ask('b'); ask('b')
    await flush()
    expect(q.getSnapshot()).toEqual({ a: 'loading', b: 'connecting' })
    q.finish('a'); await flush()
    expect(started).toEqual(['a', 'b'])
    expect(q.stateOf('b')).toBe('loading')
    q.finish('b'); await flush()
    expect(started).toEqual(['a', 'b'])
  })

  test('a key asked again while it runs waits behind itself', async () => {
    const { q, started, ask } = setup()
    ask('a')
    await flush()
    ask('a')
    await flush()
    expect(started).toEqual(['a'])
    q.finish('a'); await flush()
    expect(started).toEqual(['a', 'a'])
  })

  // Code review, 2026-11-18: an unconnected server at the top held every
  // other server's sessions until it connected - possibly never.
  test('a server not connected is passed over, keeping its place; a lower connected one goes on', async () => {
    const { q, started, ask } = setup()
    let up = false
    q.setOrder(['s1:a', 's2:b', 's1:c', 's2:d'])
    ask('s1:a', { ready: () => up }); ask('s2:b'); ask('s1:c', { ready: () => up }); ask('s2:d')
    await flush()
    expect(started).toEqual(['s2:b'])
    expect(q.getSnapshot()).toEqual({ 's1:a': 'connecting', 's2:b': 'loading', 's1:c': 'connecting', 's2:d': 'connecting' })
    q.finish('s2:b'); await flush()
    expect(started).toEqual(['s2:b', 's2:d'])
    q.finish('s2:d'); await flush()
    expect(started).toEqual(['s2:b', 's2:d'])
    // Server 1 connects: its 'connect' asks again, and its jobs go in rail order.
    up = true
    ask('s1:c', { ready: () => up }); ask('s1:a', { ready: () => up })
    await flush()
    expect(started).toEqual(['s2:b', 's2:d', 's1:a'])
    q.finish('s1:a'); await flush()
    expect(started).toEqual(['s2:b', 's2:d', 's1:a', 's1:c'])
  })

  test("connected while another server's job runs: its jobs wait their turn, then go in rail order", async () => {
    const { q, started, ask } = setup()
    let up = false
    q.setOrder(['s1:a', 's2:b', 's2:c'])
    ask('s1:a', { ready: () => up }); ask('s2:b'); ask('s2:c')
    await flush()
    expect(started).toEqual(['s2:b'])
    up = true
    ask('s1:a', { ready: () => up })
    q.finish('s2:b'); await flush()
    expect(started).toEqual(['s2:b', 's1:a'])   // above s2:c in the rail
  })

  test("Stop retries ends that server's jobs, so nothing waits on them; the rest go on", async () => {
    const { q, started, ask } = setup()
    q.setOrder(['s1:a', 's2:b', 's1:c'])
    ask('s1:a', { ready: () => false }); ask('s2:b'); ask('s1:c', { ready: () => false })
    await flush()
    q.abort(k => k.startsWith('s1:'))       // Stop retries (disconnectServer), or its connect_error
    await flush()
    expect(started).toEqual(['s2:b'])
    expect(q.getSnapshot()).toEqual({ 's2:b': 'loading' })
  })
})

describe('loadQueue: a failed answer', () => {
  test('moves the queue on; the row says error until it is asked for again', async () => {
    const { q, started, ask } = setup()
    q.setOrder(['a', 'b'])
    ask('a'); ask('b')
    await flush()
    q.finish('a', { error: 'history unreadable' }); await flush()
    expect(started).toEqual(['a', 'b'])
    expect(q.getSnapshot()).toEqual({ a: 'error', b: 'loading' })
    q.finish('b'); await flush()
    expect(q.stateOf('a')).toBe('error')
    ask('a'); await flush()
    expect(q.stateOf('a')).toBe('loading')
    q.finish('a'); await flush()
    expect(q.getSnapshot()).toEqual({})
  })
})

describe('loadQueue: a disconnect mid-queue', () => {
  test('ends that server\'s jobs, running and waiting; the others go on', async () => {
    const { q, started, events, ask } = setup()
    q.setOrder(['s1:a', 's2:b', 's1:c', 's2:d'])
    for (const k of ['s1:a', 's2:b', 's1:c', 's2:d']) ask(k)
    await flush()
    expect(started).toEqual(['s1:a'])
    q.abort(k => k.startsWith('s1:'))       // server 1 dropped while s1:a loaded
    await flush()
    expect(started).toEqual(['s1:a', 's2:b'])
    expect(q.getSnapshot()).toEqual({ 's2:b': 'loading', 's2:d': 'connecting' })
    q.finish('s1:a')                        // a late answer from the dropped socket changes nothing
    q.finish('s2:b'); await flush()
    expect(started).toEqual(['s1:a', 's2:b', 's2:d'])
    expect(events).toEqual(['start s1:a', 'abort s1:a', 'start s2:b', 'finish s2:b', 'start s2:d'])
  })
})

describe('loadQueue: states and words', () => {
  // Every load brings its session's newest page (Brett, 2026-11-19): running is
  // always "Connecting, getting messages", the session on screen or not.
  test('waiting is connecting; running is loading (its messages on their way); answered is nothing', async () => {
    const { q, ask } = setup()
    q.setOrder(['a', 'b'])
    ask('a'); ask('b')
    expect(q.getSnapshot()).toEqual({ a: 'connecting', b: 'connecting' })
    await flush()
    expect(q.getSnapshot()).toEqual({ a: 'loading', b: 'connecting' })
    q.finish('a'); await flush()
    expect(q.getSnapshot()).toEqual({ b: 'loading' })
    q.finish('b')
    expect(q.getSnapshot()).toEqual({})
    expect(q.stateOf('a')).toBeNull()
  })

  test('the words', () => {
    expect(RAIL_LOAD_WORDS).toEqual({ connecting: 'Connecting', loading: 'Connecting, getting messages' })
    expect(LOAD_WORDS.loading('Crash Lab')).toBe('Loading Crash Lab')
    expect(LOAD_WORDS.ready('Crash Lab')).toBe('Crash Lab ready')
    expect(LOAD_WORDS.compose('Crash Lab')).toBe('Message Crash Lab, loading')
    expect(LOAD_WORDS.list).toBe('Loading recent messages')
    expect(LOAD_WORDS.held).toBe('queued, will send when connected')
    expect(LOAD_WORDS.failed('Crash Lab', 'history unreadable')).toBe('Could not load Crash Lab: history unreadable')
    expect(LOAD_WORDS.found(1)).toBe('1 session found')
    expect(LOAD_WORDS.found(10)).toBe('10 sessions found')
  })
})

describe('sayViewedLoad: what is said while sessions load', () => {
  const names = { 's:a': 'Alpha', 's:b': 'Beta', 's:c': 'Gamma' }
  function page(viewedKey) {
    const { q, ask, started } = setup()
    const said = []
    const view = { key: viewedKey }
    sayViewedLoad(q, { viewed: () => view.key, nameOf: k => names[k], announce: w => said.push(w) })
    return { q, ask, said, view, started }
  }

  test('the session on screen: "Loading" once as it starts, "ready" once it is in; the background loads are silent', async () => {
    const { q, ask, said, started } = page('s:b')
    q.setOrder(['s:a', 's:b', 's:c'])
    q.setFront('s:b')
    ask('s:a'); ask('s:b'); ask('s:c')
    await flush()
    expect(said).toEqual(['Loading Beta'])
    q.finish('s:b'); await flush()
    expect(q.stateOf('s:a')).toBe('loading')   // a background load, with its messages: nothing said
    q.finish('s:a'); await flush()
    q.finish('s:c'); await flush()
    expect(started).toEqual(['s:b', 's:a', 's:c'])
    expect(said).toEqual(['Loading Beta', 'Beta ready'])
  })

  test('opened while its background load runs: only "ready", once it is in', async () => {
    const { q, ask, said, view } = page('s:a')
    q.setOrder(['s:a', 's:b'])
    q.setFront('s:a')
    ask('s:a'); ask('s:b')
    await flush()
    q.finish('s:a'); await flush()          // s:b now loads in the background
    view.key = 's:b'; q.setFront('s:b')
    q.finish('s:b'); await flush()
    expect(said).toEqual(['Loading Alpha', 'Alpha ready', 'Beta ready'])
  })

  test('a load cut off by a disconnect and asked again is said once, and ready once', async () => {
    const { q, ask, said } = page('s:a')
    ask('s:a')
    await flush()
    q.abort('s:a')
    ask('s:a')
    await flush()
    q.finish('s:a'); await flush()
    expect(said).toEqual(['Loading Alpha', 'Alpha ready'])
  })

  test('a failed load of the session on screen is said, not "ready"', async () => {
    const { q, ask, said } = page('s:a')
    ask('s:a')
    await flush()
    q.finish('s:a', { error: 'history unreadable' }); await flush()
    expect(said).toEqual(['Loading Alpha', 'Could not load Alpha: history unreadable'])
  })

  test('a session left before it is in is not said ready', async () => {
    const { q, ask, said, view } = page('s:a')
    ask('s:a')
    await flush()
    view.key = 's:c'
    q.finish('s:a'); await flush()
    expect(said).toEqual(['Loading Alpha'])
  })
})

describe('loadQueue: hasLoaded', () => {
  test('a key has loaded once its job answers, and not after its connection goes', async () => {
    const { q, ask } = setup()
    ask('a'); await flush()
    expect(q.hasLoaded('a')).toBe(false)
    q.finish('a'); await flush()
    expect(q.hasLoaded('a')).toBe(true)
    q.abort('a')
    expect(q.hasLoaded('a')).toBe(false)
  })
})
