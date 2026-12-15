/**
 * copyText - put text on the clipboard, on any page Clarity is served from.
 *
 * WHY (Brett, 2026-11-18: Ctrl+C on a message stopped copying): the browser
 * offers navigator.clipboard only in a SECURE context - https, or localhost.
 * A page opened over the network by name, such as http://workstation:3008, is not
 * one, so navigator.clipboard is undefined there and every copy silently did
 * nothing. Outside a secure context the copy goes through the browser's copy
 * command, which works from a key press or click: its copy event is given the
 * text directly. Nothing is focused or selected, so a screen-reader user is
 * never moved.
 *
 * The one way Clarity copies. Resolves when copied; rejects when it could not
 * be, so each caller says so.
 *
 * @param {string} text
 * @returns {Promise<void>}
 */
export async function copyText(text) {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return
  }
  let given = false
  const onCopy = (e) => {
    e.clipboardData.setData('text/plain', text)
    e.preventDefault()
    given = true
  }
  document.addEventListener('copy', onCopy, true)
  try {
    document.execCommand('copy')
  } finally {
    document.removeEventListener('copy', onCopy, true)
  }
  if (!given) throw new Error('the browser would not copy')
}
