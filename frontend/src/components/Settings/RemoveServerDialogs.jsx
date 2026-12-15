// frontend/src/components/Settings/RemoveServerDialogs.jsx
//
// REMOVING A SERVER, AND THE ROWS THAT NEED TO REJOIN (identity step 2;
// the design's "The dialog", "Rejoining" and "Leaving"). Every sentence comes
// from shared/config/setWords.js.
//
//   RemoveMemberDialog  Remove on a member: it names the server and says a fresh
//                       set will be started; "lost or stolen"; each device that
//                       belongs to it, ticked (a ticked one stops on every
//                       server; one another server also holds is named); the
//                       servers it let in, to the end of the chain, ticked when
//                       "lost or stolen" is; this device staying; sessions.
//                       Pressed: the progress, server by server, as the server
//                       tells it (set-progress), and "Finish without the others" -
//                       shown and said AT ONCE, from the dialog's own region (the
//                       page-wide one is not heard while it is open; rc16 item 8).
//                       Done: it closes, and the one sentence of what came of it
//                       is the server's notice, said after it has closed.
//                       Settings > Servers and the rail's server menu both open it.
//   ForgetDialog        Remove on a "needs to rejoin" row: it is not asked back;
//                       its devices, ticked.
//   LeaveDialog         "Leave this set", on this page's own server.
// Focus opens on Cancel; Escape cancels. Nothing here reloads anything: the
// lists update by the server's events.

import { useEffect, useRef, useState } from 'react'
import {
  Button, Checkbox, Spinner, Text, tokens,
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions
} from '@fluentui/react-components'
import { SET_WORDS, setListWords } from '@shared/config/setWords.js'
import { announce } from '../../services/liveRegion'
import { removeServer, finishRemoval } from '../../services/fleet.js'
import { useDialogAnnounce } from '../dialogs/useDialogAnnounce.jsx'

const gap = { marginTop: tokens.spacingVerticalS }
const listStyle = { margin: 0, paddingLeft: tokens.spacingHorizontalXL }

/** A device's line in the dialog (wording 5), and who else holds it (6). */
export function deviceLine(d, gone) {
  if (d.how === 'joined-with') return SET_WORDS.deviceJoinedWith(gone)
  if (d.how === 'paired-from') return SET_WORDS.devicePairedFrom(d.key_name, d.from_name || 'another device')
  return SET_WORDS.devicePairedOn(d.key_name, gone)
}

/** Ticked device checkboxes, one per device. */
function DeviceList({ devices, ticked, setTicked, gone }) {
  const toggle = (id, on) => setTicked(prev => { const n = new Set(prev); if (on) n.add(id); else n.delete(id); return n })
  return (
    <ul style={listStyle} aria-label={SET_WORDS.devicesLabel(gone)}>
      {devices.map(d => (
        <li key={d.key_id}>
          <Checkbox checked={ticked.has(d.key_id)} onChange={(e, data) => toggle(d.key_id, !!data.checked)} label={deviceLine(d, gone)} />
          {(d.also_held_by || []).map(o => <Text block key={o} style={{ paddingLeft: tokens.spacingHorizontalXXL }}>{SET_WORDS.alsoHeldBy(o)}</Text>)}
        </li>
      ))}
    </ul>
  )
}

/**
 * Remove on a member. `preview` is GET /api/fleet/servers/:id/removal;
 * `onPreview` reads it again (wording 27); `progress` is the last set-progress
 * events from this page's server, oldest first.
 */
/** set-progress from this page's servers, as they tell it, from the moment the dialog opens. */
function useRemovalProgress() {
  const [progress, setProgress] = useState([])
  useEffect(() => {
    const on = (e) => { const { event, data } = e.detail || {}; if (event === 'set-progress') setProgress(prev => [...prev.slice(-40), data || {}]) }
    window.addEventListener('clarity-access-notice', on)
    return () => window.removeEventListener('clarity-access-notice', on)
  }, [])
  return progress
}

