// frontend/src/components/pairing/AskToPair.jsx
//
// "ASK TO PAIR" (TODO 023, 5.5, 7.5): this browser asks a locked server, and a
// paired device approves it in its approve dialog (5.6). On the "needs
// pairing" page, the rail's "Pair this browser" dialog, and a link page whose
// link did not work.
//
//   Ask to pair      focus moves to "Your code" (read-only: "48 17 93" - each
//                    pair 10 to 99, so it is read as numbers), with how long it
//                    lasts; "Cancel request" follows
//   approved         the key arrives on the /pair-request socket; the caller's
//                    onPaired is the one signal ("Paired with HOME-SERVER.", or focus
//                    back on the rail row)
//   paired           this browser paired another way (a link in another tab):
//                    the same onPaired, with the key that tab kept
//   denied, expired  focus moves to "Ask to pair", whose description says so
//   rate-limited, can't reach   said, and focus stays
//   Cancel request   withdrawn; focus back on "Ask to pair"
//
// Leaving (the page or dialog closing) while a request waits withdraws it.

import { useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { Button, Field, Input, Text, tokens, useId } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { getDevice } from '../../config/serverKeys.js'
import { keepPairedKey } from '../../services/pairing.js'
import { askToPair } from '../../services/serverKeysApi.js'
import { addPairedServers } from '../../services/fleet.js'
import { REQUEST_DENIED, REQUEST_EXPIRED, codeDescription, rateLimitedText, cannotReachText } from '../../services/pairRequests.js'

/**
 * @param {object} props
 * @param {string} props.url          the server asked
 * @param {string} props.serverName
 * @param {(paired: { server: string, name: string }) => void} props.onPaired
 * @param {object} [props.buttonRef]  "Ask to pair", for a page that starts focus there
 */
export function AskToPair({ url, serverName, onPaired, buttonRef }) {
  const [waiting, setWaiting] = useState(null)   // { request_id, code_spoken, expires_at }
  const [status, setStatus] = useState(null)     // the words under "Ask to pair"
  const [busy, setBusy] = useState(false)
  const [focusAsk, setFocusAsk] = useState(0)
  const ownRef = useRef(null)
  const askRef = buttonRef || ownRef
  const codeRef = useRef(null)
  const socketRef = useRef(null)
  const statusId = useId('ask-to-pair-status')

  useEffect(() => { if (waiting) codeRef.current?.focus() }, [waiting])
  useEffect(() => { if (focusAsk) askRef.current?.focus() }, [focusAsk, askRef])
  // Leaving while a request waits withdraws it.
  useEffect(() => () => {
    const s = socketRef.current
    if (s) { s.emit('pair-request-cancel'); s.close() }
  }, [])

  const stop = () => {
    socketRef.current?.close()
    socketRef.current = null
  }

  const ended = (words) => {
    stop()
    setWaiting(null)
    setStatus(words)
    setFocusAsk(n => n + 1)
  }

  const listen = (request) => {
    const socket = io(`${url}/pair-request`, { auth: { request_id: request.request_id, request_secret: request.request_secret }, forceNew: true })
    socketRef.current = socket
    socket.on('pair-request-decided', async (d) => {
      // "paired": this browser paired another way (a link in another tab) - its key is in this browser already.
      if (d?.decision === 'paired') { stop(); return onPaired({ server: url, name: serverName }) }
      if (d?.decision !== 'approved') return ended(d?.decision === 'denied' ? REQUEST_DENIED : REQUEST_EXPIRED)
      stop()
      keepPairedKey(url, d)
      await addPairedServers([url])
      onPaired({ server: url, name: serverName })
    })
    // The server no longer knows the request: it ended while this page was away.
    socket.on('connect_error', (e) => { if (/request-unknown/.test(e?.message || '')) ended(REQUEST_EXPIRED) })
  }

  const ask = async () => {
    if (busy) return
    setBusy(true)
    const { device_id, device_name } = getDevice()
    const r = await askToPair(url, { device_id, device_name })
    setBusy(false)
    if (!r.ok) {
      const words = r.reason === 'rate-limited' ? rateLimitedText(serverName, r.retry_after)
        : r.status === 0 ? cannotReachText(serverName) : `Couldn't ask ${serverName}: ${r.error}`
      setStatus(words)
      announce(words)
      return
    }
    setStatus(null)
    listen(r)
    setWaiting({ request_id: r.request_id, code_spoken: r.code_spoken, expires_at: r.expires_at })
  }

  const cancel = () => {
    socketRef.current?.emit('pair-request-cancel')
    ended(null)
  }

  if (waiting) {
    return (
      <div style={{ display: 'flex', gap: tokens.spacingHorizontalS, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Field label="Your code" hint={codeDescription(waiting.expires_at)} style={{ flexGrow: 1, minWidth: '280px' }}>
          <Input readOnly value={waiting.code_spoken} ref={codeRef} />
        </Field>
        <Button onClick={cancel}>Cancel request</Button>
      </div>
    )
  }
  return (
    <>
      <Text block style={{ marginBottom: tokens.spacingVerticalS }}>A paired device approves it.</Text>
      <Button appearance="primary" ref={askRef} onClick={ask} disabledFocusable={busy} aria-describedby={status ? statusId : undefined}>Ask to pair</Button>
      {status && <Text block id={statusId} style={{ marginTop: tokens.spacingVerticalS }}>{status}</Text>}
    </>
  )
}

export default AskToPair
