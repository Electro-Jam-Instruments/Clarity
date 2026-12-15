/**
 * LEXICAL v0.53.0-a11y.8 IN CLARITY'S PROMPT BOX (brief from the Lexical agent,
 * via Brett, 2026-11-20: the lexical-a11y8 brief, part B).
 *
 * Everything here mounts the REAL PromptEditor - the real fork, the real
 * extensions, the real emoji picker - and listens to the one live region the
 * editor speaks through (AriaLiveRegionExtension's role="status" element), so
 * what is asserted is the exact text a screen reader is handed. Keys go in as
 * keydown events on the editor, the way Lexical receives them; typed text goes
 * in through CONTROLLED_TEXT_INSERTION_COMMAND, the command Lexical's own input
 * handling dispatches for a keystroke (jsdom has no real typing).
 *
 * Escape is pressed through the app's REAL global shortcut
 * (createGlobalEscapeHandler, document, capture phase - as AppWithSidebar
 * installs it), with a stand-in project tree to receive focus.
 *
 * What only a person can judge (NVDA's own words: "1 of 5", "list" said once)
 * is the ear test in the brief's part C.
 */
import React from 'react'
import fs from 'fs'
import path from 'path'
import { render, act, cleanup, fireEvent } from '@testing-library/react'
import { CONTROLLED_TEXT_INSERTION_COMMAND, $getRoot, $isTextNode } from 'lexical'
import { getExtensionDependencyFromEditor, getPeerDependencyFromEditor } from '@lexical/extension'
import { AriaLiveRegionExtension, HistoryAnnounceExtension, EditorModeAnnounceExtension } from '@lexical/a11y'
import { ListAnnounceExtension } from '@lexical/list'
import { AutoLinkAnnounceExtension } from '@lexical/link'
import { HeadingAnnounceExtension, QuoteAnnounceExtension } from '@lexical/rich-text'
import { CodeAnnounceExtension } from '@lexical/code'
import PromptEditor from '../../src/components/PromptEditor.jsx'
import { createGlobalEscapeHandler } from '../../src/utils/escapeOwnership.js'

const FRONTEND = path.resolve(__dirname, '../..')

// jsdom has no layout: the typeahead positions its menu from the caret's
// rectangle, which jsdom's Range does not provide. A zero rectangle is enough.
beforeAll(() => {
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 })
  }
})

beforeEach(() => localStorage.clear())
afterEach(() => {
  jest.useRealTimers()
  cleanup()
})

const tick = (ms = 0) => act(async () => { await new Promise(r => setTimeout(r, ms)) })

/** Mount the real box, focused, and hand back what the tests need. */
async function mountBox() {
  render(<PromptEditor editorId="a11y8" isVisible />)
  await tick()
  const root = document.querySelector('#prompt-editor-a11y8')
  const editor = root.__lexicalEditor
  // Focus as a click or Tab would: the DOM focus and Lexical's caret.
  await act(async () => { root.focus(); editor.focus() })
  await tick()
  return { root, editor }
}

/** What the editor's live region holds now (the repeat marker, U+200B, dropped). */
const heard = () => {
  const regions = [...document.body.querySelectorAll(':scope > [role="status"][aria-live]')]
  expect(regions).toHaveLength(1)
  return regions[0].textContent.replace(/\u200B/g, '')
}

const type = (editor, text) => act(async () => {
  editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, text)
})
const key = (root, init) => act(async () => { fireEvent.keyDown(root, init) })
const undo = (root) => key(root, { key: 'z', code: 'KeyZ', ctrlKey: true })
const redo = (root) => key(root, { key: 'y', code: 'KeyY', ctrlKey: true })
const textOf = (editor) => editor.read(() => $getRoot().getTextContent())

/** Select `word` inside the box's text. */
const selectWord = (editor, word) => act(async () => {
  editor.update(() => {
    const node = $getRoot().getAllTextNodes().find(n => $isTextNode(n) && n.getTextContent().includes(word))
    const start = node.getTextContent().indexOf(word)
    node.select(start, start + word.length)
  })
})

