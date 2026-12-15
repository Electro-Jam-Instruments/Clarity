/**
 * A NEW APP TAKING OVER (services/serviceWorker.js; Brett via the admin agent,
 * 2026-10-31: a hard reload did not reliably give the latest app). When a newer
 * worker takes over a page an older one ran: untouched, the page reloads once by
 * itself; in use, it is never reloaded under you - it says so. A first install
 * changes nothing.
 */
import { registerServiceWorker } from '../../src/services/serviceWorker.js'

function setup({ controlled = true } = {}) {
  const sw = new EventTarget()
  sw.controller = controlled ? {} : null
  sw.register = jest.fn(() => Promise.resolve({}))
  const win = new EventTarget()
  win.document = { readyState: 'complete' }
  const say = jest.fn(), reload = jest.fn()
  registerServiceWorker({ sw, win, say, reload })
  return { sw, win, say, reload }
}

it('registers sw.js', () => {
  const { sw } = setup()
  expect(sw.register).toHaveBeenCalledWith('sw.js')
})

it('a takeover before you touch the page reloads it once', () => {
  const { sw, say, reload } = setup()
  sw.dispatchEvent(new Event('controllerchange'))
  sw.dispatchEvent(new Event('controllerchange'))
  expect(reload).toHaveBeenCalledTimes(1)
  expect(say).not.toHaveBeenCalled()
})

it('a takeover after a key press is said, never reloaded under you', () => {
  const { sw, win, say, reload } = setup()
  win.dispatchEvent(new Event('keydown'))
  sw.dispatchEvent(new Event('controllerchange'))
  expect(reload).not.toHaveBeenCalled()
  expect(say).toHaveBeenCalledWith(expect.stringMatching(/new version of the Clarity app is ready/))
})

it.each(['click', 'focusin', 'input'])('a takeover after a screen reader %s (no key, no pointer) is said, never reloaded under you', (type) => {
  const { sw, win, say, reload } = setup()
  win.dispatchEvent(new Event(type))
  sw.dispatchEvent(new Event('controllerchange'))
  expect(reload).not.toHaveBeenCalled()
  expect(say).toHaveBeenCalledWith(expect.stringMatching(/new version of the Clarity app is ready/))
})

it('the first worker on a fresh page changes nothing', () => {
  const { sw, say, reload } = setup({ controlled: false })
  sw.dispatchEvent(new Event('controllerchange'))
  expect(reload).not.toHaveBeenCalled()
  expect(say).not.toHaveBeenCalled()
})

it('the worker itself takes over at once and claims the open tabs', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../public/sw.js'), 'utf8')
  expect(src).toMatch(/skipWaiting\(\)/)
  expect(src).toMatch(/clients\.claim\(\)/)
})
