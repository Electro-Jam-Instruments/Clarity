// frontend/src/components/Settings/JoinServer.jsx
//
// SETTINGS > SERVERS, ON A LOCKED SERVER (TODO 023, 5.3): "Join a server" and
// "Make a join link". This page's own server is the one that joins - one way:
// its paired devices are replaced by the other set's, as the dialog warns.
//
// Join a server (a modal dialog)
//   Opens once the warning is known ("Joining replaces this server's paired
//   devices ..."): the dialog is described by it, so it is read with the title
//   as the dialog opens. It used to arrive after focus was in the field, where
//   nothing read it.
//   Field "Server name, or a join link"; Enter joins. A field's error is its
//   description, read as focus lands on it; when focus is already on it (Enter),
//   it is said instead, assertively, from a region INSIDE the dialog
//   (components/dialogs/useDialogAnnounce.jsx: the page-wide one is not heard
//   while a modal is open). Said once either way, never an alert as well. A
//   failure hides the warning until the field is edited, so only why is said.
//   "home-server:3008" or "http://..." typed is an address, asked at once.
//   Asked: focus moves to the read-only "Join code" - the code the OTHER server
//          made, which its paired devices see - and how long it lasts.
//   Approved (collected from this server - services/joins.js collectJoin - on
//          join-decided, or at once for a join link): focus moves to "Joined
//          HOME-SERVER. The members are ..., and this browser is paired with them."
//   Denied, expired, already a member, a link that did not work: the Field's
//          error, focus on the Field.
//   Not found: a second Field "HOME-SERVER's address", focus there.
//   Only this computer: "To join HOME-SERVER, this server must let other devices
//          reach it." with "Let other devices reach this server"; after it,
//          focus returns to Join (the server's notice says the change).
//   Escape: a waiting request is withdrawn; focus back on "Join a server".
// Make a join link (a modal dialog): the read-only "Join link", focused; Copy
// link ("Link copied."); Done. When it is used, every page hears "Laptop
// joined HOME-SERVER." (services/accessNotice.js).

import { useState, useEffect, useRef } from 'react'
import {
  Button, Field, Input, Text, Spinner, tokens,
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions,
  MessageBar, MessageBarBody
} from '@fluentui/react-components'
import { useDialogAnnounce } from '../dialogs/useDialogAnnounce.jsx'
import { joinServer, cancelJoin, makeJoinLink, listDevices, whoami, setListen, getKeyRecords } from '../../services/serverKeysApi.js'
import {
  askedText, needsNetworkText, refusalText, replaceWarning, joinLinkHint, holdJoinPickup, collectJoin, typedJoin, JOIN_RESULT
} from '../../services/joins.js'
import { copyText } from '../../utils/copyText.js'

/**
 * This page's join result, collected from its own server (services/joins.js).
 * `onResult` returns true when it showed it - the open dialog - and it is then
 * not said as well. Opening Settings > Servers collects one still held.
 */
function useJoinResult(url, onResult) {
  const latest = useRef(onResult)
  latest.current = onResult
  useEffect(() => {
    const on = (e) => {
      const { serverUrl, result, said } = e.detail || {}
      if (serverUrl === url && latest.current(result, said)) e.preventDefault()
    }
    window.addEventListener(JOIN_RESULT, on)
    collectJoin(url)
    return () => window.removeEventListener(JOIN_RESULT, on)
  }, [url])
}

/**
 * @param {object} props
 * @param {{ url: string, name: string }} props.server  this page's own server, locked
 */
