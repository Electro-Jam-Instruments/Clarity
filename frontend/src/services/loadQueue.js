// frontend/src/services/loadQueue.js
//
// SESSIONS LOAD ONE AT A TIME, IN RAIL ORDER (Brett, 2026-11-17). Over a slow
// remote link the page used to join every session at once: the link flooded,
// answers came late enough to look like timeouts, and rail rows flickered or
// sat with no status. Every join waits its turn here, and EVERY join brings
// its session's newest page of messages (Brett, 2026-11-19: "Once I visit one,
// I should not have to visit another session to get its messages loaded") -
// by the time the user gets to a session, its messages are there:
//
//   - the session on screen (Enter on it, or Tab into its messages - only the
//     session on screen can be tabbed into) goes first;
//   - then the rest in the rail's order, top first;
//   - the next starts only when the one before has ANSWERED: its join's ack
//     (join-project for Claude, unified:join-project for ACP), success or
//     failure. No timers: a slow answer is waited for; a dropped connection
//     ends its jobs (abort).
//
// A job's state is what the rail row says while it waits or runs:
//   connecting  waiting its turn
//   loading     joining, its messages on their way: "Connecting, getting messages"
//   error       its join was answered with a failure (until it is asked for again)
// and nothing once it has answered (the row says its usual state again).
import { useSyncExternalStore } from 'react'

/** What a rail row says while its session loads (after its name, as "3 of 5" is). */
// Brett's words (2026-11-17): "Connecting" for every row not loaded yet - even a
// waiting one whose running state the project list already gave - and, while
// its messages come, "Connecting, getting messages".
export const RAIL_LOAD_WORDS = Object.freeze({ connecting: 'Connecting', loading: 'Connecting, getting messages' })

/** What is said, and shown, for the session on screen while it loads. */
export const LOAD_WORDS = Object.freeze({
  loading: (name) => `Loading ${name}`,
  ready: (name) => `${name} ready`,
  compose: (name) => `Message ${name}, loading`,
  list: 'Loading recent messages',
  held: 'queued, will send when connected',
  failed: (name, error) => `Could not load ${name}: ${error}`,
  // Said once, when the project list first arrives: what was found, not loaded.
  found: (n) => `${n} session${n === 1 ? '' : 's'} found`
})

/** Is this load state still on its way (not answered, not failed)? */
export const stillLoading = (state) => state === 'connecting' || state === 'loading'

/**
 * @returns the queue. request() a job, finish() it on its answer, abort() what
 * can no longer answer; setOrder()/setFront() say which goes next.
 */
