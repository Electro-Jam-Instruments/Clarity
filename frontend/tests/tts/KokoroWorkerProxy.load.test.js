/**
 * KokoroWorkerProxy — loading the model (no network, fake Worker).
 *
 * The load must settle on the worker's own signals only: WORKER_READY, then
 * INIT_SUCCESS / INIT_ERROR, or an error event. No cut-off timers (a slow
 * download is still a working download), no polling for concurrent callers,
 * a failure is never spoken (Brett, 2026-11-21), and a retry gets a fresh worker.
 */
import { jest } from '@jest/globals'

// Workers made by the proxy, newest last. `mock` prefix: jest.mock may use it.
const mockWorkers = []
// How each new fake worker behaves: { readyAfterMs, init: 'manual' | { successAfterMs } | 'error' }
let mockBehavior = {}

// The add-on's worker (kokoroVoice.js createKokoroWorker), faked.
jest.mock('../../src/services/tts/kokoroVoice.js', () => ({
  __esModule: true,
  createKokoroWorker: () => new (class FakeKokoroWorker {
    constructor() {
      this.posted = []
      this.terminated = false
      this.behavior = mockBehavior
      mockWorkers.push(this)
      const ready = () => this.emit({ type: 'WORKER_READY' })
      if (this.behavior.readyAfterMs) setTimeout(ready, this.behavior.readyAfterMs)
      else Promise.resolve().then(ready)
    }
    emit(data) { if (!this.terminated) this.onmessage?.({ data }) }
    postMessage(msg) {
      this.posted.push(msg)
      if (msg.type !== 'INIT') return
      const init = this.behavior.init
      if (init === 'error') Promise.resolve().then(() => this.emit({ type: 'INIT_ERROR', error: 'model fetch failed' }))
      else if (init?.successAfterMs) setTimeout(() => this.emit({ type: 'INIT_SUCCESS', device: 'wasm', dtype: 'q8' }), init.successAfterMs)
    }
    terminate() { this.terminated = true }
  })()
}))

jest.mock('../../src/services/liveRegion.js', () => ({
  __esModule: true,
  announce: jest.fn()
}))

import { KokoroWorkerProxy } from '../../src/services/tts/KokoroWorkerProxy.js'
import { announce } from '../../src/services/liveRegion.js'

// Settle every queued promise callback without moving the fake clock.
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

// Track whether a promise has settled, without awaiting it.
function track(promise) {
  const state = { settled: false, value: undefined, error: undefined }
  promise.then(
    (v) => { state.settled = true; state.value = v },
    (e) => { state.settled = true; state.error = e }
  )
  return state
}

function makeProxy() {
  const proxy = new KokoroWorkerProxy()
  proxy.workerSupported = true  // jsdom has no Worker; the fake stands in
  return proxy
}