describe('1. The right version is installed', () => {
  it('the history announcer has the a11y.8 config: detail on, with "outdented" and "indented"', async () => {
    const { editor } = await mountBox()
    const { config, output } = getExtensionDependencyFromEditor(editor, HistoryAnnounceExtension)
    expect(config.detail).toBe(true)
    expect(output.detail.peek()).toBe(true)
    expect(config).toHaveProperty('outdented', 'outdented')
    expect(config).toHaveProperty('indented', 'indented')
  })

  it('every Lexical package in the lockfile comes from the a11y.8 release, and package.json asks for it', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'package-lock.json'), 'utf8'))
    const lexical = Object.entries(lock.packages)
      .filter(([where]) => /node_modules\/(@lexical\/[^/]+|lexical)$/.test(where))
    expect(lexical.length).toBeGreaterThan(10)
    for (const [where, entry] of lexical) {
      expect([where, entry.resolved]).toEqual([where, expect.stringContaining('/v0.53.0-a11y.8/')])
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'package.json'), 'utf8'))
    const asked = Object.entries(pkg.dependencies).filter(([name]) => name === 'lexical' || name.startsWith('@lexical/'))
    expect(asked.length).toBeGreaterThan(5)
    for (const [name, url] of asked) expect([name, url]).toEqual([name, expect.stringContaining('/v0.53.0-a11y.8/')])
  })
})

describe('2. All announcers are wired into the prompt box', () => {
  it.each([
    ['the live region', AriaLiveRegionExtension],
    ['history (undo / redo)', HistoryAnnounceExtension],
    ['auto link', AutoLinkAnnounceExtension],
    ['list', ListAnnounceExtension],
    ['heading', HeadingAnnounceExtension],
    ['quote', QuoteAnnounceExtension],
    ['code', CodeAnnounceExtension],
  ])('%s', async (_what, extension) => {
    const { editor } = await mountBox()
    expect(getPeerDependencyFromEditor(editor, extension.name)).toBeDefined()
  })

  // Brett, 2026-11-21: moving between editors said "editable" / "read-only".
  it('the editor-mode announcer is NOT wired in: becoming read-only or editable says nothing', async () => {
    const { editor } = await mountBox()
    expect(getPeerDependencyFromEditor(editor, EditorModeAnnounceExtension.name)).toBeUndefined()
    await act(async () => { editor.setEditable(false) })
    expect(heard()).not.toMatch(/read-only|editable/i)
    await act(async () => { editor.setEditable(true) })
    expect(heard()).not.toMatch(/read-only|editable/i)
  })
})

describe('3. Undo with nothing to undo', () => {
  it('says "Undone" after one tick', async () => {
    const { root } = await mountBox()
    // The announcer's own zero-delay fallback timer is the tick. Under load a
    // real one fired before `undo` returned, so it is held here and released
    // on purpose; microtasks stay real so Lexical and React still settle.
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] })
    await undo(root)
    expect(heard()).toBe('') // nothing yet: it waits to see whether the undo changes anything
    await act(async () => { jest.runOnlyPendingTimers() })
    expect(heard()).toBe('Undone')
  })
})

describe('4. Undo says what changed', () => {
  it('"hello world" typed as its own step: undo "Undone, removed hello world", redo "Redone, added hello world"', async () => {
    const { root, editor } = await mountBox()
    await type(editor, 'hello world')
    expect(textOf(editor)).toBe('hello world')

    await undo(root)
    await tick()
    expect(textOf(editor)).toBe('')
    expect(heard()).toBe('Undone, removed hello world')

    await redo(root)
    await tick()
    expect(textOf(editor)).toBe('hello world')
    expect(heard()).toBe('Redone, added hello world')
  })

  it('a word made bold with Ctrl+B: undo "Undone, removed bold from careful", redo "Redone, added bold to careful"', async () => {
    const { root, editor } = await mountBox()
    await type(editor, 'be careful here')
    await selectWord(editor, 'careful')
    await key(root, { key: 'b', code: 'KeyB', ctrlKey: true })
    expect(editor.read(() => $getRoot().getAllTextNodes().find(n => n.getTextContent() === 'careful')?.hasFormat('bold'))).toBe(true)

    await undo(root)
    await tick()
    expect(heard()).toBe('Undone, removed bold from careful')
    expect(textOf(editor)).toBe('be careful here')

    await redo(root)
    await tick()
    expect(heard()).toBe('Redone, added bold to careful')
  })
})

