/**
 * WHY A PAGE LOADED, IN ITS SERVER'S LOG (services/pageLoad.js, issue #202): one
 * line for each load, with one reason, and what the page before in this tab left.
 */
import { watchPageLoad, pageMayWrite } from '../../src/services/pageLoad.js'
import { noteOwnServerVersion, __resetAppVersionForTests } from '../../src/services/appVersion.js'
import { registerServiceWorker } from '../../src/services/serviceWorker.js'

const MB = 1048576
let clock

/** A page in this tab: its own window and document, the tab's own storage. */
function load({ hidden = false, ...over } = {}) {
  const win = new EventTarget(), doc = new EventTarget()
  Object.assign(doc, { hidden, wasDiscarded: !!over.wasDiscarded })
  watchPageLoad({ win, doc, navigation: 'navigate', memory: () => undefined, now: () => clock, ...over })
  win.dispatchEvent(new Event('pageshow'))
  return {
    show(on) { doc.hidden = !on; doc.dispatchEvent(new Event('visibilitychange')) },
    // As the browser does it: 'pagehide', then the page counts as hidden.
    leave() { win.dispatchEvent(new Event('pagehide')); doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')) },
    freeze() { doc.dispatchEvent(new Event('freeze')) },
    resume() { doc.dispatchEvent(new Event('resume')) }
  }
}
const lines = () => global.fetch.mock.calls.map(([url, init]) => ({ url, ...JSON.parse(init.body) }))
const lastLine = () => { pageMayWrite(); return lines().at(-1).data }

beforeEach(() => {
  sessionStorage.clear()
  clock = Date.parse('2026-12-31T10:00:00Z')
  global.fetch = jest.fn(() => Promise.resolve({ ok: true }))
  __resetAppVersionForTests()
})

describe('the reason', () => {
  it('a plain load: one line, sent once, to the server the page came from', () => {
    load()
    expect(lines()).toEqual([])
    pageMayWrite()
    pageMayWrite()
    expect(lines()).toEqual([{
      url: expect.stringMatching(/^http:\/\/localhost(:\d+)?\/api\/client-log$/),
      tag: 'page-load', data: { at: '2026-12-31T10:00:00.000Z', reason: 'plain', navigation: 'navigate' }
    }])
  })

  it('a reload', () => {
    load({ navigation: 'reload' })
    expect(lastLine().reason).toBe('reload')
  })

  it('thrown away by the browser', () => {
    load({ wasDiscarded: true, navigation: 'back_forward' })
    expect(lastLine()).toMatchObject({ reason: 'discarded', navigation: 'back_forward' })
  })

  it('loaded by Clarity after its server was updated, and only that load', () => {
    const page = load()
    noteOwnServerVersion('2.0.0', { served: true, appVersion: '1.0.0', isHidden: () => true, reload: () => page.leave() })
    load({ navigation: 'reload' })
    expect(lastLine().reason).toBe('update')
    load({ navigation: 'reload' })
    expect(lastLine().reason).toBe('reload')
  })

  it('loaded by Clarity when it was next hidden, after its server was updated', () => {
    const page = load()
    let whenHidden
    noteOwnServerVersion('2.0.0', { served: true, appVersion: '1.0.0', isHidden: () => false, onHidden: (fn) => { whenHidden = fn }, reload: () => page.leave() })
    page.show(false)
    whenHidden()
    load({ navigation: 'reload' })
    expect(lastLine()).toMatchObject({ reason: 'update', before: { hidden: true } })
  })

  // Leaving hides the page, and that wakes the reload that waits for it to be hidden.
  it.each(['reload', 'navigate'])('left by the person while the update waits (%s): not the update', (navigation) => {
    const page = load()
    let whenHidden
    noteOwnServerVersion('2.0.0', { served: true, appVersion: '1.0.0', isHidden: () => false, onHidden: (fn) => { whenHidden = fn }, reload: () => {} })
    page.leave()
    whenHidden()
    load({ navigation })
    expect(lastLine()).toMatchObject({ reason: navigation === 'reload' ? 'reload' : 'plain', before: { hidden: false } })
  })

  it('loaded by Clarity because the new app took over', () => {
    const page = load()
    const sw = Object.assign(new EventTarget(), { controller: {}, register: () => Promise.resolve() })
    registerServiceWorker({ sw, win: new EventTarget(), say: () => {}, reload: () => page.leave() })
    sw.dispatchEvent(new Event('controllerchange'))
    load({ navigation: 'reload' })
    expect(lastLine().reason).toBe('update')
  })

  it('thrown away counts before the update', () => {
    const page = load()
    noteOwnServerVersion('2.0.0', { served: true, appVersion: '1.0.0', isHidden: () => true, reload: () => page.leave() })
    load({ wasDiscarded: true })
    expect(lastLine().reason).toBe('discarded')
  })
})

describe('the page before', () => {
  it('thrown away while hidden: how long it was open, hidden, its memory, and how old that is', () => {
    const page = load({ memory: () => 310 * MB })
    clock += 5400_000
    page.show(false)
    clock += 1260_000
    load({ wasDiscarded: true })
    expect(lastLine().before).toEqual({ open_seconds: 5400, hidden: true, js_memory_mb: 310, noted_seconds_ago: 1260 })
  })

  it('left while looked at: not hidden, though leaving hides it', () => {
    const page = load()
    clock += 60_000
    page.leave()
    load({ navigation: 'reload' })
    expect(lastLine().before.hidden).toBe(false)
  })

  it('left while looked at, then frozen: still not hidden', () => {
    const page = load()
    page.leave()
    page.freeze()
    load()
    expect(lastLine().before.hidden).toBe(false)
  })

  it('a browser that does not say its memory: left out, the rest is there', () => {
    const page = load()
    page.leave()
    load()
    expect(lastLine().before).toEqual({ open_seconds: 0, hidden: false, noted_seconds_ago: 0 })
  })

  it('a page that ended with no sign while looked at: nothing of it, not what it noted earlier', () => {
    const page = load()
    page.show(false)
    page.show(true)
    load({ navigation: 'reload' })
    expect(lastLine()).not.toHaveProperty('before')
  })

  it('a page that loaded hidden and was never looked at is known too', () => {
    load({ hidden: true })
    clock += 10_000
    load({ wasDiscarded: true })
    expect(lastLine().before).toMatchObject({ hidden: true, noted_seconds_ago: 10 })
  })

  it('frozen before it was thrown away: as it was when it froze', () => {
    let used = 100 * MB
    const page = load({ memory: () => used })
    page.show(false)
    clock += 300_000
    used = 200 * MB
    page.freeze()
    load({ wasDiscarded: true })
    expect(lastLine().before).toMatchObject({ open_seconds: 300, js_memory_mb: 200 })
  })
})

describe('frozen and woken with no load', () => {
  it('one line, with how long', () => {
    const page = load()
    pageMayWrite()
    page.freeze()
    clock += 90_000
    page.resume()
    page.resume()
    expect(lines().filter(l => l.tag === 'page-woken').map(l => l.data)).toEqual([{ at: '2026-12-31T10:01:30.000Z', frozen_seconds: 90 }])
  })

  it('nothing from a page that may not write', () => {
    const page = load()
    page.freeze()
    page.resume()
    expect(lines()).toEqual([])
  })
})

describe('a failure changes nothing', () => {
  it('the server cannot be reached', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('down')))
    load()
    expect(() => pageMayWrite()).not.toThrow()
    await Promise.resolve()
    pageMayWrite()
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('the tab has no storage, or holds something unreadable', () => {
    sessionStorage.setItem('clarity_page_before', '{half')
    load()
    const refuse = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('refused') })
    const page = load()
    expect(() => page.leave()).not.toThrow()
    refuse.mockRestore()
    load({ navigation: 'reload' })
    expect(lastLine()).toEqual({ at: expect.any(String), reason: 'reload', navigation: 'reload' })
  })
})
