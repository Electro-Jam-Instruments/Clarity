// frontend/src/services/socketConnection.js
//
// THE single owner of socket.io CONNECTION behaviour for every session family.
//
// Why this exists
// ---------------
// Connection behaviour is a property of the TRANSPORT, but it used to be owned by
// the SESSION TYPE: useServerConnections and useUnifiedSession each passed their
// own options to io() and each registered their own manager-level listeners. Two
// consequences, both live bugs:
//
//  1. CONFIG LOTTERY. socket.io-client caches one Manager per ENGINE endpoint
//     (protocol://host:port + "/socket.io"), NOT per namespace — see
//     socket.io-client/build/esm/url.js (`obj.id = ... + path`) and index.js
//     (on a cache hit it does `io = cache[id]` and NEVER applies opts). So
//     `io(url)` and `io(url + '/unified')` share ONE Manager, and whichever
//     family connected FIRST silently imposed its reconnection budget on the
//     other. Claude asked for 20 attempts / 30s cap; unified asked for 10 / 5s.
//     Unified-first meant Claude gave up after ~42 SECONDS instead of ~10
//     minutes, then marked the server 'stopped' — a server that was perfectly
//     healthy, still running the user's sessions.
//
//  2. LISTENER LEAK. Manager listeners were added per hook and never removed:
//     socket.off()/removeAllListeners() act on the SOCKET, not on socket.io.
//     A torn-down socket's handlers stayed live on the shared Manager and fired
//     on the OTHER family's reconnect cycle, writing ghost 'stopped' status for
//     a healthy server. That is the "rail shows it dead while sessions are still
//     running" symptom.
//
// The rule now: nothing outside this module passes connection options to io(),
// and nothing outside this module calls socket.io.on(). A session type is a
// CONSUMER of a connection; it does not configure one. Adding a future session
// family therefore inherits correct behaviour for free instead of introducing a
// third divergent copy.

import { io } from 'socket.io-client'
import { socketAuthFor, getServerKey, SERVER_KEYS_CHANGED } from '../config/serverKeys.js'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { isPageRefusal, isMeantForRefusal } from '@shared/config/serverState.js'

// Every live socket, with the key it last presented. held: the user chose Stop
// retries / Disconnect for its server (holdSockets); only Connect lifts it.
const liveSockets = new Set()   // { socket, serverUrl, presented, namespace, held }

// A KEY STORED HERE IS A NEW HANDSHAKE (Brett, 2026-11-18). When a stored key
// changes - a pairing link redeemed, an ask-to-pair approved - every socket to
// that server that presented another key dials again, so its handshake carries
// the key. Still connecting (its handshake already sent, keyless) or refused
// for want of one - all the same. Both namespaces. What was joined comes back
// through each family's own reconnect ('connect' rejoins).
function presentChangedKeys() {
  for (const entry of liveSockets) {
    const { socket, serverUrl, presented } = entry
    const key = getServerKey(serverUrl)?.key || null
    // The same key, once refused, is dialled again too: a member that refused a
    // key awaiting its copy takes it later (keyAccepted), and nothing else
    // would dial that socket again (review M3).
    if (!key || (key === presented.key && !presented.refused)) continue
    // Closed (given up, or disconnected by hand): left alone - a wake, a health
    // answer or Connect reopens it (reviveSockets), with the key read then. A
    // handshake the server refused is not active either, and is dialled again.
    if (socket.active === false && !presented.refused) continue
    presented.refused = false
    presented.key = key   // dialled with it: a later event, or the server ending the old connection, dials no second time
    logger.info(LOG_CATEGORIES.CONNECTION, 'socket.auth_key_rehandshake', 'A key arrived for this server: dialling again with it', { server: serverUrl, namespace: entry.namespace || 'default' })
    if (socket.active !== false) socket.disconnect()
    socket.connect()
  }
}

if (typeof window !== 'undefined') window.addEventListener(SERVER_KEYS_CHANGED, presentChangedKeys)

/** Fired on window as any socket to a server connects: detail { serverUrl }. */
export const SERVER_SOCKET_CONNECTED = 'clarity-server-socket-connected'
/**
 * Dispatched on window when a server refuses a socket's key (its handshake:
 * "needs pairing"), or refuses this page ({ error: "Refused: ..." }), so the row
 * says so (ServerContext).
 */
export const SERVER_SOCKET_REFUSED = 'clarity-server-socket-refused'

