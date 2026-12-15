// frontend/src/config/api.js
// API configuration with dynamic server URL support

import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js';
// Access keys: one per server, attached to every fetch and socket aimed at that
// server (see ./serverKeys.js). Imported here, at the top of the app's config,
// so its fetch wrapper is installed before any request fires.
import './serverKeys.js';

const STORAGE_KEY = 'serverConfig'
// Port scheme: Prod=3001, Dev=3002, Test=3003
const DEFAULT_PORT = '3001'
const DEFAULT_URL = `http://localhost:${DEFAULT_PORT}`

/**
 * Get the current API base URL
 * Priority: served page > VITE_SERVER_PORT > URL ?serverPort= > localStorage > default
 *
 * 1. The server that served this page — the address the page came from
 * 2. VITE_SERVER_PORT (build-time) — for the Vite dev page of a dev/test instance
 * 3. URL query param ?serverPort=3002 — ad-hoc override from the address bar
 * 4. localStorage serverConfig — user-configured in Settings UI
 * 5. Default (3001)
 */
function getServerUrl() {
  // 1. SERVED BY A CLARITY SERVER: the page carries the
  // server's mark (lib/frontendStatic.js), so this machine's server is the one
  // that served it, at the address the page was loaded from - whatever port or
  // name. It comes first: a dev checkout builds its app with VITE_SERVER_PORT
  // set (start-servers.bat), and that page, opened at a Tailscale address or a
  // machine name, must not turn to localhost - its key and its fleet entry are
  // found by the address it is really reached at.
  if (isServedByServer()) return window.location.origin

  // 2. Build-time env var (the Vite dev page of a dev/test instance)
  const envPort = import.meta.env.VITE_SERVER_PORT
  if (envPort) {
    const port = envPort.toString().trim()
    return `http://localhost:${port}`
  }

  // 3. URL query parameter: ?serverPort=3002
  try {
    const urlParams = new URLSearchParams(window.location.search)
    const queryPort = urlParams.get('serverPort')
    if (queryPort) {
      return `http://localhost:${queryPort.trim()}`
    }
  } catch (e) {
    // URL parsing failed (e.g. SSR) — continue to next source
  }

  // 4. localStorage (user-configured in Settings UI)
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) {
      const config = JSON.parse(stored)
      if (config.serverUrl) {
        return config.serverUrl.replace(/\/+$/, '') // Remove trailing slash
      }
    }
  } catch (e) {
    logger.warn('Error reading serverConfig from localStorage', LOG_CATEGORIES.SERVER_INFRASTRUCTURE, 'server.config', {
      error: e.message
    });
  }

  // 5. Fall back to default
  return DEFAULT_URL
}

/** Was this page served by a Clarity server itself (not Vite)? */
export function isServedByServer() {
  try { return !!document.querySelector('meta[name="clarity-served-by"][content="server"]') } catch { return false }
}

// Resolved once at module load (see getServerUrl priority above)
const _apiBase = getServerUrl()

// The single accessor for the API base URL. (The old API_BASE const twin was
// removed 2026-07 — with updateApiBase gone the two were permanently equal.)
export const getApiBase = () => _apiBase

// updateApiBase removed (2026-07 convergence pass): its last importer (an unused
// import in ServerSettings-era code) was dropped in DC-2, leaving it zero-reference
// repo-wide. The server URL is resolved once at load by getServerUrl(); changing
// servers goes through the settings/reload path, not runtime mutation.

// The single global token, the ?token= URL parameter and VITE_AUTH_TOKEN were
// removed 2026-10-18: one token for every server, a key in a link, and a key
// baked into a build. Keys are now per server, in ./serverKeys.js.
