// frontend/src/components/Settings/AboutSettings.jsx
//
// SETTINGS > ABOUT (Brett, 2026-10-31: "need this for sure"; docs/research
// 023). Which build this app is, and each server's version, role and state -
// what Ctrl+Alt+V says, as a list to read at leisure - and a Copy button that
// puts those lines on the clipboard to paste into a chat (Brett, 2026-11-03).
// Fluent controls and tokens only.
//
// And the third-party licences: every build writes THIRD-PARTY-NOTICES.txt
// at the app's root, from what it really contains; the link opens it.

import { Button, Link, Text, tokens } from '@fluentui/react-components'
import { Copy20Regular } from '@fluentui/react-icons'
import { useServerContext } from '../../contexts/ServerContext.jsx'
import { APP_VERSION } from '../../services/appVersion.js'
import { announce } from '../../services/liveRegion'
import { copyText } from '../../utils/copyText.js'

export function AboutSettings() {
  const { servers, serverStatus } = useServerContext()
  const appLine = `Clarity app ${APP_VERSION || '(development build)'}`
  // One line per server - shown in the list and copied, word for word.
  const serverLines = servers.filter(s => s.enabled !== false).map(s => {
    const st = serverStatus[s.url] || {}
    const name = st.server_name || s.name || s.url
    const role = st.role && st.role !== 'prod' ? ` (${st.role})` : ''
    const update = st.update?.available ? `, update ${st.update.latest} available` : ''
    const state = st.status === 'connected' ? '' : `, ${st.status || 'not checked yet'}`
    return { key: s.url, text: `${name}${role}: ${st.version || 'version not known'}${update}${state}` }
  })
  const copy = async () => {
    try {
      await copyText([appLine, ...serverLines.map(l => l.text)].join('\n'))
      announce('Versions copied')
    } catch {
      announce('Could not copy. Select the text on this page and copy it instead.')
    }
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM }}>
      <Text size={400} weight="semibold">{appLine}</Text>
      <ul aria-label="Servers" style={{ margin: 0, paddingLeft: tokens.spacingHorizontalXL }}>
        {serverLines.map(l => (
          <li key={l.key}>
            <Text>{l.text}</Text>
          </li>
        ))}
      </ul>
      <div>
        <Button icon={<Copy20Regular />} onClick={copy}>Copy versions</Button>
      </div>
      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
        Ctrl+Alt+V says this from anywhere in the app.
      </Text>
      {/* PLACEHOLDER WORDING - awaiting Brett's approval. */}
      <div>
        <Link href={`${import.meta.env.BASE_URL || '/'}THIRD-PARTY-NOTICES.txt`} target="_blank" rel="noopener">
          Third-party licences
        </Link>
      </div>
    </div>
  )
}

export default AboutSettings
