// frontend/src/services/needsPairing.js
//
// WHEN THE "NEEDS PAIRING" PAGE REPLACES THE APP (TODO 023, 5.5;
// docs/HOW-ACCESS-WORKS.md): this page's own server refuses this browser (only a
// LOCKED server can). Whatever other servers take it: a page its own server
// refuses is never shown as usable (a server installed again at
// localhost, the browser still paired with other servers, opened on the app).
// Other servers that refuse it are rows in the rail (5.7).

/**
 * @param {string} ownUrl                 this page's own server (config/api.js getApiBase)
 * @param {Object<string, object>} serverStatus  ServerContext's status per server address
 */
export function showsNeedsPairingPage(ownUrl, serverStatus = {}) {
  return serverStatus[ownUrl]?.status === 'needs-key'
}