export function RemoveMemberDialog({ gone, here, preview, onPreview, onClose }) {
  const progress = useRemovalProgress()
  const { region, say } = useDialogAnnounce()
  const [lost, setLost] = useState(false)
  const [ticked, setTicked] = useState(() => new Set(preview.devices.map(d => d.key_id)))
  const [also, setAlso] = useState(() => new Set())
  const [working, setWorking] = useState(false)
  const [error, setError] = useState(null)
  const cancelRef = useRef(null)
  const finishRef = useRef(null)
  useEffect(() => { if (!working) cancelRef.current?.focus() }, [working])
  // A fresh preview (the set changed while deciding): the ticks start again.
  useEffect(() => { setTicked(new Set(preview.devices.map(d => d.key_id))); setAlso(new Set()); setLost(false) }, [preview])

  const letInDevices = (ids) => preview.let_in.filter(s => ids.has(s.server_id)).flatMap(s => s.devices || [])
  const onLost = (on) => {
    setLost(on)
    // "Lost or stolen" ticks the servers it let in (Brett's decision); the person can untick.
    setAlso(on ? new Set(preview.let_in.map(s => s.server_id)) : new Set())
  }

  // The removal's own progress, as the server tells every page (set-progress).
  const mine = progress.filter(p => (p.removing || []).includes(preview.server.server_name))
  const last = mine[mine.length - 1]
  useEffect(() => {
    if (!working || !last) return
    if (last.step === 'answered') say(SET_WORDS.answered(last.server_name))
    if (last.step === 'moved') say(SET_WORDS.moved(last.server_name))
    if (last.step === 'done') onClose(true)   // its sentence is the server's notice (services/accessNotice.js): said once
    if (last.step === 'failed') {
      setWorking(false)
      if (last.reason === 'set-changed') { say(SET_WORDS.changedWhileDeciding); onPreview() } else { setError(last.error); say(`Could not remove ${gone}: ${last.error}`, { assertive: true }) }
    }
  }, [last])   // eslint-disable-line react-hooks/exhaustive-deps

  const press = async () => {
    setError(null)
    setWorking(true)
    say(SET_WORDS.removing(gone))
    finishRef.current?.focus()
    const drop = [...ticked, ...letInDevices(also).map(d => d.key_id)]
    const r = await removeServer(preview.server.server_id, { how: lost ? 'lost' : 'removed', drop, also: [...also], expect: preview.set_id })
    if (!r.ok) { setWorking(false); setError(r.error); say(`Could not remove ${gone}: ${r.error}`, { assertive: true }) }
  }
  // "Finish without the others" is there the moment Remove is pressed: focus on it then.
  useEffect(() => { if (working) finishRef.current?.focus() }, [working])

  return (
    <Dialog modalType="modal" open onOpenChange={(e, d) => { if (!d.open && !working) onClose(false) }}>
      <DialogSurface>
        {region}
        <DialogBody>
          <DialogTitle>{SET_WORDS.removeTitle(gone)}</DialogTitle>
          <DialogContent>
            <Text block>{SET_WORDS.removeFirstLine(here, gone)}</Text>
            {!working && (<>
              <Checkbox style={gap} checked={lost} onChange={(e, data) => onLost(!!data.checked)} label={SET_WORDS.lostCheckbox(gone, here)} />
              {preview.devices.length > 0 && (<>
                <Text block style={gap}>{SET_WORDS.devicesLabel(gone)}</Text>
                <DeviceList devices={preview.devices} ticked={ticked} setTicked={setTicked} gone={gone} />
                <Text block style={gap}>{SET_WORDS.lastDeviceDropped(gone)}</Text>
              </>)}
              {preview.this_device && <Text block style={gap}>{SET_WORDS.thisDeviceStays(here)}</Text>}
              {preview.let_in.length > 0 && (<>
                <Text block style={gap}>{SET_WORDS.letInLabel(gone)}</Text>
                <ul style={listStyle}>
                  {preview.let_in.map(s => (
                    <li key={s.server_id}>
                      <Checkbox checked={also.has(s.server_id)} label={SET_WORDS.letInCheckbox(s.server_name)}
                        onChange={(e, data) => setAlso(prev => { const n = new Set(prev); if (data.checked) n.add(s.server_id); else n.delete(s.server_id); return n })} />
                    </li>
                  ))}
                </ul>
              </>)}
              <Text block style={gap}>{SET_WORDS.sessionsLeave(gone)}</Text>
            </>)}
            {working && (<>
              <Text block style={gap}>{SET_WORDS.removing(gone)}</Text>
              <ul style={listStyle} aria-label="The other servers">
                {mine.filter(p => p.step === 'answered' || p.step === 'moved').map((p, i) => (
                  <li key={`${p.step}-${p.server_id}-${i}`}>{p.step === 'moved' ? SET_WORDS.moved(p.server_name) : SET_WORDS.answered(p.server_name)}</li>
                ))}
              </ul>
            </>)}
            {error && <Text block style={{ ...gap, color: tokens.colorStatusDangerForeground1 }}>{error}</Text>}
          </DialogContent>
          <DialogActions>
            {!working ? (<>
              <Button ref={cancelRef} onClick={() => onClose(false)}>Cancel</Button>
              <Button appearance="primary" onClick={press}>Remove</Button>
            </>) : (
              <Button ref={finishRef} appearance="primary" icon={<Spinner size="tiny" />} onClick={() => finishRemoval()}>{SET_WORDS.finishButton}</Button>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

/** Remove on a "needs to rejoin" row (wording 19): it will not be asked back; its ticked devices stop. */
export function ForgetDialog({ name, preview, onClose }) {
  const [ticked, setTicked] = useState(() => new Set(preview.devices.map(d => d.key_id)))
  const cancelRef = useRef(null)
  useEffect(() => { cancelRef.current?.focus() }, [])
  const press = async () => {
    const r = await removeServer(preview.server.server_id, { drop: [...ticked] })
    if (!r.ok) { announce(`Could not remove ${name}: ${r.error}`); return }
    announce(SET_WORDS.forgotten(name))
    onClose(true)
  }
  return (
    <Dialog modalType="modal" open onOpenChange={(e, d) => { if (!d.open) onClose(false) }}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{SET_WORDS.forgetTitle(name)}</DialogTitle>
          <DialogContent>
            {preview.devices.length > 0 && <DeviceList devices={preview.devices} ticked={ticked} setTicked={setTicked} gone={name} />}
          </DialogContent>
          <DialogActions>
            <Button ref={cancelRef} onClick={() => onClose(false)}>Cancel</Button>
            <Button appearance="primary" onClick={press}>{SET_WORDS.removeButton}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

/** "Leave this group?" (wording 30), on this page's own server. */
// Read as it opens: the title is its name, the three lines its description - focus stays on Cancel.
export function LeaveDialog({ here, onLeave, onClose }) {
  const cancelRef = useRef(null)
  useEffect(() => { cancelRef.current?.focus() }, [])
  return (
    <Dialog modalType="modal" open onOpenChange={(e, d) => { if (!d.open) onClose() }}>
      <DialogSurface aria-describedby="leave-group-text">
        <DialogBody>
          <DialogTitle>{SET_WORDS.leaveTitle}</DialogTitle>
          <DialogContent id="leave-group-text">
            <Text block>{SET_WORDS.leaveAlone(here)}</Text>
            <Text block style={gap}>{SET_WORDS.leaveDevicesStop(here)}</Text>
            <Text block style={gap}>{SET_WORDS.leaveThisDevice(here)}</Text>
          </DialogContent>
          <DialogActions>
            <Button ref={cancelRef} onClick={onClose}>{SET_WORDS.leaveCancel}</Button>
            <Button appearance="primary" onClick={onLeave}>{SET_WORDS.leaveConfirm}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

/** What Approve on a "needs to rejoin" row says (wording 18, 25, 24). */
export function approveWords(name, here, r) {
  if (!r.ok) return `Could not approve ${name}: ${r.error}`
  if (r.state === 'back') return SET_WORDS.backIn(name)
  if (r.state === 'marked') return SET_WORDS.approvedWhileOff(name)
  if (r.state === 'captured') return SET_WORDS.approveCaptured(name, r.made_by_name || 'another server', here)
  return `${name} did not take the approval${r.reason ? `: ${r.reason === 'tie' ? 'it cannot tell which change is right' : r.reason}` : ''}.`
}

/** Where this page's own server stands, above the table (wording 20, 24, 28; a removal's sentence as before). */
export function standingWords(here, standing) {
  if (!standing) return null
  if (standing.upgraded) return SET_WORDS.upgraded
  if (standing.mode !== 'waiting') return null
  const w = standing.waiting || {}
  if (w.why === 'removed') return `This server was removed from the group on ${w.made_by_name}. It works alone, with its own devices.`
  if (w.why === 'tie' && w.tie) return SET_WORDS.tie(w.tie[0], w.tie[1], here)
  return SET_WORDS.waitingHere(here, setListWords(w.removed || []) || 'A server', w.made_by_name || 'another server', w.approvers || [])
}
