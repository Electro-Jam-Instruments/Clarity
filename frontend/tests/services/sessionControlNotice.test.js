/**
 * What every page hears about Clarity to Clarity control (TODO 023, 5.4, 5.9).
 *
 * What this protects, for a screen-reader user:
 *   - the switch is said in the plan's words, with the count;
 *   - restarts for passes are said ONCE, from the last notice, which carries
 *     every name;
 *   - what one session did over one connection - the server's one notice,
 *     sent when that connection closes - is one sentence, by name, with the
 *     server: "GardenApp restarted PhotoSorter on WORKSTATION and sent it 2 messages."
 *     A stop then a start is "restarted". No timer: the event is the batch.
 */
import { sessionControlSpeaker, describeSwitch, describeActions } from '../../src/services/sessionControlNotice.js'
import { setAccessibilityPrefs } from '../../src/services/accessibilityPrefs.js'
import * as notice from '../../src/services/sessionControlNotice.js'

const act = (words, project_name = 'PhotoSorter') => ({ words, project_name })

describe('the switch', () => {
  it('says on, with how many will restart, and off, with how many passes went', () => {
    expect(describeSwitch({ session_control: true, restarts_waiting: ['A', 'B', 'C', 'D'] })).toBe('On. 4 running sessions will restart between turns to get a pass.')
    expect(describeSwitch({ session_control: true, restarts_waiting: ['A'] })).toBe('On. 1 running session will restart between turns to get a pass.')
    expect(describeSwitch({ session_control: true, restarts_waiting: [] })).toBe('On. No session is running, so none needs to restart.')
    expect(describeSwitch({ session_control: false, passes_cancelled: 3 })).toBe('Off. 3 passes cancelled.')
    expect(describeSwitch({ session_control: false, passes_cancelled: 1 })).toBe('Off. 1 pass cancelled.')
  })
})

describe('restarts for passes', () => {
  it('are said once, from the last notice, which names them all', () => {
    const said = []
    const speak = sessionControlSpeaker((t) => said.push(t))
    const done = []
    for (const [name, left] of [['GardenApp', 3], ['PhotoSorter', 2], ['RecipeBook', 1], ['Admin agent', 0]]) {
      done.push(name)
      speak('HOME-SERVER', 'session-restarted-for-pass', { session_name: name, ok: true, restarts_waiting: left, restarted: [...done], failed: [] })
    }
    expect(said).toEqual(['Restarted GardenApp, PhotoSorter, RecipeBook and Admin agent with passes.'])
  })

  it('a page that missed the earlier notices still says the whole batch', () => {
    const said = []
    sessionControlSpeaker((t) => said.push(t))('HOME-SERVER', 'session-restarted-for-pass', { session_name: 'PhotoSorter', ok: false, restarts_waiting: 0, restarted: ['GardenApp'], failed: ['PhotoSorter'] })
    expect(said).toEqual(["Restarted GardenApp with passes. Couldn't restart PhotoSorter to give it a pass."])
  })
})

describe('a session acting with its pass', () => {
  beforeEach(() => setAccessibilityPrefs({ program_actions: true }))
  afterEach(() => { localStorage.clear(); setAccessibilityPrefs({ program_actions: false }) })

  it('is said only when the person chose to hear it; the switch is always said (#181)', () => {
    setAccessibilityPrefs({ program_actions: false })
    const said = []
    const speak = sessionControlSpeaker((t) => said.push(t))
    expect(speak('WORKSTATION', 'control-by-session', { session_name: 'GardenApp', actions: [act('sent a message to')] })).toBe(true)
    expect(said).toEqual([])
    speak('WORKSTATION', 'session-control-changed', { session_control: false, passes_cancelled: 3 })
    expect(said).toEqual(['Off. 3 passes cancelled.'])
  })

  it("is one sentence per notice - the server's batch for one connection - said at once, with no timer", () => {
    const said = []
    const speak = sessionControlSpeaker((t) => said.push(t))
    jest.useFakeTimers()
    speak('WORKSTATION', 'control-by-session', { session_name: 'GardenApp', from_server_id: 'home-server',
      actions: [act('stopped'), act('started'), act('sent a message to'), act('sent a message to')] })
    expect(said).toEqual(['GardenApp restarted PhotoSorter on WORKSTATION and sent it 2 messages.'])
    expect(jest.getTimerCount()).toBe(0)
    jest.useRealTimers()
    expect(notice.COMBINE_MS).toBeUndefined()
  })

  it('names each session it acted on, and a send on its own', () => {
    expect(describeActions('GardenApp', 'WORKSTATION', [act('restarted'), act('sent a message to', 'RecipeBook')]))
      .toBe('GardenApp restarted PhotoSorter on WORKSTATION; sent RecipeBook on WORKSTATION 1 message.')
  })

  it('is not one of the access notices it does not know', () => {
    const speak = sessionControlSpeaker(() => {})
    expect(speak('HOME-SERVER', 'key-paired', {})).toBe(false)
  })
})
