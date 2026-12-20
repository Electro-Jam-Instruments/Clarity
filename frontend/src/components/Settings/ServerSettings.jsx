// frontend/src/components/Settings/ServerSettings.jsx
//
// THE SERVER LIST IN SETTINGS (017). One row per server IDENTITY, from the
// fleet list the servers share (services/fleet.js):
//   - Show: this device's own choice of what is in the rail;
//   - Remove: takes the server out of the list on EVERY device - after ONE
//     dialog. A member of a locked set: a FRESH SET without it (identity step 2,
//     RemoveServerDialogs.jsx) - lost or stolen, its devices and the servers it
//     let in ticked, the progress server by server, "Finish without the others".
//     A server that NEEDS TO REJOIN: its row says so, with Approve and Remove.
//     Focus opens on Cancel. What changed is said once, by the dialog on this
//     page and by the server's notice everywhere else (services/accessNotice.js);
//   - Leave this set, on this page's own server;
//   - Add: any address of a server. The server's own answer to "who are you?"
//     decides which entry it belongs to, so adding a second address of a
//     server that is already listed adds the address, never a second server.
// No per-row URL editing and no history dropdown: addresses are facts the
// servers report, and the app picks the one that answers.
//   - Look for servers now: the servers also find each other through
//     Tailscale by themselves (2026-10-25); this asks every machine again.
// ON A LOCKED SERVER (TODO 023, 5.3): a "Joined" column - "Yes, joined 20
// Nov", or "No, needs pairing" for a server only found or reported, which gets
// no key from this browser (4.9) - and "Join a server" and "Make a join link"
// (JoinServer.jsx), and NOTHING ELSE under the table (2026-11-21). "Add server"
// and "Look for servers now" came first there, and a screen reader user tried
// "Add server" to join - the wrong button. On a locked server neither does
// anything useful since members are reached only at recorded addresses:
// another locked server does not say who it is to a server outside its set, so
// Add answers "did not say who it is" and a search adds nothing. Joining is
// how a locked server meets another.

import { useState, useEffect, useRef } from 'react'
import { announce } from '../../services/liveRegion'
import {
  Button, Checkbox, Input, Spinner, Text, tokens,
  TableHeader, TableHeaderCell, TableBody, TableRow,
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions
} from '@fluentui/react-components'
import { ScrollableTable, ActionCell, TextCell } from './ScrollableTable.jsx'

// A COMPACT TABLE (Brett, 2026-10-30: "narrow columns where it makes sense, and
// if need be let the table go off screen"). Nothing wraps - a long address is
// one line, and a table wider than the window scrolls sideways (the arrow keys
// move across it). A server's other addresses show two, names first, then
// IPv4, IPv6 last; "Show all" opens the rest - Server-B lists about twenty.
const ONE_LINE = { whiteSpace: 'nowrap' }
const SHOWN_ADDRESSES = 2
const addressRank = (a) => (/\[[0-9a-f:]+\]/i.test(a) ? 2 : /\/\/\d+\.\d+\.\d+\.\d+/.test(a) ? 1 : 0)
const byUsefulness = (a, b) => addressRank(a) - addressRank(b)
import { Add24Regular, Delete24Regular, Search24Regular } from '@fluentui/react-icons'
import { useServerContext } from '../../contexts/ServerContext'
import { addServer, removeServer, removalPreview, setShown, loadFleet, lookForServers, readFleetCache, approveServer, leaveSet, FLEET_CHANGED } from '../../services/fleet.js'
import { RemoveMemberDialog, ForgetDialog, LeaveDialog, approveWords, standingWords } from './RemoveServerDialogs.jsx'
import { SET_WORDS } from '@shared/config/setWords.js'
import { getKeyRecords } from '../../services/serverKeysApi.js'
import { JoinServer, MakeJoinLink } from './JoinServer.jsx'
import { joinedWords } from '../../services/joins.js'
import { serverStateText, serverStateOf, liveServerStatus } from '@shared/config/serverState.js'
import { describeServerView, serverViewText } from '../../services/serverView.js'
import { copyText } from '../../utils/copyText.js'
import { APP_VERSION } from '../../services/appVersion.js'

