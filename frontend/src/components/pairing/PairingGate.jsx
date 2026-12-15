// frontend/src/components/pairing/PairingGate.jsx
//
// WHAT THE PAGE SHOWS FIRST (TODO 023, 5.5): a locked server's pairing link in
// the address bar shows the link page until Pair or Not now; a browser its own
// locked server refuses sees "This server needs pairing", whatever other
// servers take it; otherwise, the app. The app mounts afresh after either page, so it
// starts as it always does (focus on the rail's first row).

import { useEffect, useMemo, useState } from 'react'
import { FluentProvider } from '@fluentui/react-components'
import { useAppearance, buildTheme } from '../../theme/appearance.js'
import { useServerContext } from '../../contexts/ServerContext'
import { getApiBase } from '../../config/api.js'
import { readLinkFromUrl } from '../../services/pairing.js'
import { showsNeedsPairingPage } from '../../services/needsPairing.js'
import { LinkPage } from './LinkPage.jsx'
import { NeedsPairingPage } from './NeedsPairingPage.jsx'

export function PairingGate({ children }) {
  const { serverStatus, checkServerHealth } = useServerContext()
  const [link, setLink] = useState(() => readLinkFromUrl())
  const [declined, setDeclined] = useState(false)   // Not now to a link: the own-computer page asks, it does not pair by itself
  // The app's own theme: these pages stand in for it, outside its provider.
  const appearance = useAppearance()
  const theme = useMemo(() => buildTheme(appearance), [appearance])

  // A link opened in a tab already showing the app changes only the fragment.
  useEffect(() => {
    const onHash = () => setLink(readLinkFromUrl())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  if (link) {
    return (
      <FluentProvider theme={theme}>
        <LinkPage pair={link} onDone={async (paired) => {
          // Asked before the app shows, so it does not open on "needs pairing".
          if (paired) await checkServerHealth(paired.server, { fresh: true })
          else setDeclined(true)
          setLink(null)
        }} />
      </FluentProvider>
    )
  }
  if (showsNeedsPairingPage(getApiBase(), serverStatus)) {
    return (
      <FluentProvider theme={theme}>
        <NeedsPairingPage url={getApiBase()} declined={declined} recheck={(url) => checkServerHealth(url, { fresh: true })} />
      </FluentProvider>
    )
  }
  return children
}

export default PairingGate
