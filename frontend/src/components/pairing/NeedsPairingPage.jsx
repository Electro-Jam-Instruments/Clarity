// frontend/src/components/pairing/NeedsPairingPage.jsx
//
// "THIS SERVER NEEDS PAIRING" (TODO 023, 5.5): it replaces the whole app when
// this page's own server is locked and refuses this browser
// (services/needsPairing.js). In reading order: the heading, what it means -
// and, when this browser holds a key for another server, where it IS paired
// (Part B 5) - "Ask to pair", "Paste a pairing link", and "Check again".
//
// ON THE SERVER'S OWN COMPUTER, at localhost (services/pairing.js
// isThisComputerPage), there is no question (Brett, rc20): the first visit
// pairs this browser by itself - the same request, trust checks, record and
// notice to every page as "Use this browser" - and says "This browser is now
// paired with HOME-SERVER." A browser whose key this server removed is asked
// "This is HOME-SERVER's own computer. Use this browser?", one press pairs - on
// this load (its key refused) and after a reload too: the server remembers the
// device's key was removed and refuses the first-visit pairing (reason 'removed'). So is one
// whose person said Not now to a link on this page. Asking, pasting and
// checking again are for other devices - or for this one, when the
// server refuses to pair it by itself (its reason is said).
//
// Focus starts on the first button ("Use this browser", else "Ask to pair"),
// inside a group named by the heading, so the first thing heard is where you
// are. One signal per result: paired is said and the app loads; Check again
// says "Still needs pairing." and focus stays; a refused "Use this browser"
// says why, and focus stays.

import { useEffect, useRef, useState } from 'react'
import { Button, Text, Title1, tokens } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { serverNameAt, isThisComputerPage, pairThisBrowser } from '../../services/pairing.js'
import { whoami } from '../../services/serverKeysApi.js'
import { pairedElsewhere, refusedHere } from '../../config/serverKeys.js'
import { PastePairingLink } from './PastePairingLink.jsx'
import { AskToPair } from './AskToPair.jsx'
import { titleOf } from '../../hooks/useTabTitle.js'

/**
 * @param {object} props
 * @param {string} props.url   this page's own server
 * @param {(url: string) => Promise<void>} props.recheck   ask it again how it stands with this browser
 * @param {boolean} [props.declined]  the person said Not now to a pairing link on this page
 */
export function NeedsPairingPage({ url, recheck, declined = false }) {
  const [name, setName] = useState(null)
  const [elsewhere, setElsewhere] = useState(null)   // an address where this browser's key IS taken
  const [refused, setRefused] = useState(null)       // the server would not pair it by itself: why
  const askRef = useRef(null)
  const useBrowserRef = useRef(null)
  const local = isThisComputerPage(url) && !refused
  // True while the first visit pairs by itself. Once it has, a key refused
  // later is a removal: the question, as for any removed browser.
  const [pairing, setPairing] = useState(() => local && !declined && !refusedHere(url))
  const asked = useRef(false)

  const pairedHere = async () => {
    announce(`This browser is now paired with ${name}.`)
    await recheck(url)
  }

  useEffect(() => {
    let live = true
    serverNameAt(url).then(n => { if (live) setName(n) })
    return () => { live = false }
  }, [url])
  // Where this browser IS paired: the first other server, of those it holds a
  // key for, that takes it now - a key that is refused there too is no pairing.
  useEffect(() => {
    if (local) return undefined
    let live = true
    ;(async () => {
      for (const at of pairedElsewhere(url)) {
        if ((await whoami(at)).ok) { if (live) setElsewhere(at); return }
      }
    })()
    return () => { live = false }
  }, [url, local])
  // The first visit on the server's own computer: paired with no press.
  useEffect(() => {
    if (!name || !pairing || asked.current) return
    asked.current = true
    pairThisBrowser(url, name, { first: true }).then(async r => {
      if (r.ok) await pairedHere()
      // Its key was removed here (the server's own memory, never a mark in this browser): the question.
      else if (r.reason !== 'removed') { setRefused(r.error); announce(r.error) }
      setPairing(false)
    })
  }, [name, pairing])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!name || pairing) return undefined
    const before = document.title
    document.title = titleOf('Needs pairing', name)
    ;(local ? useBrowserRef : askRef).current?.focus()
    return () => { document.title = before }
  }, [name, local, pairing])

  if (!name || pairing) return null

  const checkAgain = async () => {
    const me = await whoami(url)
    await recheck(url)
    if (!me.ok) announce('Still needs pairing.')
  }

  const paired = async ({ server, name: pairedName }) => {
    announce(`Paired with ${pairedName}.`)
    await recheck(server)
  }

  const useThisBrowser = async () => {
    const r = await pairThisBrowser(url, name)
    if (!r.ok) { announce(r.error); return }
    await pairedHere()
  }

  if (local) {
    return (
      <main style={{ padding: tokens.spacingHorizontalXXL, maxWidth: '720px', margin: '0 auto' }}>
        <div role="group" aria-labelledby="needs-pairing-heading">
          <Title1 as="h1" id="needs-pairing-heading" block>{`This is ${name}'s own computer. Use this browser?`}</Title1>
          <Button appearance="primary" ref={useBrowserRef} onClick={useThisBrowser} style={{ marginTop: tokens.spacingVerticalL }}>Use this browser</Button>
        </div>
      </main>
    )
  }

  const h2 = { margin: `${tokens.spacingVerticalXL} 0 ${tokens.spacingVerticalS} 0`, fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold }
  return (
    <main style={{ padding: tokens.spacingHorizontalXXL, maxWidth: '720px', margin: '0 auto' }}>
      <div role="group" aria-labelledby="needs-pairing-heading">
        <Title1 as="h1" id="needs-pairing-heading" block>This server needs pairing</Title1>
        <Text block style={{ marginTop: tokens.spacingVerticalL }}>{`${name} is locked. Only paired devices can use it.`}</Text>
        {elsewhere && <Text block style={{ marginTop: tokens.spacingVerticalS }}>{`This browser is paired with your group at ${elsewhere}.`}</Text>}
        <section aria-labelledby="needs-pairing-ask">
          <h2 id="needs-pairing-ask" style={h2}>Ask to pair</h2>
          <AskToPair url={url} serverName={name} onPaired={paired} buttonRef={askRef} />
        </section>
        <section aria-labelledby="needs-pairing-paste">
          <h2 id="needs-pairing-paste" style={h2}>Paste a pairing link</h2>
          <PastePairingLink onPaired={paired} />
        </section>
        <Button onClick={checkAgain} style={{ marginTop: tokens.spacingVerticalXL }}>Check again</Button>
      </div>
    </main>
  )
}

export default NeedsPairingPage