// THE STATUS COLUMN SAYS WHAT THE RAIL'S ROW SAYS (2026-11-21: the rail said
// "Key not accepted" while this table said "Not checked yet" for the same
// server): the same state, from the same two facts, in the same words - with a
// capital, as a table cell (shared/config/serverState.js).
const capital = (words) => words.charAt(0).toUpperCase() + words.slice(1)
export function statusWords(health = {}, socketStatus = null, { rejoin = false } = {}) {
  const state = serverStateOf(liveServerStatus(socketStatus, health.status), { updating: !!health.updating, rejoin })
  // The rail's own phrase: "Offline since 14:05", from when it last answered.
  return capital(serverStateText(state, { key_rejected: health.key_status === 'rejected', wire_version: health.wire_version, last_seen: health.last_seen }))
}

/**
 * @param {Function} props.onServerTest - (url, result) => fetch that server's projects
 * @param {Function} props.onServerRemove - (url) => clean up that server's sockets and cache
 * @param {{ url: string, name: string } | null} [props.locked] - this page's own server, when it is locked and paired
 * @param {Object<string, { status: string }>} [props.serverStatuses] - the live socket status per server address, as the rail has it
 */
export function ServerSettings({ onServerTest, onServerRemove, locked = null, serverStatuses = {} }) {
  const { servers, serverStatus, checkServerHealth } = useServerContext()
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [looking, setLooking] = useState(false)
  // Servers whose other addresses are all shown (the rest show two).
  const [allAddresses, setAllAddresses] = useState(() => new Set())

  // Opening the list is a moment to read it fresh (and for servers to sync).
  useEffect(() => { loadFleet() }, [])

  // ...and to ask every server in it how it stands, straight away - one hidden
  // from the rail too, which nothing else checks. As each appears in the list.
  const asked = useRef(new Set())
  useEffect(() => {
    for (const s of servers) {
      if (!s.url || asked.current.has(s.url)) continue
      asked.current.add(s.url)
      checkServerHealth?.(s.url, { fresh: true })
    }
  }, [servers, checkServerHealth])

  // The members of this page's own locked server, by id: who has joined (5.3) - and where it stands in its set.
  const [members, setMembers] = useState(null)
  const [standing, setStanding] = useState(null)
  useEffect(() => {
    if (!locked) return undefined
    const read = async () => {
      const r = await getKeyRecords(locked.url)
      if (r.ok) { setMembers(new Map(r.members.filter(m => !m.removed_by).map(m => [m.server_id, m]))); setStanding(r.standing || null) }
    }
    read()
    // ...read again when the list changes, and when this server says its set changed:
    // the Joined column and the standing are right with no reload.
    const SET_EVENTS = ['server-joined', 'join-decided', 'set-changed', 'set-waiting', 'set-rejoined', 'set-split']
    const onNotice = (e) => {
      const { serverUrl, event } = e.detail || {}
      if (serverUrl !== locked.url) return
      if (SET_EVENTS.includes(event)) read()
    }
    window.addEventListener(FLEET_CHANGED, read)
    window.addEventListener('clarity-access-notice', onNotice)
    return () => {
      window.removeEventListener(FLEET_CHANGED, read)
      window.removeEventListener('clarity-access-notice', onNotice)
    }
  }, [locked?.url])   // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (s) => s.name || serverStatus[s.url]?.server_name || s.url

  // COPY DIAGNOSTICS: what this page sees of its servers, as text to paste
  // to whoever is looking (services/serverView.js) - no DevTools. No keys in it.
  const copyDiagnostics = async () => {
    try {
      await copyText(serverViewText(describeServerView({ servers, serverStatus, socketStatuses: serverStatuses, app_version: APP_VERSION })))
      announce('Copied')
    } catch (e) {
      announce('Failed to copy')
    }
  }

  const handleAdd = async (e) => {
    e?.preventDefault()
    const raw = address.trim().replace(/\/+$/, '')
    if (!raw) { announce('Type a server address first'); return }
    const url = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`
    setBusy(true)
    setError(null)
    announce(`Asking ${url} who it is`)
    const r = await addServer(url)
    setBusy(false)
    if (!r.ok) {
      setError(r.error)
      announce(`Not added: ${r.error}`)
      return
    }
    setAddress('')
    const name = r.name || r.server_id
    // TWO UNLOCKED SERVERS (issue #64): adding asked the other to link, decided on its own pages.
    const asked = r.link === 'asked' ? ` Asked ${name} to link; approve it on ${name}'s page.` : ''
    if (r.self) announce(`${url} is this machine's own server, ${name}. Address added to it.`)
    else if (r.already_listed) announce(`${url} is ${name}, already listed. Address added to it; no second entry.${asked}`)
    else announce(asked ? `Added ${name}.${asked}` : `Added ${name}`)
    onServerTest?.(url, { success: true, server_id: r.server_id, server_name: r.name })
  }

  // THE ONE DIALOG: what removing would do, from the server - a member (a fresh set), a server that needs
  // to rejoin (its row's Remove), or an entry in the list.
  const [confirm, setConfirm] = useState(null)   // { s, preview }
  const cancelRef = useRef(null)
  const removeRefs = useRef({})
  const joinRef = useRef(null)
  useEffect(() => { if (confirm && !confirm.preview.member) cancelRef.current?.focus() }, [confirm])
  // Said at once, and the button holds focus but takes no second press while the server works it out (review M8).
  const [checking, setChecking] = useState(null)
  const askRemove = async (s) => {
    if (checking) return
    setChecking(s.server_id)
    announce(`Checking what removing ${nameOf(s)} will do`)
    const preview = await removalPreview(s.server_id)
    setChecking(null)
    if (!preview.ok) { announce(`Could not remove ${nameOf(s)}: ${preview.error}`); return }
    setConfirm({ s, preview })
  }
  const refreshPreview = async () => {
    const s = confirm?.s
    if (!s) return
    const preview = await removalPreview(s.server_id)
    if (preview.ok) setConfirm({ s, preview })
  }
  const focusAfter = (s) => {
    // Only that server leaves the list (Brett, 2026-11-22), so the next one's button is still there.
    const next = servers.find(x => !x.self && x.server_id && x.server_id !== s.server_id)
    ;(next ? removeRefs.current[next.server_id] : joinRef.current)?.focus()
  }
  const closeRemove = (done) => {
    const s = confirm?.s
    setConfirm(null)
    if (!s) return
    if (done) { onServerRemove?.(s.url); loadFleet(); focusAfter(s) } else removeRefs.current[s.server_id]?.focus()
  }
  const handleListRemove = async () => {
    const { s } = confirm
    setConfirm(null)
    const r = await removeServer(s.server_id)
    if (!r.ok) { announce(`Could not remove ${nameOf(s)}: ${r.error}`); removeRefs.current[s.server_id]?.focus(); return }
    onServerRemove?.(s.url)
    announce(`${nameOf(s)} removed from the list on every device`)
    focusAfter(s)
  }

  // APPROVE on a "needs to rejoin" row: nothing is signed until that server answers (wording 18, 25).
  const [approving, setApproving] = useState(null)
  const handleApprove = async (s) => {
    if (approving) return
    setApproving(s.server_id)
    const r = await approveServer(s.server_id)
    setApproving(null)
    announce(approveWords(nameOf(s), locked?.name || 'this server', r))
  }

  // LEAVE THIS SET, on this page's own server (wording 30).
  const [leaving, setLeaving] = useState(false)
  const leaveRef = useRef(null)
  const handleLeave = async () => {
    setLeaving(false)
    const r = await leaveSet()
    announce(r.ok ? SET_WORDS.left(locked?.name || 'This server') : `Could not leave the group: ${r.error}`)
    leaveRef.current?.focus()
  }

  // Whether this machine's server finds servers through Tailscale, and why not.
  const own = servers.find(s => s.self)
  const discovery = readFleetCache()?.discovery
  const findingWords = own?.problem
    ? 'This machine\'s server has not joined other servers, so it does not look for servers.'
    : !discovery?.tailscale ? null
      : discovery.tailscale === 'running' ? 'This machine\'s server finds servers through Tailscale.'
        : `This machine's server cannot look through Tailscale: ${discovery.detail || discovery.tailscale}. Servers your other servers find still appear.`

  const handleLook = async () => {
    setLooking(true)
    announce('Looking for servers on Tailscale')
    const r = await lookForServers()
    setLooking(false)
    if (!r.ok) { announce(`Could not look: ${r.error}`); return }
    if (r.found?.length) announce(`Found ${r.found.join(', ')}`)
    else if (r.discovery?.tailscale === 'running') announce('No new servers found')
    else announce(`Could not look here: ${r.discovery?.detail || 'Tailscale is not available'}`)
  }

  const handleShown = (s, shown) => {
    setShown(s.server_id, shown)
    announce(shown ? `${nameOf(s)} shown in the session list` : `${nameOf(s)} hidden from the session list on this device`)
  }

  const standingText = locked ? standingWords(locked.name, standing || readFleetCache()?.standing) : null
  const inASet = !!(members && members.size > 1)
  return (
    <div>
      {standingText && <Text block style={{ marginBottom: tokens.spacingVerticalM }}>{standingText}</Text>}
      {/* A TABLE, one row per server: column headers are announced, the
          arrow keys move by row and column, and a Remove that does not apply
          (this machine's own server) leaves its cell empty. */}
      <ScrollableTable label="Servers" minWidth={760}>
        <TableHeader>
          <TableRow>
            <TableHeaderCell style={{ width: '1%', ...ONE_LINE }}>Show in rail</TableHeaderCell>
            <TableHeaderCell>Server</TableHeaderCell>
            <TableHeaderCell>Status</TableHeaderCell>
            {members && <TableHeaderCell style={ONE_LINE}>Joined</TableHeaderCell>}
            <TableHeaderCell>Address in use</TableHeaderCell>
            <TableHeaderCell>Other addresses</TableHeaderCell>
            <TableHeaderCell>Remove</TableHeaderCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          {servers.map((s) => {
            const st = serverStatus[s.url] || {}
            // A server this machine's server cannot exchange the list with says
            // why, so a gap in the list is explained where it shows (2026-10-25).
            const status = statusWords(st, serverStatuses[s.url]?.status, { rejoin: s.rejoin }) +
              (s.problem && !s.rejoin ? `. Cannot share the server list: it ${s.problem}` : '')
            const others = (s.addresses || []).filter(a => a !== s.url).sort(byUsefulness)
            const showAll = allAddresses.has(s.url)
            const shown = showAll ? others : others.slice(0, SHOWN_ADDRESSES)
            const toggleAll = () => setAllAddresses(prev => {
              const next = new Set(prev)
              if (showAll) next.delete(s.url); else next.add(s.url)
              return next
            })
            return (
              <TableRow key={s.server_id || s.url}>
                <ActionCell>
                  <Checkbox
                    checked={s.enabled !== false}
                    disabled={!s.server_id}
                    onChange={(e, data) => handleShown(s, !!data.checked)}
                    aria-label={`Show ${nameOf(s)} in the session list`}
                  />
                </ActionCell>
                <TextCell style={ONE_LINE}>{nameOf(s)}{s.self ? ' (this machine)' : ''}</TextCell>
                <TextCell>{status}</TextCell>
                {members && <TextCell style={ONE_LINE}>{s.self ? 'This server' : joinedWords(members.get(s.server_id))}</TextCell>}
                <TextCell style={ONE_LINE}>{s.url}</TextCell>
                <TextCell style={ONE_LINE}>
                  {others.length ? shown.map(o => <div key={o}>{o}</div>) : 'None'}
                  {others.length > SHOWN_ADDRESSES && (
                    <Button appearance="subtle" size="small" onClick={toggleAll}
                      aria-label={showAll ? `Show fewer addresses for ${nameOf(s)}` : `Show all ${others.length} other addresses for ${nameOf(s)}`}>
                      {showAll ? 'Show fewer' : `Show all ${others.length}`}
                    </Button>
                  )}
                </TextCell>
                <ActionCell>
                  {s.rejoin && (
                    <Button appearance="subtle" size="small" onClick={() => handleApprove(s)} disabledFocusable={approving === s.server_id}
                      aria-label={`${SET_WORDS.rejoinRow(nameOf(s))} ${SET_WORDS.approveButton}`}>
                      {SET_WORDS.approveButton}
                    </Button>
                  )}
                  {!s.self && s.server_id ? (
                    <Button
                      ref={(el) => { removeRefs.current[s.server_id] = el }}
                      appearance="subtle"
                      size="small"
                      icon={<Delete24Regular />}
                      onClick={() => askRemove(s)}
                      disabledFocusable={checking === s.server_id}
                      aria-label={s.rejoin ? `${SET_WORDS.rejoinRow(nameOf(s))} ${SET_WORDS.removeButton}` : members?.has(s.server_id) ? `Remove ${nameOf(s)} from this group` : `Remove ${nameOf(s)} from the list on every device`}
                    >
                      Remove
                    </Button>
                  ) : null}
                </ActionCell>
              </TableRow>
            )
          })}
        </TableBody>
      </ScrollableTable>

      {locked ? (
        <div style={{ display: 'flex', gap: tokens.spacingHorizontalXL, marginTop: tokens.spacingVerticalL, flexWrap: 'wrap' }}>
          <div ref={joinRef} tabIndex={-1}><JoinServer server={locked} /></div>
          <div><MakeJoinLink server={locked} /></div>
          {inASet && <div><Button ref={leaveRef} appearance="secondary" onClick={() => setLeaving(true)}>{SET_WORDS.leaveButton}</Button></div>}
        </div>
      ) : (<>
      <form onSubmit={handleAdd} style={{ display: 'flex', gap: tokens.spacingHorizontalS, alignItems: 'center', marginTop: tokens.spacingVerticalL, flexWrap: 'wrap' }}>
        <Input
          value={address}
          onChange={(e, data) => setAddress(data.value)}
          placeholder="home-server:3001"
          aria-label="Add a server by any of its addresses"
          disabled={busy}
          style={{ minWidth: '260px' }}
        />
        <Button type="submit" appearance="secondary" icon={busy ? <Spinner size="tiny" /> : <Add24Regular />} disabled={busy}>
          Add server
        </Button>
      </form>
      {error && (
        <Text style={{ display: 'block', marginTop: tokens.spacingVerticalS, color: tokens.colorStatusDangerForeground1 }}>
          {error}
        </Text>
      )}
      <div style={{ display: 'flex', gap: tokens.spacingHorizontalS, alignItems: 'center', marginTop: tokens.spacingVerticalL, flexWrap: 'wrap' }}>
        <Button appearance="secondary" icon={looking ? <Spinner size="tiny" /> : <Search24Regular />} disabled={looking} onClick={handleLook}>
          Look for servers now
        </Button>
        {findingWords && <Text>{findingWords}</Text>}
      </div>
      </>)}
      <div style={{ marginTop: tokens.spacingVerticalL }}>
        <Button appearance="secondary" onClick={copyDiagnostics}>Copy server info</Button>
      </div>
      {confirm?.preview.member && !confirm.preview.away && (
        <RemoveMemberDialog gone={nameOf(confirm.s)} here={locked?.name || 'This server'} preview={confirm.preview}
          onPreview={refreshPreview} onClose={closeRemove} />
      )}
      {confirm?.preview.member && confirm.preview.away && <ForgetDialog name={nameOf(confirm.s)} preview={confirm.preview} onClose={closeRemove} />}
      <Dialog modalType="modal" open={!!confirm && !confirm.preview.member} onOpenChange={(e, d) => { if (!d.open) closeRemove(false) }}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{confirm ? `Remove ${nameOf(confirm.s)} from the list?` : ''}</DialogTitle>
            <DialogContent>{confirm && <Text>{`${nameOf(confirm.s)} leaves the list on every device.`}</Text>}</DialogContent>
            <DialogActions>
              <Button ref={cancelRef} onClick={() => closeRemove(false)}>Cancel</Button>
              <Button appearance="primary" onClick={handleListRemove}>Remove</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      {leaving && <LeaveDialog here={locked?.name || 'This server'} onLeave={handleLeave} onClose={() => { setLeaving(false); leaveRef.current?.focus() }} />}
    </div>
  )
}

export default ServerSettings
