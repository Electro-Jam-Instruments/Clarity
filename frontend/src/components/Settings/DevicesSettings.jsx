// frontend/src/components/Settings/DevicesSettings.jsx
//
// SETTINGS > DEVICES, FOR A LOCKED SERVER (TODO 023, 5.2). Four sections:
//   This device                  its name, which servers show and announce
//   Pair a new device            a one-time link (10 minutes) in a dialog: Copy
//                                link, Done. "Copy link" only (D14)
//   Paste a pairing link         links only, never keys (D15)
//   Paired devices and programs  one row each, Remove in its own column;
//                                "Servers" says which members hold it ("HOME-SERVER, WORKSTATION. Not yet
//                                on Laptop.")
// They are for one locked server: this page's own, else the first this browser
// is paired with (Settings picks it). A pairing or removal made here reaches the
// other members from the servers themselves (7.8).
//
// ONE SIGNAL PER RESULT: focus moves to what says it, or it is said and focus
// stays. A device paired is said by the notice every page hears
// (services/accessNotice.js), then "is also paired with" the other members. A
// removal made here is one sentence for every member, said by this page.

import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Button, Field, Input, Text, Spinner, tokens,
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions,
  MessageBar, MessageBarBody,
  TableHeader, TableHeaderCell, TableBody, TableRow
} from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { getDevice, setDeviceName } from '../../config/serverKeys.js'
import { makeLink, listDevices, whoami, removeDevice } from '../../services/serverKeysApi.js'
import { membersHolding, serversWords } from '../../services/recordCopy.js'
import { clockWords } from '../../services/pairing.js'
import { copyText } from '../../utils/copyText.js'
import { PastePairingLink } from '../pairing/PastePairingLink.jsx'
import { ScrollableTable, ActionCell, TextCell } from './ScrollableTable.jsx'

