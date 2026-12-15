// frontend/src/components/pairing/PastePairingLink.jsx
//
// "PASTE A PAIRING LINK" (TODO 023, 5.2 and 5.5; D15): for a link that cannot be
// opened directly - one made for another address of the same server, say.
// LINKS ONLY: a key pasted here is not a link, and is refused. The link is
// redeemed at the address this browser uses for its server (services/pairing.js).
//
// One signal per result: an error is said and focus stays; success is the
// caller's (onPaired) - Devices moves focus to "Paired with HOME-SERVER.", the
// "needs pairing" page says it and the app loads, the rail's dialog returns
// focus to the server's row.

import { useState } from 'react'
import { Button, Field, Input, tokens } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { parsePairingText, redeemPairing, serverNameAt } from '../../services/pairing.js'
import { addPairedServers } from '../../services/fleet.js'

export const NOT_A_LINK = "That isn't a pairing link. Copy the link again from Pair a new device."
export const LINK_DID_NOT_WORK = "That link didn't work. It may have been used, or be more than 10 minutes old."

/**
 * @param {object} props
 * @param {(paired: { server: string, name: string }) => void} props.onPaired
 * @param {object} [props.inputRef]  the link box, for a page that starts focus there
 */
export function PastePairingLink({ onPaired, inputRef }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const fail = (text) => { setError(text); announce(text) }

  const pair = async () => {
    const pairs = parsePairingText(value)
    if (!pairs || !pairs.length) return fail(NOT_A_LINK)
    setBusy(true)
    const results = await redeemPairing(pairs)
    const ok = results.find(r => r.ok)
    if (!ok) { setBusy(false); return fail(LINK_DID_NOT_WORK) }
    await addPairedServers(results.filter(r => r.ok).map(r => r.server))
    const name = await serverNameAt(ok.server)
    setBusy(false)
    setError(null)
    setValue('')
    onPaired({ server: ok.server, name })
  }

  return (
    <div style={{ display: 'flex', gap: tokens.spacingHorizontalS, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <Field label="Pairing link" hint="Paste a pairing link made on a paired device. Only links work here, not keys."
        validationState={error ? 'error' : 'none'} validationMessage={error ? { children: error, role: undefined } : undefined} style={{ flexGrow: 1, minWidth: '280px' }}>
        <Input ref={inputRef} value={value} onChange={(e, d) => { setValue(d.value); if (error) setError(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !busy) pair() }} />
      </Field>
      <Button onClick={pair} disabledFocusable={busy}>Pair</Button>
    </div>
  )
}

export default PastePairingLink
