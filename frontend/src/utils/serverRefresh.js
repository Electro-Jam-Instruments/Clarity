/**
 * Which servers need their project list fetched again?
 *
 * A session row is drawn offline if EITHER the live socket says so OR the
 * project list said so when it was fetched (`server_offline`). The live status
 * recovers by itself when a server comes back. The project list is fetched once,
 * on page load — so a server that was down at load kept `server_offline: true`
 * on every one of its projects forever, and the rows stayed offline until a full
 * page refresh, even though the server was plainly back.
 *
 * The fix is to fetch that server's list again at the moment it comes back. This
 * decides which servers that applies to.
 *
 * ONLY ON THE TRANSITION TO CONNECTED, and only for a server whose list is stale.
 * Not "whenever connected and stale": if the re-fetch itself fails, the list
 * stays stale while the socket stays connected, and that rule would re-fetch on
 * every render. Not "every transition": a server that was fine at load connects
 * once just after the load fetch, and fetching its list twice is waste.
 *
 * @param {Object<string, {status?: string}>} previous  serverUrl -> last seen live status
 * @param {Object<string, {status?: string}>} current   serverUrl -> live status now
 * @param {Array<{server_url?: string, server_offline?: boolean, from_cache?: boolean}>} projects
 * @returns {string[]} server URLs to re-fetch
 */
export function serversNeedingRefetch(previous, current, projects) {
  const urls = []
  for (const [url, now] of Object.entries(current || {})) {
    if (now?.status !== 'connected') continue
    if (previous?.[url]?.status === 'connected') continue   // already was — not a return

    const own = (projects || []).filter(p => p.server_url === url)
    const stale =
      own.length === 0 ||                                   // nothing listed: it was down at load
      own.some(p => p.server_offline === true || p.from_cache === true)
    if (stale) urls.push(url)
  }
  return urls
}

/**
 * The servers a project can be made on: in use and connected. While its list is
 * asked for again a connected server's status says "connecting" for a moment;
 * its socket (isConnected) says that it is there all the same.
 */
export function serversForNewProject(servers, serverStatus, isConnected) {
  return (servers || [])
    .filter(srv => srv.enabled !== false)
    .filter(srv => { const st = serverStatus[srv.url]?.status; return st === 'connected' || (st === 'connecting' && isConnected(srv.url)) })
    .map(srv => ({ url: srv.url, name: serverStatus[srv.url]?.server_name || srv.name || srv.url }))
}