export function JoinServer({ server }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [address, setAddress] = useState(null)   // shown once the name was not found: { label, value }
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState(null)       // { target, code_spoken, expires_at }
  const [joined, setJoined] = useState(null)     // the sentence
  const [network, setNetwork] = useState(null)   // the other server's name, while this one listens only here
  const [warning, setWarning] = useState(null)
  // Good news (this server's devices will work on the whole group) is info; leaving a group first is a warning.
  const [warningIntent, setWarningIntent] = useState('info')
  const [refused, setRefused] = useState(false)  // a join failed: the warning is hidden until the field is edited
  const { region, say } = useDialogAnnounce()
  const [focus, setFocus] = useState(null)       // 'field' | 'address' | 'code' | 'joined' | 'join'
  const buttonRef = useRef(null)
  const fieldRef = useRef(null)
  const addressRef = useRef(null)
  const codeRef = useRef(null)
  const joinedRef = useRef(null)
  const joinRef = useRef(null)

  const refs = { field: fieldRef, address: addressRef, code: codeRef, joined: joinedRef, join: joinRef }
  useEffect(() => { refs[focus?.to]?.current?.focus() }, [focus])   // eslint-disable-line react-hooks/exhaustive-deps
  const focusOn = (to) => setFocus({ to, n: Date.now() })
  // An error is the description of the field it is shown under (the address, once
  // that is asked for), read as focus lands there. When focus is already there -
  // Enter in that field - nothing would read it, so it is said, once, from inside
  // the dialog (the page-wide region is not heard while it is open). The
  // warning is hidden, so the only thing shown and said is why.
  const fail = (text) => {
    const to = address ? 'address' : 'field'
    setError(text); setRefused(true)
    if (refs[to].current && document.activeElement === refs[to].current) say(text, { assertive: true })
    else focusOn(to)
  }
  const edited = () => { setError(null); setRefused(false) }

  useJoinResult(server.url, (d, said) => {
    if (!open) return false
    setAsked(null)
    if (d.decision === 'approved') { setJoined(said); focusOn('joined') } else fail(said)
    return true
  })

  const start = async () => {
    setText(''); setAddress(null); setError(null); setRefused(false); setAsked(null); setJoined(null); setNetwork(null)
    // This server's own paired devices are replaced by the set's: warn, by name -
    // known before the dialog opens, so it is read as it opens.
    const [list, me, held] = await Promise.all([listDevices(server.url), whoami(server.url), getKeyRecords(server.url)])
    const leaving = (held.ok ? held.members.filter(m => !m.removed_by).map(m => m.server_name) : []).filter(n => n !== server.name)
    setWarning(list.ok && list.keys?.length ? replaceWarning(server.name, list.keys.filter(k => k.key_id !== me.key_id).map(k => k.key_name), leaving) : null)
    setWarningIntent(leaving.length ? 'warning' : 'info')
    setOpen(true)
    focusOn('field')
  }

  const close = async () => {
    if (asked) await cancelJoin(server.url)
    setOpen(false)
    buttonRef.current?.focus()
  }

  const join = async () => {
    const typed = text.trim()
    if (!typed && !address?.value.trim()) return fail('Type the other server\'s name, or paste a join link.')
    setBusy(true); setError(null); setNetwork(null)
    const body = address?.value.trim() ? { address: address.value.trim() } : typedJoin(typed)
    const r = await joinServer(server.url, body)
    setBusy(false)
    if (r.ok) holdJoinPickup(server.url, r.collect_secret)
    if (r.ok && r.request_id) { setAsked({ target: r.target?.server_name || typed, code_spoken: r.code_spoken, expires_at: r.expires_at }); focusOn('code'); return }
    if (r.ok) { collectJoin(server.url); return }   // a join link: joined already
    if (r.reason === 'not-found' && body.name) {
      setRefused(true)
      setAddress({ label: `${typed}'s address`, value: '' })
      focusOn('address')
      return
    }
    if (r.reason === 'not-found') return fail(body.join_link ? 'Nothing answered at the addresses in that join link.' : `Nothing answered as a locked Clarity server at ${body.address}.`)
    if (r.reason === 'needs-network') { setRefused(true); setNetwork(r.target?.server_name || typed); focusOn('join'); return }
    fail(refusalText(r, typed))
  }

  const openUp = async () => {
    const r = await setListen(server.url, 'network')
    if (!r.ok) { say(`${server.name}: ${r.error}`, { assertive: true }); return }
    setNetwork(null)
    focusOn('join')
  }

  return (
    <>
      <Button ref={buttonRef} onClick={start} aria-describedby="join-server-description">Join a server</Button>
      <Text block id="join-server-description" style={{ marginTop: tokens.spacingVerticalS }}>
        Asks another server to let this server join it. A paired device of that server approves.
      </Text>
      <Dialog modalType="modal" open={open} onOpenChange={(e, d) => { if (!d.open) close() }}>
        <DialogSurface aria-describedby={warning && !joined && !refused ? 'join-server-warning' : undefined}>
          {region}
          <DialogBody>
            <DialogTitle>Join a server</DialogTitle>
            <DialogContent>
              {joined
                ? <Text block ref={joinedRef} tabIndex={-1}>{joined}</Text>
                : (
                  <>
                    {warning && !refused && (
                      <MessageBar intent={warningIntent} style={{ marginBottom: tokens.spacingVerticalM }}>
                        <MessageBarBody id="join-server-warning">{warning}</MessageBarBody>
                      </MessageBar>
                    )}
                    <Field label="Server name, or a join link" hint="Type the other server's name, such as home-server, or paste a join link made on it."
                      validationState={error && !address ? 'error' : 'none'} validationMessage={error && !address ? { children: error, role: undefined } : undefined}>
                      <Input ref={fieldRef} value={text} disabled={!!asked} onChange={(e, d) => { setText(d.value); edited() }}
                        onKeyDown={(e) => { if (e.key === 'Enter') join() }} />
                    </Field>
                    {address && (
                      <Field label={address.label} hint="Type the server's address and port, such as http://home-server:3001. A computer name, a home-network address such as 192.168.1.20, or a Tailscale address all work."
                        validationState={error ? 'error' : 'none'} validationMessage={error ? { children: error, role: undefined } : undefined} style={{ marginTop: tokens.spacingVerticalM }}>
                        <Input ref={addressRef} value={address.value} disabled={!!asked} onChange={(e, d) => { setAddress(a => ({ ...a, value: d.value })); setError(null) }}
                          onKeyDown={(e) => { if (e.key === 'Enter') join() }} />
                      </Field>
                    )}
                    {network && (
                      <div style={{ marginTop: tokens.spacingVerticalM }}>
                        <Text block id="join-needs-network">{needsNetworkText(network)}</Text>
                        <Button onClick={openUp} aria-describedby="join-needs-network" style={{ marginTop: tokens.spacingVerticalS }}>Let other devices reach this server</Button>
                      </div>
                    )}
                    {asked && (
                      <Field label="Join code" hint={askedText(asked.target, asked.code_spoken, asked.expires_at)} style={{ marginTop: tokens.spacingVerticalM }}>
                        <Input readOnly ref={codeRef} value={asked.code_spoken} />
                      </Field>
                    )}
                  </>
                )}
            </DialogContent>
            <DialogActions>
              {!joined && !asked && (
                <Button appearance="primary" ref={joinRef} onClick={join} disabledFocusable={busy} icon={busy ? <Spinner size="tiny" /> : undefined}>Join</Button>
              )}
              <Button onClick={close}>{joined ? 'Done' : 'Cancel'}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  )
}