/** "2 minutes ago", "just now", "3 days ago". */
export function agoWords(iso, now = Date.now()) {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'Never'
  const min = Math.floor((now - t) / 60000)
  if (min < 1) return 'just now'
  const [n, unit] = min < 60 ? [min, 'minute'] : min < 1440 ? [Math.floor(min / 60), 'hour'] : [Math.floor(min / 1440), 'day']
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`
}

/** What the "Last used" column says: "2 minutes ago, from 192.168.1.20". */
export function lastUsedWords(record, now = Date.now()) {
  if (!record.last_used_at) return 'Never'
  return `${agoWords(record.last_used_at, now)}${record.last_address ? `, from ${record.last_address}` : ''}`
}

// Any other kind (an old key a converted server kept) is just a device, by its name.
const KIND = { browser: 'Browser', program: 'Program' }

/** Listens for what a server tells every page about who can use it (services/accessNotice.js). */
function useAccessNotice(url, events, onNotice) {
  const latest = useRef(onNotice)
  latest.current = onNotice
  useEffect(() => {
    const on = (e) => {
      const { serverUrl, event, data } = e.detail || {}
      if (serverUrl === url && events.includes(event)) latest.current(event, data || {})
    }
    window.addEventListener('clarity-access-notice', on)
    return () => window.removeEventListener('clarity-access-notice', on)
  }, [url, events.join(' ')])   // eslint-disable-line react-hooks/exhaustive-deps
}

function ThisDevice() {
  const [name, setName] = useState(() => getDevice().device_name)
  const [error, setError] = useState(null)
  const save = () => {
    if (!name.trim()) {
      setError('Type a name first.')
      announce('Type a name first.')
      return
    }
    setDeviceName(name.slice(0, 32))
    setError(null)
    announce(`This device is now called ${getDevice().device_name}.`)
  }
  return (
    <div style={{ display: 'flex', gap: tokens.spacingHorizontalS, alignItems: 'flex-end', flexWrap: 'wrap' }}>
      <Field label="This device's name" hint="Servers show this name in their lists and announcements. Up to 32 characters."
        validationState={error ? 'error' : 'none'} validationMessage={error ? { children: error, role: undefined } : undefined} style={{ minWidth: '280px' }}>
        <Input value={name} maxLength={32} onChange={(e, d) => { setName(d.value); if (error) setError(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') save() }} />
      </Field>
      <Button onClick={save}>Save name</Button>
    </div>
  )
}

function PairNewDevice({ url, serverName, buttonRef }) {
  const [open, setOpen] = useState(false)
  const [made, setMade] = useState(null)       // { link, expires_at }
  const [error, setError] = useState(null)
  const [paired, setPaired] = useState(null)   // the device's name, once it used the link
  const asked = useRef(0)
  const linkRef = useRef(null)
  const errorRef = useRef(null)

  useEffect(() => { if (made) linkRef.current?.focus() }, [made])
  useEffect(() => { if (error) errorRef.current?.focus() }, [error])
  useAccessNotice(url, ['key-paired'], (event, data) => { if (open && made) setPaired(data.key_name || 'A device') })

  const start = async () => {
    const mine = ++asked.current
    setMade(null); setError(null); setPaired(null); setOpen(true)
    // No name of its own: the device that uses it is named by its own name (H5).
    const r = await makeLink(url, { address: url })
    if (mine !== asked.current) return
    if (!r.ok) { setError(r.error); return }
    setMade({ link: r.link, expires_at: r.expires_at })
  }
  const close = () => {
    asked.current++
    setOpen(false)
    buttonRef.current?.focus()
  }
  const copy = async () => {
    try {
      await copyText(made.link)
      announce('Link copied.')
    } catch {
      announce('Could not copy. Select the link text and copy it instead.')
    }
  }

  return (
    <>
      <Button appearance="primary" ref={buttonRef} onClick={start} aria-describedby="pair-new-device-description">Pair a new device</Button>
      <Text block id="pair-new-device-description" style={{ marginTop: tokens.spacingVerticalS }}>
        Makes a link that pairs one new device. It works once, for 10 minutes.
      </Text>
      <Dialog modalType="modal" open={open} onOpenChange={(e, d) => { if (!d.open) close() }}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Pair a new device</DialogTitle>
            <DialogContent>
              {!made && !error && <Spinner label="Making a link" tabIndex={0} />}
              {error && (
                <MessageBar intent="error" ref={errorRef} tabIndex={-1}>
                  <MessageBarBody>{`Couldn't make a link: ${error}`}</MessageBarBody>
                </MessageBar>
              )}
              {made && (
                <>
                  <Field label="Pairing link" hint={paired
                    ? `Paired: ${paired}, with ${serverName}.`
                    : `Copy it and send it to the new device however you like. There, press Pair. It works once, until ${clockWords(made.expires_at)}.`}>
                    <Input readOnly value={made.link} ref={linkRef} style={{ width: '100%' }} />
                  </Field>
                  <Button onClick={copy} style={{ marginTop: tokens.spacingVerticalS }}>Copy link</Button>
                </>
              )}
            </DialogContent>
            {(made || error) && (
              <DialogActions>
                <Button appearance="primary" onClick={close}>Done</Button>
              </DialogActions>
            )}
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  )
}

function PasteSection() {
  const [done, setDone] = useState(null)
  const doneRef = useRef(null)
  useEffect(() => { if (done) doneRef.current?.focus() }, [done])
  return (
    <>
      <PastePairingLink onPaired={({ name }) => setDone(`Paired with ${name}.`)} />
      {done && <Text block ref={doneRef} tabIndex={-1} style={{ marginTop: tokens.spacingVerticalS }}>{done}</Text>}
    </>
  )
}

