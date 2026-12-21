/**
 * A PROMPT WAITING BEHIND A RUNNING TURN says "Queued" in its row, seen and
 * heard, until the agent takes it (#85, Brett 2026-12-21). The server sends the
 * same message again, unmarked, as its turn starts: the same row, the word gone.
 */
import React from 'react'
import { render, cleanup } from '@testing-library/react'
import UnifiedMessageDisplay from '../../src/components/messages/UnifiedMessageDisplay.jsx'
const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')

const prompt = (queued) => ({
  id: 'user-1', type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text', message_type: 'USER:user_text',
  text_content: 'check the build log', context: queued ? ['queued'] : [], metadata: { source: 'user', ...(queued ? { queued: true } : {}) }
})

const ui = (message) => (
  <FluentProvider theme={webLightTheme}>
    <UnifiedMessageDisplay messages={[message]} autoScroll={false} announceToScreenReader={() => {}} />
  </FluentProvider>
)
const nameOf = (container) => container.querySelector('[data-message-id="user-1"]').closest('[role="option"]').getAttribute('aria-label')

afterEach(cleanup)

test('a queued prompt is named Queued, and the word goes when it is sent', () => {
  const { container, rerender } = render(ui(prompt(true)))
  expect(nameOf(container)).toMatch(/^\S+ Queued: check the build log$/)
  expect(container.querySelector('[data-message-id="user-1"]').textContent).toContain('Queued: check the build log')
  rerender(ui(prompt(false)))
  expect(nameOf(container)).toMatch(/^\S+ check the build log$/)
  expect(container.querySelector('[data-message-id="user-1"]').textContent).not.toContain('Queued')
})