export function createLoadQueue() {
  const waiting = new Map()   // key -> { quiet, ready, run, waiters }, in request order
  let current = null          // { key, quiet, waiters }
  const failed = new Map()    // key -> why its join failed, until it is asked for again
  const loaded = new Set()    // keys whose session has answered since its connection came up
  let order = new Map()       // key -> rail position
  let front = null            // the session on screen
  let snapshot = Object.freeze({})
  const listeners = new Set()
  let scheduled = false

  const emit = (event) => { for (const fn of [...listeners]) fn(event) }
  const changed = () => {
    const next = {}
    for (const key of failed.keys()) next[key] = 'error'
    for (const key of waiting.keys()) next[key] = 'connecting'
    if (current) next[current.key] = 'loading'
    snapshot = Object.freeze(next)
    emit({ type: 'change' })
  }
  const rank = (key) => (key === front ? -1 : order.has(key) ? order.get(key) : Number.MAX_SAFE_INTEGER)
  // Each ask's promise is settled by the answer to the job it joined.
  const settle = (job, answer) => { for (const w of job.waiters) w(answer) }

  // The next job: the front, then rail order; request order breaks ties. One
  // whose socket is not up is PASSED OVER, not dropped: it keeps its place,
  // and the jobs below it on connected servers go on (code review, 2026-11-18:
  // one unreachable server held every other server's sessions). It runs, in
  // its rail order, when asked for again (its socket's 'connect'); it is
  // dropped by abort (its socket failed, or the user stopped retrying).
  const pump = () => {
    scheduled = false
    while (!current) {
      let pick = null
      for (const [key, job] of waiting) {
        if (job.ready && !job.ready()) continue
        if (pick === null || rank(key) < rank(pick)) pick = key
      }
      if (pick === null) return
      const job = waiting.get(pick)
      waiting.delete(pick)
      current = { key: pick, quiet: job.quiet, waiters: job.waiters }
      changed()
      emit({ type: 'start', key: pick, quiet: job.quiet })
      job.run()
    }
  }
  // At the end of this task, not now: everything asked for in one go (a page's
  // first render asks for every session) is in before the first is picked.
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    queueMicrotask(pump)
  }

  return {
    /**
     * Ask for a key's load. One job per key waits at a time: asking again merges
     * (the latest run). A key already running
     * waits again behind itself - its answer is for the earlier ask.
     * @param {string} key
     * @param {{ quiet?: boolean, ready?: () => boolean }} opts - ready: can it
     *   run now (its socket is up). Not ready, it is passed over but keeps its place until asked
     *   for again (as a socket's 'connect' does for its rooms) or aborted (as its 'connect_error'
     *   does). quiet: its caller says the outcome itself (Reconnect), so sayViewedLoad does not.
     * @param {() => void} run - starts the job; its answer calls finish(key)
     * @returns {Promise<{ ok: boolean, answer?: object, error?: string, aborted?: boolean }>} the answer to the
     *   job this ask is part of: finished (ok, or its error), or aborted (its connection went).
     */
    request(key, { quiet = false, ready = null } = {}, run) {
      const had = waiting.get(key)
      failed.delete(key)
      let waiter
      const answered = new Promise(resolve => { waiter = resolve })
      waiting.set(key, { quiet: quiet && (!had || had.quiet), ready, run, waiters: [...(had?.waiters || []), waiter] })
      changed()
      schedule()
      return answered
    },
    /**
     * The running job's answer is in, and the next one goes: the session is
     * ready, or - answered with a failure - its row says Error.
     * @param {string} key
     * @param {{ error?: string, answer?: object }} [outcome] - answer: what the server said,
     *   handed to the asks' promises
     */
    finish(key, { error = null, answer = null } = {}) {
      if (current?.key !== key) return
      const done = current
      current = null
      loaded.add(key)
      if (error) failed.set(key, error)
      changed()
      emit({ type: 'finish', key, quiet: done.quiet, error })
      settle(done, error ? { ok: false, error } : { ok: true, answer })
      schedule()
    },
    /** Drop jobs that can no longer answer (their connection went): a key, or a test of keys. */
    abort(match) {
      const hit = typeof match === 'function' ? match : (k) => k === match
      const dropped = []
      for (const [key, job] of [...waiting]) if (hit(key)) { waiting.delete(key); dropped.push(job) }
      for (const key of [...failed.keys()]) if (hit(key)) failed.delete(key)
      for (const key of [...loaded]) if (hit(key)) loaded.delete(key)
      const stopped = current && hit(current.key) ? current : null
      if (stopped) current = null
      changed()
      if (stopped) emit({ type: 'abort', key: stopped.key })
      for (const job of stopped ? [...dropped, stopped] : dropped) settle(job, { ok: false, aborted: true })
      schedule()
    },
    /** The rail's session keys, top first. */
    setOrder(keys) {
      order = new Map(keys.map((k, i) => [k, i]))
    },
    /** The session on screen goes first. */
    setFront(key) {
      front = key || null
    },
    isRunning: (key) => current?.key === key,
    stateOf: (key) => snapshot[key] || null,
    /** Its session has answered (since its connection last went): until then its row says Connecting. */
    hasLoaded: (key) => loaded.has(key),
    getSnapshot: () => snapshot,
    /** listener({ type: 'change' | 'start' | 'finish' | 'abort', key?, quiet?, error? }); returns unsubscribe */
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

/**
 * WHAT IS SAID WHILE SESSIONS LOAD: only for the session on screen - "Loading
 * <name>" once as its messages start to come, "<name> ready" once they are in
 * (or "Could not load <name>: <why>" if its join failed). Opened while its
 * load already runs in the background, it hears only the "ready".
 * Every other session loads silently; its rail row says its state when reached.
 * @param {ReturnType<typeof createLoadQueue>} queue
 * @param {{ viewed: () => string|null, nameOf: (key: string) => string, announce: (words: string) => void }} page
 * @returns {() => void} unsubscribe
 */
export function sayViewedLoad(queue, { viewed, nameOf, announce }) {
  let said = null   // the key "Loading" was said for, until its "ready"
  return queue.subscribe(({ type, key, quiet, error }) => {
    if (quiet || key !== viewed()) return
    if (type === 'start' && said !== key) { said = key; announce(LOAD_WORDS.loading(nameOf(key))) }
    if (type === 'finish') { said = null; announce(error ? LOAD_WORDS.failed(nameOf(key), error) : LOAD_WORDS.ready(nameOf(key))) }
  })
}

/** The page's one queue. */
export const loadQueue = createLoadQueue()

/** Every loading session's state, key -> 'connecting' | 'loading' | 'error' (re-renders on change). */
export function useLoadStates() {
  return useSyncExternalStore(loadQueue.subscribe, loadQueue.getSnapshot)
}

/** One session's load state, or null once it has loaded. */
export function useLoadState(key) {
  return useLoadStates()[key] || null
}