beforeEach(() => {
  jest.useFakeTimers()
  mockWorkers.length = 0
  mockBehavior = {}
  announce.mockClear()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('KokoroWorkerProxy load', () => {
  test('a load that takes minutes still succeeds — no cut-off', async () => {
    // Worker script slow to start (30 s) and a 5-minute model download.
    mockBehavior = { readyAfterMs: 30_000, init: { successAfterMs: 5 * 60_000 } }
    const proxy = makeProxy()
    const load = track(proxy.initialize())

    await jest.advanceTimersByTimeAsync(30_000 + 5 * 60_000 - 1)
    expect(load.settled).toBe(false)  // still loading, not killed

    await jest.advanceTimersByTimeAsync(1)
    await flush()
    expect(load.error).toBeUndefined()
    expect(load.settled).toBe(true)
    expect(proxy.isReady()).toBe(true)
    expect(announce).not.toHaveBeenCalled()
  })

  test('a worker error event rejects the load at once, not spoken', async () => {
    mockBehavior = { init: 'manual' }
    const proxy = makeProxy()
    const load = track(proxy.initialize())
    await flush()
    expect(mockWorkers[0].posted.map(m => m.type)).toEqual(['INIT'])

    mockWorkers[0].onerror({ message: 'worker crashed' })
    await flush()  // no clock movement: the event alone settles it

    expect(load.settled).toBe(true)
    expect(load.error?.message).toBe('worker crashed')
    expect(announce).not.toHaveBeenCalled()
    expect(proxy.getStatus()).toMatchObject({ isLoading: false, isInitialized: false, error: 'worker crashed' })
  })

  test('a worker error before WORKER_READY rejects the load at once', async () => {
    mockBehavior = { readyAfterMs: 60_000, init: 'manual' }
    const proxy = makeProxy()
    const load = track(proxy.initialize())
    await flush()

    mockWorkers[0].onerror({ message: 'script failed to load' })
    await flush()

    expect(load.error?.message).toBe('script failed to load')
    expect(announce).not.toHaveBeenCalled()
  })

  test('a messageerror event rejects the load at once', async () => {
    mockBehavior = { init: 'manual' }
    const proxy = makeProxy()
    const load = track(proxy.initialize())
    await flush()

    mockWorkers[0].onmessageerror({})
    await flush()

    expect(load.settled).toBe(true)
    expect(load.error).toBeInstanceOf(Error)
  })

  test('INIT_ERROR rejects at once; nothing is spoken', async () => {
    mockBehavior = { init: 'error' }
    const proxy = makeProxy()

    await expect(proxy.initialize()).rejects.toThrow('model fetch failed')
    expect(announce).not.toHaveBeenCalled()

    // The next thing to speak retries the load; it fails again, quietly.
    await expect(proxy.initialize()).rejects.toThrow('model fetch failed')
    expect(announce).not.toHaveBeenCalled()
  })

  test('three concurrent initialize() calls make ONE worker and ONE INIT, settled by the event', async () => {
    mockBehavior = { init: 'manual' }
    const proxy = makeProxy()
    const a = track(proxy.initialize())
    const b = track(proxy.initialize())
    const c = track(proxy.initialize())
    await flush()

    expect(mockWorkers).toHaveLength(1)
    expect(mockWorkers[0].posted.filter(m => m.type === 'INIT')).toHaveLength(1)

    mockWorkers[0].emit({ type: 'INIT_SUCCESS', device: 'wasm', dtype: 'q8' })
    await flush()  // no timer tick: every caller is released by INIT_SUCCESS itself

    expect([a.settled, b.settled, c.settled]).toEqual([true, true, true])
    expect([a.error, b.error, c.error]).toEqual([undefined, undefined, undefined])
    expect(proxy.isReady()).toBe(true)
  })

  test('after a failure, a retry makes a new worker and the old one is terminated', async () => {
    mockBehavior = { init: 'error' }
    const proxy = makeProxy()
    await expect(proxy.initialize()).rejects.toThrow('model fetch failed')
    expect(mockWorkers).toHaveLength(1)

    mockBehavior = { init: { successAfterMs: 1 } }
    const retry = proxy.initialize()
    await jest.advanceTimersByTimeAsync(1)
    await retry

    expect(mockWorkers).toHaveLength(2)
    expect(mockWorkers[0].terminated).toBe(true)
    expect(mockWorkers[1].terminated).toBe(false)
    expect(proxy.isReady()).toBe(true)
  })

  test('a worker error after the voice loaded drops that worker; the next speech loads a new one', async () => {
    mockBehavior = { init: { successAfterMs: 1 } }
    const proxy = makeProxy()
    const first = proxy.initialize()
    await jest.advanceTimersByTimeAsync(1)
    await first
    expect(proxy.isReady()).toBe(true)

    mockWorkers[0].onerror({ message: 'device lost' })
    await flush()

    expect(mockWorkers[0].terminated).toBe(true)
    expect(proxy.isReady()).toBe(false)
    expect(announce).not.toHaveBeenCalled()

    const next = proxy.initialize()
    await jest.advanceTimersByTimeAsync(1)
    await next
    expect(mockWorkers).toHaveLength(2)
    expect(mockWorkers[1].posted.map(m => m.type)).toEqual(['INIT'])
    expect(proxy.isReady()).toBe(true)
  })
})
