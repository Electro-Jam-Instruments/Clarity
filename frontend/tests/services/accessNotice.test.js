/**
 * WHAT A LOCKED SERVER TELLS EVERY PAGE (TODO 023, 4.7, 4.10, 7.11, 7.12):
 * one sentence each, in the plan's words; the clarity-pair command is the one
 * assertive notice. A refusal is never one (D8).
 */
import { describeAccessNotice, ACCESS_NOTICE_EVENTS } from '../../src/services/accessNotice.js'

it('a device paired by an approved request says nothing here: the approve dialog is that event\'s one signal (5.6)', () => {
  expect(describeAccessNotice('HOME-SERVER', 'key-paired', { key_name: 'Pixel 8', paired_how: 'request' })).toBeNull()
})

describe('access notices', () => {
  it('a removal copied from another member is not said again: the server it was removed on says it', () => {
    expect(describeAccessNotice('LAPTOP', 'key-removed', { key_name: 'Pixel 8', removed_by: 'HOME-SERVER' })).toBeNull()
  })

  it('says each event in the plan\'s words', () => {
    expect(describeAccessNotice('HOME-SERVER', 'pair-link-by-command', { account: 'ClarityService' }))
      .toEqual({ text: 'A pairing link was made on HOME-SERVER by the clarity-pair command', assertive: true })
    expect(describeAccessNotice('HOME-SERVER', 'key-paired', { key_name: 'Pixel 8', paired_how: 'command' }))
      .toEqual({ text: 'Pixel 8 was paired on HOME-SERVER by a clarity-pair link', assertive: false })
    expect(describeAccessNotice('HOME-SERVER', 'key-paired', { key_name: 'Pixel 8', paired_how: 'link' }))
      .toEqual({ text: 'Pixel 8 is paired with HOME-SERVER.', assertive: false })
    // "Use this browser" (Design 1): as loud as clarity-pair.
    expect(describeAccessNotice('HOME-SERVER', 'key-paired', { key_name: 'Browser on Win32', paired_how: 'this-computer' }))
      .toEqual({ text: "A browser on HOME-SERVER's own computer was paired.", assertive: true })
  })

  // Stage 2 (5.2, 5.4): a device removed, and the server opened up or closed again.
  it('says a removal and a change of who can reach the server, politely', () => {
    expect(describeAccessNotice('HOME-SERVER', 'key-removed', { key_name: 'Pixel 8' }))
      .toEqual({ text: 'Pixel 8 removed from HOME-SERVER.', assertive: false })
    expect(describeAccessNotice('HOME-SERVER', 'listen-changed', { listen: 'network' }))
      .toEqual({ text: 'HOME-SERVER now lets other devices reach it.', assertive: false })
    expect(describeAccessNotice('HOME-SERVER', 'listen-changed', { listen: 'this-computer' }))
      .toEqual({ text: 'HOME-SERVER is now reachable only from its own computer.', assertive: false })
    expect(ACCESS_NOTICE_EVENTS).toEqual(expect.arrayContaining(['key-removed', 'listen-changed']))
  })

  // rc16 item 4: one line per device per member was a burst, and "works on ... too" claimed what no page checked.
  it('says nothing for a device another member added: the lists update', () => {
    expect(describeAccessNotice('HOME-SERVER', 'key-merged', { key_name: 'Laptop', added_by: 'WORKSTATION' })).toBeNull()
    expect(ACCESS_NOTICE_EVENTS).toContain('key-merged')
  })

  // Review M5: a server another member passed on is said on every page, naming the server that approved its join.
  it('says a member another member passed on, naming the server that approved its join', () => {
    expect(describeAccessNotice('HOME-SERVER', 'member-merged', { member_server_id: 'office-server', member_server_name: 'OFFICE-SERVER', introduced_by_name: 'WORKSTATION', added_by: 'LAPTOP' }))
      .toEqual({ text: 'OFFICE-SERVER joined the group, approved on WORKSTATION.', assertive: false, joined: 'office-server' })   // rc15: never as if it joined HOME-SERVER
    expect(ACCESS_NOTICE_EVENTS).toContain('member-merged')
  })

  it('cuts a device name to 32 characters; says nothing for an event it does not know, nor for a refusal', () => {
    expect(describeAccessNotice('HOME-SERVER', 'key-paired', { key_name: 'x'.repeat(60) }).text).toBe(`${'x'.repeat(32)} is paired with HOME-SERVER.`)
    expect(describeAccessNotice('HOME-SERVER', 'refused', {})).toBeNull()
    expect(ACCESS_NOTICE_EVENTS).not.toContain('refused')
  })
})

