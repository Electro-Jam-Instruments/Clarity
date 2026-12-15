/**
 * DATA NEVER SCROLLS THE RAIL. While servers answer one by one, or after the
 * network comes back, the list re-sorts on each answer; the rail used to scroll
 * the selected row into view every time. Now a data change leaves the held row
 * (focused, else selected) where it was on screen, and only what the user does
 * scrolls - here, Down in the filter.
 *
 * jsdom has no layout, so each row is laid out by hand: ROW pixels per row, in
 * the order the rows are drawn, under a rail VIEW pixels tall.
 */

import React from 'react'
import { render, act, fireEvent } from '@testing-library/react'
import { FluentProvider, webLightTheme } from '@fluentui/react-components'
import { TreeView } from '../../src/components/TreeView.jsx'

const ROW = 30
const VIEW = 200
const scrollTops = new WeakMap()
const rect = (top, height) => ({ top, bottom: top + height, height, left: 0, right: 200, width: 200, x: 0, y: top, toJSON() {} })
const descriptors = {}

beforeAll(() => {
  for (const k of ['scrollTop', 'clientHeight']) descriptors[k] = Object.getOwnPropertyDescriptor(Element.prototype, k)
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get() { return scrollTops.get(this) || 0 },
    set(v) { scrollTops.set(this, Math.max(0, v)) }
  })
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get() { return this.classList?.contains('tree-view-container') ? VIEW : 0 }
  })
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    const tree = this.closest?.('.tree-view-container')
    if (!tree || this === tree) return rect(0, VIEW)
    const i = [...tree.querySelectorAll('[role="treeitem"]')].indexOf(this)
    return rect(i * ROW - tree.scrollTop, ROW)
  })
})
afterAll(() => {
  for (const [k, d] of Object.entries(descriptors)) { if (d) Object.defineProperty(Element.prototype, k, d); else delete Element.prototype[k] }
  jest.restoreAllMocks()
})

let scrollIntoView
beforeEach(() => {
  scrollIntoView = jest.fn()
  Element.prototype.scrollIntoView = scrollIntoView
  localStorage.clear()
})

const header = (id, label) => ({ id, label, type: 'server-header', status: 'connected', serverUrl: `http://${id}` })
const row = (id, label, parentId) => ({ id, label, parent_id: parentId, type: 'cli-session', connectionStatus: 'idle' })
const sessionsOf = (server, names) => names.map(n => row(`${server}:${n}`, n, `server-${server}`))
const NAMES = ['s01', 's02', 's03', 's04', 's05', 's06', 's07', 's08', 's09', 's10', 's11', 's12']
const BASE = [header('server-a', 'A'), ...sessionsOf('a', NAMES)]

function Rail({ items, selectedId }) {
  return <FluentProvider theme={webLightTheme}><button>outside</button><TreeView items={items} selectedId={selectedId} /></FluentProvider>
}
function setup(selectedId) {
  const view = render(<Rail items={BASE} selectedId={selectedId} />)
  const tree = view.container.querySelector('.tree-view-container')
  const el = (id) => view.container.querySelector(`[data-fui-tree-item-value="${id}"]`)
  const top = (id) => el(id).getBoundingClientRect().top
  const userScroll = (px) => { tree.scrollTop = px; fireEvent.scroll(tree) }
  const rerender = (items, sel = selectedId) => act(() => { view.rerender(<Rail items={items} selectedId={sel} />) })
  return { ...view, tree, el, top, userScroll, rerender }
}

describe('TreeView: data arriving never scrolls the rail', () => {
  test('a re-sort below the selected row: no scrollIntoView, the scroll position stays', () => {
    const r = setup('a:s06')
    r.userScroll(90)
    const before = r.top('a:s06')
    // Only rows below it change order (s12 now sorts before s11).
    r.rerender([header('server-a', 'A'), ...sessionsOf('a', NAMES.slice(0, 10)), ...sessionsOf('a', ['s12', 's11'])])
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(r.tree.scrollTop).toBe(90)
    expect(r.top('a:s06')).toBe(before)
  })

  test('a session starts running and a server\'s rows arrive above: the selected row stays put on screen', () => {
    const r = setup('a:s06')
    r.userScroll(90)
    const before = r.top('a:s06')
    // s10 is running now (Active sessions, at the top), and server B - named
    // first - answers with three sessions: four rows above the selected one.
    const running = { ...row('a:s10', 's10'), connectionStatus: 'connected' }
    r.rerender([
      running,
      header('server-b', 'B'), ...sessionsOf('b', ['b1', 'b2', 'b3']),
      header('server-a', 'A'), ...sessionsOf('a', NAMES.filter(n => n !== 's10'))
    ])
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(r.top('a:s06')).toBe(before)
    expect(r.tree.scrollTop).toBe(90 + 5 * ROW)   // B's header, three rows, and s10
  })

  test('the focused row is held, not the selected one', () => {
    const r = setup('a:s02')
    r.userScroll(60)
    act(() => { r.el('a:s08').focus() })
    const before = r.top('a:s08')
    r.rerender([header('server-b', 'B'), ...sessionsOf('b', ['b1', 'b2']), ...BASE])
    expect(scrollIntoView).not.toHaveBeenCalled()
    expect(r.top('a:s08')).toBe(before)
    expect(document.activeElement).toBe(r.el('a:s08'))
  })

  test('the focused row removed: focus moves to the next row, once, without scrolling', () => {
    const r = setup('a:s02')
    r.userScroll(60)
    act(() => { r.el('a:s06').focus() })
    const focus = jest.spyOn(HTMLElement.prototype, 'focus')
    r.rerender([header('server-a', 'A'), ...sessionsOf('a', NAMES.filter(n => n !== 's06'))])
    expect(document.activeElement).toBe(r.el('a:s07'))
    expect(focus).toHaveBeenCalledTimes(1)
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(scrollIntoView).not.toHaveBeenCalled()
    focus.mockRestore()
  })

  // rail at the top, working in a row; another session moves to the top.
  const toTop = (name) => [{ ...row(`a:${name}`, name), connectionStatus: 'connected' }, header('server-a', 'A'), ...sessionsOf('a', NAMES.filter(n => n !== name))]

  test('at the top, a row moving to the top is seen: the rail stays at the top', () => {
    const r = setup('a:s02')
    r.rerender(toTop('s05'))
    expect(r.tree.scrollTop).toBe(0)
    expect(r.top('a:s05')).toBe(ROW)   // under the Active sessions heading, in sight
    expect(r.top('a:s02')).toBe(4 * ROW)
  })

  test('at the top, but staying there would push the held row out of sight: it is held', () => {
    const r = setup('a:s04')
    const before = r.top('a:s04')
    expect(before + ROW).toBeLessThanOrEqual(VIEW)   // wholly in sight now, not once a row is added above
    r.rerender(toTop('s10'))
    expect(r.tree.scrollTop).toBe(ROW)
    expect(r.top('a:s04')).toBe(before)
  })

  test('scrolled down, a row moving to the top: the held row is held', () => {
    const r = setup('a:s05')
    r.userScroll(ROW)
    const before = r.top('a:s05')
    r.rerender(toTop('s10'))
    expect(r.tree.scrollTop).toBe(2 * ROW)
    expect(r.top('a:s05')).toBe(before)
  })

  test('the user still scrolls: Down in the filter brings the next match into view', () => {
    const r = setup('a:s01')
    act(() => { r.el('a:s01').focus() })
    fireEvent.keyDown(r.el('a:s01'), { key: 's' })
    const input = r.container.querySelector('input[role="combobox"]')
    expect(input).toBeTruthy()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
  })
})