/**
 * EVERY SOCKET TO A SERVER COMES BACK BY ONE PATH (outage and sleep, 2026-11-18).
 *
 * socket.io stops for good once its retry budget is spent (SOCKET_OPTIONS,
 * about ten minutes), and does not dial at all after the server ends the
 * connection and the redial budget below is spent. A laptop asleep for an
 * hour, or a server down for longer than that, left every such socket closed
 * - and only the Claude sockets were ever dialled again, so an ACP session
 * stayed silent until a page reload.
 *
 * Reopened here, for both namespaces, on a real signal: the page waking
 * (visible again, shown again, resumed), the browser coming online, a health
 * answer saying the server is there (contexts/ServerContext.jsx), and the
 * server menu's Connect (userAsked). What was joined comes back through each
 * family's own 'connect' (rejoinRoomsForServer; the /unified view's askInTurn).
 *
 * ASLEEP PAST ITS PINGS (#130). A computer that slept comes back with sockets
 * that say connected and are dead: the server ended them long ago, and the timer
 * that would notice was asleep too, so each waited up to 45 s more. socket.io
 * keeps the time its next ping was due; past it, the socket is dialled here.
 *
 * A socket still connecting or retrying is told to connect too: socket.io
 * ignores that while it has a dial or a retry under way, so it is harmless.
 * Never reopened by anything but Connect: a server the user chose Stop retries
 * or Disconnect on (held), and a handshake the server refused for its key
 * (presentChangedKeys dials that one when a key arrives).
 * @param {Object} [opts]
 * @param {string|null} [opts.serverUrl] one server; null: every server
 * @param {boolean} [opts.userAsked] Connect: held and refused sockets too
 */
export function reviveSockets({ serverUrl = null, userAsked = false } = {}) {
  const up = (socket) => socket.connected && !socket.io?.engine?._hasPingExpired()
  const due = [...liveSockets].filter(entry => !((serverUrl && entry.serverUrl !== serverUrl) || up(entry.socket))
    && (userAsked || !(entry.held || entry.presented.refused)))
  // NOW, NOT AFTER THE RETRY'S WAIT (rc16 item 10). A tab back from the background
  // (Edge throttles and freezes those; the server ends a socket that missed its pings)
  // may have a socket.io retry waiting out its backoff - up to 30 s - and connect() is
  // ignored while one waits. That waiting retry is ended first (the socket is not
  // connected, so no 'disconnect' is told), then every one dials at once; each
  // family's own 'connect' rejoins and loads what it missed.
  for (const { socket } of due) if (socket.active) socket.disconnect()
  for (const entry of due) {
    entry.held = false
    entry.socket.__stopRedial?.()
    entry.socket.connect()
  }
}

/**
 * Stop retries / Disconnect for a server: every socket to it, both namespaces,
 * is closed and stays closed until Connect (reviveSockets with userAsked).
 * Closing only one family left socket.io retrying for the other on the shared
 * Manager, and a wake reopened it.
 * @param {string} serverUrl
 */
export function holdSockets(serverUrl) {
  for (const entry of liveSockets) {
    if (entry.serverUrl !== serverUrl) continue
    entry.held = true
    entry.socket.__stopRedial?.()
    entry.socket.disconnect()
  }
}

/** Did the user choose Stop retries / Disconnect for this socket's server? */
export const isHeld = (socket) => [...liveSockets].some(entry => entry.socket === socket && entry.held)

if (typeof window !== 'undefined') {
  const revive = () => reviveSockets()
  window.addEventListener('online', revive)
  window.addEventListener('pageshow', revive)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) revive() })
    document.addEventListener('resume', revive)   // a frozen page running again (Page Lifecycle)
  }
}

// A HARNESS RUN ONLY (CLARITY_TEST_RECONNECT_ATTEMPTS, gated on the server by
// isTestRun()): the page a test server serves carries a smaller retry budget,
// so a run can outlast it in seconds rather than ten minutes. No other page has
// the mark (clarity-server/lib/frontendStatic.js).
function testReconnectAttempts() {
  try {
    const n = Number(document.querySelector('meta[name="clarity-test-reconnect-attempts"]')?.getAttribute('content'))
    return Number.isInteger(n) && n > 0 ? n : null
  } catch { return null }
}

/**
 * Connection options — the SINGLE source of truth, applied identically to every
 * namespace so behaviour can never depend on which family connected first.
 *
 * These are the Claude-family values, which were the more conservative pair
 * (20 attempts, 30s cap) and the ones the reconnect→'stopped' UI was written
 * against. Changing them changes EVERY session type at once — which is the
 * point.
 */
