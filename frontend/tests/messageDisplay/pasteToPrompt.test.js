/**
 * CTRL+V "copy the focused message into the prompt box" — keyboard fence.
 *
 * WHY THIS EXISTS: this is a keyboard-only affordance a blind user relies on,
 * and it regressed silently (Brett, 2026-08-11). Nothing tested it — every other
 * test in this repo covers hooks or pure functions, so a break anywhere in the
 * chain (the key handler, aria-activedescendant, the data-message-id attribute,
 * the message lookup, or the callback prop) shipped unnoticed.
 *
 * It pins the WHOLE chain deliberately, because the failure could be in any
 * link and a unit test of one link would not have caught it:
 *   keydown -> aria-activedescendant -> the option element -> data-message-id
 *   -> the message in `messages` -> its text -> onPasteToPrompt(text)
 */

import { render, fireEvent } from '@testing-library/react'

// Fluent's package cannot be imported under this jest config (its commonjs build
// trips the transform — which is why no component-render test existed before).
// We are testing OUR keyboard handler, not Fluent, so the primitives are stubbed
// with plain elements that preserve exactly what the handler reads: the listbox
// role, each option's id, and data-message-id.
// The message menu is not under test here (it needs real Fluent menus); see the msgmouse browser check.
// Nor are pictures: messagePictures.test.jsx.
jest.mock('../../src/components/messages/pictures', () => ({ MessagePictures: () => null, PictureDialog: () => null, withoutShownPictures: (text) => text, picturesOf: () => [] }))
jest.mock('../../src/components/messages/MessageContextMenu', () => ({ MessageContextMenu: () => null }))
jest.mock('@fluentui/react-components', () => {
  const React = require('react')
  return {
    __esModule: true,
    tokens: jest.requireActual('@fluentui/react-components').tokens,
    // MUST forward the ref: the component reads the focused item from
    // listboxRef.current.getAttribute('aria-activedescendant'). A stub that drops
    // the ref makes every paste silently no-op — which looks exactly like the bug
    // under investigation, so getting this wrong would have sent us chasing a
    // regression that wasn't there.
    Listbox: React.forwardRef(({ children, ...props }, ref) =>
      React.createElement('div', { role: 'listbox', ref, ...props }, children)),
    Option: ({ children, value, checkIcon, ...props }) => React.createElement(
      'div',
      { role: 'option', id: props.id || `opt-${props['data-message-id'] || value}`, ...props },
      children
    ),
    Spinner: () => React.createElement('span', null)
  }
})
// Every icon draws nothing (the rows draw Fluent line icons - messageEmoji.jsx).
jest.mock('@fluentui/react-icons', () => new Proxy({}, {
  get: (_, name) => (name === '__esModule' ? true : () => null)
}))

// MarkdownRenderer pulls in `marked` (ESM) which this jest config cannot load.
// Irrelevant to a keyboard handler — render the text plainly instead.
jest.mock('../../src/components/messages/MarkdownRenderer', () => {
  const React = require('react')
  return {
    __esModule: true,
    MarkdownRenderer: ({ content }) => React.createElement('span', null, String(content ?? ''))
  }
})

import UnifiedMessageDisplay from '../../src/components/messages/UnifiedMessageDisplay.jsx'

const MESSAGES = [
  {
    id: 'm-1',
    type: 'assistant',
    role: 'assistant',
    text_content: 'first reply body',
    content: 'first reply body',
    primary_category: 'ASSISTANT',
    secondary_type: 'assistant_text',
    message_type: 'ASSISTANT:assistant_text',
    context: [],
    metadata: {}
  },
  {
    id: 'm-2',
    type: 'assistant',
    role: 'assistant',
    text_content: 'second reply body',
    content: 'second reply body',
    primary_category: 'ASSISTANT',
    secondary_type: 'assistant_text',
    message_type: 'ASSISTANT:assistant_text',
    context: [],
    metadata: {}
  }
]

function renderList(extraProps = {}) {
  const onPasteToPrompt = jest.fn()
  const utils = render(
    <UnifiedMessageDisplay
      messages={MESSAGES}
      onPasteToPrompt={onPasteToPrompt}
      announceToScreenReader={jest.fn()}
      {...extraProps}
    />
  )
  const listbox = utils.container.querySelector('[role="listbox"]')
  return { ...utils, listbox, onPasteToPrompt }
}

