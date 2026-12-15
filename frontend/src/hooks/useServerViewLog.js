// frontend/src/hooks/useServerViewLog.js
//
// THE PAGE'S SERVER VIEW IN ITS SERVER'S LOG (services/serverView.js):
// one "[CLIENT] server-list {...}" line per change, after the render that made
// it, to this page's own server - and one "[CLIENT] server-view {...}" line to a
// server that asks its pages for their view (its 'report-view', relayed by the
// socket pool as 'clarity-report-view').

import { useEffect, useRef } from 'react'
import { describeServerView, viewChanges } from '../services/serverView.js'
import { postClientLog } from '../utils/speechTrace.js'

export const REPORT_VIEW = 'clarity-report-view'

export function useServerViewLog({ servers, serverStatus, socketStatuses, app_version }) {
  const viewRef = useRef(null)
  useEffect(() => {
    const view = describeServerView({ servers, serverStatus, socketStatuses, app_version })
    for (const change of viewChanges(viewRef.current || { servers: [] }, view)) postClientLog('server-list', { at: view.at, page: view.page, ...change })
    viewRef.current = view
  }, [servers, serverStatus, socketStatuses, app_version])

  useEffect(() => {
    const onAsked = (e) => {
      const to = e.detail?.serverUrl
      const view = viewRef.current
      // One line per server: a server's log line holds 2000 characters.
      if (to && view) for (const s of view.servers) postClientLog('server-view', { at: view.at, page: view.page, app_version: view.app_version, ...s }, { to })
    }
    window.addEventListener(REPORT_VIEW, onAsked)
    return () => window.removeEventListener(REPORT_VIEW, onAsked)
  }, [])
}
