/**
 * WHAT THIS PROTECTS (stage 1). When something other than the app - an
 * agent's script holding the key - stops, starts or types into a session, the
 * page says so in one sentence: which server, what it did, to which session,
 * and with which key. The same notice twice in a row is said once, so an agent
 * typing message after message is news once, not a stream.
 */
import { describeControlNotice, controlNoticeSpeaker } from '../../src/services/controlNotice.js'

describe('describeControlNotice', () => {
  it('names the server, the action, the session and the key', () => {
    expect(describeControlNotice('Server-C', { action: 'unified:stop-session', project_name: 'SampleApp', key_name: 'fleet' }))
      .toBe('Server-C: something other than the app stopped SampleApp, with key fleet.')
  })

  // Brett, 2026-12-21: a cancelled turn is "interrupted", for every agent.
  it('a cancelled turn is said as interrupted', () => {
    expect(describeControlNotice('Server-C', { action: 'unified:cancel', project_name: 'SampleApp' }))
      .toBe('Server-C: something other than the app interrupted SampleApp, with no key.')
  })

  it('says so when no key was used at all (an unlocked server)', () => {
    expect(describeControlNotice('Server-A', { action: 'unified:send-message', project_id: 'srv:recipebook' }))
      .toBe('Server-A: something other than the app typed into srv:recipebook, with no key.')
  })

  it('a server-wide action names the server, not a session', () => {
    expect(describeControlNotice('Server-C', { action: 'update', key_name: 'fleet' }))
      .toBe('Server-C: something other than the app asked to update this server, with key fleet.')
  })

  it('an action it does not know is still said, not dropped', () => {
    expect(describeControlNotice('Server-C', { action: 'new-thing' })).toMatch(/did new-thing to a session/)
  })
})

describe('controlNoticeSpeaker', () => {
  it('says a repeat of the last notice once, and a different one again', () => {
    const said = []
    const speak = controlNoticeSpeaker((t) => said.push(t))
    const typed = { action: 'unified:send-message', project_name: 'SampleApp', key_name: 'fleet' }
    speak('Server-C', typed)
    speak('Server-C', typed)
    speak('Server-C', { action: 'unified:stop-session', project_name: 'SampleApp', key_name: 'fleet' })
    speak('Server-C', typed)
    expect(said).toHaveLength(3)
  })
})

// PROJECTS (Brett, 2026-11-01: a project appeared on Server-C and nothing said who made it).
describe('project actions are said by name', () => {
  const { describeControlNotice } = require('../../src/services/controlNotice.js')
  it.each([
    ['project-create', 'Server-C: something other than the app created the project no-prior-memory, with key fleet.'],
    ['project-change', 'Server-C: something other than the app changed the settings of no-prior-memory, with key fleet.'],
    ['project-remove', 'Server-C: something other than the app removed from the list the project no-prior-memory, with key fleet.'],
    ['project-delete', 'Server-C: something other than the app deleted, with its folder, the project no-prior-memory, with key fleet.']
  ])('%s', (action, said) => {
    expect(describeControlNotice('Server-C', { action, project_name: 'no-prior-memory', key_name: 'fleet' })).toBe(said)
  })
})