/**
 * @param {object} props
 * @param {{ url: string, name: string }} props.server  this page's own server, locked
 */
export function MakeJoinLink({ server }) {
  const [open, setOpen] = useState(false)
  const [made, setMade] = useState(null)
  const [error, setError] = useState(null)
  const buttonRef = useRef(null)
  const linkRef = useRef(null)
  const errorRef = useRef(null)
  const { region, say } = useDialogAnnounce()
  useEffect(() => { if (made) linkRef.current?.focus() }, [made])
  useEffect(() => { if (error) errorRef.current?.focus() }, [error])

  const start = async () => {
    setMade(null); setError(null); setOpen(true)
    const r = await makeJoinLink(server.url)
    if (!r.ok) { setError(r.error); return }
    setMade(r)
  }
  const close = () => { setOpen(false); buttonRef.current?.focus() }
  const copy = async () => {
    try { await copyText(made.join_link); say('Link copied.') } catch { say('Could not copy. Select the link text and copy it instead.', { assertive: true }) }
  }

  return (
    <>
      <Button ref={buttonRef} onClick={start}>Make a join link</Button>
      <Dialog modalType="modal" open={open} onOpenChange={(e, d) => { if (!d.open) close() }}>
        <DialogSurface>
          {region}
          <DialogBody>
            <DialogTitle>Make a join link</DialogTitle>
            <DialogContent>
              {!made && !error && <Spinner label="Making a link" tabIndex={0} />}
              {error && (
                <MessageBar intent="error" ref={errorRef} tabIndex={-1}>
                  <MessageBarBody>{`Couldn't make a link: ${error}`}</MessageBarBody>
                </MessageBar>
              )}
              {made && (
                <>
                  <Field label="Join link" hint={joinLinkHint(made.expires_at)}>
                    <Input readOnly value={made.join_link} ref={linkRef} style={{ width: '100%' }} />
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