export const SOCKET_OPTIONS = Object.freeze({
  transports: ['websocket', 'polling'],
  reconnection: true,
  reconnectionAttempts: testReconnectAttempts() || 20,   // bounded: a wake, a health answer or Connect reopens it (reviveSockets)
  reconnectionDelay: 1000,
  reconnectionDelayMax: 30000,  // gentle steady state (less cross-client churn)
  randomizationFactor: 0.5,     // jitter so many clients don't sync into a thundering herd
  timeout: 20000
})

// Keyed by the MANAGER OBJECT, not by a host string.
//
// socket.io does NOT keep one Manager per host for the life of the page: on a
// cache hit it reuses one, but when the requested namespace is already present
// in that Manager's `nsps` it builds a BRAND NEW Manager (index.js: `sameNamespace
// => newConnection`), and `nsps` is never pruned. So the second socket created
// for a given namespace gets a different Manager than the first.
//
// A host-string key therefore goes stale silently: the registry keeps pointing at
// the retired Manager, the new socket's manager is never wired, and the reconnect
// handlers are DEAD AGAIN — the exact bug this module was written to fix, just
// deferred until the first teardown/rebuild. Keying by the Manager itself is the
// only identity that matches reality. WeakMap so a retired Manager can be GC'd.
const wiredManagers = new WeakMap()

/**
 * Create a socket with the shared connection options - and this server's key.
 *
 * ACCESS KEYS (2026-10-18). Every socket presents THIS server's key and who
 * this device is (config/serverKeys.js), read fresh on each (re)connect so a
 * reconnect after a key change uses the new key. Done here, once, so no session
 * family can forget it.
 *
 * @param {string} serverUrl  e.g. 'http://localhost:3001'
 * @param {string} [namespace] e.g. '/unified' ('' = default namespace)
 * @param {Object} [extraOpts] per-connection extras ONLY.
 *   Must not contain reconnection/transport tuning — that lives in SOCKET_OPTIONS.
 */
// IS THE APP BEING USED? (2026-10-28) Each server is told, over its main
// connection, whether this window is visible - on connecting and whenever that
// changes (a browser event, no timer) - so GET /api/activity can say whether
// anyone is using the app before an update is started.
const presence = () => ({ visible: typeof document === 'undefined' ? true : !document.hidden })
let presenceListening = false
function listenForPresence() {
  if (presenceListening || typeof document === 'undefined') return
  presenceListening = true
  document.addEventListener('visibilitychange', () => {
    for (const { socket, namespace } of liveSockets) {
      if (!namespace && socket.connected) socket.emit('client-presence', presence())
    }
  })
}

