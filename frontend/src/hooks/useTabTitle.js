// THE TAB'S TITLE (Brett, 2026-12-05). One place sets document.title: which
// session and server this tab is on, most specific first, so a screen reader
// switching tabs hears the difference first.
//   a session on screen:  "recipe-book - home-server - Clarity"
//   no session on screen: "<this page's server> - Clarity"
//   nothing known yet:    "Clarity"
// Names are the rail's own (utils/railItems.js rows), so the tab and the rail
// never disagree. Never announced: the title is read when the user asks for it.
import { useEffect } from 'react'

const SESSION_ROWS = new Set(['cli-session', 'copilot-session'])

/** "a - b - Clarity", skipping what is not known. */
export const titleOf = (...names) => [...names.filter(Boolean), 'Clarity'].join(' - ')

/**
 * @param {object[]} items - the rail's rows (buildRailItems)
 * @param {string|null} sessionId - the session on screen, or null
 * @param {string} pageUrl - the server this page is opened at
 */
export function tabTitle(items, sessionId, pageUrl) {
  const session = sessionId && items.find(i => i.id === sessionId && SESSION_ROWS.has(i.type))
  const serverUrl = session ? session.server_url : pageUrl
  const server = items.find(i => i.type === 'server-header' && i.serverUrl === serverUrl)
  return titleOf(session?.label, server?.label)
}

export function useTabTitle(items, sessionId, pageUrl) {
  const title = tabTitle(items, sessionId, pageUrl)
  useEffect(() => { document.title = title }, [title])
}
