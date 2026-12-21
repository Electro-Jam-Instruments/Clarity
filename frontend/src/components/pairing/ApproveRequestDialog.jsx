// frontend/src/components/pairing/ApproveRequestDialog.jsx
//
// THE APPROVE DIALOG (TODO 023, 5.6, D11). When a device asks to pair with a
// locked server, every paired page opens this modal dialog AT ONCE - even mid-
// typing (the text typed stays in its box). Focus moves into it: that is the
// call to action, with no separate announcement and no shortcut. Entering it,
// a screen reader reads the title, then the text (the surface's description),
// then the button focus is on.
//
//   title        "Pairing request 1 of 2, for HOME-SERVER"
//   description  "Pixel 8, from 192.168.1.20, wants to pair. Code 48 17 93. ..."
//   Deny, Approve   Escape also denies
//
// FOCUS STARTS ON DENY (Brett, 2026-12-20: "yes, deny"), never on the text and
// never on Approve. It was on the text (rc16 item 2), so that a Space or Enter
// the person was typing could decide nothing; Brett chose the button, with the
// title and text read as the dialog opens. A stray key can deny - the request
// is asked again - but can never approve. Tab reaches Approve.
//
// After Deny or Approve: the next request waiting, with focus on ITS Deny (the
// dialog is drawn afresh, so its new title and text are read); or the dialog
// closes, focus returns to where it was, and one sentence: "Approved Pixel 8."
// Decided elsewhere, expired or withdrawn while shown: the text says so, and
// focus moves to Close, described by that text. A request this page's own
// device made is never shown here. The servers give an approved
// device's record to every member themselves.
//
// A SERVER ASKING TO JOIN (7.6) is the same dialog: "Join request 1 of 1, for
// HOME-SERVER", "A server named LAPTOP, from 192.168.1.21, wants to join. ..." Approved,
// the joined server and its browser's record reach the other members the same way.
//
// AN UNLOCKED SERVER ASKING TO LINK (issue #64) is the same dialog too: "Link
// request 1 of 1, for HOME-SERVER", "A server named LAPTOP, from 192.168.1.21,
// wants to link with this server. ..." Any page of an unlocked server decides it.

import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions, Button, Text, useId } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { approvePairRequest, denyPairRequest } from '../../services/serverKeysApi.js'
import { nextQueue, requestTitle, requestText } from '../../services/pairRequests.js'
import { getDevice } from '../../config/serverKeys.js'
import { firstOfJoin } from '../../services/recordCopy.js'
import { SET_WORDS } from '@shared/config/setWords.js'

/**
 * @param {object} props
 * @param {(url: string) => string} props.nameOf   a server's name
 * @param {(open: boolean) => void} [props.onOpenChange]  the app's own Escape stands aside while open
 */
export function ApproveRequestDialog({ nameOf, onOpenChange }) {
  const [queue, setQueue] = useState([])
  const [done, setDone] = useState(0)          // decided while this dialog stayed open: "2 of 2"
  const [busy, setBusy] = useState(false)
  const returnTo = useRef(null)
  const deciding = useRef(null)               // the request this page is deciding: its own decision is not "elsewhere"
  const denyRef = useRef(null)
  const closeRef = useRef(null)
  const nameRef = useRef(nameOf)
  nameRef.current = nameOf
  const textId = useId('approve-request-text')
  const current = queue[0] || null
  const open = !!current

  useEffect(() => {
    const onEvent = (e) => {
      const { serverUrl, event, data } = e.detail || {}
      if (!serverUrl || !data?.request_id) return
      if (event === 'pair-request' && !returnTo.current) returnTo.current = document.activeElement
      if (event === 'pair-request-decided' && deciding.current === `${serverUrl} ${data.request_id}`) return
      // A server's join approved elsewhere: the dialog says it, and it is that join's one sentence on this page.
      if (event === 'pair-request-decided' && data.decision === 'approved' && data.server_id && data.kind !== 'link') firstOfJoin(data.server_id)
      setQueue(q => nextQueue(q, serverUrl, event, data, getDevice().device_id, nameRef.current(serverUrl)))
    }
    window.addEventListener('clarity-pair-request', onEvent)
    return () => window.removeEventListener('clarity-pair-request', onEvent)
  }, [])

  useEffect(() => { onOpenChange?.(open) }, [open, onOpenChange])
  useEffect(() => {
    if (!current) return
    ;(current.ended ? closeRef : denyRef).current?.focus()
  }, [current?.request_id, current?.ended])   // eslint-disable-line react-hooks/exhaustive-deps

  // The one shown is done: show the next, or close and give focus back.
  const advance = (said) => {
    if (queue.length > 1) {
      setDone(d => d + 1)
      setQueue(q => q.slice(1))
      return
    }
    setQueue([])
    setDone(0)
    const back = returnTo.current
    returnTo.current = null
    requestAnimationFrame(() => {
      if (back && back.isConnected) back.focus()
      if (said) announce(said)
    })
  }

  const decide = async (approve) => {
    if (!current || current.ended || busy) return
    const r = current
    setBusy(true)
    deciding.current = `${r.serverUrl} ${r.request_id}`
    const res = await (approve ? approvePairRequest : denyPairRequest)(r.serverUrl, r.request_id)
    deciding.current = null
    setBusy(false)
    if (!res.ok) {
      const ended = res.status === 410 ? 'This request expired.' : `Couldn't ${approve ? 'approve' : 'deny'} it: ${res.error}`
      setQueue(q => q.map((x, i) => (i === 0 ? { ...x, ended } : x)))
      return
    }
    // The servers give an approved device's record to every member themselves. A server approved
    // here: "LAPTOP joined the group. You approved it on WORKSTATION." - that join's one sentence on this page.
    if (approve && r.kind === 'server') { firstOfJoin(r.server_id); advance(SET_WORDS.youApprovedJoin(r.name, nameOf(r.serverUrl))); return }
    advance(`${approve ? 'Approved' : 'Denied'} ${r.name}.`)
  }

  if (!current) return null
  return (
    <Dialog modalType="modal" open onOpenChange={(e, d) => {
      if (d.open || d.type !== 'escapeKeyDown') return
      if (current.ended) advance(null); else decide(false)
    }}>
      <DialogSurface key={`${current.serverUrl} ${current.request_id}`} aria-describedby={textId}>
        <DialogBody>
          <DialogTitle>{requestTitle(done + 1, done + queue.length, nameOf(current.serverUrl), current.kind)}</DialogTitle>
          <DialogContent>
            <Text block id={textId}>{current.ended || requestText(current)}</Text>
          </DialogContent>
          <DialogActions>
            {current.ended
              ? <Button ref={closeRef} onClick={() => advance(null)} aria-describedby={textId}>Close</Button>
              : (
                <>
                  <Button ref={denyRef} onClick={() => decide(false)} disabledFocusable={busy}>Deny</Button>
                  <Button appearance="primary" onClick={() => decide(true)} disabledFocusable={busy}>Approve</Button>
                </>
              )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

export default ApproveRequestDialog