export function createSocket(serverUrl, namespace = '', extraOpts = {}) {
  const target = namespace ? `${serverUrl}${namespace}` : serverUrl
  const presented = { key: null, refused: false }
  const socket = io(target, {
    ...SOCKET_OPTIONS,
    ...extraOpts,
    auth: (cb) => {
      const auth = socketAuthFor(serverUrl)
      presented.key = auth.token || null
      cb(auth)
    }
  })

  const entry = { socket, serverUrl, presented, namespace, held: false }
  liveSockets.add(entry)
  // Connected: no longer held (only Connect or a join the user asked for dials a
  // held socket), and the server's row hears of it (ServerContext).
  socket.on('connect', () => {
    entry.held = false
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SERVER_SOCKET_CONNECTED, { detail: { serverUrl } }))
  })
  if (!namespace) {
    listenForPresence()
    socket.on('connect', () => socket.emit('client-presence', presence()))
  }

  // A SERVER-ENDED CONNECTION IS RE-DIALLED, ON EVERY NAMESPACE (Brett,
  // 2026-10-30: "all sockets should have the same persistence").
  //
  // socket.io reconnects by itself when a connection DROPS, but deliberately
  // NOT when the server ends it ('io server disconnect') - and a server closes
  // its sockets on the way down (lib/server.js, io.close()), which is every
  // restart and every update. So after a restart the client must dial again or
  // the pipe stays dead while the server is perfectly healthy.
  //
  // THE FAILURE THIS COMES FROM (Server-A, 2026-10-30): after an update the ACP
  // sessions carried on and the CLAUDE ones went silent - typed messages never
  // left the browser, with no error, and only a page reload fixed it. The ACP
  // socket is rebuilt by its view; the Claude socket is pooled per server and
  // nothing rebuilt it. Connection behaviour belongs here, to every family at
  // once, which is what this module is for.
  //
  // This is NOT a watchdog: the disconnect event is the real signal, and the
  // delay is the same backoff socket.io would have used itself - held to the
  // same budget as SOCKET_OPTIONS, so a server that keeps refusing (a key it
  // no longer accepts) is not hammered for ever.
  let redialAttempt = 0
  let redialTimer = null
  const stopRedial = () => { if (redialTimer) { clearTimeout(redialTimer); redialTimer = null } }
  socket.__stopRedial = stopRedial
  socket.on('connect', () => { redialAttempt = 0; stopRedial(); presented.refused = false })
  // Not active after a connect_error: the server refused the handshake and
  // socket.io will not try again (presentChangedKeys does, when a key arrives).
  socket.on('connect_error', (e) => {
    if (socket.active) return
    // A server that refuses THIS PAGE (not its key): the row says so; it is
    // dialled again once its health check answers (reviveSockets), as it will
    // when the page's server is added to its list.
    if (isPageRefusal(e?.message)) {
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SERVER_SOCKET_REFUSED, { detail: { serverUrl, error: e.message } }))
      return
    }
    // MEANT FOR ANOTHER SERVER: someone else answers at this address now.
    // Not a refusal of this browser: the next health answer AS this server dials
    // it again (reviveSockets); until then it stays closed.
    if (isMeantForRefusal(e?.message)) return
    presented.refused = true
    if (/needs pairing/i.test(e?.message || '') && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(SERVER_SOCKET_REFUSED, { detail: { serverUrl } }))
  })

  socket.on('disconnect', (reason) => {
    if (reason !== 'io server disconnect') return
    // A key the server has stopped accepting: try the new one at once.
    const now = getServerKey(serverUrl)?.key || null
    if (now && now !== presented.key) { socket.connect(); return }
    if (redialAttempt >= SOCKET_OPTIONS.reconnectionAttempts) {
      logger.warn(LOG_CATEGORIES.CONNECTION, 'socket.redial_gave_up',
        'The server kept ending this connection; not dialling again until a wake, a health answer or Connect (reviveSockets)',
        { server: serverUrl, namespace: namespace || 'default', attempts: redialAttempt })
      return
    }
    const wait = Math.min(SOCKET_OPTIONS.reconnectionDelay * 2 ** redialAttempt, SOCKET_OPTIONS.reconnectionDelayMax)
    const jittered = Math.round(wait * (1 + SOCKET_OPTIONS.randomizationFactor * (Math.random() - 0.5)))
    redialAttempt += 1
    stopRedial()
    redialTimer = setTimeout(() => { redialTimer = null; if (!socket.connected) socket.connect() }, jittered)
  })

  return socket
}

/**
 * RELEASE A SOCKET FOR GOOD - the one teardown path (docs/research/020 M4).
 * Releases its shared-Manager subscription, drops its own handlers, disconnects
 * it, and forgets it here. Before, a torn-down socket stayed in liveSockets (with
 * its Manager) until the next access-key change, so every rebuilt connection
 * leaked the old one. Not for "Stop retries": that socket is reused on Connect.
 */
export function releaseSocket(socket) {
  if (!socket) return
  try { socket.__stopRedial?.() } catch { /* never dialled */ }
  try { socket.__unsubscribeManager?.() } catch { /* already released */ }
  try { socket.removeAllListeners?.() } catch { /* noop */ }
  try { socket.disconnect?.() } catch { /* already closed */ }
  for (const entry of liveSockets) if (entry.socket === socket) liveSockets.delete(entry)
}

/** Tests only. */
export function __liveSocketCountForTests() { return liveSockets.size }

/** Is any socket to this server connected right now (any namespace)? */
export function isServerConnected(serverUrl) {
  for (const { socket, serverUrl: url } of liveSockets) if (url === serverUrl && socket.connected) return true
  return false
}

/**
 * How long a request to a server may go unanswered while no socket to it is
 * connected (fetchFromServer): the health check, and the key check it makes.
 */
export const SERVER_ANSWER_LIMIT_MS = 5000

// Servers whose last health check answered (ServerContext: noteServerAnswer).
const answering = new Set()
const answerLostListeners = new Set()

/**
 * A 403 that says the server refuses THIS PAGE ("Refused: a page at ... may not
 * use this server"): its words, else null.
 * @param {Response} response
 */
export async function pageRefusal(response) {
  if (response.status !== 403) return null
  const error = await response.json().then(d => d?.error, () => null)
  return isPageRefusal(error) ? error : null
}

/**
 * What the health check last found: the server answered, or it did not. A
 * server that stops answering ends every wait that trusted its answer.
 * @param {string} serverUrl
 * @param {boolean} answered
 */
export function noteServerAnswer(serverUrl, answered) {
  if (answered) { answering.add(serverUrl); return }
  answering.delete(serverUrl)
  for (const fn of [...answerLostListeners]) fn(serverUrl)
}

