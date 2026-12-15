/**
 * Ctrl+C on a message copies it and SAYS "copied" (Brett, 2026-11-18) - also on a
 * page opened over plain http, where the browser has no clipboard API.
 */
import React from 'react'
import { render, fireEvent, cleanup } from '@testing-library/react'
import UnifiedMessageDisplay from '../../src/components/messages/UnifiedMessageDisplay.jsx'
const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')

const reply = { id: 'm1', type: 'text', secondary_type: 'assistant_text', primary_category: 'ASSISTANT', message_type: 'ASSISTANT:assistant_text', text_content: 'The keypad board is routed.', metadata: {} }

describe('Ctrl+C on a message', () => {
  const saved = { secure: window.isSecureContext, clipboard: navigator.clipboard, exec: document.execCommand }
  afterEach(() => {
    cleanup()
    Object.defineProperty(window, 'isSecureContext', { value: saved.secure, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: saved.clipboard, configurable: true })
    document.execCommand = saved.exec
  })

  it('on plain http: copies the message and says "copied"', async () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    let copied = null
    document.execCommand = jest.fn(() => {
      const e = new Event('copy', { bubbles: true, cancelable: true })
      e.clipboardData = { setData: (_t, text) => { copied = text } }
      document.dispatchEvent(e)
      return true
    })
    const announce = jest.fn()
    const { container } = render(
      <FluentProvider theme={webLightTheme}>
        <UnifiedMessageDisplay messages={[reply]} autoScroll={false} announceToScreenReader={announce} />
      </FluentProvider>
    )
    const list = container.querySelector('#unified-message-list')
    const row = container.querySelector('[data-message-id="m1"]')
    const option = row.closest('[role="option"]') || row
    if (!option.id) option.id = 'opt-m1'
    list.setAttribute('aria-activedescendant', option.id)
    fireEvent.keyDown(list, { key: 'c', ctrlKey: true })
    await new Promise(r => setTimeout(r, 0))
    expect(copied).toContain('The keypad board is routed.')
    expect(announce).toHaveBeenCalledWith('copied')
  })
})