// Focus a message the way the component's own keyboard nav does.
function focusMessage(listbox, messageId) {
  const option = listbox.querySelector(`[data-message-id="${messageId}"]`)
  if (!option) throw new Error(`no rendered option for message ${messageId}`)
  listbox.setAttribute('aria-activedescendant', option.id)
  return option
}

describe('Ctrl+V copies the focused message into the prompt box', () => {
  test('the list renders each message as an option carrying its message id', () => {
    const { listbox } = renderList()
    expect(listbox).toBeTruthy()
    // data-message-id is what the Ctrl+V handler reads. If this attribute ever
    // stops being emitted, the feature dies silently — pin it directly.
    expect(listbox.querySelector('[data-message-id="m-1"]')).toBeTruthy()
    expect(listbox.querySelector('[data-message-id="m-2"]')).toBeTruthy()
  })

  test('Ctrl+V on the focused message passes THAT message text to the prompt', () => {
    const { listbox, onPasteToPrompt } = renderList()
    focusMessage(listbox, 'm-2')

    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true })

    expect(onPasteToPrompt).toHaveBeenCalledTimes(1)
    expect(onPasteToPrompt.mock.calls[0][0]).toContain('second reply body')
  })

  test('it follows the focus — a different focused message pastes different text', () => {
    const { listbox, onPasteToPrompt } = renderList()
    focusMessage(listbox, 'm-1')

    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true })

    expect(onPasteToPrompt).toHaveBeenCalledTimes(1)
    expect(onPasteToPrompt.mock.calls[0][0]).toContain('first reply body')
  })

  test('Ctrl+Shift+V and Ctrl+Alt+V are NOT this shortcut', () => {
    const { listbox, onPasteToPrompt } = renderList()
    focusMessage(listbox, 'm-1')

    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true, altKey: true })

    expect(onPasteToPrompt).not.toHaveBeenCalled()
  })

  // SESSION-TYPE DEPENDENT (Brett's hunch, 2026-08-11). While a reply is
  // streaming, the list renders a LIVE BUBBLE that is focusable and carries a
  // message id — but that id belongs to no entry in `messages`, so the handler's
  // lookup finds nothing. It used to give up there and silently do nothing; it
  // now falls back to the bubble's own text, which is right there on screen.
  //
  // This only happens for Copilot/Grok: the Claude family passes no streaming
  // props at all, so it has no live bubble to land on. It also gets WORSE the
  // longer a bubble lingers, which ties it to the separate "stuck on
  // streaming..." defect — the longer it stays, the more likely you are to be
  // sitting on it when you press Ctrl+V.
  test('the LIVE streaming bubble pastes its own text (it is not in `messages`)', () => {
    const { listbox, onPasteToPrompt } = renderList({
      streamingMessageId: 'streaming-999',
      streamingContent: 'a reply still arriving',
      streamingType: { type: 'text', role: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'assistant_text' }
    })

    const bubble = listbox.querySelector('[data-message-id="streaming-999"]')
    expect(bubble).toBeTruthy()          // it IS focusable …
    listbox.setAttribute('aria-activedescendant', bubble.id)

    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true })

    // … and it now pastes the in-flight text rather than doing nothing.
    expect(onPasteToPrompt).toHaveBeenCalledTimes(1)
    expect(onPasteToPrompt.mock.calls[0][0]).toContain('a reply still arriving')
  })

  test('an unknown focused id that is NOT the live bubble still pastes nothing', () => {
    // The fallback is scoped to the live bubble only — it must not become a
    // catch-all that pastes whatever happens to be streaming when the focused
    // item is something else entirely.
    const { listbox, onPasteToPrompt } = renderList({
      streamingMessageId: 'streaming-999',
      streamingContent: 'a reply still arriving'
    })
    listbox.setAttribute('aria-activedescendant', 'opt-does-not-exist')

    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true })

    expect(onPasteToPrompt).not.toHaveBeenCalled()
  })

  test('a FINALIZED message with the same id pastes normally', () => {
    // Once the reply lands in `messages`, the same focus works. This is the
    // contrast that shows the gap above is about the bubble, not the shortcut.
    const { listbox, onPasteToPrompt } = renderList()
    focusMessage(listbox, 'm-1')
    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true })
    expect(onPasteToPrompt).toHaveBeenCalledTimes(1)
  })

  test('with nothing focused it does nothing rather than pasting the wrong message', () => {
    const { listbox, onPasteToPrompt } = renderList()
    listbox.removeAttribute('aria-activedescendant')

    fireEvent.keyDown(listbox, { key: 'v', ctrlKey: true })

    expect(onPasteToPrompt).not.toHaveBeenCalled()
  })
})