function PairedDevices({ url, serverName, pairButtonRef }) {
  const [rows, setRows] = useState(null)
  const [me, setMe] = useState(null)
  const [members, setMembers] = useState([])      // [{ name, active: Set | null }]: which records each member holds
  const [confirm, setConfirm] = useState(null)   // the row whose Remove was pressed
  const removeRefs = useRef({})
  const cancelRef = useRef(null)
  const focusAfter = useRef(null)                // a key_id, or 'pair'
  // Focus starts on Cancel: removing is the step that cannot be taken back.
  useEffect(() => { if (confirm) cancelRef.current?.focus() }, [confirm])

  const load = useCallback(async () => {
    const [list, who, held] = await Promise.all([listDevices(url), whoami(url), membersHolding(url)])
    if (who.ok) setMe(who.key_id)
    if (!list.ok) return false
    setMembers(held)
    setRows(list.keys)
    return true
  }, [url])
  useEffect(() => { load() }, [load])
  // Every change to who is paired, as this server tells it - a join too: this
  // server's own records are replaced by the set's (join-decided), and a server
  // that joins brings the browser that asked (server-joined). No reload.
  useAccessNotice(url, ['key-paired', 'key-removed', 'key-merged', 'member-removed', 'set-changed', 'set-waiting', 'set-rejoined', 'set-split', 'join-decided', 'server-joined'], () => { load() })

  useEffect(() => {
    const target = focusAfter.current
    if (!target || !rows) return
    focusAfter.current = null
    ;(target === 'pair' ? pairButtonRef.current : removeRefs.current[target])?.focus()
  }, [rows, pairButtonRef])

  const remove = async () => {
    const row = confirm
    setConfirm(null)
    const next = rows[rows.indexOf(row) + 1] || null
    // Removed here; the servers remove it on every member. This server's own
    // notice ("Pixel 8 removed from HOME-SERVER.") is the one sentence.
    const r = await removeDevice(url, row.key_id)
    if (!r.ok) {
      announce(r.error)
      removeRefs.current[row.key_id]?.focus()
      return
    }
    focusAfter.current = next ? next.key_id : 'pair'
    if (!(await load())) {
      focusAfter.current = null
      pairButtonRef.current?.focus()
    }
  }
  const cancel = () => {
    const row = confirm
    setConfirm(null)
    if (row) removeRefs.current[row.key_id]?.focus()
  }

  if (!rows) return <Text>Loading the paired devices</Text>
  return (
    <>
      <ScrollableTable label="Paired devices and programs" minWidth={800}>
        <TableHeader>
          <TableRow>
            <TableHeaderCell>Name</TableHeaderCell>
            <TableHeaderCell>Kind</TableHeaderCell>
            <TableHeaderCell>Last used</TableHeaderCell>
            <TableHeaderCell>Servers</TableHeaderCell>
            <TableHeaderCell>Remove</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(r => (
            <TableRow key={r.key_id}>
              <TextCell id={`device-name-${r.key_id}`}>{`${r.key_name}${r.key_id === me ? ' (this browser)' : ''}`}</TextCell>
              <TextCell>{KIND[r.key_kind] || 'Device'}</TextCell>
              <TextCell>{lastUsedWords(r)}</TextCell>
              <TextCell>{serversWords(r.key_id, serverName, members)}</TextCell>
              <ActionCell>
                <Button ref={(el) => { removeRefs.current[r.key_id] = el }} aria-describedby={`device-name-${r.key_id}`} onClick={() => setConfirm(r)}>Remove</Button>
              </ActionCell>
            </TableRow>
          ))}
        </TableBody>
      </ScrollableTable>
      <Dialog modalType="modal" open={!!confirm} onOpenChange={(e, d) => { if (!d.open) cancel() }}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{confirm ? `Remove ${confirm.key_name}?` : ''}</DialogTitle>
            <DialogContent>
              {confirm && `${confirm.key_name} stops working on every member. A member that is offline now stops it when it is back.${confirm.key_id === me ? " This is the browser you're using." : ''}`}
            </DialogContent>
            <DialogActions>
              <Button ref={cancelRef} onClick={cancel}>Cancel</Button>
              <Button appearance="primary" onClick={remove}>Remove</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  )
}

/**
 * @param {object} props
 * @param {{ url: string, name: string }} props.server  the locked server these sections are for
 * @param {Function} props.Section  Settings' section layout (SettingsUI)
 */
export function DevicesSettings({ server, Section }) {
  const pairButtonRef = useRef(null)
  return (
    <>
      <Section id="this-device" title="This device"><ThisDevice /></Section>
      <Section id="pair-new-device" title="Pair a new device">
        <PairNewDevice url={server.url} serverName={server.name} buttonRef={pairButtonRef} />
      </Section>
      <Section id="paste-pairing-link" title="Paste a pairing link"><PasteSection /></Section>
      <Section id="paired-devices" title="Paired devices and programs">
        <PairedDevices url={server.url} serverName={server.name} pairButtonRef={pairButtonRef} />
      </Section>
    </>
  )
}

export default DevicesSettings
