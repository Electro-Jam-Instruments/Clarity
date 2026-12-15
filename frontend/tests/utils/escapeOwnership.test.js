/**
 * Escape is claimed by the CONTROL, not guessed from roles (2026-09-29).
 *
 * The global Escape shortcut (focus the project tree) runs in the capture phase,
 * ahead of any control, so a control cannot stop it with stopPropagation. A
 * control that handles Escape itself claims it with `data-owns-escape`
 * (ESCAPE_OWNER), and the shortcut stands aside for exactly those elements.
 *
 * History: 0.7.14 guessed from ARIA roles (menus, listboxes, open pop-up
 * buttons). That blanket rule also matched the message list — an always-visible
 * listbox — and broke Escape and Left arrow back to the left rail.
 */
import { describe, it, expect, beforeEach } from '@jest/globals'
import { isEscapeOwnedByPopup, ESCAPE_OWNER } from '../../src/utils/escapeOwnership.js'

describe('isEscapeOwnedByPopup — only controls that claim Escape', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="model-button-open" data-owns-escape aria-haspopup="menu" aria-expanded="true">Model</button>
      <button id="model-button-closed" aria-haspopup="menu" aria-expanded="false">Model</button>
      <div data-owns-escape role="menu" id="claimed-menu">
        <div role="menuitem" id="opus-branch">Opus <span id="inner">5.5</span></div>
      </div>
      <div role="menu" id="unclaimed-menu"><div role="menuitem" id="unclaimed-item">Other</div></div>
      <button id="unclaimed-open" aria-haspopup="listbox" aria-expanded="true">Some dropdown</button>
      <div role="listbox" id="message-list">
        <div role="option" id="msg">A message</div>
        <div role="option" id="msg-open" aria-expanded="true">An expanded message</div>
      </div>
      <div role="tree"><div role="treeitem" id="project">SampleApp</div></div>
      <textarea id="prompt"></textarea>
    `
  })
  const el = id => document.getElementById(id)

  it('inside a control that claimed Escape: owned (the menu closes itself)', () => {
    expect(isEscapeOwnedByPopup(el('claimed-menu'))).toBe(true)
    expect(isEscapeOwnedByPopup(el('opus-branch'))).toBe(true)
    expect(isEscapeOwnedByPopup(el('inner'))).toBe(true)
    expect(isEscapeOwnedByPopup(el('model-button-open'))).toBe(true)
  })

  it('TARGETED: a menu or open pop-up button that has NOT claimed Escape is not exempt', () => {
    expect(isEscapeOwnedByPopup(el('unclaimed-menu'))).toBe(false)
    expect(isEscapeOwnedByPopup(el('unclaimed-item'))).toBe(false)
    expect(isEscapeOwnedByPopup(el('unclaimed-open'))).toBe(false)
  })

  it('the message list, its messages and an expanded message do NOT own Escape', () => {
    expect(isEscapeOwnedByPopup(el('message-list'))).toBe(false)
    expect(isEscapeOwnedByPopup(el('msg'))).toBe(false)
    expect(isEscapeOwnedByPopup(el('msg-open'))).toBe(false)
  })

  it('the model button with its menu CLOSED: the global shortcut applies', () => {
    expect(isEscapeOwnedByPopup(el('model-button-closed'))).toBe(false)
  })

  it('everywhere else the global shortcut applies', () => {
    expect(isEscapeOwnedByPopup(el('project'))).toBe(false)
    expect(isEscapeOwnedByPopup(el('prompt'))).toBe(false)
    expect(isEscapeOwnedByPopup(document.body)).toBe(false)
  })

  it('ESCAPE_OWNER is the attribute the check looks for', () => {
    expect(ESCAPE_OWNER).toEqual({ 'data-owns-escape': '' })
  })

  it('tolerates a target that is not an element', () => {
    expect(isEscapeOwnedByPopup(null)).toBe(false)
    expect(isEscapeOwnedByPopup(window)).toBe(false)
  })
})
