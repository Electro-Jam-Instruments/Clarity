// frontend/src/components/dialogs/useDialogAnnounce.jsx
//
// A MODAL DIALOG'S OWN VOICE - the one exception in services/liveRegion.js.
// While a modal dialog is open the screen reader hears only the dialog, so
// what the dialog says goes to a small region inside it, not the page-wide one.
// Same write rule as liveRegion.js: each message is APPENDED as its own line,
// never trimmed, so only the new line is spoken. The region is mounted with the
// dialog and gone with it, so it starts empty each time the dialog opens.
//
//   const { region, say } = useDialogAnnounce()
//   <DialogSurface>... {region}</DialogSurface>
//   say('Link copied.')  /  say(failure, { assertive: true })

import { useRef, useCallback } from 'react'

const HIDDEN = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }

export function useDialogAnnounce() {
  const ref = useRef(null)
  const say = useCallback((text, { assertive = false } = {}) => {
    const el = ref.current
    if (!el || !text) return
    el.setAttribute('aria-live', assertive ? 'assertive' : 'polite')
    const line = document.createElement('div')
    line.textContent = text
    el.appendChild(line)
  }, [])
  const region = <div ref={ref} data-dialog-live="" aria-live="polite" aria-relevant="additions" style={HIDDEN} />
  return { region, say }
}
