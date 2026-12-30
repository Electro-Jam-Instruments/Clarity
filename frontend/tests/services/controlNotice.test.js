/**
 * WHAT THIS PROTECTS (stage 1). When something other than the app - an
 * agent's script holding the key - stops, starts or types into a session, the
 * page says so in one sentence: which server, what it did, to which session,
 * and with which key. The same notice twice in a row is said once, so an agent
 * typing message after message is news once, not a stream. What a program does
 * to a session is said only when the person chose to hear it (#181).
 */
import { setAccessibilityPrefs } from '../../src/services/accessibilityPrefs.js'
import { describeControlNotice, controlNoticeSpeaker } from '../../src/services/controlNotice.js'

describe('describeControlNotice', () => {
  it('names the server, the action, the session and the key', () => {
    expect(describeControlNotice('Server-C', { action: 'unified:stop-session', project_name: 'SampleApp', key_name: 'fleet' }))
      .toBe('Server-C: something other than the app stopped SampleApp, with key fleet.')
  })

  // Brett, 2026-12-21: a cancelled turn is "interrupted", for every agent.
  it('a cancelled turn is said as interrupted', () => {
    expect(describeControlNotice('Server-C', { action: 'unified:cancel', project_name: 'SampleApp' }))
      .toBe('Server-C: something other than the app interrupted SampleApp.')
  })

  it('names no key when none was used (an unlocked server)', () => {
    expect(describeControlNotice('Server-A', { action: 'unified:send-message', project_id: 'srv:recipebook' }))
      .toBe('Server-A: something other than the app typed into a project.')
  })

  it('a server-wide action names the server, not a session', () => {
    expect(describeControlNotice('Server-C', { action: 'update', key_name: 'fleet' }))
      .toBe('Server-C: something other than the app asked to update this server, with key fleet.')
  })

  // #117: a program that says its name is named, so a planned stop is not a mystery.
  it('names the program when it gave its name', () => {
    expect(describeControlNotice('Server-C', { action: 'unified:stop-session', project_name: 'SampleApp', client_name: 'night-runner' }))
      .toBe('Server-C: night-runner stopped SampleApp.')
  })

  it('archive and restore use the short verbs', () => {
    expect(describeControlNotice('Server-C', { action: 'project-archive', project_name: 'SampleApp' })).toBe('Server-C: something other than the app archived SampleApp.')
    expect(describeControlNotice('Server-C', { action: 'project-restore', project_name: 'SampleApp' })).toBe('Server-C: something other than the app brought back SampleApp.')
  })

  it('an action it does not know is still said, not dropped', () => {
    expect(describeControlNotice('Server-C', { action: 'new-thing' })).toMatch(/did new-thing to a session/)
  })
})

describe('controlNoticeSpeaker', () => {
  afterEach(() => { localStorage.clear(); setAccessibilityPrefs({ program_actions: false }) })
  const heard = (...actions) => {
    const said = []
    const speak = controlNoticeSpeaker((t) => said.push(t))
    for (const action of actions) speak('home-server', { action, project_name: 'recipe-book', client_name: 'night-runner' })
    return said
  }

  it('at first, what a program does to a session or project is not said (#181)', () => {
    expect(heard('unified:send-message', 'unified:start-session', 'unified:stop-session', 'unified:cancel', 'unified:set-model', 'unified:set-effort',
      'project-create', 'project-change', 'project-remove', 'project-group', 'project-ungroup', 'project-archive', 'project-restore')).toEqual([])
  })

  it('a deleted project, an action on the server and an unknown one are always said (#181)', () => {
    expect(heard('project-delete', 'update', 'key-retire', 'pair-code-issued', 'pair-code-redeemed', 'new-thing')).toHaveLength(6)
  })

  it('turned on, it is said from the next one, also when the same one came before (#181)', () => {
    const said = []
    const speak = controlNoticeSpeaker((t) => said.push(t))
    const typed = { action: 'unified:send-message', project_name: 'recipe-book', client_name: 'night-runner' }
    speak('home-server', typed)
    setAccessibilityPrefs({ program_actions: true })
    speak('home-server', typed)
    expect(said).toEqual(['home-server: night-runner typed into recipe-book.'])
  })

  it('says a repeat of the last notice once, and a different one again', () => {
    setAccessibilityPrefs({ program_actions: true })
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
    ['project-create', 'Server-C: something other than the app created no-prior-memory, with key fleet.'],
    ['project-change', 'Server-C: something other than the app changed no-prior-memory, with key fleet.'],
    ['project-remove', 'Server-C: something other than the app removed no-prior-memory, with key fleet.'],
    ['project-delete', 'Server-C: something other than the app deleted with its folder no-prior-memory, with key fleet.']
  ])('%s', (action, said) => {
    expect(describeControlNotice('Server-C', { action, project_name: 'no-prior-memory', key_name: 'fleet' })).toBe(said)
  })

  it.each(['project-archive', 'project-remove', 'project-delete'])('%s with no name says "a project", never its id', (action) => {
    const said = describeControlNotice('Server-C', { action, project_id: 'recipe-site', project_name: null })
    expect(said).toMatch(/ a project\.$/)
    expect(said).not.toContain('recipe-site')
  })
})
