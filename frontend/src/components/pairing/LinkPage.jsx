// frontend/src/components/pairing/LinkPage.jsx
//
// THE LINK PAGE: "Pair this browser with HOME-SERVER?" (TODO 023, 5.5). A locked
// server's pairing link opens this, and OPENING IT USES NOTHING: only Pair
// redeems the link, so a link previewed or opened in another app's own browser
// is not burned. Not now takes the code out of the address bar, unused.
//
// Focus starts on Pair, inside a group named by the heading, so the first thing
// heard is the question. One signal per result: success is said and the app
// loads; a link that did not work moves focus to the words that say so, with
// "Ask to pair" after them (AskToPair, as on the "needs pairing" page).

import { useEffect, useRef, useState } from 'react'
import { Button, Text, Title1, tokens } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { redeemPairing, clearPairingFromUrl, serverNameAt } from '../../services/pairing.js'
import { cannotReachText } from '../../services/pairRequests.js'
import { addPairedServers } from '../../services/fleet.js'
import { AskToPair } from './AskToPair.jsx'

export const LINK_FAILED = "That link didn't work. It may have been used already, or be more than 10 minutes old. Ask for a new one, or ask to pair."

/** Why a redeem failed, in the server's own words where it gave them. */
const failedWords = (result, name) => result.status === 0 ? cannotReachText(name)
  : result.reason === 'link-unknown' || !result.error ? LINK_FAILED : result.error

/**
 * @param {object} props
 * @param {{ server: string, id?: string, code: string }} props.pair  the link's one server and code
 * @param {(paired: { server: string } | null) => Promise<void>|void} props.onDone  the app takes over (null: Not now)
 */
export function LinkPage({ pair, onDone }) {
  const [name, setName] = useState(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(null)
  const pairRef = useRef(null)
  const failedRef = useRef(null)

  useEffect(() => {
    let live = true
    serverNameAt(pair.server).then(n => { if (live) setName(n) })
    return () => { live = false }
  }, [pair.server])
  useEffect(() => { if (name) pairRef.current?.focus() }, [name])
  useEffect(() => { if (failed) failedRef.current?.focus() }, [failed])

  if (!name) return null

  const doPair = async () => {
    setBusy(true)
    const [result] = await redeemPairing([pair], { serverName: name }) // spends the code: out of the address bar as it is sent
    if (!result?.ok) { setBusy(false); setFailed(failedWords(result || {}, name)); return }
    await addPairedServers([result.server])
    announce(`Paired with ${name}.`)
    await onDone({ server: result.server })
  }

  const notNow = () => { clearPairingFromUrl(); onDone(null) }

  return (
    <main style={{ padding: tokens.spacingHorizontalXXL, maxWidth: '720px', margin: '0 auto' }}>
      <div role="group" aria-labelledby="link-page-heading">
        <Title1 as="h1" id="link-page-heading" block>{`Pair this browser with ${name}?`}</Title1>
        <Text block style={{ margin: `${tokens.spacingVerticalL} 0` }}>
          This uses the link. It works once. If this isn&apos;t the browser you&apos;ll use, open the link in that browser instead.
        </Text>
        {failed && (
          <>
            <Text block ref={failedRef} tabIndex={-1} style={{ marginBottom: tokens.spacingVerticalL }}>{failed}</Text>
            <div style={{ marginBottom: tokens.spacingVerticalL }}>
              <AskToPair url={pair.server} serverName={name} onPaired={async ({ server }) => {
                announce(`Paired with ${name}.`)
                await onDone({ server })
              }} />
            </div>
          </>
        )}
        <div style={{ display: 'flex', gap: tokens.spacingHorizontalM }}>
          {!failed && <Button appearance="primary" ref={pairRef} onClick={doPair} disabledFocusable={busy}>Pair</Button>}
          <Button onClick={notNow}>Not now</Button>
        </div>
      </div>
    </main>
  )
}

export default LinkPage
