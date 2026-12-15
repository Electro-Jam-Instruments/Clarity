/**
 * A SERVER JOINING IS ONE SENTENCE PER PAGE (rc16 item 4).
 *
 * On rc16-alpha a fourth server joining was a burst: a line per device per
 * member ("Browser on Win32, paired on WORKSTATION, works on HOME-SERVER too."), some of
 * them untrue, and lines written while the approve dialog was open were lost.
 * What this protects:
 *   - member-merged from several members is said ONCE: "HOME-SERVER joined the group,
 *     approved on WORKSTATION.";
 *   - "Your pairings work on all 3 servers." only when every member answers
 *     and holds the same devices - never a claim nobody checked;
 *   - said from the page-wide region only once no modal dialog is open;
 *   - a server that leaves and joins again is said again.
 */
jest.mock('../../src/services/serverKeysApi.js', () => ({ getKeyRecords: jest.fn() }))
jest.mock('../../src/services/fleet.js', () => ({ fleetServers: jest.fn(() => []) }))
jest.mock('../../src/config/serverKeys.js', () => ({ getServerKey: jest.fn(() => ({ key: 'k' })), setMemberKey: jest.fn(), SERVER_KEY_REFUSED: 'x' }))

const api = require('../../src/services/serverKeysApi.js')
const { sayJoined, forgetJoin } = require('../../src/services/recordCopy.js')
const { describeAccessNotice } = require('../../src/services/accessNotice.js')

const REGION_ID = 'sr-announcements'
const said = () => [...document.getElementById(REGION_ID).children].map(c => c.textContent)
const MEMBERS = [
  { server_id: 'workstation', server_name: 'WORKSTATION', addresses: ['http://workstation:3001'] },
  { server_id: 'laptop', server_name: 'LAPTOP', addresses: ['http://laptop:3001'] },
  { server_id: 'home-server', server_name: 'HOME-SERVER', addresses: ['http://home-server:3001'] }
]
const records = (ids) => ids.map(key_id => ({ key_id, removed_at: null }))
/** Each member's devices, as it answers GET /api/auth/key-records. */
const holding = (byServer) => api.getKeyRecords.mockImplementation(async (url) => {
  const id = new URL(url).hostname
  return byServer[id] ? { ok: true, records: records(byServer[id]), members: MEMBERS } : { ok: false }
})
const notice = (from) => describeAccessNotice(from, 'member-merged', { member_server_id: 'home-server', member_server_name: 'HOME-SERVER', introduced_by_name: 'WORKSTATION' })

beforeEach(() => {
  document.body.innerHTML = `<div id="${REGION_ID}" aria-live="polite"></div>`
  forgetJoin('home-server')
})

it('said once though several members tell it, with "Your pairings work on all 3 servers." when every member holds the same devices', async () => {
  holding({ workstation: ['a', 'b'], laptop: ['b', 'a'], 'home-server': ['a', 'b'] })
  await sayJoined('http://workstation:3001', notice('WORKSTATION'))
  await sayJoined('http://laptop:3001', notice('LAPTOP'))
  await sayJoined('http://home-server:3001', notice('HOME-SERVER'))
  expect(said()).toEqual(['HOME-SERVER joined the group, approved on WORKSTATION. Your pairings work on all 3 servers.'])
})

it('a member missing a device, or one that does not answer: no word about pairings', async () => {
  holding({ workstation: ['a', 'b'], laptop: ['a'], 'home-server': ['a', 'b'] })
  await sayJoined('http://workstation:3001', notice('WORKSTATION'))
  forgetJoin('home-server')
  holding({ workstation: ['a', 'b'], 'home-server': ['a', 'b'] })
  await sayJoined('http://workstation:3001', notice('WORKSTATION'))
  expect(said()).toEqual(['HOME-SERVER joined the group, approved on WORKSTATION.', 'HOME-SERVER joined the group, approved on WORKSTATION.'])
})

it('while a modal dialog is open nothing is written; the moment it closes, the sentence is said', async () => {
  holding({ workstation: ['a'], laptop: ['a'], 'home-server': ['a'] })
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  document.body.appendChild(dialog)
  await sayJoined('http://workstation:3001', notice('WORKSTATION'))
  expect(said()).toEqual([])
  dialog.remove()
  await Promise.resolve()   // the MutationObserver's callback: a microtask, no timer
  expect(said()).toEqual(['HOME-SERVER joined the group, approved on WORKSTATION. Your pairings work on all 3 servers.'])
})

it('a server removed and joining again is said again', async () => {
  holding({ workstation: ['a'], laptop: ['a'], 'home-server': ['a'] })
  await sayJoined('http://workstation:3001', notice('WORKSTATION'))
  await sayJoined('http://workstation:3001', notice('WORKSTATION'))
  forgetJoin('home-server')   // member-removed (contexts/ServerContext.jsx)
  await sayJoined('http://workstation:3001', notice('WORKSTATION'))
  expect(said()).toHaveLength(2)
})
