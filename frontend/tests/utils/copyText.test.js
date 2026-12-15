/**
 * Brett, 2026-11-18: Ctrl+C on a message did nothing on http://workstation:3008.
 * navigator.clipboard exists only in a secure context (https or localhost);
 * a page opened by name over plain http is not one. copyText must copy there too.
 */
import { copyText } from '../../src/utils/copyText.js'

describe('copyText', () => {
  const saved = { secure: window.isSecureContext, clipboard: navigator.clipboard, exec: document.execCommand }
  afterEach(() => {
    Object.defineProperty(window, 'isSecureContext', { value: saved.secure, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: saved.clipboard, configurable: true })
    document.execCommand = saved.exec
  })

  it('on a plain-http page (no navigator.clipboard) it copies through the copy command', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    let put = null
    document.execCommand = jest.fn(() => {
      const e = new Event('copy', { bubbles: true, cancelable: true })
      e.clipboardData = { setData: (type, text) => { put = { type, text } } }
      document.dispatchEvent(e)
      return true
    })
    await copyText('the message')
    expect(put).toEqual({ type: 'text/plain', text: 'the message' })
  })

  it('in a secure context it uses the clipboard API', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    const writeText = jest.fn(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await copyText('x')
    expect(writeText).toHaveBeenCalledWith('x')
  })

  it('rejects when the browser will not copy, so the caller can say so', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    document.execCommand = jest.fn(() => false)
    await expect(copyText('x')).rejects.toThrow()
  })
})
