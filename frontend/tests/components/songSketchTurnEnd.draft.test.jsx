/**
 * BRETT'S LIVE REPORT, 2026-11-18 ("SongSketch"), the BOX half. The Codex turn
 * ended at 15:09:33 while he was in Clarity Main; the page that was open then
 * closed at 15:32 and a new one opened at 15:55 (server-C log). By 15:59 the
 * final reply was not in SongSketch's compose box.
 *
 * The view hands the reply to the box once (tests/hooks/songSketchTurnEnd.finalCopy
 * .test.js). What is in a box outlives the page only as that box's saved draft,
 * so these tests mount the REAL PromptEditor - several on one page, as the app
 * does (every session's view is mounted) - put the real 15:09 reply into the
 * background box, and then reload.
 */
import React, { createRef } from 'react'
import { render, act, cleanup } from '@testing-library/react'
import PromptEditor from '../../src/components/PromptEditor.jsx'
import fixture from '../fixtures/song-sketch-turn-end.json'

const FINAL = fixture.find(e => e.type === 'session_result').text_content
const SONGSKETCH = 'workstation-dev:song-sketch'
const MAIN = 'workstation-dev:clarity-main'

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

/** One page: Clarity Main on screen, SongSketch in the background. */
async function openPage() {
  const main = createRef()
  const songSketch = createRef()
  const page = render(
    <>
      <PromptEditor ref={main} editorId={MAIN} isVisible />
      <PromptEditor ref={songSketch} editorId={SONGSKETCH} isVisible={false} />
    </>
  )
  await settle()
  return { main, songSketch, page }
}

/** Closing the tab: the browser fires beforeunload; React never unmounts. */
async function closePage(page) {
  window.dispatchEvent(new Event('beforeunload'))
  // The next page is a fresh document: nothing of this one runs again.
  page.unmount()
  await settle()
}

const textOf = (ref) => ref.current.value

beforeEach(() => {
  localStorage.clear()
})
afterEach(cleanup)

// The debounce a typed draft waits before it is saved (PromptEditor: 1500ms).
// Waiting past it is "the page stayed open a while" - 23 minutes in the report.
const pastTheDebounce = () => act(async () => { await new Promise(r => setTimeout(r, 1700)) })
const count = (text) => text.split('The store restriction is removed').length - 1
const copyFinalInto = (ref) => act(async () => { ref.current.insertText(FINAL, { skipDOMSelection: true }) })

describe('SongSketch turn end (Brett live report 2026-11-18): the copy outlives the page', () => {
  it('the page stays open a while after the turn ends: the copy is there once after the reload', async () => {
    const one = await openPage()
    await copyFinalInto(one.songSketch)
    await settle()
    expect(count(textOf(one.songSketch))).toBe(1)
    await pastTheDebounce()
    await closePage(one.page)

    const two = await openPage()
    expect(count(textOf(two.songSketch))).toBe(1)
    expect(textOf(two.main).trim()).toBe('')
  })

  it('the page closes moments after the turn ends: the copy is there once after the reload', async () => {
    const one = await openPage()
    await copyFinalInto(one.songSketch)
    await settle()
    await closePage(one.page)

    const two = await openPage()
    expect(count(textOf(two.songSketch))).toBe(1)
  })

  it("Brett is writing in Clarity Main as SongSketch's reply lands, then sends from there: SongSketch's copy outlives the page", async () => {
    const one = await openPage()
    // 15:09:33: SongSketch's turn ends in the background...
    await copyFinalInto(one.songSketch)
    await settle()
    // ...while he writes in Clarity Main,
    await act(async () => { one.main.current.insertText('check the build') })
    await settle()
    await pastTheDebounce()
    // and later sends it (the box empties). The page closes after that.
    await act(async () => { one.main.current.clear() })
    await settle()
    await closePage(one.page)

    const two = await openPage()
    expect(count(textOf(two.songSketch))).toBe(1)
    expect(textOf(two.main).trim()).toBe('')
  })

  it('reloading again does not copy it a second time', async () => {
    const one = await openPage()
    await copyFinalInto(one.songSketch)
    await settle()
    await pastTheDebounce()
    await closePage(one.page)
    const two = await openPage()
    await pastTheDebounce()
    await closePage(two.page)

    const three = await openPage()
    expect(count(textOf(three.songSketch))).toBe(1)
  })

  it('a sent box stays empty after a reload (sending clears its draft)', async () => {
    const one = await openPage()
    await copyFinalInto(one.songSketch)
    await settle()
    await act(async () => { one.songSketch.current.clear() })
    await settle()
    await closePage(one.page)

    const two = await openPage()
    expect(textOf(two.songSketch).trim()).toBe('')
  })
})
