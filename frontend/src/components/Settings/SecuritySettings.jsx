// frontend/src/components/Settings/SecuritySettings.jsx
//
// SETTINGS > SECURITY, FOR LOCKED SERVERS (TODO 023, 5.4 and 4.8): which
// server, that it is locked, and "Let other devices reach this server". (The
// switch for sessions controlling sessions comes with stage 6.)
//
// The switch changes where the server listens at once, without a restart. ONE
// SIGNAL: focus stays on it, and the sentence that says the result is the one
// every page hears from the server (services/accessNotice.js, listen-changed) -
// this page does not say it a second time. A refusal is said here.

import { useState, useEffect, useCallback } from 'react'
import { Dropdown, Option, Field, Switch, Text, tokens } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { getSecurity, setListen } from '../../services/serverKeysApi.js'
import SessionControlSettings from './SessionControlSettings.jsx'

/**
 * @param {object} props
 * @param {Array<{ url: string, name: string }>} props.servers  the locked servers this browser is paired with
 */
export function SecuritySettings({ servers }) {
  const [pick, setPick] = useState(null)
  const server = servers.find(s => s.url === pick) || servers[0] || null
  const [security, setSecurity] = useState(null)

  const load = useCallback(async () => {
    if (!server) return
    const r = await getSecurity(server.url)
    setSecurity(r.ok ? r : null)
  }, [server?.url])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSecurity(null); load() }, [load])
  useEffect(() => {
    const on = (e) => { if (e.detail?.serverUrl === server?.url && e.detail?.event === 'listen-changed') load() }
    window.addEventListener('clarity-access-notice', on)
    return () => window.removeEventListener('clarity-access-notice', on)
  }, [server?.url, load])

  if (!server) return <Text>None of these servers is locked yet, so there is nothing to set here.</Text>

  const name = server.name
  const network = security?.listen === 'network'
  const byLauncher = security?.listen_by_launcher === true
  const change = async (on) => {
    const r = await setListen(server.url, on ? 'network' : 'this-computer')
    if (!r.ok) { announce(`${name}: ${r.error}`); return }
    setSecurity(prev => ({ ...prev, listen: r.listen }))
  }

  return (
    <div>
      <Field label="Server" style={{ maxWidth: '320px', marginBottom: tokens.spacingVerticalL }}>
        <Dropdown value={name} selectedOptions={[server.url]} onOptionSelect={(e, d) => { if (d.optionValue) setPick(d.optionValue) }}>
          {servers.map(s => <Option key={s.url} value={s.url}>{s.name}</Option>)}
        </Dropdown>
      </Field>
      <Text block style={{ marginBottom: tokens.spacingVerticalL }}>
        {`${name} is locked. Only paired devices and programs can use it, even on its own computer.`}
      </Text>
      {security && (
        <>
          {/* Two different things, each in its own section with its own heading
              (Brett, 2026-11-28): who can reach the server, and what sessions may do. */}
          <section aria-labelledby="security-network-heading">
            <Text as="h3" id="security-network-heading" block weight="semibold" style={{ marginBottom: tokens.spacingVerticalS }}>Network</Text>
            <Switch label="Let other devices reach this server" checked={network} disabled={byLauncher}
              aria-describedby="listen-description" onChange={(e, d) => change(d.checked)} />
            <Text block id="listen-description" style={{ marginTop: tokens.spacingVerticalS }}>
              {byLauncher
                ? 'Set by the way this server is started.'
                : `Off: only this computer can reach ${name}. On: other devices can reach it, but still need pairing. If they can't, the Windows firewall may need a rule: run clarity-access open-network in an administrator terminal on ${name}.`}
            </Text>
          </section>
          <SessionControlSettings server={server} />
        </>
      )}
    </div>
  )
}

export default SecuritySettings
