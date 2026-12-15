// frontend/src/components/Settings/SessionControlSettings.jsx
//
// SETTINGS > SECURITY: "LET SESSIONS CONTROL OTHER SESSIONS" (TODO 023, 5.4),
// for one locked server. It goes in SecuritySettings, under "Let other devices
// reach this server", for the server picked there:
//     <SessionControlSettings server={server} />
//
// ONE SIGNAL: focus stays on the switch, and the sentence that says the result
// ("On. 4 running sessions will restart between turns to get a pass.") is the
// one every page hears from the server (services/sessionControlNotice.js) -
// this section does not say it a second time. A refusal is said here.
//
// Below it, "Sessions with a pass": who has one, since when, and its last
// action on this server.

import { useState, useEffect, useCallback } from 'react'
import { Switch, Text, List, ListItem, tokens } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { getSessionControl, setSessionControl } from '../../services/serverKeysApi.js'
import { SESSION_CONTROL_EVENTS } from '../../services/sessionControlNotice.js'

const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase()

/** "GardenApp, since 2:10 pm, last action: stopped PhotoSorter at 3:02 pm" */
export function describePass(p) {
  const last = p.last_action ? `, last action: ${p.last_action.words} at ${time(p.last_action.at)}` : ''
  return `${p.session_name}, since ${time(p.issued_at)}${last}`
}

/**
 * @param {object} props
 * @param {{ url: string, name: string }} props.server  a locked server this browser is paired with
 */
export function SessionControlSettings({ server }) {
  const [state, setState] = useState(null)

  const load = useCallback(async () => {
    const r = await getSessionControl(server.url)
    setState(r.ok ? r : null)
  }, [server.url])
  useEffect(() => { setState(null); load() }, [load])
  useEffect(() => {
    const on = (e) => { if (e.detail?.serverUrl === server.url && SESSION_CONTROL_EVENTS.includes(e.detail?.event)) load() }
    window.addEventListener('clarity-access-notice', on)
    return () => window.removeEventListener('clarity-access-notice', on)
  }, [server.url, load])

  if (!state) return null
  const name = server.name
  const change = async (on) => {
    const r = await setSessionControl(server.url, on)
    if (!r.ok) { announce(`${name}: ${r.error}`); return }
    setState(prev => ({ ...prev, session_control: r.session_control, restarts_waiting: r.restarts_waiting }))
  }

  return (
    <section aria-labelledby="security-session-control-heading" style={{ marginTop: tokens.spacingVerticalXXL }}>
      <Text as="h3" id="security-session-control-heading" block weight="semibold" style={{ marginBottom: tokens.spacingVerticalS }}>Session control</Text>
      <Switch label="Let sessions control other sessions" checked={state.session_control === true} disabled={!state.available}
        aria-describedby="session-control-description" onChange={(e, d) => change(d.checked)} />
      <Text block id="session-control-description" style={{ marginTop: tokens.spacingVerticalS }}>
        {state.available
          ? `Each session gets a private pass. It can start, stop, restart or send to sessions on ${name} and on joined servers that also allow it. Turning it on restarts running sessions, between turns, so they resume with a pass. Every action is logged and announced. Off by default.`
          : `Not available on ${name}: sessions can read a pass only on Windows.`}
      </Text>
      <Text as="h4" block weight="semibold" style={{ marginTop: tokens.spacingVerticalL }}>Sessions with a pass</Text>
      {state.passes?.length
        ? <List aria-label="Sessions with a pass">{state.passes.map(p => <ListItem key={`${p.project_id}-${p.issued_at}`}>{describePass(p)}</ListItem>)}</List>
        : <Text block>No session has a pass.</Text>}
    </section>
  )
}

export default SessionControlSettings
