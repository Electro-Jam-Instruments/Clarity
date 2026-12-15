// A rail menu gives focus back to its row when it closes - unless the item
// chosen opened a dialog, which then has focus ("Add project" from a
// server's menu left focus on the row).
import { returnFocusAfterMenu } from '../../src/hooks/useMenuFocusOnOpen.js'

describe('returnFocusAfterMenu', () => {
  let frames
  beforeEach(() => {
    frames = []
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { frames.push(cb); return frames.length })
    document.body.innerHTML = ''
  })
  afterEach(() => jest.restoreAllMocks())

  it('focuses the row after the menu has closed', () => {
    const focusRow = jest.fn()
    returnFocusAfterMenu(focusRow)
    expect(focusRow).not.toHaveBeenCalled()
    frames.forEach(f => f())
    expect(focusRow).toHaveBeenCalledTimes(1)
  })

  it.each(['dialog', 'alertdialog'])('leaves focus in a %s the item opened', (role) => {
    const focusRow = jest.fn()
    returnFocusAfterMenu(focusRow)
    document.body.innerHTML = `<div role="${role}"><input></div>`
    frames.forEach(f => f())
    expect(focusRow).not.toHaveBeenCalled()
  })
})
