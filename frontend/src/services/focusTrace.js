// frontend/src/services/focusTrace.js
//
// WHAT TOOK FOCUS OUT OF THE PROMPT BOX (Brett, 2026-11-02: "focus gets pulled
// away from the prompt box when a session speaks ... can't have the focus
// pulled out from under me when typing"). No headless browser reproduces it, so
// the evidence comes from his browser, as the focus flash's did (that recorder
// lived here; the flash is solved).
//
// Ctrl+Alt+Shift+F starts the recording; work as usual; when focus jumps, press
// Ctrl+Alt+Shift+F again. The recording - every focus change, the code that
// called focus() (its stack), the element you were in being removed or moved,
// and the window itself losing focus to another program - is copied to the
// clipboard (or shown in a dialog) to paste into the agent chat.

import { copyText } from '../utils/copyText.js'

const MAX_LINES = 400

/** One line naming an element: what a person and a developer both recognise. */
function describe(el) {
  if (!el) return 'nothing'
  if (el === document.body) return 'BODY (nothing focused)'
  if (!el.tagName) return String(el)
  const label = el.getAttribute?.('aria-label')
  const role = el.getAttribute?.('role')
  const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''
  const where = el.closest?.('.project-view') ? ' [in a session view]' : el.closest?.('.tree-view-container') ? ' [in the rail]' : ''
  return `${el.tagName}${el.id ? '#' + el.id : ''}${cls}${role ? ` role=${role}` : ''}${label ? ` "${label.slice(0, 60)}"` : ''}${el.isConnected ? '' : ' (REMOVED from the page)'}${where}`
}

const isPromptBox = (el) => !!el?.closest?.('.prompt-editor-container')

/** Who called: the stack below the caller of focus(), without the page origin. */
function stack() {
  return (new Error().stack || '').split('\n').slice(3, 11)
    .map(l => l.trim().split(location.origin).join('')).join(' < ')
}

/**
 * Install the Ctrl+Alt+Shift+F recorder.
 * @param {object} o
 * @param {(text: string) => void} o.say - announce through the app's live region
 * @param {(text: string) => void} o.show - show the text when the clipboard refuses it
 * @returns {() => void} uninstall
 */
export function installFocusTrace({ say, show }) {
  let lines = null
  let t0 = 0
  let originalFocus = null
  let observer = null

  const log = (text) => {
    if (!lines) return
    lines.push(`+${((performance.now() - t0) / 1000).toFixed(2)}s ${text}`)
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES)
  }

  const onFocusIn = (e) => log(`focus IN  ${describe(e.target)}${isPromptBox(e.target) ? '  (the prompt box)' : ''}`)
  const onFocusOut = (e) => {
    const left = isPromptBox(e.target)
    log(`focus OUT ${describe(e.target)} -> ${describe(e.relatedTarget)}${left ? '   <<< LEFT THE PROMPT BOX' : ''}`)
    // Removed or moved while focused: the browser drops focus without anyone
    // calling focus(). Check once the current update has finished.
    if (left) queueMicrotask(() => { if (!e.target.isConnected) log('    the prompt box was REMOVED from the page while focused') })
  }
  const onWindowBlur = () => log('WINDOW lost focus (another program or window took it)')
  const onWindowFocus = () => log('WINDOW got focus back')
  const onVisibility = () => log(`page ${document.visibilityState}`)

  const start = () => {
    lines = []
    t0 = performance.now()
    log(`recording started; focus is on ${describe(document.activeElement)}`)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('focusout', onFocusOut, true)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    document.addEventListener('visibilitychange', onVisibility)
    // Every focus() call, with the code that made it.
    originalFocus = HTMLElement.prototype.focus
    const original = originalFocus
    HTMLElement.prototype.focus = function (...args) {
      log(`focus() called on ${describe(this)}\n      by ${stack()}`)
      return original.apply(this, args)
    }
    // A session view moved or replaced: moving the view you type in drops focus.
    const main = document.querySelector('.main-content-area')
    if (main) {
      observer = new MutationObserver((ms) => {
        for (const m of ms) {
          for (const n of m.removedNodes) if (n.nodeType === 1 && n.querySelector?.('.prompt-editor-container')) log(`a session view was removed or moved: ${describe(n)}`)
        }
      })
      observer.observe(main, { childList: true, subtree: true })
    }
    say('Focus recording on. When focus jumps, press Control Alt Shift F again.')
  }

  const stop = async () => {
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('focusout', onFocusOut, true)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
    document.removeEventListener('visibilitychange', onVisibility)
    if (originalFocus) HTMLElement.prototype.focus = originalFocus
    originalFocus = null
    observer?.disconnect()
    observer = null
    log(`recording stopped; focus is on ${describe(document.activeElement)}`)
    const env = `zoom=${Math.round(window.devicePixelRatio * 100)}% viewport=${window.innerWidth}x${window.innerHeight} ua=${navigator.userAgent}`
    const text = ['CLARITY FOCUS RECORDING', env, ...lines].join('\n')
    lines = null
    try {
      await copyText(text)
      say('Focus recording copied. Paste it into the chat.')
    } catch {
      say('Focus recording ready, but it could not be copied. It is shown in a dialog to select and copy.')
      show(text)
    }
  }

  const onKey = (e) => {
    if (!(e.ctrlKey && e.altKey && e.shiftKey && e.key.toLowerCase() === 'f')) return
    e.preventDefault()
    if (lines) stop(); else start()
  }

  window.addEventListener('keydown', onKey)
  return () => {
    window.removeEventListener('keydown', onKey)
    if (lines) { lines = null; if (originalFocus) HTMLElement.prototype.focus = originalFocus; observer?.disconnect() }
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('focusout', onFocusOut, true)
    window.removeEventListener('blur', onWindowBlur)
    window.removeEventListener('focus', onWindowFocus)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}
