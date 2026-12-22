// Service Worker for Clarity
// Caches app shell for offline access and faster loading

// VERSION is replaced by the build process
const VERSION = '__VERSION__'
const CACHE_NAME = `clarity-${VERSION}`

// The server serves the app at its own root.
const URLS_TO_CACHE = [
  '/',
  '/index.html'
]

// A NEW WORKER TAKES OVER AT ONCE (Brett via the admin agent, 2026-10-31: a hard
// reload did not reliably give the latest app after a server update). Without
// skipWaiting the new worker installed and then WAITED until every tab for the
// address was closed; the old one kept serving the old copy, and Ctrl+Shift+R
// bypassed it for one load only. Now it activates as soon as it is installed,
// and claims every open tab (activate, below). The page reloads itself once
// when that happens before you have touched it (src/services/serviceWorker.js).
self.addEventListener('install', event => {
  console.log('Service Worker installing...')
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(URLS_TO_CACHE))
      .then(() => self.skipWaiting())
  )
})

// Fetch event
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)

  // CRITICAL: Skip ALL cross-origin requests (API calls to server)
  // Let browser handle these directly - don't intercept or cache
  if (url.origin !== self.location.origin) {
    return  // Don't intercept cross-origin requests
  }

  // THE SERVER'S OWN PATHS: when a Clarity server serves the app, its
  // API, socket and health live on this same origin. Never intercepted.
  if (/^\/(api|socket\.io|unified|health)(\/|$)/.test(url.pathname)) {
    return
  }

  // A PAGE IS NEVER SERVED FROM THE CACHE: after an update the next load must
  // be the new app, and with the server not running a cached copy only spun on
  // "Loading" (its scripts cannot load). The browser's own "can't reach this
  // page" says what is wrong.
  if (event.request.mode === 'navigate') {
    return
  }

  // Skip Vite dev server resources - let browser handle directly
  if (
    url.pathname.startsWith('/@vite/') ||
    url.pathname.startsWith('/@react-refresh') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.includes('?import') ||
    url.searchParams.has('t')  // Vite timestamp parameter for HMR
  ) {
    return  // Don't intercept, let browser handle directly
  }

  // Only cache same-origin requests (the app's own files)
  event.respondWith(
    caches.match(event.request)
      .then(response => {
        if (response) {
          // Return cached version
          return response
        }
        // Not in cache, fetch from network with error handling
        return fetch(event.request)
          .catch(error => {
            console.error('SW fetch failed for:', event.request.url, error)
            // Return graceful fallback for failed fetches (app shell only)
            return new Response('Offline - resource not available', {
              status: 503,
              statusText: 'Service Unavailable'
            })
          })
      })
  )
})

// Activate: drop every older version's cache, then take over the open tabs.
// Only Clarity's own (clarity-*): the Kokoro voice keeps its model in a cache
// of its own (transformers-cache), and an update must not throw it away.
self.addEventListener('activate', event => {
  console.log('Service Worker activating...')
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          if (cacheName.startsWith('clarity-') && cacheName !== CACHE_NAME) {
            console.log('Deleting old cache:', cacheName)
            return caches.delete(cacheName)
          }
        })
      )
    }).then(() => self.clients.claim())
  )
})