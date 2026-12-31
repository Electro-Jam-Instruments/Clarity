/**
 * Settings > Voice: getting the Kokoro voice.
 *
 * The Kokoro voice is an optional download from the page's server. Until the
 * server has it, the section offers the download, with its size and that it
 * includes GPL-3 code. Asked, the server fetches it and every page hears each
 * step over its socket (relayed as 'clarity-kokoro-voice-state'): the page that
 * asked says the progress politely at each quarter and a done sentence. Other
 * pages update silently. No reload anywhere.
 */
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

jest.mock('@fluentui/react-components', () => require('../setup/fluentInParts').components)
jest.mock('@fluentui/react-icons', () => require('../setup/fluentInParts').icons)
jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }))
const { announce } = require('../../src/services/liveRegion')
const { KokoroVoiceDownload, KOKORO_WORDS } = require('../../src/components/KokoroVoiceDownload.jsx')
const { applyKokoroVoiceState } = require('../../src/services/tts/kokoroVoice.js')
const { getApiBase } = require('../../src/config/api.js')

// What the server says, as its socket relay delivers it.
const serverSays = (state) => act(() => {
  window.dispatchEvent(new CustomEvent('clarity-kokoro-voice-state', { detail: { serverUrl: getApiBase(), bytes: 6016146, percent: null, message: null, ...state } }))
})

beforeEach(() => {
  jest.clearAllMocks()
  applyKokoroVoiceState(null, { state: 'unknown' })
  global.fetch = jest.fn(async () => ({ ok: true, status: 202, json: async () => ({ state: 'downloading', bytes: 6016146, percent: 0 }) }))
})

it('nothing is shown before the server has said', () => {
  const { container } = render(<KokoroVoiceDownload />)
  expect(container).toBeEmptyDOMElement()
})

it('not installed: offers the download with its size and that it includes GPL-3 code', () => {
  render(<KokoroVoiceDownload />)
  serverSays({ state: 'absent' })
  expect(screen.getByRole('group', { name: KOKORO_WORDS.heading })).toBeInTheDocument()
  expect(screen.getByText(KOKORO_WORDS.about)).toBeInTheDocument()
  const button = screen.getByRole('button', { name: 'Install the Kokoro voice' })
  // A short name; the rest is its description (Brett, 2026-12-21).
  expect(button).toHaveAccessibleDescription('Kokoro is a more natural voice. It is not installed on this server, so Clarity speaks with the Windows voice. About 6 MB, includes GPL-3 code. The first time it speaks, your browser also downloads its speech model, about 90 MB.')
})

it('download: asks the server, says the progress at each quarter, then a done sentence', async () => {
  render(<KokoroVoiceDownload />)
  serverSays({ state: 'absent' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Install the Kokoro voice' })) })
  expect(global.fetch).toHaveBeenCalledWith(`${getApiBase()}/api/kokoro-voice/install`, { method: 'POST' })

  for (const percent of [10, 20, 30, 40, 50, 60, 70, 80, 90]) serverSays({ state: 'downloading', percent })
  expect(screen.getByRole('progressbar')).toBeInTheDocument()
  serverSays({ state: 'installing' })
  serverSays({ state: 'installed' })

  expect(announce.mock.calls.map(c => c[0])).toEqual([
    KOKORO_WORDS.starting,
    KOKORO_WORDS.progress(25), KOKORO_WORDS.progress(50), KOKORO_WORDS.progress(75),
    KOKORO_WORDS.installing,
    KOKORO_WORDS.done
  ])
  expect(announce.mock.calls.every(c => c.length === 1)).toBe(true)   // polite: no assertive option
  expect(screen.getByText(KOKORO_WORDS.installed)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Install the Kokoro voice' })).toBeNull()
})

it('a refused download is said, and offered again', async () => {
  render(<KokoroVoiceDownload />)
  serverSays({ state: 'absent' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Install the Kokoro voice' })) })
  const why = 'the download is not the Kokoro voice built with this version of Clarity, so it was not installed'
  serverSays({ state: 'failed', message: why })
  expect(announce).toHaveBeenLastCalledWith(KOKORO_WORDS.failed(why))
  expect(screen.getByText(KOKORO_WORDS.failed(why))).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Install the Kokoro voice' })).toBeInTheDocument()
})

it('another page\'s download updates this page silently; another server\'s state is ignored', () => {
  render(<KokoroVoiceDownload />)
  serverSays({ state: 'absent' })
  act(() => {
    window.dispatchEvent(new CustomEvent('clarity-kokoro-voice-state', { detail: { serverUrl: 'http://workstation:3001', state: 'installed' } }))
  })
  expect(screen.getByRole('button', { name: 'Install the Kokoro voice' })).toBeInTheDocument()
  serverSays({ state: 'downloading', percent: 50 })
  serverSays({ state: 'installed' })
  expect(screen.getByText(KOKORO_WORDS.installed)).toBeInTheDocument()
  expect(announce).not.toHaveBeenCalled()
})

it('a build without the add-on says so and offers nothing', () => {
  render(<KokoroVoiceDownload />)
  serverSays({ state: 'unavailable' })
  expect(screen.getByText(KOKORO_WORDS.unavailable)).toBeInTheDocument()
  expect(screen.queryByRole('button')).toBeNull()
})
