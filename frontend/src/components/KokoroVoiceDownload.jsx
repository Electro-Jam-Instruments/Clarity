import React, { useEffect, useRef, useState } from 'react'
import { Button, Field, ProgressBar, Text, tokens } from '@fluentui/react-components'
import { getKokoroVoiceStatus, onKokoroVoiceChange, installKokoroVoice } from '../services/tts/kokoroVoice'
import { announce } from '../services/liveRegion'

/**
 * SETTINGS > VOICE: GETTING THE KOKORO VOICE.
 *
 * The Kokoro voice is an optional download from the page's server (it carries
 * GPL-3 code, so the app does not). Until it is installed, Clarity speaks with
 * the Windows voice. The server fetches it and every page hears each step; the
 * page that asked says the progress, politely, at each quarter, and a done
 * sentence. Its voices then join the voice lists with no reload.
 */

// PLACEHOLDER WORDING - every visible and spoken string here awaits Brett's approval.
export const KOKORO_WORDS = {
  heading: 'Kokoro voice',
  about: 'Kokoro is a more natural voice. It is not installed on this server, so Clarity speaks with the Windows voice.',
  // A SHORT BUTTON (Brett, 2026-12-21): its name says what it does; the rest
  // is its description (aria-describedby), read after the name.
  install: 'Install the Kokoro voice',
  size: (mb) => `About ${mb} MB, includes GPL-3 code.`,
  firstUse: 'The first time it speaks, your browser also downloads its speech model, about 90 MB.',
  starting: 'Downloading the Kokoro voice.',
  progress: (pct) => `Downloading the Kokoro voice, ${pct} percent.`,
  installing: 'Installing the Kokoro voice.',
  done: 'The Kokoro voice is installed. Its voices are now in the voice lists.',
  failed: (why) => `The Kokoro voice could not be installed: ${why}`,
  installed: 'The Kokoro voice is installed on this server.',
  unavailable: 'The Kokoro voice is not available for this version of Clarity.'
}

const mbOf = (bytes) => (bytes ? Math.max(1, Math.round(bytes / 1048576)) : '?')

export function KokoroVoiceDownload() {
  const [status, setStatus] = useState(getKokoroVoiceStatus)
  // Progress is said only on the page that asked, and only at each quarter.
  const asked = useRef(false)
  const lastSaid = useRef(null)

  useEffect(() => onKokoroVoiceChange((s) => {
    setStatus(s)
    if (!asked.current) return
    let say = null
    if (s.state === 'downloading') {
      const q = s.percent === null ? null : Math.floor(s.percent / 25) * 25
      if (q && q < 100 && lastSaid.current !== q) { lastSaid.current = q; say = KOKORO_WORDS.progress(q) }
    } else if (s.state === 'installing' && lastSaid.current !== 'installing') {
      lastSaid.current = 'installing'
      say = KOKORO_WORDS.installing
    } else if (s.state === 'installed') {
      asked.current = false
      say = KOKORO_WORDS.done
    } else if (s.state === 'failed') {
      asked.current = false
      say = KOKORO_WORDS.failed(s.message)
    }
    if (say) announce(say)
  }), [])

  const download = async () => {
    asked.current = true
    lastSaid.current = 0
    announce(KOKORO_WORDS.starting)
    try {
      await installKokoroVoice()
    } catch (e) {
      asked.current = false
      announce(KOKORO_WORDS.failed(e.message))
    }
  }

  if (status.state === 'unknown') return null
  const box = {
    padding: tokens.spacingVerticalL,
    marginBottom: tokens.spacingVerticalL,
    backgroundColor: tokens.colorNeutralBackground2,
    borderRadius: tokens.borderRadiusMedium,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`
  }
  const busy = status.state === 'downloading' || status.state === 'installing'
  return (
    <div role="group" aria-labelledby="kokoro-voice-heading" style={box}>
      <Text id="kokoro-voice-heading" weight="semibold" size={400} style={{ display: 'block', marginBottom: tokens.spacingVerticalS }}>
        {KOKORO_WORDS.heading}
      </Text>
      {status.state === 'installed' && <Text>{KOKORO_WORDS.installed}</Text>}
      {status.state === 'unavailable' && <Text>{KOKORO_WORDS.unavailable}</Text>}
      {(status.state === 'absent' || status.state === 'failed') && (
        <>
          <Text id="kokoro-voice-about" style={{ display: 'block', marginBottom: tokens.spacingVerticalS }}>{KOKORO_WORDS.about}</Text>
          {status.state === 'failed' && (
            <Text style={{ display: 'block', marginBottom: tokens.spacingVerticalS, color: tokens.colorPaletteRedForeground1 }}>
              {KOKORO_WORDS.failed(status.message)}
            </Text>
          )}
          <Button appearance="primary" onClick={download} aria-describedby="kokoro-voice-about kokoro-voice-size kokoro-voice-first-use">
            {KOKORO_WORDS.install}
          </Button>
          <Text id="kokoro-voice-size" size={300} style={{ display: 'block', marginTop: tokens.spacingVerticalS, color: tokens.colorNeutralForeground3 }}>
            {KOKORO_WORDS.size(mbOf(status.bytes))}
          </Text>
          <Text id="kokoro-voice-first-use" size={300} style={{ display: 'block', color: tokens.colorNeutralForeground3 }}>
            {KOKORO_WORDS.firstUse}
          </Text>
        </>
      )}
      {busy && (
        <Field
          label={status.state === 'installing' ? KOKORO_WORDS.installing : KOKORO_WORDS.progress(status.percent ?? 0)}
          validationState="none"
        >
          <ProgressBar value={status.state === 'installing' || status.percent === null ? undefined : status.percent / 100} />
        </Field>
      )}
    </div>
  )
}

export default KokoroVoiceDownload
