/**
 * The one sentence said when a server comes back and resumes its sessions.
 */
import { sessionsRestoredWords, restoreNoticeListener } from '../../src/services/sessionsRestored.js'

it('names the server and every session resumed', () => {
  expect(sessionsRestoredWords({ server_name: 'home-server', restored: [{ name: 'SongSketch' }] }))
    .toBe('home-server is back: 1 session resumed, SongSketch.')
  expect(sessionsRestoredWords({ server_name: 'home-server', restored: [{ name: 'SongSketch' }, { name: 'Clarity Main' }, { name: 'Site' }] }))
    .toBe('home-server is back: 3 sessions resumed, SongSketch, Clarity Main and Site.')
})

it('names a session that could not come back, and why', () => {
  expect(sessionsRestoredWords({ server_name: 'home-server', restored: [{ name: 'SongSketch' }], failed: [{ name: 'Site', error: 'Unknown project: site' }] }))
    .toBe('home-server is back: 1 session resumed, SongSketch. Could not resume Site (Unknown project: site).')
  expect(sessionsRestoredWords({ server_name: 'home-server', failed: [{ name: 'Site', error: 'gh not found' }] }))
    .toBe('home-server is back. Could not resume Site (gh not found).')
})

it('says nothing when there was nothing to resume', () => {
  expect(sessionsRestoredWords({ server_name: 'home-server' })).toBe('')
})

it('says when the server restarted', () => {
  const at = new Date(2026, 9, 24, 10, 49, 42).toISOString()
  expect(sessionsRestoredWords({ server_name: 'Workstation', server_started_at: at, restored: [{ name: 'CC SampleApp' }] }))
    .toBe('Workstation is back (restarted at 10:49): 1 session resumed, CC SampleApp.')
})

describe('when it is said - once per restart, in this browser', () => {
  const KEY = 'clarity_server_start:http://home-server:3001'
  const notice = (start) => ({ server_name: 'home-server', server_started_at: start, restored: [{ name: 'SongSketch' }] })
  beforeEach(() => localStorage.clear())

  it('once, by a page that saw the server go - however the notice arrives', () => {
    const say = jest.fn()
    const l = restoreNoticeListener(say, KEY)
    l.disconnected()
    l.restored(notice('S2'))          // sent on reconnect...
    l.restored(notice('S2'))          // ...and broadcast as the resume finished
    expect(say).toHaveBeenCalledTimes(1)
    expect(say).toHaveBeenCalledWith('home-server is back: 1 session resumed, SongSketch.')
  })

  it('never for an OLD restart to a page that did not see it, nor again after a network blip', () => {
    const say = jest.fn()
    const l = restoreNoticeListener(say, KEY)
    l.restored(notice('S1'))          // first connection ever: the server repeats its notice
    l.disconnected()
    l.restored(notice('S1'))          // the blip reconnects to the same start
    expect(say).not.toHaveBeenCalled()
  })

  it('by a page that RELOADED during a recent restart (an update), once - not again in another tab', () => {
    const justNow = new Date(Date.now() - 60 * 1000).toISOString()
    const say = jest.fn()
    const reloaded = restoreNoticeListener(say, KEY)              // a new page: never saw it go
    reloaded.restored(notice(justNow))
    reloaded.restored(notice(justNow))
    expect(say).toHaveBeenCalledTimes(1)
    const otherTab = jest.fn()
    restoreNoticeListener(otherTab, KEY).restored(notice(justNow))   // this browser has said it already
    expect(otherTab).not.toHaveBeenCalled()
  })

  it('again when the server restarts again', () => {
    const say = jest.fn()
    const l = restoreNoticeListener(say, KEY)
    l.restored(notice('S1'))
    l.disconnected()
    l.restored(notice('S2'))
    expect(say).toHaveBeenCalledTimes(1)
  })
})