describe('5. The emoji picker on "::s"', () => {
  const listboxes = () => document.querySelectorAll('[role="listbox"]')

  it('one listbox, options its direct children, one selected, plain labels, a real active descendant', async () => {
    const { root, editor } = await mountBox()
    await type(editor, '::s')
    await tick()

    expect(listboxes()).toHaveLength(1)
    const listbox = listboxes()[0]
    const options = [...document.querySelectorAll('[role="option"]')]
    expect(options.length).toBeGreaterThan(0)
    for (const option of options) expect(option.parentElement).toBe(listbox)

    expect(listbox.querySelectorAll('[aria-selected="true"]')).toHaveLength(1)
    expect(document.querySelectorAll('[aria-selected="false"]')).toHaveLength(0)

    for (const option of options) {
      const label = option.getAttribute('aria-label')
      expect(label).toBeTruthy()
      expect(label).not.toContain('_')
    }

    const active = root.getAttribute('aria-activedescendant')
    expect(active).toBeTruthy()
    expect(document.getElementById(active)).not.toBeNull()
    expect(document.getElementById(active).getAttribute('aria-selected')).toBe('true')
  })

  it('aria-controls="typeahead-menu" while open, gone once the menu closes', async () => {
    const { root, editor } = await mountBox()
    await type(editor, '::s')
    await tick()
    expect(root.getAttribute('aria-controls')).toBe('typeahead-menu')
    expect(document.getElementById('typeahead-menu')).not.toBeNull()

    await type(editor, ' ') // a space ends the "::" match: the menu closes
    await tick()
    expect(listboxes()).toHaveLength(0)
    expect(root.hasAttribute('aria-controls')).toBe(false)
    expect(root.hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('says "<n> suggestions available" after half a second (not before)', async () => {
    const { editor } = await mountBox()
    // Fake timers from here on; microtasks stay real so Lexical and React still settle.
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] })
    await type(editor, '::s')
    await act(async () => { await Promise.resolve() })
    const count = document.querySelectorAll('[role="option"]').length
    expect(count).toBeGreaterThan(1)

    await act(async () => { jest.advanceTimersByTime(499) })
    expect(heard()).not.toMatch(/suggestions? available/)
    await act(async () => { jest.advanceTimersByTime(1) })
    expect(heard()).toBe(`${count} suggestions available`)
  })
})

describe("6. Escape, through Clarity's real global Escape handler", () => {
  let removeShortcut = () => {}
  afterEach(() => removeShortcut())

  async function mountInApp() {
    const tree = document.createElement('button')
    tree.textContent = 'Project tree'
    document.body.appendChild(tree)
    const focusTree = jest.fn(() => { tree.focus(); return true })
    // Installed exactly as AppWithSidebar installs it: document, CAPTURE phase.
    const handler = createGlobalEscapeHandler({ focusTree })
    document.addEventListener('keydown', handler, { capture: true })
    removeShortcut = () => {
      document.removeEventListener('keydown', handler, { capture: true })
      tree.remove()
    }
    const box = await mountBox()
    return { ...box, tree, focusTree }
  }
  const escape = (root) => key(root, { key: 'Escape', code: 'Escape', keyCode: 27 })

  it('the open menu owns Escape: it closes, focus stays in the box, and the next Escape reaches the app', async () => {
    const { root, editor, tree, focusTree } = await mountInApp()
    await type(editor, '::s')
    await tick()
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(1)
    expect(root.hasAttribute('data-owns-escape')).toBe(true)

    await escape(root)
    await tick()
    expect(focusTree).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(root)
    expect(document.activeElement).not.toBe(tree)
    expect(document.querySelectorAll('[role="listbox"]')).toHaveLength(0)
    expect(root.hasAttribute('data-owns-escape')).toBe(false)
    expect(textOf(editor)).toBe('::s') // closing the menu leaves the typed text alone

    await escape(root)
    await tick()
    expect(focusTree).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(tree)
  })
})