describe('a set that changed (identity step 2): the words are shared/config/setWords.js', () => {
  const { SET_WORDS } = require('../../../shared/config/setWords.js')
  it('the page that pressed Remove says it in its dialog; every other page says who was removed, or who left (21, 31); a member gone is said by that, not again', () => {
    expect(ACCESS_NOTICE_EVENTS).toEqual(expect.arrayContaining(['member-removed', 'set-changed', 'set-waiting', 'set-rejoined', 'set-split', 'set-progress']))
    expect(describeAccessNotice('HOME-SERVER', 'set-changed', { here: true, removed: [{ server_name: 'LAPTOP', how: 'removed' }], removed_by_name: 'HOME-SERVER' })).toBeNull()
    expect(describeAccessNotice('OFFICE-SERVER', 'set-changed', { here: false, removed: [{ server_name: 'LAPTOP', how: 'removed' }], removed_by_name: 'HOME-SERVER' }))
      .toEqual({ text: SET_WORDS.removedElsewhere('LAPTOP', 'HOME-SERVER'), assertive: false })
    expect(describeAccessNotice('OFFICE-SERVER', 'set-changed', { here: false, removed: [{ server_name: 'LAPTOP', how: 'left' }], removed_by_name: 'HOME-SERVER' }))
      .toEqual({ text: SET_WORDS.left('LAPTOP'), assertive: false })
    expect(describeAccessNotice('OFFICE-SERVER', 'member-removed', { member_server_name: 'LAPTOP', copy: true })).toBeNull()
    expect(describeAccessNotice('OFFICE-SERVER', 'set-progress', { step: 'moved' })).toBeNull()
  })

  it('a page drops a key slot only when its OWN server signed the set that removed that server', () => {
    const { keySlotsToDrop } = require('../../src/services/accessNotice.js')
    const own = 'http://home-server:3001'
    const data = { here: false, removed: [{ server_id: 'laptop', server_name: 'LAPTOP' }, { server_id: 'server-4', server_name: 'SERVER-4' }] }
    expect(keySlotsToDrop(own, 'set-changed', data, own)).toEqual(['laptop', 'server-4'])
    expect(keySlotsToDrop('http://office-server:3001', 'set-changed', data, own)).toEqual([])          // another server's word
    expect(keySlotsToDrop(own, 'member-removed', { member_server_id: 'laptop' }, own)).toEqual([])   // not final for this page's server
    expect(keySlotsToDrop(own, 'set-waiting', data, own)).toEqual([])
  })

  it('a finished Remove is ONE sentence on the pages of the remover, with who needs to rejoin (rc15 item 3); every set notice is polite', () => {
    const done = { step: 'done', removing: ['SERVER-8'], away: ['SERVER-7'], members: ['SERVER-5', 'SERVER-6'] }
    expect(describeAccessNotice('SERVER-5', 'set-progress', done)).toEqual({ text: SET_WORDS.doneSomeOff('SERVER-8', ['SERVER-7']), assertive: false })
    expect(describeAccessNotice('SERVER-5', 'set-progress', { step: 'moved', server_name: 'SERVER-6' })).toBeNull()
    const said = [['set-changed', { here: false, removed: [{ server_name: 'WORKSTATION', how: 'removed' }], removed_by_name: 'OFFICE-SERVER' }], ['set-waiting', { why: 'removed', removed_by_name: 'OFFICE-SERVER' }],
      ['set-rejoined', {}], ['set-split', { why: 'rival', rival_name: 'WORKSTATION' }], ['set-progress', done], ['member-merged', { member_server_name: 'WORKSTATION', introduced_by_name: 'OFFICE-SERVER' }]]
    for (const [event, data] of said) expect([event, describeAccessNotice('SERVER-5', event, data).assertive]).toEqual([event, false])
  })

  it('a removed server is dropped, never said as "not paired" (rc15 item 3)', () => {
    const { notPairedToSay } = require('../../src/services/recordCopy.js')
    const ids = { 'http://server-4:3009': 'server-4', 'http://server-7:3009': 'server-7' }
    expect(notPairedToSay(Object.keys(ids), (u) => ids[u], new Set(['server-4']))).toEqual(['http://server-7:3009'])
  })

  it('a server that waits says why: removed, changed while it was away (20), or a tie (24); back in (18)', () => {
    expect(describeAccessNotice('LAPTOP', 'set-waiting', { why: 'removed', removed_by_name: 'HOME-SERVER' }))
      .toEqual({ text: 'LAPTOP was removed from the group on HOME-SERVER. It works alone now.', assertive: false })
    expect(describeAccessNotice('WORKSTATION', 'set-waiting', { why: 'changed', made_by_name: 'HOME-SERVER', removed: ['LAPTOP'], approvers: ['HOME-SERVER', 'OFFICE-SERVER'] }))
      .toEqual({ text: SET_WORDS.waitingHere('WORKSTATION', 'LAPTOP', 'HOME-SERVER', ['HOME-SERVER', 'OFFICE-SERVER']), assertive: false })
    expect(describeAccessNotice('WORKSTATION', 'set-waiting', { why: 'tie', a: 'HOME-SERVER', b: 'LAPTOP' }))
      .toEqual({ text: SET_WORDS.tie('HOME-SERVER', 'LAPTOP', 'WORKSTATION'), assertive: false })
    expect(describeAccessNotice('WORKSTATION', 'set-rejoined', {})).toEqual({ text: SET_WORDS.backIn('WORKSTATION'), assertive: false })
  })

  it('two changes at once were both kept (22); a rival changed nothing (23)', () => {
    expect(describeAccessNotice('OFFICE-SERVER', 'set-split', { why: 'kept-both', winner_name: 'HOME-SERVER', loser_name: 'OFFICE-SERVER', removed: ['LAPTOP', 'WORKSTATION'] }))
      .toEqual({ text: SET_WORDS.twoAtOnce('HOME-SERVER', 'OFFICE-SERVER', ['LAPTOP', 'WORKSTATION'], 'HOME-SERVER'), assertive: false })
    expect(describeAccessNotice('HOME-SERVER', 'set-split', { why: 'rival', rival_name: 'LAPTOP' })).toEqual({ text: SET_WORDS.rivalNothing('LAPTOP'), assertive: false })
  })
})