/**
 * fetch() from a server, given up after `limitMs` only when the server is not
 * known to be there. Known to be there: a socket to it is connected - or, with
 * whileAnswering, its last health check answered. Then the link is just slow:
 * the request waits for its answer, and is given up only when that stops being
 * true (every connection drops, or a health check fails: the real signals).
 * Otherwise there is no other signal, so the limit stands.
 *
 * whileAnswering is for a request that is not itself the measure of whether
 * the server is there - the project list. The first socket to a server is
 * opened only once its list arrives, so on a first load no socket is up, and a
 * list slower than the limit was given up and the server never connected. The
 * health check (and the key check it makes) keep the limit: they ARE the measure.
 * @param {string} serverUrl
 * @param {string} resource - the URL to fetch
 * @param {number} limitMs
 * @param {RequestInit} [init] - method, headers, body (the signal is this function's)
 * @param {Object} [opts]
 * @param {boolean} [opts.whileAnswering] a health answer counts as the server being there
 * @returns {Promise<Response>} rejects with an AbortError when given up
 */
export function fetchFromServer(serverUrl, resource, limitMs, init = {}, { whileAnswering = false } = {}) {
  const controller = new AbortController()
  const there = () => isServerConnected(serverUrl) || (whileAnswering && answering.has(serverUrl))
  let watched = []
  const dropped = () => { if (!there()) controller.abort() }
  const lost = (url) => { if (url === serverUrl) dropped() }
  const limit = setTimeout(() => {
    if (!there()) { controller.abort(); return }
    watched = [...liveSockets].filter(e => e.serverUrl === serverUrl).map(e => e.socket)
    for (const socket of watched) socket.on('disconnect', dropped)
    if (whileAnswering) answerLostListeners.add(lost)
  }, limitMs)
  return fetch(resource, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(limit)
    for (const socket of watched) socket.off('disconnect', dropped)
    answerLostListeners.delete(lost)
  })
}

/**
 * Subscribe to MANAGER-level reconnection events for a server.
 *
 * The real socket.io listeners are registered ONCE per host no matter how many
 * session types are attached, and are removed when the last subscriber leaves —
 * which is what stops a torn-down socket's handlers from firing later.
 *
 * NOTE: the Manager is shared per host, so these events describe the TRANSPORT
 * to that server, not one namespace. That is inherent to socket.io's design;
 * making it explicit here is the point — previously each hook quietly assumed
 * the events were its own.
 *
 * @param {Object} socket   a socket returned by createSocket()
 * @param {string} serverUrl
 * @param {Object} handlers { onAttempt(n), onError(err), onReconnect(n), onFailed() }
 * @returns {Function} unsubscribe — ALWAYS call this on teardown.
 */
export function subscribeToManager(socket, serverUrl, handlers) {
  // A missing manager (test double, non-standard wrapper) must never throw here:
  // this is called mid-way through handler wiring, and a throw would abort the
  // registration of everything after it.
  const manager = (socket && socket.io && typeof socket.io.on === 'function') ? socket.io : null
  if (!manager) return () => {}

  let entry = wiredManagers.get(manager)

  if (!entry) {
    const subs = new Set()
    const fanOut = (name) => (...args) => {
      for (const h of subs) {
        try { h?.[name]?.(...args) } catch { /* one bad subscriber must not break the rest */ }
      }
    }
    const listeners = {
      reconnect_attempt: fanOut('onAttempt'),
      reconnect_error: fanOut('onError'),
      reconnect: fanOut('onReconnect'),
      reconnect_failed: fanOut('onFailed')
    }
    for (const [event, fn] of Object.entries(listeners)) manager.on(event, fn)
    entry = { manager, subs, listeners }
    wiredManagers.set(manager, entry)
  }

  entry.subs.add(handlers)

  // Idempotent: calling unsubscribe twice must not re-run the teardown. Without
  // this flag a second call re-enters the size===0 branch and could evict an
  // entry a NEWER socket had since created for the same manager, which would let
  // the next subscribe attach a second full set of listeners (every handler then
  // firing twice per event).
  let released = false
  return function unsubscribe() {
    if (released) return
    released = true
    entry.subs.delete(handlers)
    if (entry.subs.size === 0) {
      for (const [event, fn] of Object.entries(entry.listeners)) {
        try { entry.manager.off?.(event, fn) } catch { /* manager already gone */ }
      }
      wiredManagers.delete(entry.manager)
    }
  }
}

export default { SOCKET_OPTIONS, createSocket, subscribeToManager, releaseSocket, isServerConnected, fetchFromServer, reviveSockets, holdSockets, noteServerAnswer }
