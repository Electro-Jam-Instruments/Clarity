/**
 * THIS MACHINE'S SERVER WAS UPDATED UNDER THE PAGE (services/appVersion.js).
 * A page the server served says so once when the server reports another
 * version, and reloads itself when it is not being looked at - at once if it
 * is hidden already. Never for a page the server did not serve (Vite).
 */
const { noteOwnServerVersion, __resetAppVersionForTests } = require('../../src/services/appVersion.js')

const run = (version, over = {}) => {
  const said = [], reloads = [], hiddenHooks = []
  const r = noteOwnServerVersion(version, {
    served: true, appVersion: '0.7.51-beta', isHidden: () => false,
    say: (m) => said.push(m), reload: () => reloads.push(1), onHidden: (fn) => hiddenHooks.push(fn), ...over
  })
  return { r, said, reloads, hiddenHooks }
}
beforeEach(() => __resetAppVersionForTests())

test('a new version: said once, reloaded when the page is left', () => {
  const first = run('0.7.52-beta')
  expect(first.said).toEqual(['Clarity on this machine was updated to 0.7.52-beta. Reload the page to use it - it reloads by itself when you switch away.'])
  expect(first.reloads).toHaveLength(0)
  first.hiddenHooks[0]()
  expect(first.reloads).toHaveLength(1)
  expect(run('0.7.52-beta').said).toEqual([])   // once
})

test('a hidden page just reloads', () => {
  const r = run('0.7.52-beta', { isHidden: () => true })
  expect(r.reloads).toHaveLength(1)
  expect(r.said).toEqual([])
})

test('nothing for the same version, an unknown one, or a page the server did not serve', () => {
  expect(run('0.7.51-beta').r).toBe(false)
  expect(run(null).r).toBe(false)
  expect(run('0.7.52-beta', { served: false }).r).toBe(false)
  expect(run('0.7.52-beta', { appVersion: null }).r).toBe(false)
})
