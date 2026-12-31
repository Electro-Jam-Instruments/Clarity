/** #139: a message's pictures are shown and named, and open large from the message menu. */
import React from 'react'
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import UnifiedMessageDisplay from '../../src/components/messages/UnifiedMessageDisplay.jsx'
const { FluentProvider } = require('@fluentui/react-provider')
const { webLightTheme } = require('@fluentui/react-theme')

const picture = (over) => ({ id: 'a1', name: 'cake.png', mime: 'image/png', size: 10, url: '/api/projects/recipe-book/images/a1', ...over })
const mine = (over) => ({ id: 'm1', type: 'user', role: 'user', primary_category: 'USER', secondary_type: 'user_text', message_type: 'USER:user_text', content: [{ type: 'text', text: 'Look' }, { type: 'text', text: '[Image]' }], text_content: 'Look', metadata: {}, images: [picture()], ...over })
const show = (messages) => render(
  <FluentProvider theme={webLightTheme}>
    <UnifiedMessageDisplay messages={messages} serverUrl="http://home-server:3001" autoScroll={false} announceToScreenReader={announce} />
  </FluentProvider>
)
const row = () => document.querySelector('[data-message-id="m1"]')
let announce, saved

beforeEach(() => {
  announce = jest.fn()
  saved = global.fetch
  global.fetch = jest.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) }))
  URL.createObjectURL = jest.fn(() => 'blob:picture')
  URL.revokeObjectURL = jest.fn()
})
afterEach(() => { cleanup(); global.fetch = saved })

test('the row names its picture, shows it from its server, and moves no focus', async () => {
  show([mine()])
  expect(row().getAttribute('aria-label')).toMatch(/Look\nImage: cake\.png$/)
  await waitFor(() => expect(row().querySelector('img')).toBeTruthy())
  expect(global.fetch.mock.calls[0][0]).toBe('http://home-server:3001/api/projects/recipe-book/images/a1')
  expect(document.activeElement).toBe(document.body)
  expect(announce).not.toHaveBeenCalled()
})

test('its alt text is its name when given; a message that is only a picture says so', () => {
  show([mine({ content: [{ type: 'text', text: '[Image]' }], text_content: '', images: [picture({ alt: 'Sales by month' })] })])
  expect(row().getAttribute('aria-label')).toMatch(/Image: Sales by month$/)
})

test('one the text names is in the row once, as its picture; one it does not show stays as words', () => {
  const text = 'Here: ![red square](red.png) and ![blue square](blue.png)'
  show([mine({ content: [{ type: 'text', text }], text_content: text, images: [picture({ name: 'red.png', alt: 'red square' })] })])
  expect(row().getAttribute('aria-label')).toMatch(/Here: and blue square\nImage: red square$/)
})

test('one that is gone says so', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 404 }))
  show([mine()])
  await waitFor(() => expect(row().textContent).toContain('cake.png: not available'))
})

test('Show image in the message menu opens it large; Escape goes back to the list', async () => {
  show([mine()])
  fireEvent.contextMenu(row(), { clientX: 5, clientY: 5 })
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Show image: cake.png' }))
  const dialog = await screen.findByRole('dialog', { name: 'cake.png' })
  expect(dialog.getAttribute('aria-modal')).toBe('true')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('img', { name: 'cake.png' })))
  expect(screen.getByRole('button', { name: 'Save picture' })).toBeTruthy()
  expect(announce).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement.id).toBe('unified-message-list'))
})

test('one that is gone, opened large, says so with focus on Close', async () => {
  show([mine()])
  await waitFor(() => expect(row().querySelector('img')).toBeTruthy())
  global.fetch = jest.fn(async () => ({ ok: false, status: 404 }))
  fireEvent.click(row().querySelector('img'))
  expect((await screen.findByRole('dialog')).textContent).toContain('This picture is not available.')
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' })))
})

describe('inside an opened message', () => {
  const reply = { id: 'm1', type: 'text', role: 'assistant', primary_category: 'ASSISTANT', secondary_type: 'assistant_text', message_type: 'ASSISTANT:assistant_text', content: 'See [the recipe](https://example.com/cake)', text_content: 'See [the recipe](https://example.com/cake)', metadata: {}, images: [picture()] }
  const goIn = async () => {
    show([reply])
    fireEvent.contextMenu(row(), { clientX: 5, clientY: 5 })
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Read in document mode' }))
    await waitFor(() => expect(document.activeElement.getAttribute('role')).toBe('document'))
    return screen.findByRole('button', { name: 'cake.png' })
  }

  // Markdown is not rendered here, so the link is put in. Tab itself is checked in
  // real Edge (pictures in headless-devtest.mjs): jsdom does not follow it here.
  test('Enter and Space on a link or a picture are theirs, not the list\'s', async () => {
    const button = await goIn()
    const link = Object.assign(document.createElement('a'), { href: 'https://example.com/cake', textContent: 'the recipe' })
    button.closest('[role=document]').append(link)
    for (const el of [link, button]) for (const key of ['Enter', ' ']) expect(fireEvent.keyDown(el, { key })).toBe(true)
  })

  test('Enter on the picture opens it large; Escape goes back to it, still inside the message', async () => {
    const button = await goIn()
    button.focus()
    await userEvent.keyboard('{Enter}')
    await screen.findByRole('dialog', { name: 'cake.png' })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(button))
    expect(button.closest('[role=document]')).toBeTruthy()
  })

  test('its own menu: Show image and Save picture; Escape goes back to the picture', async () => {
    const button = await goIn()
    expect(document.getElementById(button.getAttribute('aria-describedby')).textContent).toBe('has context menu')
    button.focus()
    fireEvent.contextMenu(button)
    const menu = await screen.findByRole('menu', { name: 'cake.png menu' })
    expect([...menu.querySelectorAll('[role=menuitem]')].map(i => i.textContent)).toEqual(['Show image', 'Save picture'])
    await waitFor(() => expect(document.activeElement.textContent).toBe('Show image'))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.activeElement).toBe(button)
    expect(button.closest('[role=document]')).toBeTruthy()
  })
})

test('in an exchange between agents (#148): named and drawn while its row is open, and not before', async () => {
  show([mine({ sent_by: { kind: 'agent', name: 'night-runner', to: 'recipe-book', subject: 'see the cake' } })])
  expect(row().getAttribute('aria-label')).toBe('night-runner to recipe-book: see the cake')
  expect(row().querySelector('[data-picture], img, button')).toBeNull()
  fireEvent.click(row())
  expect(row().getAttribute('aria-label')).toBe('night-runner to recipe-book: see the cake\n\nLook\nImage: cake.png')
  await waitFor(() => expect(row().querySelector('img')).toBeTruthy())
})

test('in an exchange between agents, with no subject (#207): the closed row has the words beside the picture', () => {
  show([mine({ sent_by: { kind: 'agent', name: 'night-runner', to: 'recipe-book' } })])
  expect(row().getAttribute('aria-label')).toBe('night-runner to recipe-book: Look')
})
